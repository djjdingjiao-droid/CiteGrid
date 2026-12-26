"""Unit and API tests for POST /api/extract and backend/citegrid/extractor.py using mocked OpenAI clients."""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

from fastapi.testclient import TestClient
import httpx
from openai import (
    APIConnectionError,
    APITimeoutError,
    AuthenticationError,
    BadRequestError,
    InternalServerError,
)
import pymupdf
import pytest

from citegrid import extractor
from citegrid.extractor import (
    SYSTEM_PROMPT,
    build_user_prompt,
    create_openai_client,
    resolve_llm_credentials,
    truncate_blocks_by_page,
    verify_value_against_blocks,
)
from citegrid.schemas import Block, LLMConfig, SchemaField


def _make_rich_multipage_pdf_bytes() -> bytes:
    """Create a 2-page PDF covering String, Date, Number, List, and cross-page blocks."""
    doc = pymupdf.open()

    p1 = doc.new_page(width=595, height=842)
    p1.insert_text((38, 60), "电子发票（普通发票）", fontname="china-ss", fontsize=15)
    p1.insert_text((320, 60), "发票号码：263120000008914521", fontname="china-ss", fontsize=11)
    p1.insert_text((320, 90), "开票日期：2026年11月18日", fontname="china-ss", fontsize=11)
    p1.insert_text((38, 130), "购买方：杭州极简创新网络有限公司", fontname="china-ss", fontsize=11)
    p1.insert_text((38, 170), "价税合计：¥12,880.00", fontname="china-ss", fontsize=11)

    p2 = doc.new_page(width=595, height=842)
    p2.insert_text((38, 70), "评测数据集：DocVQA-Struct, FinTabNet, RealInvoice-2K", fontname="china-ss", fontsize=11)
    p2.insert_text((38, 110), "补充备注：订单号 #CLD-99201（跨页核验）", fontname="china-ss", fontsize=11)

    data = doc.tobytes()
    doc.close()
    return data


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


def _upload_rich_pdf(client: TestClient) -> dict[str, Any]:
    resp = client.post(
        "/api/documents",
        files={"file": ("rich_test.pdf", _make_rich_multipage_pdf_bytes(), "application/pdf")},
    )
    assert resp.status_code == 200
    return resp.json()


def _find_block_id(blocks: list[dict[str, Any]], needle: str) -> str:
    for b in blocks:
        if needle in b["text"]:
            return b["block_id"]
    raise AssertionError(f"Block containing {needle!r} not found in {blocks}")


def test_empty_api_key_fallback_never_raises_openai_error(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("CITEGRID_API_KEY", raising=False)
    monkeypatch.delenv("CITEGRID_BASE_URL", raising=False)

    cfg_empty = LLMConfig(base_url="", model="qwen2.5:14b", api_key="")
    base_url, api_key = resolve_llm_credentials(cfg_empty)
    assert api_key == "ollama"
    assert base_url == "http://localhost:11434/v1"

    # Real AsyncOpenAI initialization must succeed without raising OpenAIError
    real_client = create_openai_client(cfg_empty)
    assert real_client.api_key == "ollama"
    assert str(real_client.base_url).rstrip("/") == "http://localhost:11434/v1"

    # Also test api_key=None and whitespace-only env vars
    monkeypatch.setenv("OPENAI_API_KEY", "   ")
    monkeypatch.setenv("CITEGRID_API_KEY", "")
    cfg_none = LLMConfig(base_url="  ", model="qwen2.5:14b", api_key=None)
    assert resolve_llm_credentials(cfg_none) == ("http://localhost:11434/v1", "ollama")

    # Verify priority: explicit > CITEGRID_API_KEY > OPENAI_API_KEY > "ollama"
    monkeypatch.setenv("OPENAI_API_KEY", "sk-openai-env")
    assert resolve_llm_credentials(cfg_empty)[1] == "sk-openai-env"

    monkeypatch.setenv("CITEGRID_API_KEY", "sk-citegrid-env")
    monkeypatch.setenv("CITEGRID_BASE_URL", "https://api.deepseek.com/v1")
    assert resolve_llm_credentials(cfg_empty) == ("https://api.deepseek.com/v1", "sk-citegrid-env")

    cfg_explicit = LLMConfig(base_url="http://127.0.0.1:8000/v1", model="glm-4", api_key="sk-explicit")
    assert resolve_llm_credentials(cfg_explicit) == ("http://127.0.0.1:8000/v1", "sk-explicit")


def test_extract_single_multi_cross_page_not_found_and_hallucinated_ids(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
):
    parsed = _upload_rich_pdf(client)
    doc_id = parsed["doc_id"]
    blocks = parsed["blocks"]
    block_map = {b["block_id"]: b for b in blocks}

    b_inv = _find_block_id(blocks, "263120000008914521")
    b_date = _find_block_id(blocks, "2026年11月18日")
    b_buyer = _find_block_id(blocks, "杭州极简创新网络有限公司")
    b_amount = _find_block_id(blocks, "12,880.00")
    b_dataset_p2 = _find_block_id(blocks, "DocVQA-Struct")
    b_remark_p2 = _find_block_id(blocks, "#CLD-99201")

    llm_output = {
        "fields": {
            # 1. Single-block exact match
            "invoice_no": {
                "value": "263120000008914521",
                "source_block_ids": [b_inv],
                "confidence": 0.99,
            },
            # 2. Date normalized match against Chinese "2026年11月18日"
            "issue_date": {
                "value": "2026-11-18",
                "source_block_ids": [b_date],
                "confidence": 0.98,
            },
            # 3. Number coerced from formatted currency string & matched against "¥12,880.00"
            "total_amount": {
                "value": "¥12,880.00",
                "source_block_ids": [b_amount],
                "confidence": 0.96,
            },
            # 4. Multi-block cross-page citation (Page 1 buyer + Page 2 remark) with >30-char summary string
            "cross_summary": {
                "value": "杭州极简创新网络有限公司采购云算力服务，关联跨页订单号 #CLD-99201 已完成核验",
                "source_block_ids": [b_buyer, b_remark_p2],
                "confidence": 0.93,
            },
            # 5. List 100% matched on Page 2 + mixed valid & hallucinated block_id ("B999" silently filtered)
            "dataset": {
                "value": ["DocVQA-Struct", "FinTabNet", "RealInvoice-2K"],
                "source_block_ids": ["B999", b_dataset_p2, "HALLUCINATED_ID", b_dataset_p2],
                "confidence": 0.95,
            },
            # 6. Pure hallucinated block_ids -> citations becomes empty while value is non-null
            "ghost_coord_field": {
                "value": "杭州极简创新网络有限公司",
                "source_block_ids": ["B888", "B999"],
                "confidence": 0.97,
            },
            # 7. Explicit not found (null)
            "missing_explicit": {
                "value": None,
                "source_block_ids": [],
                "confidence": 0.0,
            },
            # Note: "missing_omitted" is intentionally omitted from LLM output to test missing-key fallback
        }
    }

    fake_client = FakeAsyncOpenAI(lambda _n, _kw: _make_completion(json.dumps(llm_output, ensure_ascii=False)))
    monkeypatch.setattr(extractor, "create_openai_client", lambda *_a, **_kw: fake_client)

    req_schema = [
        {"key": "invoice_no", "label": "发票号码", "type": "String", "desc": "右上角 8-20 位数字发票编号"},
        {"key": "issue_date", "label": "开票日期", "type": "Date", "desc": "开票日期"},
        {"key": "total_amount", "label": "价税合计", "type": "Number", "desc": "含税总金额"},
        {"key": "cross_summary", "label": "跨页摘要", "type": "String", "desc": "跨页综合说明"},
        {"key": "dataset", "label": "数据集", "type": "List", "desc": "评测数据集"},
        {"key": "ghost_coord_field", "label": "幻觉坐标字段", "type": "String", "desc": "测试全无效块ID"},
        {"key": "missing_explicit", "label": "未找到字段A", "type": "String", "desc": "不存在字段"},
        {"key": "missing_omitted", "label": "未找到字段B", "type": "String", "desc": "模型漏返字段"},
    ]

    resp = client.post(
        "/api/extract",
        json={
            "doc_id": doc_id,
            "schema": req_schema,
            "llm_config": {"base_url": "http://localhost:11434/v1", "model": "qwen2.5:14b", "api_key": ""},
        },
    )
    assert resp.status_code == 200
    body = resp.json()

    assert body["doc_id"] == doc_id
    assert body["model"] == "qwen2.5:14b"
    assert isinstance(body["extract_ms"], int) and body["extract_ms"] >= 0
    assert body["warnings"] == []
    assert fake_client.closed is True

    # Verify prompt format sent to OpenAI SDK
    assert len(fake_client.completions.calls) == 1
    sent_call = fake_client.completions.calls[0]
    assert sent_call["temperature"] == 0
    assert sent_call["response_format"] == {"type": "json_object"}
    assert sent_call["messages"][0] == {"role": "system", "content": SYSTEM_PROMPT}
    user_msg = sent_call["messages"][1]["content"]
    assert "## 字段定义\n- invoice_no (String)：发票号码（右上角 8-20 位数字发票编号）" in user_msg
    assert f"[{b_inv}|p1] @" in user_msg
    assert f"[{b_remark_p2}|p2] @" in user_msg
    assert "必须包含所有 key。" in user_msg

    fields = body["fields"]

    # Backend extract contract must NOT include frontend-only `original_value` or `edited`
    assert set(fields["invoice_no"].keys()) == {
        "value",
        "confidence",
        "not_found",
        "needs_review",
        "warning",
        "citations",
    }

    # 1. Single-block
    assert fields["invoice_no"] == {
        "value": "263120000008914521",
        "confidence": 0.99,
        "not_found": False,
        "needs_review": False,
        "warning": None,
        "citations": [{"page": 1, "block_id": b_inv, "bbox": block_map[b_inv]["bbox"]}],
    }

    # 2. Date
    assert fields["issue_date"]["value"] == "2026-11-18"
    assert fields["issue_date"]["needs_review"] is False
    assert fields["issue_date"]["confidence"] == 0.98

    # 3. Number
    assert fields["total_amount"]["value"] == 12880.0
    assert fields["total_amount"]["needs_review"] is False
    assert fields["total_amount"]["confidence"] == 0.96

    # 4. Multi-block cross-page citations (page 1 & page 2)
    cross_res = fields["cross_summary"]
    assert cross_res["needs_review"] is False
    assert cross_res["warning"] is None
    assert cross_res["citations"] == [
        {"page": 1, "block_id": b_buyer, "bbox": block_map[b_buyer]["bbox"]},
        {"page": 2, "block_id": b_remark_p2, "bbox": block_map[b_remark_p2]["bbox"]},
    ]

    # 5. Mixed hallucinated + duplicate IDs silently filtered & deduplicated
    ds_res = fields["dataset"]
    assert ds_res["value"] == ["DocVQA-Struct", "FinTabNet", "RealInvoice-2K"]
    assert ds_res["needs_review"] is False
    assert ds_res["citations"] == [
        {"page": 2, "block_id": b_dataset_p2, "bbox": block_map[b_dataset_p2]["bbox"]}
    ]

    # 6. All block_ids hallucinated -> empty citations, confidence capped <= 0.6, needs_review=True, exact warning
    ghost_res = fields["ghost_coord_field"]
    assert ghost_res["value"] == "杭州极简创新网络有限公司"
    assert ghost_res["citations"] == []
    assert ghost_res["confidence"] == 0.6
    assert ghost_res["not_found"] is False
    assert ghost_res["needs_review"] is True
    assert ghost_res["warning"] == "未命中原文坐标，请人工核对"

    # 7. Explicit & omitted not-found fields
    for missing_key in ("missing_explicit", "missing_omitted"):
        assert fields[missing_key] == {
            "value": None,
            "confidence": 0.0,
            "not_found": True,
            "needs_review": False,
            "warning": None,
            "citations": [],
        }


def test_source_verification_downgrade_and_low_confidence_review(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
):
    parsed = _upload_rich_pdf(client)
    doc_id = parsed["doc_id"]
    blocks = parsed["blocks"]

    b_inv = _find_block_id(blocks, "263120000008914521")
    b_date = _find_block_id(blocks, "2026年11月18日")
    b_amount = _find_block_id(blocks, "12,880.00")
    b_dataset_p2 = _find_block_id(blocks, "DocVQA-Struct")

    llm_output = {
        "fields": {
            # Short string (<= 30 chars) mismatch -> cap confidence from 0.99 to 0.60, needs_review=True
            "wrong_string": {
                "value": "263120000008919999",
                "source_block_ids": [b_inv],
                "confidence": 0.99,
            },
            # Number mismatch (12800.0 vs actual 12,880.00) -> cap confidence from 0.95 to 0.60
            "wrong_number": {
                "value": 12800.0,
                "source_block_ids": [b_amount],
                "confidence": 0.95,
            },
            # Date mismatch (2026-11-19 vs actual 2026年11月18日) -> cap confidence from 0.94 to 0.60
            "wrong_date": {
                "value": "2026-11-19",
                "source_block_ids": [b_date],
                "confidence": 0.94,
            },
            # List partial hit (< 100% hit: 2 hit, 1 hallucinated) -> cap confidence from 0.92 to 0.60
            "partial_list": {
                "value": ["DocVQA-Struct", "FinTabNet", "HallucinatedBench-99"],
                "source_block_ids": [b_dataset_p2],
                "confidence": 0.92,
            },
            # Exact match in text, but model self-reported confidence 0.71 < 0.80 -> needs_review=True + Chinese warning
            "low_self_conf": {
                "value": "263120000008914521",
                "source_block_ids": [b_inv],
                "confidence": 0.71,
            },
            # Invalid/missing confidence defaults to 0.5 -> needs_review=True
            "missing_conf": {
                "value": "263120000008914521",
                "source_block_ids": [b_inv],
                "confidence": "not-a-float",
            },
        }
    }

    fake_client = FakeAsyncOpenAI(lambda _n, _kw: _make_completion(json.dumps(llm_output, ensure_ascii=False)))
    monkeypatch.setattr(extractor, "create_openai_client", lambda *_a, **_kw: fake_client)

    resp = client.post(
        "/api/extract",
        json={
            "doc_id": doc_id,
            "schema": [
                {"key": "wrong_string", "label": "发票号", "type": "String", "desc": "编号"},
                {"key": "wrong_number", "label": "金额", "type": "Number", "desc": "金额"},
                {"key": "wrong_date", "label": "日期", "type": "Date", "desc": "日期"},
                {"key": "partial_list", "label": "数据集", "type": "List", "desc": "列表"},
                {"key": "low_self_conf", "label": "低置信度字段", "type": "String", "desc": "编号"},
                {"key": "missing_conf", "label": "缺省置信度字段", "type": "String", "desc": "编号"},
            ],
            "llm_config": {"model": "qwen2.5:14b", "api_key": ""},
        },
    )
    assert resp.status_code == 200
    fields = resp.json()["fields"]

    for key in ("wrong_string", "wrong_number", "wrong_date", "partial_list"):
        item = fields[key]
        assert item["confidence"] == 0.6, f"{key} should downgrade to 0.6"
        assert item["needs_review"] is True
        assert isinstance(item["warning"], str) and "请人工核对" in item["warning"]
        assert len(item["citations"]) == 1

    low_self = fields["low_self_conf"]
    assert low_self["confidence"] == 0.71
    assert low_self["needs_review"] is True
    assert isinstance(low_self["warning"], str) and "71%" in low_self["warning"]

    missing_conf = fields["missing_conf"]
    assert missing_conf["confidence"] == 0.5
    assert missing_conf["needs_review"] is True
    assert isinstance(missing_conf["warning"], str) and "50%" in missing_conf["warning"]


def test_long_document_60000_char_whole_page_truncation_unit_and_api(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
):
    # 1. Direct unit test at the default 60,000-character threshold across 3 pages (~25,000 chars per page)
    blocks_75k = [
        Block(block_id="B1", page=1, text="A" * 25000, bbox=(0.1, 0.1, 0.9, 0.2)),
        Block(block_id="B2", page=2, text="B" * 25000, bbox=(0.1, 0.1, 0.9, 0.2)),
        Block(block_id="B3", page=3, text="C" * 25000, bbox=(0.1, 0.1, 0.9, 0.2)),
    ]
    kept_blocks, warnings = truncate_blocks_by_page(blocks_75k)
    assert [b.block_id for b in kept_blocks] == ["B1", "B2"]
    assert warnings == [
        extractor.WarningItem(code="DOC_TRUNCATED", message="文档过长，仅提取了前 2 页")
    ]
    prompt = build_user_prompt([SchemaField(key="k", label="标签", type="String", desc="说明")], kept_blocks)
    assert "[B1|p1]" in prompt
    assert "[B2|p2]" in prompt
    assert "[B3|p3]" not in prompt

    # 2. End-to-end POST /api/extract test via CITEGRID_MAX_PROMPT_CHARS keeping only Page 1 whole page
    parsed = _upload_rich_pdf(client)
    doc_id = parsed["doc_id"]
    p1_blocks = [b for b in parsed["blocks"] if b["page"] == 1]
    p2_blocks = [b for b in parsed["blocks"] if b["page"] == 2]
    p1_formatted_len = len(
        "\n".join(
            extractor.format_block_line(Block.model_validate(b))
            for b in p1_blocks
        )
    )
    # Allow full Page 1 (+5 chars margin), so Page 2 forces whole-page truncation at Page 1
    monkeypatch.setenv("CITEGRID_MAX_PROMPT_CHARS", str(p1_formatted_len + 5))

    b_inv = _find_block_id(p1_blocks, "263120000008914521")
    b_remark_p2 = p2_blocks[0]["block_id"]

    fake_client = FakeAsyncOpenAI(
        lambda _n, _kw: _make_completion(
            json.dumps(
                {
                    "fields": {
                        "invoice_no": {"value": "263120000008914521", "source_block_ids": [b_inv], "confidence": 0.99},
                        # Truncated Page 2 block ID should not resolve if hallucinated by model
                        "p2_field": {"value": "跨页内容", "source_block_ids": [b_remark_p2], "confidence": 0.9},
                    }
                },
                ensure_ascii=False,
            )
        )
    )
    monkeypatch.setattr(extractor, "create_openai_client", lambda *_a, **_kw: fake_client)

    resp = client.post(
        "/api/extract",
        json={
            "doc_id": doc_id,
            "schema": [
                {"key": "invoice_no", "label": "发票号码", "type": "String", "desc": "编号"},
                {"key": "p2_field", "label": "次页字段", "type": "String", "desc": "次页"},
            ],
            "llm_config": {"model": "qwen2.5:14b", "api_key": ""},
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["warnings"] == [
        {"code": "DOC_TRUNCATED", "message": "文档过长，仅提取了前 1 页"}
    ]
    sent_prompt = fake_client.completions.calls[0]["messages"][1]["content"]
    assert f"[{b_inv}|p1]" in sent_prompt
    assert f"[{b_remark_p2}|p2]" not in sent_prompt
    assert body["fields"]["p2_field"]["citations"] == []
    assert body["fields"]["p2_field"]["needs_review"] is True


def test_json_mode_fallback_and_fault_tolerant_json_parsing(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
):
    parsed = _upload_rich_pdf(client)
    doc_id = parsed["doc_id"]
    b_inv = _find_block_id(parsed["blocks"], "263120000008914521")

    dummy_req = httpx.Request("POST", "http://localhost:11434/v1/chat/completions")
    dummy_400_resp = httpx.Response(400, request=dummy_req, json={"error": "response_format json_object not supported"})

    messy_output = (
        "<think>Let me analyze {draft: 1} first...</think>\n"
        "好的，抽取结果如下：\n"
        f'{{"fields": {{"invoice_no": {{"value": "263120000008914521", "source_block_ids": ["{b_inv}"], "confidence": 0.97}}}}}}\n'
        "以上为全部字段 {done}。"
    )

    def handler(call_num: int, kwargs: dict[str, Any]) -> Any:
        if call_num == 1:
            assert kwargs.get("response_format") == {"type": "json_object"}
            return BadRequestError(
                message="response_format is not supported by this model",
                response=dummy_400_resp,
                body={"error": "response_format is not supported"},
            )
        assert "response_format" not in kwargs
        return _make_completion(messy_output)

    fake_client = FakeAsyncOpenAI(handler)
    monkeypatch.setattr(extractor, "create_openai_client", lambda *_a, **_kw: fake_client)

    resp = client.post(
        "/api/extract",
        json={
            "doc_id": doc_id,
            "schema": [{"key": "invoice_no", "label": "发票号码", "type": "String", "desc": "编号"}],
            "llm_config": {"model": "deepseek-r1:14b", "api_key": ""},
        },
    )
    assert resp.status_code == 200
    assert len(fake_client.completions.calls) == 2
    assert resp.json()["fields"]["invoice_no"]["value"] == "263120000008914521"
    assert resp.json()["fields"]["invoice_no"]["confidence"] == 0.97


def test_upstream_errors_timeout_non_json_and_validation_contracts(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
):
    parsed = _upload_rich_pdf(client)
    doc_id = parsed["doc_id"]
    base_payload = {
        "doc_id": doc_id,
        "schema": [{"key": "invoice_no", "label": "发票号码", "type": "String", "desc": "编号"}],
        "llm_config": {"base_url": "https://api.example.com/v1", "model": "gpt-4o-mini", "api_key": "bad-key"},
    }

    req = httpx.Request("POST", "https://api.example.com/v1/chat/completions")

    # 1. 401 AuthenticationError -> 502 LLM_UPSTREAM_ERROR with upstream status code 401 in message
    resp_401 = httpx.Response(401, request=req, json={"error": {"message": "Incorrect API key"}})
    auth_err = AuthenticationError("Incorrect API key provided", response=resp_401, body=None)
    monkeypatch.setattr(
        extractor,
        "create_openai_client",
        lambda *_a, **_kw: FakeAsyncOpenAI(lambda _n, _kw: auth_err),
    )
    r_auth = client.post("/api/extract", json=base_payload)
    assert r_auth.status_code == 502
    assert r_auth.json()["error"]["code"] == "LLM_UPSTREAM_ERROR"
    assert "401" in r_auth.json()["error"]["message"]

    # 2. 500 InternalServerError -> 502 LLM_UPSTREAM_ERROR with upstream status code 500
    resp_500 = httpx.Response(500, request=req, json={"error": {"message": "Upstream crashed"}})
    srv_err = InternalServerError("Upstream crashed", response=resp_500, body=None)
    monkeypatch.setattr(
        extractor,
        "create_openai_client",
        lambda *_a, **_kw: FakeAsyncOpenAI(lambda _n, _kw: srv_err),
    )
    r_500 = client.post("/api/extract", json=base_payload)
    assert r_500.status_code == 502
    assert r_500.json()["error"]["code"] == "LLM_UPSTREAM_ERROR"
    assert "500" in r_500.json()["error"]["message"]

    # 3. APIConnectionError -> 502 LLM_UPSTREAM_ERROR
    conn_err = APIConnectionError(message="Connection refused", request=req)
    monkeypatch.setattr(
        extractor,
        "create_openai_client",
        lambda *_a, **_kw: FakeAsyncOpenAI(lambda _n, _kw: conn_err),
    )
    r_conn = client.post("/api/extract", json=base_payload)
    assert r_conn.status_code == 502
    assert r_conn.json()["error"]["code"] == "LLM_UPSTREAM_ERROR"

    # 4. Non-JSON model text -> 502 LLM_UPSTREAM_ERROR containing "模型返回非 JSON"
    monkeypatch.setattr(
        extractor,
        "create_openai_client",
        lambda *_a, **_kw: FakeAsyncOpenAI(lambda _n, _kw: _make_completion("抱歉，我无法按 JSON 格式输出内容。")),
    )
    r_non_json = client.post("/api/extract", json=base_payload)
    assert r_non_json.status_code == 502
    assert r_non_json.json()["error"]["code"] == "LLM_UPSTREAM_ERROR"
    assert "模型返回非 JSON" in r_non_json.json()["error"]["message"]

    # 5. APITimeoutError -> 504 LLM_TIMEOUT
    timeout_err = APITimeoutError(request=req)
    monkeypatch.setattr(
        extractor,
        "create_openai_client",
        lambda *_a, **_kw: FakeAsyncOpenAI(lambda _n, _kw: timeout_err),
    )
    r_timeout = client.post("/api/extract", json=base_payload)
    assert r_timeout.status_code == 504
    assert r_timeout.json()["error"]["code"] == "LLM_TIMEOUT"

    # 6. Unknown doc_id -> 404 DOC_NOT_FOUND
    r_404 = client.post(
        "/api/extract",
        json={**base_payload, "doc_id": "doc_nonexistent"},
    )
    assert r_404.status_code == 404
    assert r_404.json()["error"]["code"] == "DOC_NOT_FOUND"

    # 7. Invalid request body (empty schema or blank model) -> 400 INVALID_REQUEST
    r_400_empty_schema = client.post(
        "/api/extract",
        json={**base_payload, "schema": []},
    )
    assert r_400_empty_schema.status_code == 400
    assert r_400_empty_schema.json()["error"]["code"] == "INVALID_REQUEST"

    r_400_blank_model = client.post(
        "/api/extract",
        json={**base_payload, "llm_config": {"model": "   ", "api_key": ""}},
    )
    assert r_400_blank_model.status_code == 400
    assert r_400_blank_model.json()["error"]["code"] == "INVALID_REQUEST"


def test_scanned_zero_block_doc_and_english_date_and_markdown_fence(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
):
    from tests.conftest import make_blank_scanned_pdf_bytes

    # 1. Zero-block scanned PDF returns not_found=True for all fields without failing
    scan_upload = client.post(
        "/api/documents",
        files={"file": ("scan.pdf", make_blank_scanned_pdf_bytes(False), "application/pdf")},
    )
    scan_id = scan_upload.json()["doc_id"]
    scan_extract = client.post(
        "/api/extract",
        json={
            "doc_id": scan_id,
            "schema": [{"key": "invoice_no", "label": "发票号码", "type": "String", "desc": "编号"}],
            "llm_config": {"model": "qwen2.5:14b", "api_key": ""},
        },
    )
    assert scan_extract.status_code == 200
    assert scan_extract.json()["fields"]["invoice_no"] == {
        "value": None,
        "confidence": 0.0,
        "not_found": True,
        "needs_review": False,
        "warning": None,
        "citations": [],
    }

    # 2. English month name ("Nov 18, 2026") + YYYY-MM ("2021.07") + ```json fenced output
    doc = pymupdf.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((40, 60), "Issue Date: Nov 18, 2026", fontname="helv", fontsize=12)
    page.insert_text((40, 95), "Employment Period: 2021.07 - 2026.12", fontname="helv", fontsize=12)
    en_bytes = doc.tobytes()
    doc.close()

    en_upload = client.post(
        "/api/documents",
        files={"file": ("saas_invoice.pdf", en_bytes, "application/pdf")},
    ).json()

    fenced_reply = """```json
{
  "fields": {
    "issue_date": {"value": "2026-11-18", "source_block_ids": ["B1"], "confidence": 0.96},
    "start_month": {"value": "2021/07", "source_block_ids": ["B2"], "confidence": 0.94}
  }
}
```"""
    monkeypatch.setattr(
        extractor,
        "create_openai_client",
        lambda *_a, **_kw: FakeAsyncOpenAI(lambda _n, _kw: _make_completion(fenced_reply)),
    )

    en_resp = client.post(
        "/api/extract",
        json={
            "doc_id": en_upload["doc_id"],
            "schema": [
                {"key": "issue_date", "label": "Issue Date", "type": "Date", "desc": "YYYY-MM-DD"},
                {"key": "start_month", "label": "Start Month", "type": "Date", "desc": "YYYY-MM"},
            ],
            "llm_config": {"model": "qwen2.5:14b", "api_key": ""},
        },
    )
    assert en_resp.status_code == 200
    en_fields = en_resp.json()["fields"]
    assert en_fields["issue_date"]["value"] == "2026-11-18"
    assert en_fields["issue_date"]["needs_review"] is False
    assert en_fields["start_month"]["value"] == "2021-07"
    assert en_fields["start_month"]["needs_review"] is False


def test_prompt_includes_spatial_coords_and_custom_field_label():
    """Wrapped multi-line table rows must carry `@x,y` cues and custom keys must preserve `label`."""
    schema = [
        SchemaField(key="custom_4821", label="员工食堂", type="String", desc="位置"),
        SchemaField(key="same_text", label="园区名称", type="String", desc="园区名称"),
        SchemaField(key="empty_desc", label="公司名称", type="String", desc=""),
    ]
    blocks = [
        Block(block_id="B91", page=2, text="园区下沉式商场，午餐高", bbox=(0.62, 0.32, 0.90, 0.34)),
        Block(block_id="B93", page=2, text="员工食堂", bbox=(0.08, 0.35, 0.20, 0.37)),
        Block(block_id="B97", page=2, text="下沉式商业广场", bbox=(0.08, 0.42, 0.24, 0.44)),
    ]
    prompt = build_user_prompt(schema, blocks)

    # Custom key must keep field.label alongside short desc (no duplicate when identical or empty)
    assert "- custom_4821 (String)：员工食堂（位置）" in prompt
    assert "- same_text (String)：园区名称\n" in prompt
    assert "- empty_desc (String)：公司名称\n" in prompt

    # Column-aligned @x,y cues distinguish wrapped right column (0.62) from next row left column (0.08)
    assert "[B91|p2] @0.62,0.32 园区下沉式商场，午餐高" in prompt
    assert "[B93|p2] @0.08,0.35 员工食堂" in prompt
    assert "[B97|p2] @0.08,0.42 下沉式商业广场" in prompt
    assert "@x,y" in SYSTEM_PROMPT


def test_environment_credentials_stay_with_configured_endpoint(monkeypatch):
    monkeypatch.setenv("CITEGRID_BASE_URL", "https://model.example/v1/")
    monkeypatch.setenv("CITEGRID_API_KEY", "test-server-key")
    monkeypatch.setenv("OPENAI_API_KEY", "test-provider-key")
    local = LLMConfig(model="local", base_url="http://localhost:11434/v1")
    assert resolve_llm_credentials(local)[1] == "ollama"
    same = LLMConfig(model="remote", base_url="https://model.example/v1")
    assert resolve_llm_credentials(same)[1] == "test-server-key"
    other = LLMConfig(model="custom", base_url="https://other.example/v1", api_key="own-key")
    assert resolve_llm_credentials(other)[1] == "own-key"


def test_number_verification_keeps_distinct_blocks_separate():
    blocks = [
        Block(block_id=f"B{i}", page=1, text=text, bbox=(0, 0, 1, 1))
        for i, text in enumerate(["10", "20"], start=1)
    ]
    assert verify_value_against_blocks(20, "Number", blocks)
    assert not verify_value_against_blocks(1020, "Number", blocks)


def test_first_oversized_block_counts_coordinate_prefix():
    block = Block(block_id="B1", page=1, text="x" * 500, bbox=(0, 0, 1, 1))
    kept, warnings = truncate_blocks_by_page([block], max_chars=64)
    assert warnings[0].code == "DOC_TRUNCATED"
    assert len(extractor.format_block_line(kept[0])) == 64


def test_upstream_error_does_not_echo_provider_body():
    mapped = extractor._map_upstream_exception(ValueError("private response text"), 20)
    assert mapped.code == "LLM_UPSTREAM_ERROR"
    assert "private response text" not in mapped.message
