"""S4/S5/S9: fixed extraction on real pixels and deterministic malformed readings."""

from copy import deepcopy
from io import BytesIO
from uuid import uuid4

import pymupdf
import pytest
from PIL import Image
from test_documents_v2 import API, DOC, finish, upload, wait
from v03_samples import S9, s9


def post_extract(client, doc, t=None, **options):
    body = dict(
        request_id=uuid4().hex,
        doc_id=doc["doc_id"],
        base_revision=doc["revision"],
        template_revision=1,
        method="fixed",
        intent="preview",
        template=t or S9["template"],
    )
    return client.post(API + "/extract", json={**body, **options})


def extract(client, doc, t=None, **options):
    r = post_extract(client, doc, t, **options)
    assert r.status_code == 202, r.text[:400]
    job = wait(client, r.json()["job_id"], 120)
    assert job["status"] in ("succeeded", "partial"), job.get("error")
    assert job["candidate"] == "staged"
    return job["result"]


def matrix(result, template=None):
    return [
        [row["fields"][f["key"]]["value"] for f in (template or S9["template"])["row_schema"]]
        for row in result["rows"]
    ]


def assert_real_order(result, count, *, start=0):
    rows = matrix(result)
    assert len(rows) == count, (len(rows), result["issues"][:3])
    for i, row in enumerate(rows):
        expected = [f"{7 + i + start:04}", *S9["rows"][(i + start) % 5][1:]]
        assert row == expected, (i, row, expected, result["issues"][:3])
        for f in result["rows"][i]["fields"].values():
            if f["value"] is not None:
                assert f["citations"] and all(
                    c["page"] == 1 and c["text_revision"] == 1 for c in f["citations"]
                )
                assert f["evidence_status"] == "matched"
    assert not result["partial"] and result["coverage"]["expected_rows"] == count
    assert result["coverage"]["count_status"] == "exact" and not result["coverage"]["missing_ranges"]


def test_real_dense_dynamic_table_and_layout_recommendation(client):
    for count in (5, 12, 3):
        doc = finish(
            client,
            upload(client, s9(count, blank=1 if count == 12 else None, total=count != 5), mode="auto"),
            90,
        )
        if count == 5:
            r = client.post(
                f"{DOC}/{doc['doc_id']}/layout",
                json={"base_revision": doc["revision"], "page": 1, "bbox": [0.01, 0.04, 0.92, 0.974]},
            )
            assert r.status_code == 200, r.text[:400]
            hint = r.json()
            assert hint["structure"] == "records" and len(hint["columns"]) == 4
            assert hint["header_index"] == 0 and hint["needs_confirmation"]
            assert abs(hint["columns"][2]["right"] * 600 - 371) <= 3
        result = extract(client, doc)
        assert_real_order(result, count)
        assert client.get(f"{DOC}/{doc['doc_id']}").json()["blocks"] == doc["blocks"]
        if count == 5:
            assert sum(v[-1] for v in matrix(result)) == 926
            a, b = [result["rows"][n]["fields"]["amount"]["citations"][0] for n in (1, 3)]
            assert a["bbox"][3] < b["bbox"][1]
            assert (
                b["source"] == "local_ocr"
                and b["block_id"] is None
                and b["parent_block_ids"]
                and b["evidence_id"]
            )


def block(text, x, y, w, h, ident, source="native", score=None):
    l, t, r, b = x / 600, y / 250, (x + w) / 600, (y + h) / 250
    return dict(
        page=1,
        block_id=ident,
        text_revision=1,
        text=text,
        source=source,
        bbox=(l, t, r, b),
        quad=[[l, t], [r, t], [r, b], [l, b]],
        ocr_confidence=score,
    )


def inject(client, doc, blocks):
    p = client.app.state.store.v2.get(doc["doc_id"]).pages[0]
    p.status = "ready"
    p.text_revision = 1
    p.blocks = blocks
    return p


def annotated():
    blocks = []
    for i, values in enumerate([S9["template"]["regions"][0]["header"], *S9["rows"]]):
        for x, w, text in zip(
            (20, 150, 333, 377), (48, 64 if not i else 128, 32, 32 if not i else 56), values
        ):
            if text is None or i == 4 and x == 377:
                continue
            if i == 4 and x == 333:
                blocks.append(block("20399.00", 342, 174, 86, 17, "bad", "local_ocr", 0.99998))
            else:
                blocks.append(block(str(text), x, 22 + 38 * i, w, 17, "b" + str(len(blocks))))
    return blocks


@pytest.mark.parametrize("failure", [None, "timeout", "outside", "same", "empty"])
def test_high_score_crossing_is_not_evidence(client, monkeypatch, failure):
    from citegrid.schemas import CiteGridError

    doc = finish(client, upload(client, s9()))
    inject(client, doc, annotated())
    calls = []

    async def read(data, **kwargs):
        im = Image.open(BytesIO(data))
        w, h = im.size
        calls.append((w, h))
        if failure == "timeout":
            raise CiteGridError(504, "OCR_TIMEOUT", "no result")
        if failure == "empty":
            return []
        value = "20" if w < 300 else "399.00"
        if failure == "same":
            value = "20399.00"
        l = 22 if failure != "outside" else -18
        return [
            dict(
                text=value,
                score=0.99,
                quad=[[l, h * 0.3], [w - 25, h * 0.3], [w - 25, h * 0.7], [l, h * 0.7]],
            )
        ]

    monkeypatch.setattr(client.app.state.store.v2.ocr, "recognize", read)
    before = client.get(f"{DOC}/{doc['doc_id']}").json()
    result = extract(client, doc)
    assert 0 < len(calls) <= 2
    cells = result["rows"][3]["fields"]
    if not failure:
        assert matrix(result) == S9["rows"]
        assert not result["partial"] and len(calls) == 2
        for key in ("qty", "amount"):
            ref = cells[key]["citations"][0]
            assert ref["block_id"] is None and ref["parent_block_ids"] == ["bad"]
    else:
        assert result["partial"]
        assert all(cells[k]["value"] is None and cells[k]["state"] == "blocked" for k in ("qty", "amount"))
        assert {i.get("key") for i in result["issues"] if i["code"] == "COLUMN_CONFLICT"} == {"qty", "amount"}
        assert all(20399 not in row for row in matrix(result))
    assert client.get(f"{DOC}/{doc['doc_id']}").json() == before


def single(kind="label"):
    rule = dict(
        id="r", kind=kind, scope="document", key="time", page_rule="first", bbox=[0.25, 0.1, 0.65, 0.2]
    )
    if kind == "label":
        rule.update(anchor=dict(text="下单时间", side="right", bbox=[0.05, 0.1, 0.20, 0.18]))
    else:
        rule["page_aspect"] = 2.4
    return dict(
        name="time",
        structure="single",
        schema=[dict(key="time", type="String", label="时间")],
        row_schema=[],
        default_method="fixed",
        regions=[rule],
    )


def test_label_moves_and_cannot_fall_back(client):
    doc = finish(client, upload(client, s9()))
    label = block("下单时间", 84, 51, 90, 20, "anchor")
    value = block("2026-12-15 10:25", 218, 53, 148, 18, "value")
    old = block("previous", 160, 25, 80, 18, "old")
    for labels in [[label], [block("下单", 84, 51, 42, 20, "a"), block("时间", 127, 51, 47, 20, "b")]]:
        inject(client, doc, [*labels, value, old])
        result = extract(client, doc, single())
        assert result["fields"]["time"]["value"] == value["text"]
        assert not result["partial"]
    for labels in [
        [],
        [label, block("下单时间", 30, 25, 90, 20, "a")],
        [block("下单时间", 180, 51, 90, 20, "b")],
    ]:
        inject(client, doc, [*labels, value, old])
        result = extract(client, doc, single())
        assert result["fields"]["time"]["value"] is None
        assert result["partial"] and any(i["code"] == "LAYOUT_MISMATCH" for i in result["issues"])
    inject(client, doc, [old])
    assert extract(client, doc, single("rect"))["fields"]["time"]["value"] == "previous"
    bad = single("rect")
    bad["regions"][0]["page_aspect"] = 1.8
    result = extract(client, doc, bad)
    assert result["partial"] and result["fields"]["time"]["value"] is None
    assert post_extract(client, doc, bad, llm_config={"model": "fake"}).status_code == 422
    assert post_extract(client, doc, bad, base_revision=81).status_code == 409


def test_evidence_is_geometric_numeric_and_temporal():
    from citegrid.evidence import equivalent_value, intersects_column, parse_number

    for text, target in (("-1,000.50", -1000.5), ("￥ 30.00", 30), ("＋１０", 10), ("18元", 18)):
        assert parse_number(text) == target
    for text in ("10 20.00", "10 20", "1,23", "NaN", "1e1010", "2026-09-01", "001.1.2", ""):
        assert parse_number(text) is None
    assert equivalent_value("Date", "2026-12-01", "2026年12月1日")
    assert not equivalent_value("Date", "2026-12-01", "2026-01-12")
    assert not equivalent_value("Date", "2026-02-29", "2026-02-29")
    assert not equivalent_value("String", "a" * 200, "b" * 200)
    assert not equivalent_value("Number", 1020, "10 20")
    quad = [(0, 0), (0.5, 0.5), (1, 1), (0, 1)]
    assert not intersects_column(quad, (0.6, 0.05, 0.95, 0.3))
    assert not intersects_column(quad, (0.5, 0, 1, 0.5))
    assert intersects_column(quad, (0.5, 0, 1, 0.5003))


def test_character_boxes_split_joined_numbers_and_keep_distinct_spans(client, monkeypatch):
    doc = finish(client, upload(client, s9()))
    joined = annotated()
    bad = next(b for b in joined if b["block_id"] == "bad")
    bad["chars"] = [(x / 600, 0.70, (x + 7) / 600, 0.76) for x in [343, 354, 378, 386, 394, 402, 410, 418]]
    bad["source"] = "native"
    inject(client, doc, joined)

    async def no_read(*a, **kw):
        pytest.fail("native character geometry must be used before OCR")

    monkeypatch.setattr(client.app.state.store.v2.ocr, "recognize", no_read)
    result = extract(client, doc)
    assert matrix(result) == S9["rows"]
    refs = [result["rows"][3]["fields"][k]["citations"][0] for k in ("qty", "amount")]
    assert [c["span"] for c in refs] == [[0, 2], [2, 8]]
    assert refs[0]["bbox"][2] < refs[1]["bbox"][0]


def test_zero_incomplete_and_column_conflict_distinct(client):
    doc = finish(client, upload(client, s9()))
    first = annotated()[:4]
    inject(client, doc, first)
    result = extract(client, doc)
    assert not result["partial"] and result["coverage"]["expected_rows"] == 0 and result["rows"] == []
    inject(client, doc, [])
    result = extract(client, doc)
    assert result["partial"] and result["coverage"]["expected_rows"] is None
    p = inject(client, doc, annotated())
    p.status = "failed"
    result = extract(client, doc)
    assert result["partial"] and result["coverage"]["missing_ranges"]
    assert result["coverage"]["completed_pages"] == []
    p.status = "ready"
    t = deepcopy(S9["template"])
    t["regions"][0]["end_y"] = 0.59
    result = extract(client, doc, t)
    assert any(i["code"] == "BOUNDARY_CONFLICT" for i in result["issues"])
    assert result["coverage"]["count_status"] == "unknown"


def native_grid(sequence):
    with pymupdf.open() as pdf:
        for lines in sequence:
            pg = pdf.new_page(width=600, height=250)
            for y, row in lines:
                for x, text in zip((24, 165, 345, 458), row):
                    if text:
                        pg.insert_text((x, y), str(text), fontsize=11)
        return pdf.tobytes()


def item_template(master=False):
    template = deepcopy(S9["template"])
    t = template["regions"][0]
    t["header"] = ["SKU", "Product", "Qty", "Amount"]
    t["columns"] = [
        dict(key=k, x=[l, r], header_center=(x + pymupdf.get_text_length(label, fontsize=11) / 2) / 600)
        for k, l, r, x, label in zip(
            ["order_no", "placed_at", "qty", "amount"],
            (0, 0.22, 0.49, 0.69),
            (0.22, 0.49, 0.69, 1),
            (24, 165, 345, 458),
            t["header"],
        )
    ]
    t["wrap_keys"] = ["placed_at"]
    t["stop_labels"] = ["Total"]
    t["line_height"] = 0.13
    if master:
        template.update(
            structure="master_detail",
            schema=[
                dict(key="invoice", label="Invoice", type="String"),
                dict(key="total", label="Total", type="Number"),
            ],
            checks=[dict(kind="sum", row_field="amount", document_field="total", tolerance="0.01")],
        )
        template["regions"] += [
            dict(id=k, kind="rect", key=k, page_rule="first", scope="document", bbox=b, page_aspect=2.4)
            for k, b in (("invoice", [0, 0.01, 0.2, 0.14]), ("total", [0.7, 0.01, 0.99, 0.14]))
        ]
    return template


def test_fixed_master_detail_and_full_cell_stop(client):
    header = ["SKU", "Product", "Qty", "Amount"]
    data = native_grid(
        [
            [
                (22, ["0007", None, None, "687.00"]),
                (55, header),
                (86, ["001", "Mouse", 2, "198"]),
                (126, ["002", "Total Care", 1, "399"]),
                (174, ["003", "Mat", 3, "90"]),
                (205, ["Total", None, None, "687"]),
                (235, ["no", "Footer", 1, "9"]),
            ]
        ]
    )
    d = finish(client, upload(client, data, "order.pdf", "auto"))
    t = item_template(True)
    result = extract(client, d, t)
    assert [result["fields"][k]["value"] for k in ("invoice", "total")] == ["0007", 687]
    assert matrix(result, t) == [
        ["001", "Mouse", 2, 198],
        ["002", "Total Care", 1, 399],
        ["003", "Mat", 3, 90],
    ]
    assert not result["partial"]
    assert result["coverage"]["expected_rows"] == 3
    anchor = result["rows"][1]["source_refs"][0]["block_id"]
    inc = extract(
        client,
        d,
        t,
        intent="incremental",
        targets=[dict(scope="row", key="amount", row_id="old_2")],
        row_context=[dict(row_id="old_2", keys={"order_no": "002"}, block_ids=[anchor])],
    )
    assert len(inc["rows"]) == 1
    row = inc["rows"][0]
    assert row["target_row_id"] == "old_2" and list(row["fields"]) == ["amount"]
    assert row["fields"]["amount"]["value"] == 399
    bad = post_extract(client, d, t, row_context=[dict(row_id="old", block_ids=["unknown"])])
    assert bad.status_code == 409


@pytest.mark.parametrize("unfinished", [True, False])
def test_repeat_header_and_cross_page_wrap(client, unfinished):
    header = ["SKU", "Product", "Qty", "Amount"]
    lines = [
        [
            (26, header),
            (60, ["001", "first", 1, 20]),
            (228, ["002", "high-" if unfinished else "high", 2, 20]),
        ],
        [
            (26, header),
            (57, [None, "precision"]),
            (89, ["003", "new", 2, 20]),
            (120, header),
            (155, ["004", "four", 1, 90]),
        ],
    ]
    d = finish(client, upload(client, native_grid(lines), "across.pdf", "auto"))
    t = item_template()
    result = extract(client, d, t)
    rows = matrix(result, t)
    if unfinished:
        assert len(rows) == 4 and [row[0] for row in rows] == ["001", "002", "003", "004"]
        assert [r["page"] for r in result["rows"][1]["fields"]["placed_at"]["citations"]] == [1, 2]
        assert not result["partial"]
    else:
        assert len(rows) == 5 and result["partial"]
        assert any(i["code"] == "ROW_CONFLICT" for i in result["issues"])
        assert rows[1][1] == "high" and rows[2][1] == "precision"
        assert result["coverage"]["count_status"] == "unknown"


def test_dynamic_range_does_not_use_sample_bottom(client):
    header = ["SKU", "Product", "Qty", "Amount"]
    lines = [
        [
            (24, header),
            (56, ["001", "subtotal", 1, "23"]),
            (95, ["002", "item", 2, 89]),
            (221, ["003", "last", 1, 1]),
        ]
    ]
    d = finish(client, upload(client, native_grid(lines), "variable.pdf", "auto"))
    t = item_template()
    t["regions"][0]["bbox"][3] = 0.35
    result = extract(client, d, t)
    assert len(result["rows"]) == 3
    assert result["rows"][-1]["fields"]["placed_at"]["value"] == "last"
    t["regions"][0]["header"] = None
    t["regions"][0].update(page_aspect=2.4, bbox=[0, 0.14, 1, 0.35])
    assert len(extract(client, d, t)["rows"]) == 3


def test_request_receipt_immutable_and_privacy(client, monkeypatch):
    import socket

    doc = finish(client, upload(client, s9()))
    inject(client, doc, annotated()[:8])

    def offline(*args, **kwargs):
        raise AssertionError("Fixed extraction must not open an outbound connection")

    monkeypatch.setattr(socket.socket, "connect", offline)
    first = post_extract(client, doc, request_id="fixed_trial")
    again = post_extract(client, doc, request_id="fixed_trial")
    assert first.json()["job_id"] == again.json()["job_id"]
    ref = client.get(API + "/requests/fixed_trial").json()
    assert ref["job_id"] == first.json()["job_id"] and "0007" not in str(ref)
    assert post_extract(client, doc, request_id="fixed_trial", template_revision=2).status_code == 409
    assert wait(client, ref["job_id"])["result"]["rows"][0]["fields"]["order_no"]["value"] == "0007"


@pytest.mark.parametrize("gap", [4, 6, 8, 12, 20])
def test_physical_gutter_variants(client, gap):
    d = finish(client, upload(client, s9(gap=gap), mode="auto"), 90)
    region = [0.01, 0.03, 0.88, 0.99]
    response = client.post(
        f"{DOC}/{d['doc_id']}/layout", json={"base_revision": d["revision"], "page": 1, "bbox": region}
    )
    assert response.is_success
    suggestion = response.json()
    assert (
        len(suggestion["columns"]) == 4
        and abs(suggestion["columns"][2]["right"] * 600 - (365 + gap / 2)) <= 3
    )
    t = deepcopy(S9["template"])
    reg = t["regions"][0]
    reg["bbox"] = region
    width = region[2] - region[0]
    for col, actual in zip(reg["columns"], suggestion["columns"]):
        col["x"] = [(actual[k] - region[0]) / width for k in ("left", "right")]
        col["header_center"] = (actual["center"] - region[0]) / width
    assert_real_order(extract(client, d, t), 5)


def test_unheaded_displaced_rule_must_not_trust_a_joined_number(client):
    """An OCR box may fit a wrong column perfectly even though it holds two printed numbers."""
    d = finish(client, upload(client, s9()))
    blocks = annotated()
    inject(
        client, d, [b for b in blocks if b["block_id"] == "bad" or b["bbox"][0] < 0.5 and b["bbox"][1] > 0.63]
    )
    t = deepcopy(S9["template"])
    rule = t["regions"][0]
    rule.update(header=None, page_aspect=2.4, bbox=[0, 0.64, 1, 1])
    rule["columns"][2]["x"][1] = rule["columns"][3]["x"][0] = 0.55
    for c in rule["columns"]:
        c.pop("header_center", None)
    result = extract(client, d, t)
    assert not any(20399 in line for line in matrix(result))
    assert result["partial"]
    assert any(i["code"] == "COLUMN_CONFLICT" and i["key"] == "amount" for i in result["issues"])


def test_single_column_can_be_extracted_from_confirmed_dense_grid(client):
    d = finish(client, upload(client, s9(), mode="auto"), 90)
    t = deepcopy(S9["template"])
    rule = t["regions"][0]
    t["row_schema"] = [t["row_schema"][-1]]
    t["row_key"] = []
    rule.update(header=["金额"], columns=[rule["columns"][-1]], row_start_key="amount")
    result = extract(client, d, t)
    assert matrix(result, t) == [[20], [399], [90], [399], [18]]
    assert not result["partial"]
