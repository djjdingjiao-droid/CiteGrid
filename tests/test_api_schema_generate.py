"""API integration tests for POST /api/schemas/generate covering all input modes and error boundaries."""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

from fastapi.testclient import TestClient
import httpx
from openai import APIConnectionError, APITimeoutError, AuthenticationError
import pymupdf
import pytest

from citegrid import extractor, schema_generator
from citegrid.schemas import Block
from tests.conftest import make_blank_scanned_pdf_bytes, make_invoice_pdf_bytes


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


def _upload_pdf(client: TestClient, pdf_bytes: bytes, filename: str = "sample.pdf") -> dict[str, Any]:
    resp = client.post(
        "/api/documents",
        files={"file": (filename, pdf_bytes, "application/pdf")},
    )
    assert resp.status_code == 200
    return resp.json()


def test_generate_schema_pdf_only_mode(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    parsed = _upload_pdf(client, make_invoice_pdf_bytes(), "lease_invoice.pdf")
    doc_id = parsed["doc_id"]

    llm_reply = {
        "suggested_name": "电子发票提取",
        "suggested_name_en": "Electronic Invoice",
        "fields": [
            {
                "key": "invoice_no",
                "label": "发票号码",
                "type": "String",
                "desc": "右上角 18-20 位数字发票号码",
                "sample_value": "263120000008914521",
            },
            {
                "key": "buyer_name",
                "label": "购买方名称",
                "type": "String",
                "desc": "购买方公司全称",
                "sample_value": "杭州极简创新网络有限公司",
            },
        ],
    }
    fake_client = FakeAsyncOpenAI(lambda _n, _kw: _make_completion(json.dumps(llm_reply, ensure_ascii=False)))
    monkeypatch.setattr(extractor, "create_openai_client", lambda *_a, **_kw: fake_client)

    resp = client.post(
        "/api/schemas/generate",
        json={
            "doc_id": doc_id,
            "prompt": "",
            "lang": "zh",
            "llm_config": {"base_url": "http://localhost:11434/v1", "model": "qwen2.5:14b", "api_key": ""},
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert fake_client.closed is True

    assert body["suggested_name"] == "电子发票提取"
    assert body["suggested_name_en"] == "Electronic Invoice"
    assert body["model"] == "qwen2.5:14b"
    assert isinstance(body["generate_ms"], int) and body["generate_ms"] >= 0
    assert body["warnings"] == []
    assert body["fields"] == [
        {
            "key": "invoice_no",
            "label": "发票号码",
            "type": "String",
            "desc": "右上角 18-20 位数字发票号码",
            "sample_value": "263120000008914521",
        },
        {
            "key": "buyer_name",
            "label": "购买方名称",
            "type": "String",
            "desc": "购买方公司全称",
            "sample_value": "杭州极简创新网络有限公司",
        },
    ]

    sent_user = fake_client.completions.calls[0]["messages"][1]["content"]
    assert "## 文档样本片段（前若干页文本块）" in sent_user
    assert "[B1|p1] @" in sent_user
    assert "## 用户提取需求" not in sent_user


def test_generate_schema_prompt_only_mode_strips_sample_value_and_dedupes_keys(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
):
    llm_reply = {
        "suggested_name": "房屋租赁合同",
        "suggested_name_en": "Lease Agreement",
        "fields": [
            {
                "key": "lessor",
                "label": "Lessor",
                "type": "String",
                "desc": "Full legal name of the landlord",
                # Even if a small model copies sample_value from output example without a PDF, backend nulls it
                "sample_value": "Hallucinated Corp",
            },
            {
                "key": "Monthly-Rent ($)",
                "label": "Monthly Rent",
                "type": "number",
                "desc": "Monthly rent numeric amount",
                "sample_value": 8500,
            },
            {
                "key": "clauses",
                "label": "Penalty Clauses",
                "type": "UnknownType",
                "desc": "Breach penalty terms",
                "sample_value": None,
            },
        ],
    }
    fake_client = FakeAsyncOpenAI(lambda _n, _kw: _make_completion(json.dumps(llm_reply, ensure_ascii=False)))
    monkeypatch.setattr(schema_generator, "create_openai_client", lambda *_a, **_kw: fake_client)

    resp = client.post(
        "/api/schemas/generate",
        json={
            "doc_id": "   ",
            "prompt": "  Extract lessor, monthly rent, and breach clauses from lease contracts  ",
            "lang": "en",
            "existing_keys": ["lessor"],
            "max_fields": 2,
            "llm_config": {"model": "gpt-4o-mini", "api_key": "sk-test"},
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["warnings"] == []
    assert len(body["fields"]) == 2
    assert body["fields"][0] == {
        "key": "lessor_2",
        "label": "Lessor",
        "type": "String",
        "desc": "Full legal name of the landlord",
        "sample_value": None,
    }
    assert body["fields"][1] == {
        "key": "monthly_rent",
        "label": "Monthly Rent",
        "type": "Number",
        "desc": "Monthly rent numeric amount",
        "sample_value": None,
    }

    sent_user = fake_client.completions.calls[0]["messages"][1]["content"]
    assert "- 输出语言：en（英文）" in sent_user
    assert "- 最多生成字段数：2" in sent_user
    assert "- 已存在 key（请避免重复）：lessor" in sent_user
    assert "## 用户提取需求\nExtract lessor, monthly rent, and breach clauses from lease contracts" in sent_user
    assert "## 文档样本片段" not in sent_user


def test_generate_schema_combined_mode_and_doc_truncated_warning(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
):
    # Create a 2-page PDF and set CITEGRID_MAX_SCHEMA_GEN_CHARS so only Page 1 fits
    doc = pymupdf.open()
    p1 = doc.new_page(width=595, height=842)
    p1.insert_text((40, 60), "房屋租赁合同 甲方：上海星云置业有限公司", fontname="china-ss", fontsize=12)
    p1.insert_text((40, 100), "月租金：人民币 8500 元整", fontname="china-ss", fontsize=12)
    p2 = doc.new_page(width=595, height=842)
    p2.insert_text((40, 60), "补充协议第二页：物业费与车位条款说明", fontname="china-ss", fontsize=12)
    pdf_bytes = doc.tobytes()
    doc.close()

    parsed = _upload_pdf(client, pdf_bytes, "lease_2p.pdf")
    p1_blocks = [b for b in parsed["blocks"] if b["page"] == 1]
    p1_chars = len(
        "\n".join(extractor.format_block_line(Block.model_validate(b)) for b in p1_blocks)
    )
    monkeypatch.setenv("CITEGRID_MAX_SCHEMA_GEN_CHARS", str(p1_chars + 3))

    llm_reply = {
        "suggested_name": "房屋租赁合同",
        "suggested_name_en": "Lease Agreement",
        "fields": [
            {
                "key": "lessor",
                "label": "出租方（甲方）",
                "type": "String",
                "desc": "合同甲方公司或个人全称",
                "sample_value": "上海星云置业有限公司",
            },
            {
                "key": "monthly_rent",
                "label": "月租金（元）",
                "type": "Number",
                "desc": "每月应付租金纯数字金额",
                "sample_value": 8500,
            },
        ],
    }
    fake_client = FakeAsyncOpenAI(lambda _n, _kw: _make_completion(json.dumps(llm_reply, ensure_ascii=False)))
    monkeypatch.setattr(extractor, "create_openai_client", lambda *_a, **_kw: fake_client)

    resp = client.post(
        "/api/schemas/generate",
        json={
            "doc_id": parsed["doc_id"],
            "prompt": "抽取甲方名称和月租金",
            "lang": "zh",
            "max_fields": 8,
            "llm_config": {"model": "qwen2.5:14b", "api_key": ""},
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["warnings"] == [
        {"code": "DOC_TRUNCATED", "message": "文档过长，仅提取了前 1 页"}
    ]
    assert body["fields"][0]["sample_value"] == "上海星云置业有限公司"
    assert body["fields"][1]["sample_value"] == "8500"

    sent_user = fake_client.completions.calls[0]["messages"][1]["content"]
    assert "## 用户提取需求\n抽取甲方名称和月租金" in sent_user
    assert "## 文档样本片段（前若干页文本块）" in sent_user
    assert "补充协议第二页" not in sent_user


def test_generate_schema_scanned_pdf_422_without_prompt_and_degrades_with_prompt(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
):
    scanned = _upload_pdf(client, make_blank_scanned_pdf_bytes(False), "scanned.pdf")
    scan_doc_id = scanned["doc_id"]

    # 1. Scanned PDF ONLY (no prompt) -> 422 SCHEMA_GEN_NO_TEXT without invoking LLM
    def should_not_call_llm(*_a, **_kw):
        raise AssertionError("LLM must not be called when PDF has no text layer and prompt is empty")

    monkeypatch.setattr(extractor, "create_openai_client", should_not_call_llm)

    r_422 = client.post(
        "/api/schemas/generate",
        json={
            "doc_id": scan_doc_id,
            "prompt": "   ",
            "lang": "zh",
            "llm_config": {"model": "qwen2.5:14b", "api_key": ""},
        },
    )
    assert r_422.status_code == 422
    assert r_422.json()["error"]["code"] == "SCHEMA_GEN_NO_TEXT"

    # 2. Scanned PDF + non-empty prompt -> degrades to prompt-only and emits NO_TEXT_LAYER warning
    llm_reply = {
        "suggested_name": "采购订单",
        "suggested_name_en": "Purchase Order",
        "fields": [
            {"key": "po_number", "label": "订单编号", "type": "String", "desc": "采购单号", "sample_value": "PO-01"}
        ],
    }
    fake_client = FakeAsyncOpenAI(lambda _n, _kw: _make_completion(json.dumps(llm_reply, ensure_ascii=False)))
    monkeypatch.setattr(extractor, "create_openai_client", lambda *_a, **_kw: fake_client)

    r_degraded = client.post(
        "/api/schemas/generate",
        json={
            "doc_id": scan_doc_id,
            "prompt": "抽取采购订单编号、供应商名称和总金额",
            "lang": "zh",
            "llm_config": {"model": "qwen2.5:14b", "api_key": ""},
        },
    )
    assert r_degraded.status_code == 200
    body = r_degraded.json()
    assert len(body["warnings"]) == 1
    assert body["warnings"][0]["code"] == "NO_TEXT_LAYER"
    assert body["fields"][0]["key"] == "po_number"
    assert body["fields"][0]["sample_value"] is None

    sent_user = fake_client.completions.calls[0]["messages"][1]["content"]
    assert "## 用户提取需求\n抽取采购订单编号、供应商名称和总金额" in sent_user
    assert "## 文档样本片段" not in sent_user


def test_generate_schema_validation_and_error_contracts_400_404_502_504(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
):
    base_llm = {"base_url": "https://api.example.com/v1", "model": "qwen2.5:14b", "api_key": "sk-test"}

    # 1. 400 INVALID_REQUEST: both doc_id and prompt missing/blank
    for empty_case in (
        {"llm_config": base_llm},
        {"doc_id": None, "prompt": "   ", "llm_config": base_llm},
        {"doc_id": "", "prompt": "", "llm_config": base_llm},
    ):
        r_empty = client.post("/api/schemas/generate", json=empty_case)
        assert r_empty.status_code == 400
        assert r_empty.json()["error"]["code"] == "INVALID_REQUEST"

    # 2. 400 INVALID_REQUEST: prompt > 2000 chars after strip (while exact 2000 chars after strip is valid)
    r_long_prompt = client.post(
        "/api/schemas/generate",
        json={"prompt": "a" * 2001, "llm_config": base_llm},
    )
    assert r_long_prompt.status_code == 400
    assert r_long_prompt.json()["error"]["code"] == "INVALID_REQUEST"

    ok_2000_reply = json.dumps(
        {"suggested_name": "合同", "suggested_name_en": "Contract", "fields": [{"key": "a", "label": "字段A"}]}
    )
    monkeypatch.setattr(
        extractor,
        "create_openai_client",
        lambda *_a, **_kw: FakeAsyncOpenAI(lambda _n, _kw: _make_completion(ok_2000_reply)),
    )
    r_exact_2000 = client.post(
        "/api/schemas/generate",
        json={"prompt": "   " + ("a" * 2000) + "   ", "llm_config": base_llm},
    )
    assert r_exact_2000.status_code == 200

    # 3. 400 INVALID_REQUEST: max_fields outside 1..20, invalid lang, or blank model
    for bad_payload in (
        {"prompt": "抽取字段", "max_fields": 0, "llm_config": base_llm},
        {"prompt": "抽取字段", "max_fields": 21, "llm_config": base_llm},
        {"prompt": "抽取字段", "lang": "fr", "llm_config": base_llm},
        {"prompt": "抽取字段", "llm_config": {"model": "   ", "api_key": ""}},
    ):
        r_bad = client.post("/api/schemas/generate", json=bad_payload)
        assert r_bad.status_code == 400
        assert r_bad.json()["error"]["code"] == "INVALID_REQUEST"

    # 4. 404 DOC_NOT_FOUND: unknown doc_id
    r_404 = client.post(
        "/api/schemas/generate",
        json={"doc_id": "doc_missing99", "prompt": "抽取字段", "llm_config": base_llm},
    )
    assert r_404.status_code == 404
    assert r_404.json()["error"]["code"] == "DOC_NOT_FOUND"

    req = httpx.Request("POST", "https://api.example.com/v1/chat/completions")

    # 5. 502 LLM_UPSTREAM_ERROR: 401 auth failure, connection failure, non-JSON output, and 0 valid fields
    resp_401 = httpx.Response(401, request=req, json={"error": {"message": "Unauthorized"}})
    auth_err = AuthenticationError("Invalid key", response=resp_401, body=None)
    monkeypatch.setattr(
        extractor,
        "create_openai_client",
        lambda *_a, **_kw: FakeAsyncOpenAI(lambda _n, _kw: auth_err),
    )
    r_auth = client.post("/api/schemas/generate", json={"prompt": "抽取字段", "llm_config": base_llm})
    assert r_auth.status_code == 502
    assert r_auth.json()["error"]["code"] == "LLM_UPSTREAM_ERROR"
    assert "401" in r_auth.json()["error"]["message"]

    conn_err = APIConnectionError(message="Connection refused", request=req)
    monkeypatch.setattr(
        extractor,
        "create_openai_client",
        lambda *_a, **_kw: FakeAsyncOpenAI(lambda _n, _kw: conn_err),
    )
    r_conn = client.post("/api/schemas/generate", json={"prompt": "抽取字段", "llm_config": base_llm})
    assert r_conn.status_code == 502
    assert r_conn.json()["error"]["code"] == "LLM_UPSTREAM_ERROR"

    monkeypatch.setattr(
        extractor,
        "create_openai_client",
        lambda *_a, **_kw: FakeAsyncOpenAI(lambda _n, _kw: _make_completion("无法生成 JSON 格式")),
    )
    r_non_json = client.post("/api/schemas/generate", json={"prompt": "抽取字段", "llm_config": base_llm})
    assert r_non_json.status_code == 502
    assert r_non_json.json()["error"]["code"] == "LLM_UPSTREAM_ERROR"

    zero_valid_reply = json.dumps({"suggested_name": "空模板", "fields": [{"key": "k1", "label": "   "}]})
    monkeypatch.setattr(
        extractor,
        "create_openai_client",
        lambda *_a, **_kw: FakeAsyncOpenAI(lambda _n, _kw: _make_completion(zero_valid_reply)),
    )
    r_zero_fields = client.post("/api/schemas/generate", json={"prompt": "抽取字段", "llm_config": base_llm})
    assert r_zero_fields.status_code == 502
    assert r_zero_fields.json()["error"]["code"] == "LLM_UPSTREAM_ERROR"

    # 6. 504 LLM_TIMEOUT: APITimeoutError
    monkeypatch.setattr(
        extractor,
        "create_openai_client",
        lambda *_a, **_kw: FakeAsyncOpenAI(lambda _n, _kw: APITimeoutError(request=req)),
    )
    r_timeout = client.post("/api/schemas/generate", json={"prompt": "抽取字段", "llm_config": base_llm})
    assert r_timeout.status_code == 504
    assert r_timeout.json()["error"]["code"] == "LLM_TIMEOUT"
