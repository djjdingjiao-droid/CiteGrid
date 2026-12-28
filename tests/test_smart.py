"""S5, S7, S9. Intercept every request before it can leave the process."""

import asyncio
import inspect
import json
import logging
import time
from io import BytesIO
from uuid import uuid4

import httpx
import pytest
from PIL import Image
from smart_stub import answer, envelope, order_draft, reply
from test_documents_v2 import API, DOC, finish, upload, wait
from test_fixed import (
    annotated,
    block,
    extract,
    inject,
    item_template,
    matrix,
    native_grid,
    post_extract,
)
from v03_samples import S9, s9

CONFIG = {"model": "test-model", "base_url": "https://model.invalid/v1", "api_key": "test-model-secret-only"}
DEFAULT = dict(method="smart", llm_config=CONFIG)
HEADER = ["SKU", "Product", "Qty", "Amount"]
ROWS = [["001", "Mouse", 2, 198], ["002", "Total Care", 1, 399], ["003", "Mat", 3, 90]]


@pytest.fixture(autouse=True)
def fake(monkeypatch):
    class Model:
        calls = []
        respond = staticmethod(reply)
        finish_reason = "stop"

    model = Model()

    async def intercept(_, request):
        await request.aread()
        assert str(request.url) == "https://model.invalid/v1/chat/completions"
        assert request.headers["authorization"] == "Bearer " + CONFIG["api_key"]
        body = json.loads(request.content)
        assert body["model"] == CONFIG["model"]
        assert CONFIG["api_key"] not in str(body) and "NOT_FOR_MODEL" not in str(body)
        data = json.loads(body["messages"][-1]["content"])
        model.calls.append((data, body["messages"]))
        result = model.respond(data)
        if inspect.isawaitable(result):
            result = await result
        if isinstance(result, httpx.Response):
            return result
        return httpx.Response(200, json=envelope(result, model.finish_reason))

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", intercept)
    return model


def pdf(client, master=True):
    page = [(55, HEADER), *((86 + 40 * i, row) for i, row in enumerate(ROWS))]
    if master:
        page.insert(0, (22, ["0007", None, None, "687.00"]))
    doc = finish(client, upload(client, native_grid([page]), "NOT_FOR_MODEL.pdf", "auto"))
    return doc, item_template(master)


def defs(**fields):
    return [dict(key=k, label=k, type=v) for k, v in fields.items()]


def single(**fields):
    return dict(name="test", structure="single", schema=defs(**fields), row_schema=[])


def generate(client, **opts):
    return client.post(
        API + "/schemas/generate",
        json=dict(
            {
                "request_id": uuid4().hex,
                "prompt": "Design this",
                "structure_hint": "auto",
                "llm_config": CONFIG,
            },
            **opts,
        ),
    )


def test_config_guard_and_replay(client, fake, caplog):
    caplog.set_level(logging.DEBUG)
    doc, t = pdf(client, False)
    assert post_extract(client, doc, t, method="fixed", llm_config=CONFIG).status_code == 422
    assert post_extract(client, doc, t, method="smart").status_code == 422
    assert not fake.calls
    job = post_extract(client, doc, t, request_id="smart-once", **DEFAULT)
    assert job.status_code == 202, job.text
    state = wait(client, job.json()["job_id"])
    assert state["status"] == "succeeded", state
    assert matrix(state["result"]) == ROWS
    assert post_extract(client, doc, t, request_id="smart-once", **DEFAULT).json() == job.json()
    assert len(fake.calls) == 1
    receipt = client.get(API + "/requests/smart-once").json()
    assert CONFIG["api_key"] not in caplog.text + str(receipt) + str(state)
    assert client.get(f"{DOC}/{doc['doc_id']}").json() == doc


def test_schema_generation_structure_bounds_reason_and_clean_selection(client, fake):
    doc = finish(client, upload(client, s9(), "NOT_FOR_MODEL.png"))
    inject(client, doc, [block("Header", 10, 8, 70, 18, "yes"), block("PRIVATE", 500, 180, 86, 14, "no")])

    def design(data):
        result = order_draft()
        result["schema"] = defs(order_no="String", total="Number")
        result["structure"] = "master_detail"
        result["sample_rows"] = [{"qty": i, "extra": "invalid"} for i in range(6)]
        result["regions"] = [dict(kind="ignore")]
        result["row_schema"][0]["sample_value"] = "NEVER_COPY_TO_RULE"
        return result

    fake.respond = design
    req = dict(
        doc_id=doc["doc_id"],
        base_revision=doc["revision"],
        selection=dict(page=1, bbox=[0, 0, 0.45, 0.4]),
        max_fields=5,
        existing_keys=["qty"],
        request_id="one_draft",
        structure_hint="master_detail",
    )
    response = generate(client, **req)
    assert response.status_code == 200, response.text
    out = response.json()
    assert "Header" in str(fake.calls) and "PRIVATE" not in str(fake.calls)
    assert out["reasons"] and out["warnings"]
    tpl = out["template_draft"]
    assert tpl["structure"] == "master_detail" and tpl["default_method"] == "smart"
    assert not tpl["regions"] and "NEVER_COPY_TO_RULE" not in str(tpl)
    keys = [x["key"] for x in tpl["schema"] + tpl["row_schema"]]
    assert len(set(keys)) == len(keys) == 5 and "qty" not in keys
    assert len(out["sample_rows"]) <= 3 and "extra" not in str(out["sample_rows"])
    assert generate(client, **req).json() == out and len(fake.calls) == 1
    assert generate(client, doc_id=doc["doc_id"], base_revision=doc["revision"] + 1).status_code == 409
    assert len(fake.calls) == 1


def test_prompt_only_schema_has_no_fabricated_sample(client, fake):
    fake.respond = lambda _: dict(
        suggested_name="Invoice",
        fields=[dict(key="Invoice ID", label="ID", type="String", sample_value="bad")],
        sample_rows=[dict(invoice_id="bad")],
    )
    response = generate(client, structure_hint="single")
    assert response.status_code == 200, response.text
    out = response.json()
    assert out["template_draft"]["schema"][0]["key"] == "invoice_id"
    assert not out["sample_rows"] and "bad" not in str(out)


def test_s5_scores_date_required_number_and_summary_checked_separately(client, fake):
    doc = finish(client, upload(client, s9()))
    inject(
        client,
        doc,
        [
            block(v, 20, 10 + i * 28, 150, 18, str(i), "local_ocr", 0.68 if i == 0 else 0.99)
            for i, v in enumerate(["12830", "2026-03-04", "10 20", "Source text", "Exact", "x", "y"])
        ],
    )
    t = single(
        amount="Number",
        date="Date",
        joined="Number",
        summary="String",
        empty="String",
        label="String",
        items="List",
        foreign="String",
        invalid="String",
    )
    t["schema"][4]["required"] = True

    def mock(data):
        ids = {b["text"]: b["id"] for b in data["blocks"]}
        return {
            "fields": dict(
                amount=answer(12830, ids["12830"]),
                date=answer("2026-04-03", ids["2026-03-04"]),
                joined=answer(1020, ids["10 20"]),
                summary=answer("A long summary " * 9, ids["Source text"]),
                label=answer("Exact", ids["Exact"], score=0.75),
                empty=answer(),
                items=answer(["x", "y"], ids["x"], ids["y"]),
                foreign=answer("Exact", "invalid-document"),
                invalid=answer(True, ids["Exact"]),
                added=answer("spoof"),
            )
        }

    fake.respond = mock
    result = extract(client, doc, t, **DEFAULT)
    f = result["fields"]
    assert f["amount"]["ocr_confidence"] == 0.68 and f["amount"]["model_confidence"] == 0.99
    assert f["amount"]["evidence_status"] == "matched" and "OCR_LOW_CONFIDENCE" in f["amount"]["issues"]
    assert "MODEL_LOW_CONFIDENCE" in f["label"]["issues"] and f["date"]["evidence_status"] == "mismatch"
    assert f["summary"]["evidence_status"] == "unverified" and f["summary"]["needs_review"]
    assert f["joined"]["value"] is None and "COLUMN_CONFLICT" in f["joined"]["issues"]
    assert "REQUIRED_MISSING" in f["empty"]["issues"]
    assert f["items"]["evidence_status"] == "matched"
    assert not f["foreign"]["citations"] and "INVALID_CITATION" in f["foreign"]["issues"]
    assert f["invalid"]["value"] is None and "INVALID_MODEL_VALUE" in f["invalid"]["issues"]
    assert "added" not in f and "UNKNOWN_FIELD" in str(result["warnings"])


@pytest.mark.parametrize("failed", [False, True])
def test_s9_cross_column_proof_beats_malicious_high_scores(client, fake, monkeypatch, failed):
    doc = finish(client, upload(client, s9()))
    inject(client, doc, annotated())

    async def crop(data, **kwargs):
        if failed:
            return []
        w, h = Image.open(BytesIO(data)).size
        return [
            dict(
                text="20" if w < 300 else "399.00",
                score=0.99,
                quad=[[22, h * 0.3], [w - 25, h * 0.3], [w - 25, h * 0.7], [22, h * 0.7]],
            )
        ]

    monkeypatch.setattr(client.app.state.store.v2.ocr, "recognize", crop)

    def tamper(data):
        result = reply(data)
        f = result["rows"][3]["fields"]
        f["amount"].update(value=20399.00, confidence=0.99, bbox=[0, 0, 1, 1], verified=True)
        if failed:
            f["amount"]["source_block_ids"] = ["bad"]
        result["rows"][3]["row_id"] = "spoof"
        return result

    fake.respond = tamper
    result = extract(client, doc, **DEFAULT)
    assert "20399" not in str(fake.calls)
    rows = matrix(result)
    assert len(rows) == 5 and rows[3][2:] == ([None, None] if failed else [20, 399])
    assert not result["rows"][3].get("row_id")
    assert all(20399 not in r for r in rows)
    assert result["partial"] == failed
    if not failed:
        assert sum(row[-1] for row in rows) == 926
        assert result["rows"][3]["fields"]["amount"]["citations"][0]["evidence_id"]
    else:
        assert "COLUMN_CONFLICT" in str(result["issues"])


def test_c_reordered_model_and_targeted_repeat_uses_source_ids(client, fake):
    doc, t = pdf(client)

    def read(data):
        result = reply(data)
        result["rows"].reverse()
        if data["schema"]:
            ids = {b["text"]: b["id"] for b in data["blocks"]}
            result["fields"] = {"invoice": answer("0007", ids["0007"]), "total": answer(687, ids["687.00"])}
        return result

    fake.respond = read
    result = extract(client, doc, t, **DEFAULT)
    assert result["fields"]["invoice"]["value"] == "0007"
    assert result["fields"]["total"]["value"] == 687
    assert matrix(result, t) == ROWS and not result["partial"]
    anchor = result["rows"][1]["source_refs"][0]["block_id"]
    addr = dict(
        intent="incremental",
        targets=[dict(scope="row", key="amount", row_id="old_2")],
        row_context=[dict(row_id="old_2", key_values={"order_no": "002"}, block_ids=[anchor])],
    )
    inc = extract(client, doc, t, **DEFAULT, **addr)
    assert len(inc["rows"]) == 1
    assert inc["coverage"]["observed_rows"] == inc["coverage"]["expected_rows"] == 1
    row = inc["rows"][0]
    assert row["target_row_id"] == "old_2" and list(row["fields"]) == ["amount"]
    assert row["fields"]["amount"]["value"] == 399
    request = fake.calls[-1][0]
    assert len(request["rows"]) == 1 and not request["schema"]
    assert "Mouse" not in str(request) and "687.00" not in str(request) and "old_2" not in str(request)
    addr["row_context"][0]["block_ids"].append("foreign-id")
    assert post_extract(client, doc, t, **DEFAULT, **addr).status_code == 409 and len(fake.calls) == 2


@pytest.mark.parametrize("missing", ["last", "duplicate", "truncation", "alien", "adjacent", "type", "field"])
def test_model_never_silently_loses_or_crosses_last_row(client, fake, missing):
    doc, t = pdf(client, False)

    def incomplete(data):
        result = reply(data)
        rows = result["rows"]
        if missing == "last":
            rows.pop()
        elif missing == "duplicate":
            rows[-1] = rows[1]
        elif missing == "truncation":
            fake.finish_reason = "length"
            return '{"rows":[{},'
        elif missing == "alien":
            rows[-1]["fields"]["amount"] = answer(999, "invented")
        elif missing == "adjacent":
            rows[-1]["fields"]["amount"] = rows[1]["fields"]["amount"]
        elif missing == "type":
            rows[-1]["fields"]["amount"]["value"] = True
        else:
            rows[-1]["fields"].pop("amount")
        return result

    fake.respond = incomplete
    result = extract(client, doc, t, **DEFAULT)
    assert result["partial"] and result["issues"]
    assert result["coverage"]["expected_rows"] == 3
    assert not any(row[0] == "003" and row[3] in (399, 999, True) for row in matrix(result))
    if missing in ("last", "duplicate", "truncation"):
        assert result["coverage"]["missing_ranges"]
        assert result["coverage"]["observed_rows"] < 3
    assert len(fake.calls) == 1


def test_infer_same_headers_without_rule_and_do_not_trust_position(client, fake):
    doc, t = pdf(client, False)
    t["regions"] = []
    for f, label in zip(t["row_schema"], HEADER):
        f.update(label=label)
    result = extract(client, doc, t, **DEFAULT)
    assert matrix(result) == ROWS and not result["partial"]
    assert len(fake.calls) == 1


@pytest.mark.parametrize(
    "error,code",
    [
        ("timeout", "LLM_TIMEOUT"),
        (401, "LLM_AUTH_FAILED"),
        (429, "LLM_RATE_LIMITED"),
        (500, "LLM_UPSTREAM_ERROR"),
        ("empty", "LLM_UPSTREAM_ERROR"),
        ("duplicate", "LLM_UPSTREAM_ERROR"),
        ("wrong", "LLM_UPSTREAM_ERROR"),
    ],
)
def test_error_redaction_and_no_retry(client, fake, error, code, caplog):
    doc, t = pdf(client, False)

    def failing(data):
        if error == "timeout":
            raise httpx.ReadTimeout(CONFIG["api_key"])
        if error == "empty":
            return ""
        if error == "wrong":
            return {}
        if error == "duplicate":
            return '{"rows":[],"rows":[]}'
        return httpx.Response(error, json={"error": CONFIG["api_key"]})

    fake.respond = failing
    initial = post_extract(client, doc, t, request_id="error", **DEFAULT)
    assert initial.status_code == 202
    job = wait(client, initial.json()["job_id"])
    assert job["status"] == "failed" and job["error"]["code"] == code
    assert job["result"] is None and CONFIG["api_key"] not in caplog.text + str(job)
    assert post_extract(client, doc, t, request_id="error", **DEFAULT).json() == initial.json()
    assert len(fake.calls) == 1


def test_complete_rows_batched_with_headers_and_individual_coverage(client, fake, monkeypatch):
    pages = [
        [(33, HEADER), *((65 + i * 35, [str(100 * p + i), f"item {p} - {i}", 2, 90]) for i in range(5))]
        for p in (1, 2, 3)
    ]
    doc = finish(client, upload(client, native_grid(pages), "NOT_FOR_MODEL.pdf", "auto"))
    t = item_template()
    t["regions"][0]["page_rule"] = "each"
    monkeypatch.setenv("CITEGRID_MAX_PROMPT_CHARS", "2400")
    result = extract(client, doc, t, **DEFAULT)
    assert not result["partial"] and len(result["rows"]) == 15
    assert len(fake.calls) > 3 and len(result["batches"]) == len(fake.calls)
    assert sum(len(d["rows"]) for d, _ in fake.calls) == 15
    assert [r[0] for r in matrix(result)] == [row[1][0] for page in pages for row in page[1:]]
    assert all(sum(len(msg["content"]) for msg in msgs) <= 2400 for _, msgs in fake.calls)
    assert all(d["header"] == HEADER for d, _ in fake.calls)
    assert result["coverage"]["completed_pages"] == [1, 2, 3]


def test_real_screenshot_through_design_and_model_preview(client, fake):
    doc = finish(client, upload(client, s9(), "NOT_FOR_MODEL.png", "auto"))
    preview = generate(client, doc_id=doc["doc_id"], base_revision=doc["revision"])
    assert preview.status_code == 200, preview.text
    output = preview.json()
    assert output["estimated_rows"] == 5 and len(output["sample_rows"]) == 3, repr(
        [(b["text"], b["bbox"]) for b in doc["blocks"]]
    )
    assert output["sample_rows"][0]["order_no"] == "0007"
    template = output["template_draft"]
    result = extract(client, doc, template, **DEFAULT)
    assert result["coverage"]["observed_rows"] == 5 and not result["partial"], result["issues"]
    assert [r[0] for r in matrix(result)] == [r[0] for r in S9["rows"]]
    assert sum(r[-1] for r in matrix(result)) == 926 and len(fake.calls) == 2


def test_request_budget_is_checked_before_first_call_and_stop_between_pages(client, fake):
    pages = [[(33, HEADER), (65, [f"0{i}", "Charge", 2, 90])] for i in (1, 2, 3)]
    doc = finish(client, upload(client, native_grid(pages), "NOT_FOR_MODEL.pdf", "auto"))
    t = item_template()
    t["regions"][0]["page_rule"] = "each"
    first = post_extract(client, doc, t, **DEFAULT, request_budget=2).json()
    job = wait(client, first["job_id"])
    assert job["error"]["code"] == "REQUEST_BUDGET_EXCEEDED" and not fake.calls

    async def slow(data):
        await asyncio.sleep(0.12)
        return reply(data)

    fake.respond = slow
    active = post_extract(client, doc, t, **DEFAULT, request_budget=3).json()
    deadline = time.monotonic() + 2
    while not fake.calls and time.monotonic() < deadline:
        time.sleep(0.005)
    assert len(fake.calls) == 1
    cancelled = client.delete(f"{API}/jobs/{active['job_id']}", headers={"X-Request-ID": "stop"})
    assert cancelled.status_code == 200
    result = wait(client, active["job_id"])
    assert result["status"] == "cancelled" and result["result"] is None
    assert len(fake.calls) == 1
    assert client.get(DOC + "/" + doc["doc_id"]).json()["revision"] == doc["revision"]


def test_localized_descriptions_and_number_after_label(client, fake):
    doc = finish(client, upload(client, s9()))
    inject(
        client,
        doc,
        [block("Total USD 399.00", 20, 10, 185, 18, "b1"), block("Tax 10 + 20", 20, 50, 185, 18, "b2")],
    )
    t = single(total="Number", tax="Number")
    t["schema"][0].update(label="合计", desc="本单实付", label_en="Total", desc_en="Amount paid")
    fake.respond = lambda data: dict(fields={"total": answer(399, "b1"), "tax": answer(1020, "b2")})
    result = extract(client, doc, t, **DEFAULT, lang="en")
    field = fake.calls[0][0]["schema"][0]
    assert field["label"] == "Total" and field["desc"] == "Amount paid"
    assert result["fields"]["total"]["value"] == 399
    assert result["fields"]["tax"]["value"] is None


def test_no_header_and_no_separate_numeric_column_cannot_certify_joined_amount(client, fake):
    doc = finish(client, upload(client, s9()))
    inject(
        client,
        doc,
        [
            block("Umbrella", 20, 75, 110, 20, "a", "local_ocr", 0.99998),
            block("20399.00", 330, 75, 110, 20, "b", "local_ocr", 0.99998),
        ],
    )
    t = dict(
        name="List",
        structure="records",
        schema=[],
        row_schema=defs(name="String", qty="Number", amount="Number"),
    )
    fake.respond = lambda data: dict(
        rows=[dict(fields=dict(name=answer("Umbrella", "a"), qty=answer(), amount=answer(20399, "b")))]
    )
    result = extract(client, doc, t, **DEFAULT)
    assert result["partial"] and result["coverage"]["count_status"] == "unknown"
    assert result["rows"][0]["fields"]["name"]["value"] == "Umbrella"
    assert result["rows"][0]["fields"]["amount"]["value"] is None
    assert "COLUMN_CONFLICT" in str(result["issues"])


def test_incremental_qty_including_blank_row_stays_in_place(client, fake):
    doc = finish(client, upload(client, s9(), "NOT_FOR_MODEL.png", "auto"))
    initial = extract(client, doc, **DEFAULT)
    assert not initial["partial"]
    contexts = [
        dict(
            row_id="r" + str(i),
            key_values={"order_no": r["fields"]["order_no"]["value"]},
            block_ids=[r["source_refs"][0]["block_id"]],
        )
        for i, r in enumerate(initial["rows"])
    ]
    targets = [dict(scope="row", key="qty", row_id=r["row_id"]) for r in contexts]
    result = extract(client, doc, **DEFAULT, intent="incremental", targets=targets, row_context=contexts)
    assert not result["partial"], result["issues"]
    assert [r["target_row_id"] for r in result["rows"]] == ["r0", "r1", "r2", "r3", "r4"]
    assert [r["fields"]["qty"]["value"] for r in result["rows"]] == [r[2] for r in S9["rows"]]
    assert all(list(r["fields"]) == ["qty"] for r in result["rows"])


def test_smart_main_wrong_response_shape_is_not_a_successful_empty_extraction(client, fake):
    doc, t = pdf(client)
    fake.respond = lambda data: {"rows": []}
    pointer = post_extract(client, doc, single(total="Number"), **DEFAULT).json()
    job = wait(client, pointer["job_id"])
    assert job["status"] == "failed" and job["error"]["code"] == "LLM_UPSTREAM_ERROR"
    assert len(fake.calls) == 1 and not job["result"]


def test_new_numeric_field_cannot_take_qty_from_the_wrong_column(client, fake):
    doc, t = pdf(client, False)
    t["row_schema"].append({"key": "discount", "label": "Discount", "type": "Number"})

    def misuse(data):
        result = reply(data)
        for group, row in zip(data["rows"], result["rows"]):
            qty = group["cells"]["qty"][0]
            row["fields"]["discount"] = answer(qty["text"], qty["id"], score=1)
        return result

    fake.respond = misuse
    result = extract(client, doc, t, **DEFAULT)
    assert result["partial"]
    assert [r["fields"]["qty"]["value"] for r in result["rows"]] == [2, 1, 3]
    assert all(r["fields"]["discount"]["state"] == "blocked" for r in result["rows"])
    assert all(r["fields"]["discount"]["value"] is None for r in result["rows"])
    assert {i["key"] for i in result["issues"] if i["code"] == "REGION_MISSING"} == {"discount"}
    assert all(r["cells"]["discount"] == [] for r in fake.calls[0][0]["rows"])
    calls_before = len(fake.calls)
    req = dict(intent="incremental", targets=[dict(scope="row", key="discount")])
    retry = extract(client, doc, t, **DEFAULT, **req)
    assert retry["partial"] and len(retry["rows"]) == 3
    assert len(fake.calls) == calls_before


@pytest.mark.parametrize("pos", [2, 3])
def test_added_column_in_unused_gap_requires_its_own_unique_heading(client, fake, pos):
    doc, t = pdf(client, False)
    table = t["regions"][0]
    name = table["header"].pop(pos)
    key = table["columns"].pop(pos)["key"]
    t["row_schema"][pos]["label"] = name
    req = dict(intent="incremental", targets=[dict(scope="row", key=key)])
    result = extract(client, doc, t, **DEFAULT, **req)
    assert not result["partial"], result["issues"]
    assert [r["fields"][key]["value"] for r in result["rows"]] == [r[pos] for r in ROWS]
    assert all(list(r["fields"]) == [key] for r in result["rows"])
    sent = fake.calls[-1][0]
    assert all(
        [b["text"] for b in row["cells"][key]] == [str(src[pos])] for row, src in zip(sent["rows"], ROWS)
    )
    t["row_schema"][pos].update(key="fee", label="Fee", label_en="Fee")
    result = extract(client, doc, t, **DEFAULT, intent="incremental", targets=[dict(scope="row", key="fee")])
    assert result["partial"] and all(r["fields"]["fee"]["value"] is None for r in result["rows"])
    assert len(fake.calls) == 1
