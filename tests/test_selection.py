"""S3. A local re-read is inert until accepted. Every address is scoped by document and revision."""

import time
from io import BytesIO

import pymupdf
import pytest
from conftest import make_cropbox_pdf_bytes
from PIL import Image
from test_documents_v2 import API, DOC, finish, raster, upload, wait
from v03_samples import s9


def region_request(client, d, box, *, key="local", rotation=0, second=None):
    body = dict(
        request_id=key,
        base_revision=d["revision"],
        mode="force",
        provider="local",
        targets=[dict(page=1, bbox=box)],
        rotation=rotation,
    )
    if second:
        body["targets"].append(dict(page=1, bbox=second))
    url = f"{DOC}/{d['doc_id']}/recognitions"
    response = client.post(url, json=body)
    assert response.status_code == 202, response.text[:180]
    job = wait(client, response.json()["job_id"], 90)
    return job, url


def accept(client, d, job, url, key="accept"):
    return client.post(
        url + "/" + job["job_id"] + "/apply",
        json=dict(
            request_id=key,
            base_revision=d["revision"],
            region_ids=[r["region_id"] for r in job["result"]["regions"]],
        ),
    )


def test_real_crop_cancel_accept_undo(client):
    d = finish(client, upload(client, s9(), mode="auto"), 90)
    url = f"{DOC}/{d['doc_id']}"
    before = client.get(url).json()
    box = [0.015, 0.195, 0.15, 0.34]
    j, rec = region_request(client, d, box)
    assert j["status"] == "succeeded"
    candidate = j["result"]["regions"][0]
    assert [b["text"] for b in candidate["blocks"]] == ["0007"]
    assert candidate["blocks"][0]["bbox"][0] == pytest.approx(20 / 600, abs=0.012)
    assert client.get(url).json() == before
    client.delete(API + "/jobs/" + j["job_id"], headers={"X-Request-ID": "discard"})
    assert accept(client, d, j, rec, "unused").status_code == 409
    assert client.get(url).json() == before
    j, rec = region_request(client, d, box, key="local2")
    change = accept(client, d, j, rec).json()
    result = client.get(url).json()
    assert change["revision"] == d["revision"] + 1
    assert {b["text_revision"] for b in result["blocks"]} == {2}
    for other in d["blocks"]:
        if other["block_id"] not in candidate["affected_block_ids"]:
            assert change["block_map"][other["block_id"]] == other["block_id"]
            assert {**other, "text_revision": 2} in result["blocks"]
    r = client.post(
        rec + "/undo",
        json=dict(undo_id=change["undo_id"], base_revision=change["revision"], request_id="undo1"),
    )
    assert r.status_code == 200
    back = client.get(url).json()
    assert back["revision"] == 3
    assert [(b["text"], b["bbox"]) for b in back["blocks"]] == [
        (b["text"], b["bbox"]) for b in before["blocks"]
    ]


def test_no_loss_of_neighboring_evidence(client, monkeypatch):
    service = client.app.state.store.v2
    reads = []

    async def read(image, **options):
        w, h = Image.open(BytesIO(image)).size
        reads.append((w, h))
        return [
            dict(
                text="20399.00" if len(reads) == 1 else "399.00",
                score=0.99998,
                quad=[[w * 0.1, h * 0.1], [w * 0.85, h * 0.1], [w * 0.85, h * 0.85], [w * 0.1, h * 0.85]],
            )
        ]

    monkeypatch.setattr(service.ocr, "recognize", read)
    d = finish(client, upload(client, raster(), mode="auto"))
    job, url = region_request(client, d, [0.2, 0, 0.88, 1.0])
    assert job["status"] == "succeeded"
    r = accept(client, d, job, url)
    assert r.status_code == 200
    new = client.get(f"{DOC}/{d['doc_id']}").json()
    original = d["blocks"][0]["block_id"]
    assert next(b for b in new["blocks"] if b["block_id"] == original)["text"] == "20399.00"
    assert any(b.get("independent") and b["parent_block_ids"] == [original] for b in new["blocks"])
    assert original in r.json()["invalidated_ids"]


def test_overlap_failure_and_expiry(client, monkeypatch):
    from citegrid import limits
    from citegrid.schemas import CiteGridError

    async def fail(*args, **kwargs):
        raise CiteGridError(504, "OCR_TIMEOUT", "timeout")

    async def ok(*args, **kwargs):
        return [dict(text="7", quad=[[12, 12], [47, 12], [47, 31], [12, 31]])]

    service = client.app.state.store.v2
    d = finish(client, upload(client, raster()))
    box = [0, 0, 0.3, 0.45]
    original = client.get(f"{DOC}/{d['doc_id']}").json()
    monkeypatch.setattr(service.ocr, "recognize", fail)
    job, _ = region_request(client, d, box)
    assert job["status"] == "failed" and job["error"]["code"] == "OCR_TIMEOUT"
    monkeypatch.setattr(service.ocr, "recognize", ok)
    job, url = region_request(client, d, box, key="overlap", second=box)
    assert accept(client, d, job, url).status_code == 422
    monkeypatch.setattr(limits, "CANDIDATE_TTL_S", 0.25)
    j, rec = region_request(client, d, box, key="transient")
    assert j["status"] == "succeeded"
    time.sleep(0.27)
    assert accept(client, d, j, rec, "expired").status_code == 409
    assert client.get(API + "/requests/transient").status_code == 409
    assert client.get(f"{DOC}/{d['doc_id']}").json() == original


@pytest.mark.parametrize("angle", [0, 90, 180, 270])
def test_pdf_crop_rotation_and_pixel_locations(client, angle):
    with pymupdf.open(stream=make_cropbox_pdf_bytes(), filetype="pdf") as src:
        src[0].set_rotation(angle)
        source = src.tobytes()
    d = finish(client, upload(client, source, "rotate.pdf", mode="auto"))
    item = d["blocks"][0]
    x, y, r, b = item["bbox"]
    assert len(item["chars"]) == len(item["text"])
    assert item["words"][1]["text"] == "ArXiv"
    thumb = client.get(f"{DOC}/{d['doc_id']}/pages/1/preview")
    image = Image.open(BytesIO(thumb.content)).convert("L")
    w, h = image.size
    assert image.crop((round(x * w), round(y * h), round(r * w), round(b * h))).getextrema()[0] < 150
    assert (x, y, r, b)[angle // 90] == pytest.approx([0.1, 0.1, 0.9, 0.9][angle // 90], abs=0.001)


def test_partial_native_update_rebinds_untouched_spans(client, monkeypatch):
    with pymupdf.open() as pdf:
        page = pdf.new_page(width=600, height=250)
        page.insert_text((30, 91), "Amount due: 399.00", fontsize=22)
        data = pdf.tobytes()
    d = finish(client, upload(client, data, "native.pdf", "auto"))
    original = d["blocks"][0]

    async def replace_amount(image, **_):
        w, h = Image.open(BytesIO(image)).size
        return [
            dict(text="399.00", score=0.95, quad=[[18, 20], [w - 19, 20], [w - 19, h - 16], [18, h - 16]])
        ]

    monkeypatch.setattr(client.app.state.store.v2.ocr, "recognize", replace_amount)
    box = [original["chars"][12][0] - 0.001, 0.24, 0.45, 0.42]
    job, url = region_request(client, d, box)
    r = accept(client, d, job, url)
    assert r.status_code == 200
    mapping = r.json()["span_map"][original["block_id"]]
    assert [p["span"] for p in mapping] == [[0, 11]]
    source = client.get(f"{DOC}/{d['doc_id']}").json()
    prefix = next(b for b in source["blocks"] if b["block_id"] == mapping[0]["block_id"])
    assert prefix["text"] == "Amount due:" and prefix["bbox"][2] < box[0]
    assert [b["text"] for b in source["blocks"]] == ["Amount due:", "399.00"]
    assert source["pages"][0]["source"] == "mixed"
    assert source["blocks"][1]["source"] == "local_ocr"


def test_blank_crop_cannot_erase_text(client):
    d = finish(client, upload(client, s9(), mode="auto"), 90)
    before = client.get(f"{DOC}/{d['doc_id']}").json()
    job, _ = region_request(client, d, [0.85, 0.4, 0.95, 0.6])
    assert job["status"] == "failed" and job["error"]["code"] == "OCR_NO_TEXT"
    assert client.get(f"{DOC}/{d['doc_id']}").json() == before
