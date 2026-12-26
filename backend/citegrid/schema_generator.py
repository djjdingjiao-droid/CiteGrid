"""AI schema draft generator (`POST /api/schemas/generate`) reusing OpenAI client & truncation helpers."""

from __future__ import annotations

import math
import os
import re
import time
from typing import Any

from openai import AsyncOpenAI

from citegrid import extractor
from citegrid.extractor import (
    call_chat_completion,
    create_openai_client,
    format_block_line,
    parse_llm_json_object,
    truncate_blocks_by_page,
)
from citegrid.schemas import (
    Block,
    CiteGridError,
    FieldType,
    GeneratedSchemaField,
    GenerateSchemaRequest,
    GenerateSchemaResponse,
    LLMConfig,
    Lang,
    WarningItem,
)

DEFAULT_SCHEMA_GEN_TIMEOUT_SEC = 60.0
DEFAULT_MAX_SCHEMA_GEN_CHARS = 18000
MAX_KEY_LEN = 40
MAX_SAMPLE_VALUE_LEN = 200

SCHEMA_GEN_SYSTEM_PROMPT = """你是结构化信息抽取 Schema 设计专家。请根据用户提供的文档样本片段和/或提取需求，设计一套清晰、无歧义、适合表格化导出的字段定义。
只输出一个 JSON 对象，不要输出任何其他文字。
规则：
1. 字段数量不超过用户指定的上限，优先覆盖高价值核心业务字段，避免冗余拆分。
2. 每个字段包含 key（英文 snake_case 唯一标识）、label（简洁列标题）、type（仅限 String / Number / Date / List）、desc（具体抽取规则与格式说明）以及 sample_value（若提供了文档样本，填写样本中的对应示例值，否则为 null）。
3. 金额、数量、比率等纯数值优先用 Number；明确日期/年月用 Date；多项枚举（如标签、技能、数据集、多条条款）用 List；其余用 String。
4. desc 必须简明具体，能帮助信息抽取模型在原文中准确定位，不要复读字段名。
5. 若用户指定了输出语言（zh 或 en），label 与 desc 必须严格使用该语言，并同时给出简短的 suggested_name（中文模板名）与 suggested_name_en（英文模板名）。"""

_OUTPUT_FORMAT_SECTION = """## 输出格式
{
  "suggested_name": "模板中文名",
  "suggested_name_en": "Template English Name",
  "fields": [
    {"key": "party_a", "label": "甲方名称", "type": "String", "desc": "合同首部标注的甲方公司或个人全称", "sample_value": "示例公司"}
  ]
}"""

_NON_KEY_CHAR_RE = re.compile(r"[^a-z0-9_]")
_MULTI_UNDERSCORE_RE = re.compile(r"_+")
_WHITESPACE_RE = re.compile(r"\s+")

_CANONICAL_FIELD_TYPES: dict[str, FieldType] = {
    "string": "String",
    "number": "Number",
    "date": "Date",
    "list": "List",
}


def _get_schema_gen_timeout_sec() -> float:
    raw = os.getenv("CITEGRID_SCHEMA_GEN_TIMEOUT_SEC", "").strip()
    if not raw:
        return DEFAULT_SCHEMA_GEN_TIMEOUT_SEC
    try:
        val = float(raw)
        return val if math.isfinite(val) and val > 0 else DEFAULT_SCHEMA_GEN_TIMEOUT_SEC
    except ValueError:
        return DEFAULT_SCHEMA_GEN_TIMEOUT_SEC


def _get_max_schema_gen_chars() -> int:
    raw = os.getenv("CITEGRID_MAX_SCHEMA_GEN_CHARS", "").strip()
    if not raw:
        return DEFAULT_MAX_SCHEMA_GEN_CHARS
    try:
        val = int(raw)
        return val if val > 0 else DEFAULT_MAX_SCHEMA_GEN_CHARS
    except ValueError:
        return DEFAULT_MAX_SCHEMA_GEN_CHARS


_ORIG_CREATE_OPENAI_CLIENT = create_openai_client


def _build_client(llm_config: LLMConfig, timeout_sec: float) -> AsyncOpenAI:
    if create_openai_client is not _ORIG_CREATE_OPENAI_CLIENT:
        return create_openai_client(llm_config, timeout_sec=timeout_sec)
    return extractor.create_openai_client(llm_config, timeout_sec=timeout_sec)


def normalize_field_key(
    raw_key: Any,
    used_keys: set[str],
    fallback_index: int = 1,
) -> str:
    """Normalize `raw_key` into a unique `<= 40`-char lowercase snake_case identifier."""
    if raw_key is None or isinstance(raw_key, (bool, dict, list)):
        text = ""
    else:
        text = str(raw_key).lower()

    cleaned = _NON_KEY_CHAR_RE.sub("_", text)
    cleaned = _MULTI_UNDERSCORE_RE.sub("_", cleaned).strip("_")

    if not cleaned:
        cleaned = f"field_{fallback_index}"
    elif not ("a" <= cleaned[0] <= "z"):
        cleaned = f"field_{cleaned}"

    base_key = cleaned[:MAX_KEY_LEN].rstrip("_")
    if not base_key:
        base_key = f"field_{fallback_index}"[:MAX_KEY_LEN]

    if base_key not in used_keys:
        used_keys.add(base_key)
        return base_key

    counter = 2
    while True:
        suffix = f"_{counter}"
        stem_max_len = max(1, MAX_KEY_LEN - len(suffix))
        stem = base_key[:stem_max_len].rstrip("_") or "field"
        candidate = f"{stem}{suffix}"
        if candidate not in used_keys:
            used_keys.add(candidate)
            return candidate
        counter += 1


def normalize_field_type(raw_type: Any) -> FieldType:
    """Case-insensitively match `String` / `Number` / `Date` / `List`; silently downgrade others to `String`."""
    if not isinstance(raw_type, str):
        return "String"
    return _CANONICAL_FIELD_TYPES.get(raw_type.strip().lower(), "String")


def normalize_sample_value(raw_sample: Any) -> str | None:
    """Coerce `sample_value` into a concise single-line preview string or `None`."""
    if raw_sample is None or isinstance(raw_sample, dict):
        return None

    if isinstance(raw_sample, bool):
        return "true" if raw_sample else "false"

    if isinstance(raw_sample, int):
        return str(raw_sample)

    if isinstance(raw_sample, float):
        if not math.isfinite(raw_sample):
            return None
        return str(int(raw_sample)) if raw_sample.is_integer() else str(raw_sample)

    if isinstance(raw_sample, list):
        parts: list[str] = []
        for item in raw_sample:
            if item is None or isinstance(item, (dict, list)):
                continue
            item_str = _WHITESPACE_RE.sub(" ", str(item)).strip()
            if item_str:
                parts.append(item_str)
        text = ", ".join(parts)
    else:
        text = _WHITESPACE_RE.sub(" ", str(raw_sample)).strip()

    if not text or text.lower() in {"null", "none"}:
        return None
    if len(text) > MAX_SAMPLE_VALUE_LEN:
        return text[: MAX_SAMPLE_VALUE_LEN - 3].rstrip() + "..."
    return text


def sanitize_generated_fields(
    raw_fields: Any,
    existing_keys: list[str] | None = None,
    max_fields: int = 8,
    allow_sample_value: bool = True,
) -> list[GeneratedSchemaField]:
    """Sanitize, deduplicate, and cap LLM-generated field definitions per PRD §3.1 rules."""
    if not isinstance(raw_fields, list):
        raise CiteGridError(502, "LLM_UPSTREAM_ERROR", "模型返回的字段列表格式无效")

    used_keys: set[str] = set()
    for raw_existing in existing_keys or []:
        if not isinstance(raw_existing, str):
            continue
        stripped = raw_existing.strip()
        if not stripped:
            continue
        used_keys.add(stripped.lower())
        norm_existing = _MULTI_UNDERSCORE_RE.sub(
            "_",
            _NON_KEY_CHAR_RE.sub("_", stripped.lower()),
        ).strip("_")
        if norm_existing:
            used_keys.add(norm_existing[:MAX_KEY_LEN].rstrip("_"))

    sanitized: list[GeneratedSchemaField] = []
    for entry in raw_fields:
        if len(sanitized) >= max_fields:
            break
        if not isinstance(entry, dict):
            continue

        raw_label = entry.get("label")
        if raw_label is None or isinstance(raw_label, (bool, dict, list)):
            continue
        label = _WHITESPACE_RE.sub(" ", str(raw_label)).strip()
        if not label:
            continue

        raw_desc = entry.get("desc")
        if raw_desc is None or isinstance(raw_desc, (bool, dict, list)):
            desc = ""
        else:
            desc = _WHITESPACE_RE.sub(" ", str(raw_desc)).strip()

        key = normalize_field_key(
            raw_key=entry.get("key"),
            used_keys=used_keys,
            fallback_index=len(sanitized) + 1,
        )
        field_type = normalize_field_type(entry.get("type"))
        sample_value = normalize_sample_value(entry.get("sample_value")) if allow_sample_value else None

        sanitized.append(
            GeneratedSchemaField(
                key=key,
                label=label,
                type=field_type,
                desc=desc,
                sample_value=sample_value,
            )
        )

    if not sanitized:
        raise CiteGridError(502, "LLM_UPSTREAM_ERROR", "模型未生成任何有效字段，请调整描述或更换模型重试")

    return sanitized


def _sanitize_template_names(
    raw_name: Any,
    raw_name_en: Any,
) -> tuple[str, str]:
    name_zh = ""
    if isinstance(raw_name, str):
        name_zh = _WHITESPACE_RE.sub(" ", raw_name).strip()[:60]

    name_en = ""
    if isinstance(raw_name_en, str):
        name_en = _WHITESPACE_RE.sub(" ", raw_name_en).strip()[:80]

    if not name_zh:
        name_zh = name_en or "自定义提取模板"
    if not name_en:
        name_en = "Custom Template"
    return name_zh, name_en


def build_schema_gen_user_prompt(
    *,
    lang: Lang,
    max_fields: int,
    existing_keys: list[str],
    prompt: str = "",
    blocks: list[Block] | None = None,
) -> str:
    """Build the dynamic User prompt matching PRD §3.1 for prompt-only, PDF-only, or combined mode."""
    lang_label = "zh（中文）" if lang == "zh" else "en（英文）"
    cleaned_existing = [k.strip() for k in existing_keys if isinstance(k, str) and k.strip()]

    constraint_lines = [
        f"- 输出语言：{lang_label}",
        f"- 最多生成字段数：{max_fields}",
        f"- 已存在 key（请避免重复）：{', '.join(cleaned_existing) if cleaned_existing else '无'}",
    ]
    sections = ["## 目标语言与约束\n" + "\n".join(constraint_lines)]

    cleaned_prompt = prompt.strip()
    if cleaned_prompt:
        sections.append(f"## 用户提取需求\n{cleaned_prompt}")

    if blocks:
        block_lines = [format_block_line(b) for b in blocks]
        sections.append("## 文档样本片段（前若干页文本块）\n" + "\n".join(block_lines))

    sections.append(_OUTPUT_FORMAT_SECTION)
    return "\n\n".join(sections)


async def generate_schema_draft(
    payload: GenerateSchemaRequest,
    blocks: list[Block] | None = None,
    client: AsyncOpenAI | None = None,
) -> GenerateSchemaResponse:
    """Generate and sanitize a structured schema draft from sample PDF blocks and/or natural-language prompt."""
    started = time.perf_counter()

    cleaned_prompt = payload.prompt.strip()
    has_doc = payload.doc_id is not None

    if not has_doc and not cleaned_prompt:
        raise CiteGridError(400, "INVALID_REQUEST", "doc_id 与 prompt 不能同时为空")

    warnings: list[WarningItem] = []
    active_blocks: list[Block] = []

    if has_doc:
        doc_blocks = blocks or []
        if not doc_blocks:
            if not cleaned_prompt:
                raise CiteGridError(
                    422,
                    "SCHEMA_GEN_NO_TEXT",
                    "样本 PDF 无文字层（可能是扫描件），请补充提取需求描述后再生成字段",
                )
            warnings.append(
                WarningItem(
                    code="NO_TEXT_LAYER",
                    message="样本 PDF 无文字层，已降级为仅根据提取需求描述生成字段",
                )
            )
        else:
            active_blocks, trunc_warnings = truncate_blocks_by_page(
                doc_blocks,
                max_chars=_get_max_schema_gen_chars(),
            )
            warnings.extend(trunc_warnings)

    user_prompt = build_schema_gen_user_prompt(
        lang=payload.lang,
        max_fields=payload.max_fields,
        existing_keys=payload.existing_keys,
        prompt=cleaned_prompt,
        blocks=active_blocks if active_blocks else None,
    )

    timeout_sec = _get_schema_gen_timeout_sec()
    owns_client = client is None
    openai_client = client if client is not None else _build_client(payload.llm_config, timeout_sec=timeout_sec)

    try:
        raw_content = await call_chat_completion(
            client=openai_client,
            model=payload.llm_config.model,
            user_prompt=user_prompt,
            timeout_sec=timeout_sec,
            system_prompt=SCHEMA_GEN_SYSTEM_PROMPT,
        )
    finally:
        if owns_client:
            await openai_client.close()

    parsed_json = parse_llm_json_object(raw_content)
    raw_fields = parsed_json.get("fields")
    if not isinstance(raw_fields, list) and isinstance(parsed_json.get("schema"), list):
        raw_fields = parsed_json.get("schema")

    sanitized_fields = sanitize_generated_fields(
        raw_fields=raw_fields,
        existing_keys=payload.existing_keys,
        max_fields=payload.max_fields,
        allow_sample_value=bool(active_blocks),
    )
    suggested_name, suggested_name_en = _sanitize_template_names(
        parsed_json.get("suggested_name"),
        parsed_json.get("suggested_name_en"),
    )

    elapsed_ms = max(0, int(round((time.perf_counter() - started) * 1000)))
    return GenerateSchemaResponse(
        suggested_name=suggested_name,
        suggested_name_en=suggested_name_en,
        model=payload.llm_config.model,
        generate_ms=elapsed_ms,
        warnings=warnings,
        fields=sanitized_fields,
    )
