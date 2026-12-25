"""Tests for GET /api/templates bilingual schema presets."""

from __future__ import annotations

from fastapi.testclient import TestClient


def test_get_templates_contract_and_bilingual_metadata(client: TestClient):
    resp = client.get("/api/templates")
    assert resp.status_code == 200
    body = resp.json()

    assert "templates" in body
    templates = body["templates"]
    assert [tpl["id"] for tpl in templates] == ["invoice", "paper", "resume"]

    expected_names = {
        "invoice": ("电子发票", "Invoice"),
        "paper": ("学术论文", "Academic Paper"),
        "resume": ("个人简历", "Resume"),
    }
    expected_fields = {
        "invoice": [
            ("invoice_no", "String"),
            ("issue_date", "Date"),
            ("buyer", "String"),
            ("seller", "String"),
            ("item_summary", "String"),
            ("buyer_tax_id", "String"),
            ("total_amount", "Number"),
            ("seller_tax_id", "String"),
        ],
        "paper": [
            ("title", "String"),
            ("authors", "String"),
            ("method", "String"),
            ("dataset", "List"),
            ("key_result", "String"),
        ],
        "resume": [
            ("candidate_name", "String"),
            ("target_role", "String"),
            ("years_exp", "String"),
            ("education", "String"),
            ("core_skills", "List"),
            ("highlight_project", "String"),
            ("expected_salary", "String"),
        ],
    }

    for tpl in templates:
        tpl_id = tpl["id"]
        zh_name, en_name = expected_names[tpl_id]
        assert tpl["name"] == zh_name
        assert tpl["name_en"] == en_name

        schema = tpl["schema"]
        actual_pairs = [(f["key"], f["type"]) for f in schema]
        assert actual_pairs == expected_fields[tpl_id]

        for field in schema:
            assert isinstance(field["label"], str) and field["label"].strip()
            assert isinstance(field["label_en"], str) and field["label_en"].strip()
            assert isinstance(field["desc"], str) and field["desc"].strip()
            assert isinstance(field["desc_en"], str) and field["desc_en"].strip()

    # Exact PRD Section 4.5.2 invoice_no example alignment
    invoice_first = templates[0]["schema"][0]
    assert invoice_first == {
        "key": "invoice_no",
        "label": "发票号码",
        "label_en": "Invoice No.",
        "type": "String",
        "desc": "右上角 8-20 位数字发票编号",
        "desc_en": "8-20 digit invoice number or code",
    }
