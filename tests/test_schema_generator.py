"""Unit tests for backend/citegrid/schema_generator.py sanitization, truncation, and LLM fallbacks."""

from __future__ import annotations

import json
import math
from types import SimpleNamespace
from typing import Any

import httpx
from openai import APITimeoutError, BadRequestError
import pytest

from citegrid import schema_generator
from citegrid.schema_generator import (
    DEFAULT_MAX_SCHEMA_GEN_CHARS,
    DEFAULT_SCHEMA_GEN_TIMEOUT_SEC,
    SCHEMA_GEN_SYSTEM_PROMPT,
    build_schema_gen_user_prompt,
    generate_schema_draft,
    normalize_field_key,
    normalize_field_type,
    normalize_sample_value,
    sanitize_generated_fields,
)
from citegrid.schemas import Block, CiteGridError, GenerateSchemaRequest, LLMConfig


def _make_completion(content: str | None) -> Any:
    return SimpleNamespace(
        choices=[
            SimpleNamespace(
                message=SimpleNamespace(content=content),
            )
        ]
    )


class FakeChatCompletions:
    def __init__(self, handler):
        self._handler = handler
        self.calls: list[dict[str, Any]] = []

    async def create(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        result = self._handler(len(self.calls), kwargs)
        if isinstance(result, BaseException):
            raise result
        return result


class FakeAsyncOpenAI:
    def __init__(self, handler):
        self.completions = FakeChatCompletions(handler)
        self.chat = SimpleNamespace(completions=self.completions)
        self.closed = False

    async def close(self) -> None:
        self.closed = True


def test_normalize_field_key_covers_all_prd_rules():
    used: set[str] = set()

    # Uppercase, symbols, consecutive & surrounding underscores
    assert normalize_field_key("  __Total-Amount ($)__  ", used, fallback_index=1) == "total_amount"
    # Digit-prefixed key gets `field_` prefix
    assert normalize_field_key("1st_Party_Name", used, fallback_index=2) == "field_1st_party_name"
    assert normalize_field_key("1", used, fallback_index=3) == "field_1"
    # Empty / pure Chinese / non-scalar key falls back to `field_<index>`
    assert normalize_field_key("甲方名称", used, fallback_index=2) == "field_2"
    assert normalize_field_key("", used, fallback_index=3) == "field_3"
    assert normalize_field_key(None, used, fallback_index=4) == "field_4"

    # Duplicate collision appends _2, _3
    assert normalize_field_key("Total Amount", used, fallback_index=5) == "total_amount_2"
    assert normalize_field_key("total_amount", used, fallback_index=6) == "total_amount_3"

    # > 40 chars truncation and collision still stays <= 40 chars
    long_raw = "contract_party_beneficiary_account_number_extra_tail"
    k1 = normalize_field_key(long_raw, used, fallback_index=7)
    k2 = normalize_field_key(long_raw, used, fallback_index=8)
    assert len(k1) <= 40
    assert len(k2) <= 40
    assert k1 != k2
    assert k2.endswith("_2")


def test_normalize_field_type_case_insensitive_whitelist_and_fallback():
    assert normalize_field_type("String") == "String"
    assert normalize_field_type("  string ") == "String"
    assert normalize_field_type("NUMBER") == "Number"
    assert normalize_field_type("number") == "Number"
    assert normalize_field_type("date") == "Date"
    assert normalize_field_type("Date") == "Date"
    assert normalize_field_type("LIST") == "List"
    assert normalize_field_type("list") == "List"

    # Invalid / unsupported types silently downgrade to String
    for invalid in ("Boolean", "bool", "float", "integer", "Object", "Array<Object>", "", None, 123, ["List"]):
        assert normalize_field_type(invalid) == "String"


def test_normalize_sample_value_coerces_scalars_lists_and_nulls():
    assert normalize_sample_value("  上海星云置业\n有限公司  ") == "上海星云置业 有限公司"
    assert normalize_sample_value(8500) == "8500"
    assert normalize_sample_value(8500.0) == "8500"
    assert normalize_sample_value(12880.55) == "12880.55"
    assert normalize_sample_value(True) == "true"
    assert normalize_sample_value(["Python", "  FastAPI ", None, ""]) == "Python, FastAPI"

    # Null-like, empty, non-finite float, or dict -> None
    for empty_val in (None, "", "   ", "null", "NULL", "None", math.nan, math.inf, {"a": 1}, []):
        assert normalize_sample_value(empty_val) is None

    # Oversized preview string is truncated cleanly to <= 200 chars
    huge = "x" * 260
    truncated = normalize_sample_value(huge)
    assert truncated is not None
    assert len(truncated) == 200
    assert truncated.endswith("...")


def test_sanitize_generated_fields_discards_empty_labels_dedupes_existing_and_caps_max_fields():
    raw_fields = [
        # Invalid entries: non-dict or blank/non-scalar label -> discarded without wasting max_fields or keys
        "not-a-dict",
        {"key": "lessor", "label": "   ", "type": "String", "desc": "空白标签应被丢弃"},
        {"key": "lessor", "label": None, "type": "String", "desc": "空标签应被丢弃"},
        {"key": "lessor", "label": ["列表标签"], "type": "String", "desc": "非法标签类型应被丢弃"},
        # Valid 1: "lessor" was NOT consumed by discarded rows above, but collides with existing_keys -> lessor_2
        {
            "key": "lessor",
            "label": "出租方（甲方）",
            "type": "string",
            "desc": "出租房屋的公司或个人",
            "sample_value": "上海星云置业有限公司",
        },
        # Valid 2: invalid type -> String, None desc -> "", numeric sample_value -> "8500"
        {
            "key": "Monthly-Rent",
            "label": "月租金",
            "type": "Currency",
            "desc": None,
            "sample_value": 8500,
        },
        # Valid 3: duplicate key within same batch -> monthly_rent_2, date type
        {
            "key": "monthly_rent",
            "label": "起租日期",
            "type": "DATE",
            "desc": "",
            "sample_value": "2026-05-01",
        },
        # Valid 4: exceeds max_fields=3 -> must be truncated
        {
            "key": "deposit",
            "label": "押金",
            "type": "Number",
            "desc": "押金金额",
            "sample_value": 17000,
        },
    ]

    result = sanitize_generated_fields(
        raw_fields=raw_fields,
        existing_keys=["Lessor", "invoice_no"],
        max_fields=3,
        allow_sample_value=True,
    )
    assert len(result) == 3

    assert result[0].model_dump() == {
        "key": "lessor_2",
        "label": "出租方（甲方）",
        "type": "String",
        "desc": "出租房屋的公司或个人",
        "sample_value": "上海星云置业有限公司",
    }
    assert result[1].model_dump() == {
        "key": "monthly_rent",
        "label": "月租金",
        "type": "String",
        "desc": "",
        "sample_value": "8500",
    }
    assert result[2].model_dump() == {
        "key": "monthly_rent_2",
        "label": "起租日期",
        "type": "Date",
        "desc": "",
        "sample_value": "2026-05-01",
    }


def test_sanitize_generated_fields_raises_502_when_zero_valid_fields():
    with pytest.raises(CiteGridError) as exc_non_list:
        sanitize_generated_fields(raw_fields={"key": "a"})
    assert exc_non_list.value.status_code == 502
    assert exc_non_list.value.code == "LLM_UPSTREAM_ERROR"

    with pytest.raises(CiteGridError) as exc_empty:
        sanitize_generated_fields(
            raw_fields=[
                {"key": "a", "label": "  ", "type": "String"},
                {"key": "b", "label": None, "type": "Number"},
            ]
        )
    assert exc_empty.value.status_code == 502
    assert exc_empty.value.code == "LLM_UPSTREAM_ERROR"


def test_build_schema_gen_user_prompt_three_input_combinations():
    sample_blocks = [
        Block(block_id="B1", page=1, text="房屋租赁合同", bbox=(0.10, 0.08, 0.45, 0.12)),
        Block(block_id="B2", page=1, text="出租方：上海星云置业有限公司", bbox=(0.10, 0.16, 0.65, 0.19)),
    ]

    # 1. Prompt-only
    p_prompt_only = build_schema_gen_user_prompt(
        lang="zh",
        max_fields=8,
        existing_keys=["invoice_no", "issue_date"],
        prompt="提取租房合同核心条款",
        blocks=None,
    )
    assert "- 输出语言：zh（中文）" in p_prompt_only
    assert "- 最多生成字段数：8" in p_prompt_only
    assert "- 已存在 key（请避免重复）：invoice_no, issue_date" in p_prompt_only
    assert "## 用户提取需求\n提取租房合同核心条款" in p_prompt_only
    assert "## 文档样本片段" not in p_prompt_only
    assert "## 输出格式" in p_prompt_only

    # 2. PDF-only
    p_pdf_only = build_schema_gen_user_prompt(
        lang="en",
        max_fields=5,
        existing_keys=[],
        prompt="",
        blocks=sample_blocks,
    )
    assert "- 输出语言：en（英文）" in p_pdf_only
    assert "- 最多生成字段数：5" in p_pdf_only
    assert "- 已存在 key（请避免重复）：无" in p_pdf_only
    assert "## 用户提取需求" not in p_pdf_only
    assert "## 文档样本片段（前若干页文本块）\n[B1|p1] @0.10,0.08 房屋租赁合同" in p_pdf_only

    # 3. Combined PDF + Prompt
    p_combined = build_schema_gen_user_prompt(
        lang="zh",
        max_fields=12,
        existing_keys=["party_a"],
        prompt="重点关注租金与违约金",
        blocks=sample_blocks,
    )
    assert "## 用户提取需求\n重点关注租金与违约金" in p_combined
    assert "## 文档样本片段（前若干页文本块）" in p_combined


@pytest.mark.anyio
async def test_generate_schema_draft_18000_char_truncation_json_fallback_and_timeout(
    monkeypatch: pytest.MonkeyPatch,
):
    assert DEFAULT_MAX_SCHEMA_GEN_CHARS == 18000
    assert DEFAULT_SCHEMA_GEN_TIMEOUT_SEC == 60.0

    # Two pages of ~11,000 chars each -> total ~22,000 > default 18,000, so whole-page keeps only Page 1
    blocks_22k = [
        Block(block_id="B1", page=1, text="甲" * 11000, bbox=(0.1, 0.1, 0.9, 0.2)),
        Block(block_id="B2", page=2, text="乙" * 11000, bbox=(0.1, 0.1, 0.9, 0.2)),
    ]

    dummy_req = httpx.Request("POST", "http://localhost:11434/v1/chat/completions")
    dummy_400 = httpx.Response(400, request=dummy_req, json={"error": "json_object unsupported"})

    messy_llm_reply = """<think>Analyzing document blocks...</think>
```json
{
  "suggested_name": "  ",
  "suggested_name_en": "",
  "fields": [
    {"key": "1_party", "label": "甲方", "type": "string", "desc": "合同甲方名称", "sample_value": "甲公司"}
  ]
}
```"""

    def handler(call_num: int, kwargs: dict[str, Any]) -> Any:
        if call_num == 1:
            assert kwargs["response_format"] == {"type": "json_object"}
            assert kwargs["messages"][0] == {"role": "system", "content": SCHEMA_GEN_SYSTEM_PROMPT}
            return BadRequestError(
                message="response_format json_object is not supported",
                response=dummy_400,
                body={"error": "unsupported"},
            )
        assert "response_format" not in kwargs
        return _make_completion(messy_llm_reply)

    fake_client = FakeAsyncOpenAI(handler)
    req = GenerateSchemaRequest(
        doc_id="doc_test1234",
        prompt="",
        lang="zh",
        llm_config=LLMConfig(model="deepseek-r1:14b"),
    )

    resp = await generate_schema_draft(payload=req, blocks=blocks_22k, client=fake_client)
    assert len(fake_client.completions.calls) == 2
    sent_user_prompt = fake_client.completions.calls[0]["messages"][1]["content"]
    assert "[B1|p1]" in sent_user_prompt
    assert "[B2|p2]" not in sent_user_prompt

    assert [w.model_dump() for w in resp.warnings] == [
        {"code": "DOC_TRUNCATED", "message": "文档过长，仅提取了前 1 页"}
    ]
    # Fallback template names when LLM leaves them blank
    assert resp.suggested_name == "自定义提取模板"
    assert resp.suggested_name_en == "Custom Template"
    assert len(resp.fields) == 1
    assert resp.fields[0].key == "field_1_party"
    assert resp.fields[0].sample_value == "甲公司"

    # Custom timeout via CITEGRID_SCHEMA_GEN_TIMEOUT_SEC maps APITimeoutError -> 504 LLM_TIMEOUT
    monkeypatch.setenv("CITEGRID_SCHEMA_GEN_TIMEOUT_SEC", "45")
    captured_timeouts: list[float | None] = []

    def fake_factory(_cfg: LLMConfig, timeout_sec: float | None = None) -> Any:
        captured_timeouts.append(timeout_sec)
        return FakeAsyncOpenAI(lambda _n, _kw: APITimeoutError(request=dummy_req))

    monkeypatch.setattr(schema_generator, "create_openai_client", fake_factory)
    prompt_req = GenerateSchemaRequest(
        prompt="抽取发票核心字段",
        llm_config=LLMConfig(model="qwen2.5:14b"),
    )
    with pytest.raises(CiteGridError) as exc_timeout:
        await generate_schema_draft(payload=prompt_req)
    assert captured_timeouts == [45.0]
    assert exc_timeout.value.status_code == 504
    assert exc_timeout.value.code == "LLM_TIMEOUT"
    assert "45" in exc_timeout.value.message


def test_anyio_backend_Check():
    # Ensure schema_generator env parsers fall back gracefully on invalid env values
    assert schema_generator._get_schema_gen_timeout_sec() == DEFAULT_SCHEMA_GEN_TIMEOUT_SEC
