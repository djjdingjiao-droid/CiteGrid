"""OpenAI-compatible structured extraction and deterministic block_id -> bbox grounding."""

from __future__ import annotations

import asyncio
from collections import defaultdict
import json
import math
import os
import re
import time
from typing import Any
import unicodedata

import httpx
from openai import (
    APIConnectionError,
    APIStatusError,
    APITimeoutError,
    AsyncOpenAI,
    OpenAIError,
)

from citegrid.schemas import (
    Block,
    Citation,
    CiteGridError,
    ExtractedFieldResult,
    ExtractResponse,
    FieldScalarOrList,
    FieldType,
    LLMConfig,
    SchemaField,
    TestLLMResponse,
    WarningItem,
)

DEFAULT_BASE_URL = "http://localhost:11434/v1"
DEFAULT_API_KEY_FALLBACK = "ollama"
DEFAULT_MAX_PROMPT_CHARS = 60000
DEFAULT_LLM_TIMEOUT_SEC = 120.0
DEFAULT_LLM_TEST_TIMEOUT_SEC = 20.0
LOW_CONFIDENCE_THRESHOLD = 0.80
LONG_STRING_SKIP_VERIFY_LEN = 30
MISSING_CITATION_WARNING = "未命中原文坐标，请人工核对"

SYSTEM_PROMPT = """你是文档信息抽取引擎。用户会给出按行切分的文档文本块，每行格式为 [块ID|页码] @x,y 文本，其中 @x,y 是该行左上角的归一化坐标（x 从左 0 到右 1，y 从上 0 到下 1）。
请根据字段定义抽取信息，只输出一个 JSON 对象，不要输出任何其他文字。
规则：
1. 只能使用文档中出现的内容，找不到就令 value 为 null、source_block_ids 为 []、confidence 为 0。
2. source_block_ids 只能填写文本中真实存在的块ID，不得编造；值由多行拼成时填多个。
3. 遇到表格或垂直居中的多行单元格时，务必结合 @x,y 判断同行与同列关系（同列左边缘 x 相近，同一数据行的内容在 y 上围绕该行分布），切勿把下一行左侧列误当成上一行右侧备注。
4. Number 去掉千分位和货币符号；Date 用 YYYY-MM-DD（只有年月用 YYYY-MM）；List 返回字符串数组。
5. confidence 为 0~1 的小数，表示你对该值正确的把握。"""

_THINK_BLOCK_RE = re.compile(r"<think>[\s\S]*?</think>", flags=re.IGNORECASE)
_CODE_FENCE_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)```", flags=re.IGNORECASE)
_CURRENCY_RE = re.compile(r"(?:RMB|CNY|USD|HKD|EUR|GBP|[¥￥$€£元])", flags=re.IGNORECASE)
_DIGIT_SEP_RE = re.compile(r"(?<=\d)[,\s]+(?=\d)")
_NUMBER_TOKEN_RE = re.compile(r"-?\d+(?:\.\d+)?")
_DATE_FULL_RE = re.compile(r"^\s*(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?\s*$")
_DATE_YM_RE = re.compile(r"^\s*(\d{4})\s*[-/.年]\s*(\d{1,2})\s*月?\s*$")
_LIST_SPLIT_RE = re.compile(r"[,，;；\n]+")

_EN_MONTH_PATTERNS: dict[int, re.Pattern[str]] = {
    1: re.compile(r"\b(?:jan|january)\b", re.IGNORECASE),
    2: re.compile(r"\b(?:feb|february)\b", re.IGNORECASE),
    3: re.compile(r"\b(?:mar|march)\b", re.IGNORECASE),
    4: re.compile(r"\b(?:apr|april)\b", re.IGNORECASE),
    5: re.compile(r"\bmay\b", re.IGNORECASE),
    6: re.compile(r"\b(?:jun|june)\b", re.IGNORECASE),
    7: re.compile(r"\b(?:jul|july)\b", re.IGNORECASE),
    8: re.compile(r"\b(?:aug|august)\b", re.IGNORECASE),
    9: re.compile(r"\b(?:sep|sept|september)\b", re.IGNORECASE),
    10: re.compile(r"\b(?:oct|october)\b", re.IGNORECASE),
    11: re.compile(r"\b(?:nov|november)\b", re.IGNORECASE),
    12: re.compile(r"\b(?:dec|december)\b", re.IGNORECASE),
}

_NULL_LIKE_STRINGS = {"", "-", "—", "n/a", "na", "none", "null", "无", "未提及"}


def _get_max_prompt_chars() -> int:
    raw = os.getenv("CITEGRID_MAX_PROMPT_CHARS", "").strip()
    if not raw:
        return DEFAULT_MAX_PROMPT_CHARS
    try:
        val = int(raw)
        return val if val > 0 else DEFAULT_MAX_PROMPT_CHARS
    except ValueError:
        return DEFAULT_MAX_PROMPT_CHARS


def _get_llm_timeout_sec() -> float:
    raw = os.getenv("CITEGRID_LLM_TIMEOUT_SEC", "").strip()
    if not raw:
        return DEFAULT_LLM_TIMEOUT_SEC
    try:
        val = float(raw)
        return val if math.isfinite(val) and val > 0 else DEFAULT_LLM_TIMEOUT_SEC
    except ValueError:
        return DEFAULT_LLM_TIMEOUT_SEC


def resolve_llm_credentials(llm_config: LLMConfig) -> tuple[str, str]:
    """Keep server-side credentials scoped to the server's configured endpoint."""
    configured = (os.getenv("CITEGRID_BASE_URL") or "").strip() or DEFAULT_BASE_URL
    base_url = llm_config.base_url.strip() or configured
    key = (llm_config.api_key or "").strip()
    if not key and base_url.rstrip("/") == configured.rstrip("/"):
        key = (os.getenv("CITEGRID_API_KEY") or "").strip() or (os.getenv("OPENAI_API_KEY") or "").strip()
    elif not key and base_url.rstrip("/") == "https://api.openai.com/v1":
        key = (os.getenv("OPENAI_API_KEY") or "").strip()
    return base_url, key or DEFAULT_API_KEY_FALLBACK


def create_openai_client(llm_config: LLMConfig, timeout_sec: float | None = None) -> AsyncOpenAI:
    """Build an `AsyncOpenAI` client configured with fallback `api_key`, `base_url`, and timeout."""
    base_url, api_key = resolve_llm_credentials(llm_config)
    effective_timeout = timeout_sec if timeout_sec is not None else _get_llm_timeout_sec()
    return AsyncOpenAI(
        api_key=api_key,
        base_url=base_url,
        timeout=effective_timeout,
        max_retries=0,
    )


def format_block_line(block: Block) -> str:
    x0, y0 = block.bbox[0], block.bbox[1]
    return f"[{block.block_id}|p{block.page}] @{x0:.2f},{y0:.2f} {block.text}"


def truncate_blocks_by_page(
    blocks: list[Block],
    max_chars: int | None = None,
) -> tuple[list[Block], list[WarningItem]]:
    """Truncate blocks at a whole-page boundary if formatted block text exceeds `max_chars` (default 60000)."""
    if not blocks:
        return [], []

    limit = max_chars if (max_chars is not None and max_chars > 0) else _get_max_prompt_chars()
    all_lines = [format_block_line(b) for b in blocks]
    total_chars = sum(len(line) for line in all_lines) + max(0, len(all_lines) - 1)
    if total_chars <= limit:
        return list(blocks), []

    pages_map: dict[int, list[tuple[Block, str]]] = defaultdict(list)
    for blk, line in zip(blocks, all_lines, strict=True):
        pages_map[blk.page].append((blk, line))

    sorted_pages = sorted(pages_map.keys())
    kept_blocks: list[Block] = []
    used_chars = 0
    last_kept_page = 0

    for page_num in sorted_pages:
        page_entries = pages_map[page_num]
        page_chars = sum(len(line) for _, line in page_entries) + max(0, len(page_entries) - 1)
        sep_chars = 1 if kept_blocks else 0
        if used_chars + sep_chars + page_chars <= limit:
            kept_blocks.extend(blk for blk, _ in page_entries)
            used_chars += sep_chars + page_chars
            last_kept_page = page_num
        else:
            break

    # Edge fallback: if even the very first page alone exceeds `limit`, keep leading blocks from that first page
    if not kept_blocks:
        first_page = sorted_pages[0]
        last_kept_page = first_page
        for blk, line in pages_map[first_page]:
            sep_chars = 1 if kept_blocks else 0
            if kept_blocks and (used_chars + sep_chars + len(line) > limit):
                break
            if not kept_blocks and len(line) > limit:
                prefix_len = len(line) - len(blk.text)
                allowed_text_len = max(1, limit - prefix_len)
                kept_blocks.append(blk.model_copy(update={"text": blk.text[:allowed_text_len]}))
                break
            kept_blocks.append(blk)
            used_chars += sep_chars + len(line)

    warning = WarningItem(
        code="DOC_TRUNCATED",
        message=f"文档过长，仅提取了前 {last_kept_page} 页",
    )
    return kept_blocks, [warning]


def build_user_prompt(schema: list[SchemaField], blocks: list[Block]) -> str:
    """Build the User prompt matching Section 4.5.5 of the PRD with spatial `@x,y` cues and field labels."""
    field_lines: list[str] = []
    for field in schema:
        label_text = field.label.strip()
        desc_text = field.desc.strip()
        if label_text and desc_text and desc_text != label_text:
            spec_text = f"{label_text}（{desc_text}）"
        else:
            spec_text = desc_text or label_text
        field_lines.append(f"- {field.key} ({field.type})：{spec_text}")

    block_lines = [format_block_line(b) for b in blocks]

    return (
        "## 字段定义\n"
        + "\n".join(field_lines)
        + "\n\n## 文档文本块\n"
        + "\n".join(block_lines)
        + "\n\n## 输出格式\n"
        + '{"fields": {"<key>": {"value": ..., "source_block_ids": ["B2"], "confidence": 0.95}}}\n'
        + "必须包含所有 key。"
    )


def parse_llm_json_object(raw_text: str) -> dict[str, Any]:
    """Parse an LLM JSON response, tolerating markdown fences, `<think>` blocks, and surrounding prose."""
    cleaned = _THINK_BLOCK_RE.sub("", raw_text or "").strip()
    if not cleaned:
        raise CiteGridError(502, "LLM_UPSTREAM_ERROR", "模型返回非 JSON（响应内容为空）")

    # 1. Direct JSON parse
    try:
        direct = json.loads(cleaned)
        if isinstance(direct, dict):
            return direct
    except json.JSONDecodeError:
        pass

    # 2. Markdown ```json ... ``` fenced block
    for fence_match in _CODE_FENCE_RE.finditer(cleaned):
        fenced = fence_match.group(1).strip()
        if not fenced:
            continue
        try:
            parsed = json.loads(fenced)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            continue

    # 3. Scan `{` positions using JSONDecoder.raw_decode to extract the first valid `{...}` object
    decoder = json.JSONDecoder()
    search_start = 0
    while True:
        brace_idx = cleaned.find("{", search_start)
        if brace_idx == -1:
            break
        try:
            obj, _ = decoder.raw_decode(cleaned, brace_idx)
            if isinstance(obj, dict):
                return obj
        except json.JSONDecodeError:
            pass
        search_start = brace_idx + 1

    # 4. Regex greedy outer `{...}` fallback
    regex_match = re.search(r"\{[\s\S]*\}", cleaned)
    if regex_match:
        try:
            obj = json.loads(regex_match.group(0))
            if isinstance(obj, dict):
                return obj
        except json.JSONDecodeError:
            pass

    raise CiteGridError(502, "LLM_UPSTREAM_ERROR", "模型返回非 JSON，无法解析结构化抽取结果")


def _should_retry_without_json_mode(exc: APIStatusError) -> bool:
    if exc.status_code in (400, 422, 501):
        return True
    lowered = str(exc).lower()
    return "response_format" in lowered or "json_object" in lowered


def _map_upstream_exception(exc: Exception, timeout_sec: float) -> CiteGridError:
    if isinstance(exc, CiteGridError):
        return exc
    if isinstance(exc, (APITimeoutError, httpx.TimeoutException, asyncio.TimeoutError, TimeoutError)):
        timeout_label = int(timeout_sec) if float(timeout_sec).is_integer() else timeout_sec
        return CiteGridError(504, "LLM_TIMEOUT", f"模型调用超时（超过 {timeout_label} 秒）")
    if isinstance(exc, APIStatusError):
        status = exc.status_code
        hint = "，API Key 无效或未授权" if status in (401, 403) else ""
        return CiteGridError(
            502,
            "LLM_UPSTREAM_ERROR",
            f"模型接口返回错误（HTTP {status}{hint}）",
        )
    if isinstance(exc, (APIConnectionError, OpenAIError, httpx.HTTPError)):
        return CiteGridError(502, "LLM_UPSTREAM_ERROR", "模型接口调用失败")
    return CiteGridError(502, "LLM_UPSTREAM_ERROR", "模型调用异常")


async def call_chat_completion(
    client: AsyncOpenAI,
    model: str,
    user_prompt: str,
    timeout_sec: float,
    system_prompt: str = SYSTEM_PROMPT,
) -> str:
    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]

    try:
        completion = await client.chat.completions.create(
            model=model,
            messages=messages,  # type: ignore[arg-type]
            temperature=0,
            response_format={"type": "json_object"},
        )
    except APIStatusError as exc:
        if not _should_retry_without_json_mode(exc):
            raise _map_upstream_exception(exc, timeout_sec) from exc
        # Fallback for OpenAI-compatible backends/models that reject `response_format={"type": "json_object"}`
        try:
            completion = await client.chat.completions.create(
                model=model,
                messages=messages,  # type: ignore[arg-type]
                temperature=0,
            )
        except Exception as retry_exc:
            raise _map_upstream_exception(retry_exc, timeout_sec) from retry_exc
    except Exception as exc:
        raise _map_upstream_exception(exc, timeout_sec) from exc

    choices = getattr(completion, "choices", None)
    if not choices:
        raise CiteGridError(502, "LLM_UPSTREAM_ERROR", "模型接口返回异常：choices 为空")

    message = getattr(choices[0], "message", None)
    content = getattr(message, "content", None)
    if isinstance(content, list):
        content = "".join(
            part.get("text", "") if isinstance(part, dict) else str(getattr(part, "text", ""))
            for part in content
        )
    if not isinstance(content, str) or not content.strip():
        raise CiteGridError(502, "LLM_UPSTREAM_ERROR", "模型返回非 JSON（内容为空）")
    return content


_call_chat_completion = call_chat_completion


def _normalize_for_match(text: str) -> str:
    """Normalize text by applying NFKC, casefolding, and stripping all whitespace and punctuation."""
    chars: list[str] = []
    for ch in unicodedata.normalize("NFKC", text).casefold():
        if ch.isspace():
            continue
        if unicodedata.category(ch)[0] in ("P", "Z", "C"):
            continue
        chars.append(ch)
    return "".join(chars)


def _coerce_typed_value(raw_value: Any, field_type: FieldType) -> FieldScalarOrList:
    if raw_value is None or isinstance(raw_value, bool):
        return None

    if field_type == "String":
        if isinstance(raw_value, list):
            joined = ", ".join(str(x).strip() for x in raw_value if x is not None and str(x).strip())
            return joined or None
        text = str(raw_value).strip()
        return text if text else None

    if field_type == "Number":
        if isinstance(raw_value, int):
            return raw_value
        if isinstance(raw_value, float):
            return raw_value if math.isfinite(raw_value) else None
        if isinstance(raw_value, str):
            cleaned = _CURRENCY_RE.sub("", unicodedata.normalize("NFKC", raw_value))
            cleaned = cleaned.replace(",", "").replace(" ", "").strip()
            if cleaned.lower() in _NULL_LIKE_STRINGS:
                return None
            try:
                if "." in cleaned or "e" in cleaned.lower():
                    num = float(cleaned)
                    return num if math.isfinite(num) else None
                return int(cleaned)
            except ValueError:
                match = _NUMBER_TOKEN_RE.search(cleaned)
                if not match:
                    return None
                token = match.group(0)
                return float(token) if "." in token else int(token)
        return None

    if field_type == "Date":
        text = unicodedata.normalize("NFKC", str(raw_value)).strip()
        if not text or text.lower() in _NULL_LIKE_STRINGS:
            return None
        full_m = _DATE_FULL_RE.match(text)
        if full_m:
            yyyy, mm, dd = int(full_m.group(1)), int(full_m.group(2)), int(full_m.group(3))
            return f"{yyyy:04d}-{mm:02d}-{dd:02d}"
        ym_m = _DATE_YM_RE.match(text)
        if ym_m:
            yyyy, mm = int(ym_m.group(1)), int(ym_m.group(2))
            return f"{yyyy:04d}-{mm:02d}"
        return text

    if field_type == "List":
        items: list[str] = []
        if isinstance(raw_value, list):
            items = [str(item).strip() for item in raw_value if item is not None and str(item).strip()]
        elif isinstance(raw_value, str):
            stripped = raw_value.strip()
            if stripped and stripped.lower() not in _NULL_LIKE_STRINGS:
                items = [part.strip() for part in _LIST_SPLIT_RE.split(stripped) if part.strip()]
        return items if items else None

    return None


def _parse_confidence(raw_conf: Any) -> float:
    if raw_conf is None or isinstance(raw_conf, bool):
        return 0.5
    try:
        conf = float(raw_conf)
    except (TypeError, ValueError, OverflowError):
        return 0.5
    if not math.isfinite(conf):
        return 0.5
    return min(1.0, max(0.0, conf))


def _verify_string_item(item: str, cited_raw: str, cited_norm: str) -> bool:
    stripped = item.strip()
    if not stripped:
        return False
    if len(stripped) > LONG_STRING_SKIP_VERIFY_LEN:
        return True
    item_norm = _normalize_for_match(stripped)
    if not item_norm:
        return stripped in cited_raw
    return item_norm in cited_norm


def _verify_number_value(val: int | float, cited_raw: str) -> bool:
    target = float(val)
    normalized = _CURRENCY_RE.sub(" ", unicodedata.normalize("NFKC", cited_raw))
    collapsed = _DIGIT_SEP_RE.sub("", normalized)

    for match in _NUMBER_TOKEN_RE.finditer(collapsed):
        try:
            candidate = float(match.group(0))
        except ValueError:
            continue
        if math.isclose(candidate, target, rel_tol=1e-9, abs_tol=1e-6):
            return True
        if math.isclose(abs(candidate), abs(target), rel_tol=1e-9, abs_tol=1e-6) and target < 0 and "-" in normalized:
            return True
    return False


def _verify_date_value(date_str: str, cited_raw: str) -> bool:
    norm_source = unicodedata.normalize("NFKC", cited_raw)
    source_numbers = {int(tok) for tok in re.findall(r"\d+", norm_source)}

    full_m = _DATE_FULL_RE.match(date_str)
    if full_m:
        year, month, day = int(full_m.group(1)), int(full_m.group(2)), int(full_m.group(3))
        year_ok = (year in source_numbers) or (f"{year:04d}" in norm_source)
        month_pat = _EN_MONTH_PATTERNS.get(month)
        month_ok = (
            (month in source_numbers)
            or (f"{month:02d}" in norm_source)
            or (month_pat is not None and month_pat.search(norm_source) is not None)
        )
        day_ok = (day in source_numbers) or (f"{day:02d}" in norm_source)
        return year_ok and month_ok and day_ok

    ym_m = _DATE_YM_RE.match(date_str)
    if ym_m:
        year, month = int(ym_m.group(1)), int(ym_m.group(2))
        year_ok = (year in source_numbers) or (f"{year:04d}" in norm_source)
        month_pat = _EN_MONTH_PATTERNS.get(month)
        month_ok = (
            (month in source_numbers)
            or (f"{month:02d}" in norm_source)
            or (month_pat is not None and month_pat.search(norm_source) is not None)
        )
        return year_ok and month_ok

    parts = [int(tok) for tok in re.findall(r"\d+", date_str)]
    if not parts:
        return False
    return all((p in source_numbers) or (str(p) in norm_source) for p in parts)


def verify_value_against_blocks(
    value: FieldScalarOrList,
    field_type: FieldType,
    cited_blocks: list[Block],
) -> bool:
    """Verify extracted `value` against concatenated `cited_blocks` text per Section 4.5.3 rules."""
    if value is None or not cited_blocks:
        return False

    cited_raw = "\n".join(b.text for b in cited_blocks)
    cited_norm = _normalize_for_match(cited_raw)

    if field_type == "String":
        assert isinstance(value, str)
        return _verify_string_item(value, cited_raw, cited_norm)

    if field_type == "Number":
        assert isinstance(value, (int, float))
        return any(_verify_number_value(value, block.text) for block in cited_blocks)

    if field_type == "Date":
        assert isinstance(value, str)
        return _verify_date_value(value, cited_raw)

    if field_type == "List":
        if not isinstance(value, list) or not value:
            return False
        # 100% of items must match; < 100% counts as a verification miss
        return all(_verify_string_item(item, cited_raw, cited_norm) for item in value)

    return False


def _resolve_citations(
    raw_block_ids: Any,
    block_lookup: dict[str, Block],
) -> tuple[list[Citation], list[Block]]:
    """Resolve `source_block_ids` to `(citations, cited_blocks)`, silently dropping hallucinated IDs."""
    if isinstance(raw_block_ids, str):
        candidates: list[Any] = [raw_block_ids]
    elif isinstance(raw_block_ids, list):
        candidates = raw_block_ids
    else:
        candidates = []

    citations: list[Citation] = []
    cited_blocks: list[Block] = []
    seen_ids: set[str] = set()

    for item in candidates:
        if not isinstance(item, str):
            continue
        bid = item.strip()
        if not bid or bid in seen_ids:
            continue
        blk = block_lookup.get(bid)
        if blk is None:
            continue
        seen_ids.add(bid)
        cited_blocks.append(blk)
        citations.append(
            Citation(
                page=blk.page,
                block_id=blk.block_id,
                bbox=blk.bbox,
            )
        )

    return citations, cited_blocks


def _build_not_found_result() -> ExtractedFieldResult:
    return ExtractedFieldResult(
        value=None,
        confidence=0.0,
        not_found=True,
        needs_review=False,
        warning=None,
        citations=[],
    )


def _evaluate_field_result(
    schema_field: SchemaField,
    raw_entry: Any,
    block_lookup: dict[str, Block],
) -> ExtractedFieldResult:
    if not isinstance(raw_entry, dict):
        return _build_not_found_result()

    coerced_value = _coerce_typed_value(raw_entry.get("value"), schema_field.type)
    if coerced_value is None:
        return _build_not_found_result()

    conf = _parse_confidence(raw_entry.get("confidence"))
    citations, cited_blocks = _resolve_citations(raw_entry.get("source_block_ids"), block_lookup)

    if not citations:
        final_conf = round(min(conf, 0.6), 4)
        return ExtractedFieldResult(
            value=coerced_value,
            confidence=final_conf,
            not_found=False,
            needs_review=True,
            warning=MISSING_CITATION_WARNING,
            citations=[],
        )

    matched = verify_value_against_blocks(coerced_value, schema_field.type, cited_blocks)
    if not matched:
        final_conf = round(min(conf, 0.6), 4)
        pct = int(round(final_conf * 100))
        return ExtractedFieldResult(
            value=coerced_value,
            confidence=final_conf,
            not_found=False,
            needs_review=True,
            warning=f"提取值未在引用原文中完全命中（置信度 {pct}%），请人工核对",
            citations=citations,
        )

    final_conf = round(conf, 4)
    if final_conf < LOW_CONFIDENCE_THRESHOLD:
        pct = int(round(final_conf * 100))
        return ExtractedFieldResult(
            value=coerced_value,
            confidence=final_conf,
            not_found=False,
            needs_review=True,
            warning=f"AI 置信度偏低（{pct}%），请人工核对",
            citations=citations,
        )

    return ExtractedFieldResult(
        value=coerced_value,
        confidence=final_conf,
        not_found=False,
        needs_review=False,
        warning=None,
        citations=citations,
    )


def _should_retry_with_max_completion_tokens(exc: APIStatusError) -> bool:
    if exc.status_code not in (400, 422):
        return False
    lowered = str(exc).lower()
    return (
        "max_tokens" in lowered
        or "max_completion_tokens" in lowered
        or "unsupported parameter" in lowered
    )


async def test_llm_connection(
    llm_config: LLMConfig,
    timeout_sec: float = DEFAULT_LLM_TEST_TIMEOUT_SEC,
    client: AsyncOpenAI | None = None,
) -> TestLLMResponse:
    """Send a minimal 1-token chat completion probe to verify endpoint connectivity and credentials."""
    started = time.perf_counter()
    owns_client = client is None
    openai_client = client if client is not None else create_openai_client(llm_config, timeout_sec=timeout_sec)
    messages = [{"role": "user", "content": "ping"}]

    try:
        try:
            completion = await openai_client.chat.completions.create(
                model=llm_config.model,
                messages=messages,  # type: ignore[arg-type]
                max_tokens=1,
            )
        except APIStatusError as exc:
            if not _should_retry_with_max_completion_tokens(exc):
                raise _map_upstream_exception(exc, timeout_sec) from exc
            try:
                completion = await openai_client.chat.completions.create(
                    model=llm_config.model,
                    messages=messages,  # type: ignore[arg-type]
                    max_completion_tokens=1,
                )
            except Exception as retry_exc:
                raise _map_upstream_exception(retry_exc, timeout_sec) from retry_exc
        except Exception as exc:
            raise _map_upstream_exception(exc, timeout_sec) from exc
    finally:
        if owns_client:
            await openai_client.close()

    latency_ms = max(0, int(round((time.perf_counter() - started) * 1000)))
    resolved_model = getattr(completion, "model", None) or llm_config.model
    return TestLLMResponse(ok=True, model=resolved_model, latency_ms=latency_ms)


async def extract_document_fields(
    doc_id: str,
    blocks: list[Block],
    schema: list[SchemaField],
    llm_config: LLMConfig,
    client: AsyncOpenAI | None = None,
) -> ExtractResponse:
    """Run dynamic schema extraction against parsed PDF blocks and ground citations to normalized bboxes."""
    started = time.perf_counter()

    if not blocks:
        elapsed_ms = max(0, int(round((time.perf_counter() - started) * 1000)))
        return ExtractResponse(
            doc_id=doc_id,
            model=llm_config.model,
            extract_ms=elapsed_ms,
            warnings=[],
            fields={field.key: _build_not_found_result() for field in schema},
        )

    active_blocks, warnings = truncate_blocks_by_page(blocks)
    block_lookup = {b.block_id: b for b in active_blocks}
    user_prompt = build_user_prompt(schema, active_blocks)

    timeout_sec = _get_llm_timeout_sec()
    owns_client = client is None
    openai_client = client if client is not None else create_openai_client(llm_config, timeout_sec=timeout_sec)

    try:
        raw_content = await _call_chat_completion(
            client=openai_client,
            model=llm_config.model,
            user_prompt=user_prompt,
            timeout_sec=timeout_sec,
        )
    finally:
        if owns_client:
            await openai_client.close()

    parsed_json = parse_llm_json_object(raw_content)
    raw_fields_obj = parsed_json.get("fields")
    if not isinstance(raw_fields_obj, dict):
        # Tolerate smaller local models returning `{ "<key>": { "value": ... } }` directly at root
        if any(isinstance(parsed_json.get(f.key), dict) for f in schema):
            raw_fields_obj = parsed_json
        else:
            raw_fields_obj = {}

    fields_out: dict[str, ExtractedFieldResult] = {}
    for schema_field in schema:
        fields_out[schema_field.key] = _evaluate_field_result(
            schema_field=schema_field,
            raw_entry=raw_fields_obj.get(schema_field.key),
            block_lookup=block_lookup,
        )

    elapsed_ms = max(0, int(round((time.perf_counter() - started) * 1000)))
    return ExtractResponse(
        doc_id=doc_id,
        model=llm_config.model,
        extract_ms=elapsed_ms,
        warnings=warnings,
        fields=fields_out,
    )


# The v2 transport deliberately issues one non-streaming chat request. In particular,
# an upstream timeout or unsupported response_format must not replay document text.
def prompt_json(data: Any) -> str:
    return json.dumps(data, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def _invalid_output():
    return CiteGridError(502, "LLM_UPSTREAM_ERROR", "未收到有效的结构化结果，请检查模型和上下文长度")


def _decode_object(content: str) -> dict:
    """Do not turn a nested object inside a truncated response into a successful row."""

    def distinct(pairs):
        out = {}
        for k, v in pairs:
            if k in out:
                raise ValueError("Duplicate key")
            out[k] = v
        return out

    def invalid_number(_):
        raise ValueError("Invalid number")

    if not isinstance(content, str):
        raise _invalid_output()
    raw = _THINK_BLOCK_RE.sub("", content).strip()
    match = _CODE_FENCE_RE.fullmatch(raw)
    if match:
        raw = match[1].strip()
    try:
        data = json.loads(raw, object_pairs_hook=distinct, parse_constant=invalid_number)
        if not isinstance(data, dict) or not data:
            raise _invalid_output()
        # JSON may contain lone UTF-16 surrogates or an overflowed exponent.
        prompt_json(data).encode()
        return data
    except (ValueError, RecursionError, UnicodeError):
        raise _invalid_output() from None


def _chat_address(config: LLMConfig) -> tuple[str, str]:
    base, key = resolve_llm_credentials(config)
    try:
        url = httpx.URL(base)
        if (
            not url.is_absolute_url
            or url.scheme not in ("http", "https")
            or not url.host
            or url.userinfo
            or url.query
            or url.fragment
            or any(c in base for c in "\\\t\r\n")
            or any(ord(c) < 32 for c in key)
        ):
            raise ValueError()
    except (ValueError, httpx.InvalidURL):
        raise CiteGridError(422, "INVALID_LLM_CONFIG", "请检查模型地址，密钥需单独填写") from None
    return base.rstrip("/") + "/chat/completions", key


async def _chat_once(config: LLMConfig, system: str, user: str, timeout: float) -> tuple[dict, bool]:
    url, key = _chat_address(config)
    body = dict(
        model=config.model,
        stream=False,
        messages=[dict(role="system", content=system), dict(role="user", content=user)],
    )
    headers = {"Authorization": "Bearer " + key, "Accept-Encoding": "identity"}
    # Match the v1 loopback Ollama convention, without sending any other provider's key.
    async with httpx.AsyncClient(timeout=timeout, trust_env=False, follow_redirects=False) as client:
        async with client.stream("POST", url, headers=headers, json=body) as response:
            if response.status_code in (401, 403):
                raise CiteGridError(502, "LLM_AUTH_FAILED", "模型认证失败，请检查地址、密钥和模型权限")
            if response.status_code == 429:
                raise CiteGridError(429, "LLM_RATE_LIMITED", "模型服务限流或额度不足，请稍后手动重试")
            if not response.is_success or response.headers.get("content-encoding", "identity") != "identity":
                raise CiteGridError(502, "LLM_UPSTREAM_ERROR", "模型请求未成功，请检查接口地址和模型名称")
            data = bytearray()
            async for chunk in response.aiter_bytes():
                if len(data) + len(chunk) > 8 * 1024 * 1024:
                    raise _invalid_output()
                data.extend(chunk)
    try:
        choice = json.loads(data)["choices"][0]
        limited = choice.get("finish_reason") in ("length", "max_tokens")
        if choice.get("finish_reason") not in (None, "stop", "length", "max_tokens"):
            raise _invalid_output()
        try:
            return _decode_object(choice["message"]["content"]), limited
        except CiteGridError:
            if limited:
                return {}, True
            raise
    except (AttributeError, TypeError, KeyError, IndexError, RecursionError, ValueError):
        raise _invalid_output() from None


async def structured_request(service, config: LLMConfig, system: str, user: str, timeout: float, job=None):
    """Bound concurrency across previews, whole documents, individual cells and schema drafts."""
    try:
        async with service.model_slots:
            if job:
                job.check()
            return await asyncio.wait_for(_chat_once(config, system, user, timeout), timeout)
    except (asyncio.TimeoutError, httpx.TimeoutException):
        raise CiteGridError(504, "LLM_TIMEOUT", "模型请求超时，未自动重试，已发出的请求可能计费") from None
    except (httpx.HTTPError, httpx.InvalidURL, UnicodeError):
        raise CiteGridError(502, "LLM_UPSTREAM_ERROR", "无法连接模型，请检查网络和模型配置") from None
