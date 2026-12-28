"""S1/S4/S6. Exercise the wire format, then read the actual downloaded documents."""

import csv
import json
from copy import deepcopy
from io import BytesIO, StringIO
from pathlib import Path

import openpyxl
import pytest

ROOT = Path(__file__).parent / "fixtures/v03"


def fixture(name):
    return json.loads((ROOT / f"{name}.json").read_text("utf-8"))


def request_for(name="records_5x2", fmt="json"):
    data = fixture(name)
    tpl = (fixture(data["template_ref"]) if "template_ref" in data else data)["template"]
    if "structure" not in tpl:
        tpl.update(structure="single", row_schema=[], row_key=[], regions=[], default_method="smart")
    n = len(data["rows"])

    def cells(schema, values, index):
        return {
            f["key"]: {
                "value": v,
                "state": "present" if v is not None else "not_found",
                "origin": "fixed",
                "model_confidence": None,
                "ocr_confidence": 0.98 if v is not None else None,
                "evidence_status": "matched" if v is not None else "missing",
                "issues": [],
                "citations": []
                if v is None
                else [
                    {
                        "block_id": f"b{index}_{j}",
                        "page": 1,
                        "source": "local_ocr",
                        "text_revision": 1,
                        "bbox": [0.2 * j, 0.1 * index, 0.2 * j + 0.1, 0.1 * index + 0.06],
                    }
                ],
            }
            for j, (f, v) in enumerate(zip(schema, values, strict=True))
        }

    return {
        "request_id": f"{name}_{fmt}",
        "template": tpl,
        "format": fmt,
        "lang": "zh",
        "include_citations": False,
        "verified_only": False,
        "allow_partial": False,
        "documents": [
            {
                "doc_id": did,
                "filename": f"{did}.png",
                "verified": k == 0,
                "structure": tpl["structure"],
                "result_revision": 7,
                "run_state": "complete",
                "fields": cells(tpl["schema"], data["fields"], 0),
                "rows": [
                    {"row_id": f"{did}:r{i}", "order": i, "fields": cells(tpl["row_schema"], row, i)}
                    for i, row in enumerate(data["rows"], 1)
                ],
                "coverage": {
                    "requested_pages": [1],
                    "completed_pages": [1],
                    "missing_ranges": [],
                    "truncated": False,
                    "expected_rows": n if tpl["row_schema"] else None,
                    "observed_rows": n,
                    "count_status": "exact" if tpl["row_schema"] else "not_applicable",
                    "exclusions": [],
                },
                "issues": [],
            }
            for k, did in enumerate(data["ids"])
        ],
    }


def download(client, req):
    response = client.post("/api/v2/export", json=req)
    assert response.status_code == 200, response.text[:500]
    assert f"citegrid_export.{req['format']}" in response.headers["content-disposition"]
    if req["format"] == "xlsx":
        return openpyxl.load_workbook(BytesIO(response.content))
    if req["format"] == "csv":
        assert response.content.startswith(b"\xef\xbb\xbf")
        return list(csv.reader(StringIO(response.content.decode("utf-8-sig"))))
    return response.json()


@pytest.mark.parametrize("fmt", ["json", "xlsx", "csv"])
def test_records_round_trip(client, fmt):
    req = request_for(fmt=fmt)
    result = download(client, req)
    if fmt == "json":
        assert result["version"] == 2 and result["structure"] == "records"
        rows = [r for d in result["documents"] for r in d["rows"]]
        assert rows[0]["fields"]["order_no"] == {"value": "0007"}
        assert rows[2]["fields"]["qty"]["value"] is None
        assert sum(r["fields"]["amount"]["value"] for r in rows) == 1852
        assert "bbox" not in str(result)
    else:
        if fmt == "xlsx":
            assert result.sheetnames == ["Records"]
            assert result.active["D2"].data_type == "s" and result.active["G2"].data_type == "n"
            result = list(result.active.values)
        assert list(result[0][:3]) == ["filename", "doc_id", "row_id"]
        rows = result[1:]
        assert rows[0][3] == rows[5][3] == "0007"
        assert rows[2][5] in ("", None)
        assert sum(float(r[-1]) for r in rows) == 1852
        assert [r[2] for r in rows] == [f"B{d}:r{i}" for d in (1, 2) for i in range(1, 6)]
    assert len(rows) == 10


@pytest.mark.parametrize("fmt", ["json", "xlsx", "csv"])
def test_master_round_trip_and_empty(client, fmt):
    req = request_for("master_0007", fmt)
    req["documents"] += request_for("master_empty")["documents"]
    result = download(client, req)
    if fmt == "xlsx":
        assert result.sheetnames == ["Main", "Details"]
        assert list(result["Main"].values)[1][2:] == ("0007", 687)
        assert result["Main"].max_row == 3
        assert [r[-1] for r in list(result["Details"].values)[1:]] == [198, 399, 90]
    elif fmt == "json":
        d, empty = result["documents"]
        assert d["fields"]["total"] == {"value": 687}
        assert len(d["rows"]) == 3 and empty["rows"] == []
        assert "total" not in d["rows"][0]["fields"]
    else:
        assert len(result) == 5 and result[0][4:] == [
            "main.订单号",
            "main.合计",
            "detail.商品",
            "detail.数量",
            "detail.小计",
        ]
        assert all(r[3:6] == ["detail", "0007", "687"] for r in result[1:4])
        assert result[4][2:6] == ["", "empty", "0008", "0"]
        assert sum(int(r[-1]) for r in result[1:4]) == 687


def test_legacy_refuses_unrepresentable_data(client):
    for extra in [{"rows": []}, {"row_schema": []}, {"structure": "master_detail"}, {"structure": "records"}]:
        for root in [True, False]:
            req = {
                "format": "json",
                "schema": fixture("single_legacy")["template"]["schema"],
                "documents": [{"filename": "test.pdf", "fields": {}}],
            }
            (req if root else req["documents"][0]).update(extra)
            res = client.post("/api/export", json=req)
            assert res.status_code == 422 and res.json()["error"]["code"] == "INCOMPATIBLE_STRUCTURE"


def test_v2_requires_exact_levels_keys_ids_and_bounds(client):
    for kind in [
        "missing",
        "unknown",
        "duplicate",
        "structure",
        "overlap",
        "key",
        "credential",
        "rows",
        "type",
    ]:
        req = request_for()
        d = req["documents"][0]
        t = req["template"]
        row = d["rows"][0]
        if kind == "missing":
            del row["fields"]["qty"]
        elif kind == "unknown":
            d["fields"]["qty"] = row["fields"]["qty"]
        elif kind == "duplicate":
            d["rows"][1]["row_id"] = row["row_id"]
        elif kind == "structure":
            d["structure"] = "single"
        elif kind == "overlap":
            t["regions"][0]["columns"][1]["x"][0] = 0.1
        elif kind == "key":
            t["row_key"] = ["unrelated"]
        elif kind == "credential":
            t["api_key"] = "secret-test"
        elif kind == "rows":
            del d["rows"]
        else:
            row["fields"]["qty"]["value"] = "10 20"
        res = client.post("/api/v2/export", json=req)
        assert res.status_code == 422 and "secret-test" not in res.text, (kind, res.text)


def test_conflict_requires_current_ack_and_masks_values_and_sources(client):
    req = request_for()
    d = req["documents"][0]
    d["verified"] = False
    d["issues"] = [
        {"issue_id": "a", "severity": "block", "code": "COLUMN_CONFLICT", "row_id": "B1:r4", "key": "amount"},
        {"issue_id": "b", "severity": "block", "code": "ROW_CONFLICT", "row_id": "B1:r2"},
    ]
    req["include_citations"] = True
    ack = {"doc_id": "B1", "result_revision": 7, "issue_ids": ["a", "b"]}
    for allow, a in [
        (False, []),
        (True, []),
        (True, [dict(ack, result_revision=6)]),
        (True, [dict(ack, issue_ids=["a"])]),
    ]:
        req.update(allow_partial=allow, partial_ack=a)
        res = client.post("/api/v2/export", json=req)
        assert res.status_code == 409
        assert res.json()["error"]["code"] == "PARTIAL_EXPORT_REQUIRES_CONFIRMATION"
    req["partial_ack"] = [ack]
    result = download(client, req)
    rows = result["documents"][0]["rows"]
    assert [r["order"] for r in rows] == [1, 3, 4, 5]
    assert rows[2]["fields"]["amount"]["value"] is None
    assert not rows[2]["fields"]["amount"].get("citations")
    assert rows[0]["fields"]["amount"]["citations"][0]["block_id"] == "b1_3"
    assert d["rows"][3]["fields"]["amount"]["value"] == 399


def test_filtered_zero_rows_and_unreported_coverage_gap(client):
    req = request_for()
    req["verified_only"] = True
    (doc,) = download(client, req)["documents"]
    assert len(doc["rows"]) == 5
    d = req["documents"][0]
    d["rows"] = []
    d["coverage"]["observed_rows"] = 0
    assert client.post("/api/v2/export", json=req).status_code == 409
    d["coverage"]["expected_rows"] = 0
    assert download(client, req)["documents"][0]["rows"] == []
    req["format"] = "csv"
    assert client.post("/api/v2/export", json=req).json()["error"]["code"] == "NOTHING_TO_EXPORT"


def test_spreadsheet_text_and_confirmed_score(client):
    req = request_for(fmt="xlsx")
    req["include_citations"] = True
    f = req["documents"][0]["rows"][0]["fields"]["order_no"]
    f.update(value="=1+1", ocr_confidence=0.68, issues=["OCR_LOW_CONFIDENCE"], needs_review=True)
    wb = download(client, req)
    assert wb.active["D2"].data_type == "s" and wb.active["D2"].fill.patternType == "solid"
    f.update(
        cell_revision=1,
        evidence_revision=2,
        schema_fingerprint="raw",
        confirmed_revision={"cell_revision": 1, "evidence_revision": 2, "schema_fingerprint": "raw"},
    )
    wb = download(client, req)
    assert wb.active["D2"].fill.patternType is None and wb.active["G2"].value == 0.68
    f["evidence_revision"] = 3
    assert download(client, req).active["D2"].fill.patternType == "solid"


def test_capabilities_and_single(client):
    caps = client.get("/api/v2/capabilities").json()
    assert caps["features"]["results_v2"] and caps["features"]["export_v2"]
    req = request_for("single_legacy")
    out = download(client, deepcopy(req))
    assert len(out["documents"]) == 2 and out["documents"][0]["fields"]["tags"]["value"] == ["a", "b"]
    req["format"] = "xlsx"
    assert download(client, req).sheetnames == ["CiteGrid"]


@pytest.mark.parametrize(
    ("name", "pages", "lines", "start"),
    [
        ("invoice_cn_electronics", 1, 35, "电子发票（普通发票）"),
        ("invoice_saas_en", 1, 41, "CloudStack AI Inc."),
        ("paper_citegrid_en", 2, 86, "Deterministic Block-Anchor Grounding for Trustworthy"),
        ("paper_ragbench_en", 2, 30, "Compact Table-Aware Chunking for Low-Latency"),
        ("resume_cn_engineer", 2, 21, "林知远"),
        ("resume_en_engineer", 2, 23, "Elena Vance"),
    ],
)
def test_v1_demo_pdf_roundtrip(client, name, pages, lines, start):
    path = Path(__file__).resolve().parents[1] / "frontend/public/demo" / f"{name}.pdf"
    original = path.read_bytes()
    response = client.post("/api/documents", files={"file": (path.name, original, "application/pdf")})
    assert response.status_code == 200
    data = response.json()
    assert data["page_count"] == pages
    assert data["blocks"][0]["text"] == start
    assert [b["block_id"] for b in data["blocks"]] == [f"B{i + 1}" for i in range(lines)]
    endpoint = "/api/documents/" + data["doc_id"]
    assert client.get(endpoint).json()["blocks"] == data["blocks"]
    assert client.get(endpoint + "/file").content == original


@pytest.mark.parametrize("fmt", ["json", "xlsx", "csv"])
def test_confirmed_exclusions_mask_retained_values_and_skip_excluded_rows(client, fmt):
    req = request_for(fmt=fmt)
    doc = req["documents"][0]
    doc["coverage"]["exclusions"] = [
        dict(page=1, row_id=doc["rows"][0]["row_id"], key="amount", reason="Unclear source"),
        dict(page=1, row_id=doc["rows"][1]["row_id"], reason="Duplicate scan"),
    ]
    doc["rows"][1]["fields"]["qty"].update(state="blocked", value=None)
    result = download(client, req)
    if fmt == "json":
        rows = result["documents"][0]["rows"]
        assert len(rows) == 4
        assert rows[0]["fields"]["amount"] == {"value": None}
    else:
        rows = list(result.active.values) if fmt == "xlsx" else result
        assert len(rows) == 10
        assert rows[1][-1] in ("", None)


def test_duplicate_sum_rule_is_rejected(client):
    req = request_for("master_0007")
    req["template"]["checks"] *= 2
    assert client.post("/api/v2/export", json=req).status_code == 422


@pytest.mark.parametrize("fmt", ["csv", "xlsx"])
def test_conflicting_headers_do_not_collide_with_audit_suffix_or_technical_columns(client, fmt):
    req = request_for(fmt=fmt)
    req.update(include_citations=True, lang="zh")
    labels = ["filename", "编号_页", "编号", "filename (order_no)"]
    for f, name in zip(req["template"]["row_schema"], labels, strict=True):
        f["label"] = name
    result = download(client, req)
    header = list(result.active.values)[0] if fmt == "xlsx" else result[0]
    assert len(set(header)) == len(header) == 27
    assert header[3] == "filename (order_no)"


@pytest.mark.parametrize("fmt", ["csv", "xlsx", "json"])
def test_export_limits_count_filtered_rows_and_return_actionable_failures(client, monkeypatch, fmt):
    from citegrid import limits

    req = request_for(fmt=fmt)
    monkeypatch.setattr(limits, "MAX_EXPORT_ROWS", 5)
    req["documents"][0]["verified"] = True
    req["documents"][1]["verified"] = False
    req["verified_only"] = False
    response = client.post("/api/v2/export", json=req)
    assert response.status_code == 413 and "content-disposition" not in response.headers
    error = response.json()["error"]
    assert error["code"] == "EXPORT_LIMIT_EXCEEDED" and error["rows"] == 10 and error["limit"] == 5
    req["verified_only"] = True
    result = download(client, req)
    if fmt == "json":
        assert len(result["documents"]) == 1 and len(result["documents"][0]["rows"]) == 5
    elif fmt == "csv":
        assert len(result) == 6
    else:
        assert result.active.max_row == 6


@pytest.mark.parametrize("part", ["header", "filename", "row_id", "value"])
def test_excel_does_not_truncate_long_identifiers_headers_or_data(client, part):
    req = request_for(fmt="xlsx")
    long_text = "M" * 32768
    doc = req["documents"][0]
    if part == "header":
        req["template"]["row_schema"][0]["label"] = long_text
        req["lang"] = "zh"
    elif part == "filename":
        doc["filename"] = long_text
    elif part == "row_id":
        doc["rows"][0]["row_id"] = long_text
    else:
        doc["rows"][0]["fields"]["order_no"]["value"] = long_text
    response = client.post("/api/v2/export", json=req)
    assert response.status_code == 413 and response.json()["error"]["code"] == "EXPORT_LIMIT_EXCEEDED"
    req["format"] = "csv"
    assert any(long_text in row for row in download(client, req))
