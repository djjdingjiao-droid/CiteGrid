"""Unit and API tests for stateless POST /api/export (.xlsx, .csv UTF-8 BOM, .json)."""

from __future__ import annotations

import csv
import io
import json

from fastapi.testclient import TestClient
from openpyxl import load_workbook


def _sample_export_payload(*, fmt: str = "xlsx", lang: str = "zh", include_citations: bool = True, verified_only: bool = False):
    schema = [
        {"key": "title", "label": "论文标题" if lang == "zh" else "Title", "type": "String", "desc": "标题"},
        {"key": "dataset", "label": "数据集" if lang == "zh" else "Datasets", "type": "List", "desc": "实验数据集"},
        {"key": "accuracy", "label": "准确率" if lang == "zh" else "Accuracy", "type": "Number", "desc": "核心指标"},
        {"key": "note", "label": "备注" if lang == "zh" else "Note", "type": "String", "desc": "可选备注"},
    ]
    documents = [
        {
            "doc_id": "doc_1111aaaa",
            "filename": "arXiv_2604_LayoutGround_中文测试.pdf",
            "verified": True,
            "fields": {
                "title": {
                    "value": "LayoutGround: 零幻觉文档溯源提取",
                    "original_value": "LayoutGround: 零幻觉文档溯源提取",
                    "edited": False,
                    "confidence": 0.99,
                    "needs_review": False,
                    "citations": [
                        {"page": 1, "block_id": "B1", "bbox": [0.07, 0.08, 0.92, 0.14]},
                    ],
                },
                "dataset": {
                    "value": ["DocVQA-Struct", "FinTabNet", "RealInvoice-2K"],
                    "original_value": ["DocVQA-Struct", "FinTabNet", "RealInvoice-2K"],
                    "edited": False,
                    "confidence": 0.95,
                    "needs_review": False,
                    "citations": [
                        {"page": 1, "block_id": "B5", "bbox": [0.07, 0.40, 0.48, 0.46]},
                        {"page": 3, "block_id": "B18", "bbox": [0.07, 0.12, 0.88, 0.18]},
                    ],
                },
                "accuracy": {
                    "value": 96.4,
                    "original_value": 94.6,
                    "edited": True,
                    "confidence": 0.72,
                    "needs_review": True,
                    "citations": [
                        {"page": 2, "block_id": "B9", "bbox": [0.10, 0.35, 0.85, 0.42]},
                    ],
                },
                # `note` intentionally omitted to test missing field -> empty cell
            },
        },
        {
            "doc_id": "doc_2222bbbb",
            "filename": "unverified_draft.pdf",
            "verified": False,
            "fields": {
                "title": {
                    "value": "未核对草稿论文",
                    "confidence": 0.91,
                    "needs_review": False,
                    "citations": [],
                }
            },
        },
    ]
    return {
        "format": fmt,
        "lang": lang,
        "include_citations": include_citations,
        "verified_only": verified_only,
        "schema": schema,
        "documents": documents,
    }


def test_export_xlsx_headers_freeze_highlight_and_cross_page_citations(client: TestClient):
    resp = client.post("/api/export", json=_sample_export_payload(fmt="xlsx", lang="zh", include_citations=True))
    assert resp.status_code == 200
    assert "spreadsheetml" in resp.headers["content-type"]

    wb = load_workbook(io.BytesIO(resp.content))
    ws = wb.active
    assert ws is not None
    assert ws.freeze_panes == "A2"

    headers = [ws.cell(row=1, column=col).value for col in range(1, ws.max_column + 1)]
    assert headers == [
        "文件名",
        "论文标题",
        "论文标题_出处",
        "论文标题_置信度",
        "数据集",
        "数据集_出处",
        "数据集_置信度",
        "准确率",
        "准确率_出处",
        "准确率_置信度",
        "备注",
        "备注_出处",
        "备注_置信度",
    ]

    # Row 2 values
    assert ws.cell(row=2, column=1).value == "arXiv_2604_LayoutGround_中文测试.pdf"
    assert ws.cell(row=2, column=2).value == "LayoutGround: 零幻觉文档溯源提取"
    assert ws.cell(row=2, column=3).value == "P1"
    assert ws.cell(row=2, column=4).value == 0.99
    # List joined by `; ` and cross-page citation `P1;P3`
    assert ws.cell(row=2, column=5).value == "DocVQA-Struct; FinTabNet; RealInvoice-2K"
    assert ws.cell(row=2, column=6).value == "P1;P3"
    # Numeric value preserved + low-confidence cell highlighted light yellow (FEF3C7)
    acc_cell = ws.cell(row=2, column=8)
    assert acc_cell.value == 96.4
    assert acc_cell.fill.fill_type == "solid"
    assert acc_cell.fill.start_color.rgb.endswith("FEF3C7")
    # Missing key exported as empty cell
    assert ws.cell(row=2, column=11).value is None


def test_export_xlsx_english_headers_and_verified_only(client: TestClient):
    resp = client.post(
        "/api/export",
        json=_sample_export_payload(fmt="xlsx", lang="en", include_citations=True, verified_only=True),
    )
    assert resp.status_code == 200
    wb = load_workbook(io.BytesIO(resp.content))
    ws = wb.active
    assert ws is not None

    headers = [ws.cell(row=1, column=col).value for col in range(1, ws.max_column + 1)]
    assert headers[:4] == ["Filename", "Title", "Title_Source", "Title_Confidence"]
    # Only 1 verified doc + 1 header row = 2 rows
    assert ws.max_row == 2


def test_export_csv_has_utf8_bom_and_clean_chinese(client: TestClient):
    resp = client.post(
        "/api/export",
        json=_sample_export_payload(fmt="csv", lang="zh", include_citations=False, verified_only=True),
    )
    assert resp.status_code == 200
    raw = resp.content
    assert raw.startswith(b"\xef\xbb\xbf")

    decoded = raw.decode("utf-8-sig")
    rows = list(csv.reader(io.StringIO(decoded)))
    assert rows[0] == ["文件名", "论文标题", "数据集", "准确率", "备注"]
    assert rows[1] == [
        "arXiv_2604_LayoutGround_中文测试.pdf",
        "LayoutGround: 零幻觉文档溯源提取",
        "DocVQA-Struct; FinTabNet; RealInvoice-2K",
        "96.4",
        "",
    ]


def test_export_json_preserves_list_and_full_citations(client: TestClient):
    resp = client.post(
        "/api/export",
        json=_sample_export_payload(fmt="json", lang="zh", include_citations=True, verified_only=True),
    )
    assert resp.status_code == 200
    text = resp.content.decode("utf-8")
    # Ensure unescaped Chinese UTF-8
    assert "零幻觉文档溯源提取" in text

    data = json.loads(text)
    assert len(data) == 1
    doc = data[0]
    assert doc["filename"] == "arXiv_2604_LayoutGround_中文测试.pdf"
    assert doc["fields"]["dataset"]["value"] == ["DocVQA-Struct", "FinTabNet", "RealInvoice-2K"]
    assert doc["fields"]["dataset"]["citations"] == [
        {"page": 1, "block_id": "B5", "bbox": [0.07, 0.4, 0.48, 0.46]},
        {"page": 3, "block_id": "B18", "bbox": [0.07, 0.12, 0.88, 0.18]},
    ]
    assert doc["fields"]["note"]["value"] is None


def test_export_invalid_request_returns_400_unified_error(client: TestClient):
    bad_payload = _sample_export_payload(fmt="pdf")
    resp = client.post("/api/export", json=bad_payload)
    assert resp.status_code == 400
    body = resp.json()
    assert body["error"]["code"] == "INVALID_REQUEST"


def test_xlsx_keeps_formula_like_text_and_excel_error_literals(client: TestClient):
    payload = _sample_export_payload(include_citations=False)
    payload["schema"][0]["label"] = "=1+2"
    doc = payload["documents"][0]
    doc["filename"] = "=estimate.pdf"
    doc["fields"]["title"]["value"] = "=1+3"
    doc["fields"]["dataset"]["value"] = ["=test", "text"]
    doc["fields"]["note"] = {"value": "#N/A"}
    response = client.post("/api/export", json=payload)
    sheet = load_workbook(io.BytesIO(response.content)).active
    for address, expected in {
        "B1": "=1+2", "A2": "=estimate.pdf", "B2": "=1+3", "C2": "=test; text", "E2": "#N/A",
    }.items():
        assert sheet[address].value == expected
        assert sheet[address].data_type == "s"
    assert sheet["D2"].data_type == "n"
