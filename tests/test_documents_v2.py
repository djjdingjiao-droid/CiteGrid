"""S2, S3, S8. File validation and real HTTP contract; deterministic OCR is injected per test."""

import asyncio
import time
from io import BytesIO
from uuid import uuid4

import pytest
from conftest import (
    make_cropbox_pdf_bytes,
    make_encrypted_pdf_bytes,
    make_invoice_pdf_bytes,
)
from PIL import Image, ImageDraw

API = "/api/v2"
DOC = API + "/documents"


def raster(fmt="PNG", size=(280, 130), color="white", **kwargs):
    with Image.new("RGB", size, color) as im, BytesIO() as buf:
        ImageDraw.Draw(im).text((10, 10), "Order 0007", fill="black", font_size=24)
        im.save(buf, fmt, **kwargs)
        return buf.getvalue()


def upload(
    client, data, name="file.png", mode="preview", key=None, idx=0, batch="b", mime="application/octet-stream"
):
    return client.post(
        DOC,
        files={"file": (name, data, mime)},
        data={
            "request_id": key or uuid4().hex,
            "recognition": mode,
            "import_batch_id": batch,
            "queue_order": idx + 10,
            "import_index": idx,
        },
    )


def wait(client, jid, seconds=12):
    start = time.monotonic()
    while time.monotonic() - start < seconds:
        r = client.get(f"{API}/jobs/{jid}")
        assert r.status_code == 200, r.text[:200]
        state = r.json()
        if state["status"] not in ("queued", "running"):
            return state
        time.sleep(0.01)
    pytest.fail("job did not terminate")


def finish(client, response, seconds=12):
    assert response.status_code == 202, response.text[:260]
    job = wait(client, response.json()["job_id"], seconds)
    assert job["status"] == "succeeded", str(job)[:400]
    return client.get(f"{DOC}/{job['doc_id']}").json()


def delete(client, doc, key="delete"):
    return client.delete(
        f"{DOC}/{doc['doc_id']}", headers={"X-Request-ID": key, "If-Match": str(doc["revision"])}
    )


def test_capabilities_and_compatibility(client):
    caps = client.get(API + "/capabilities").json()
    assert {"pdf", "png", "jpeg", "webp", "bmp", "tiff"} <= set(caps["formats"])
    assert caps["features"]["recognition"] and caps["local_ocr_ready"]
    old = client.post("/api/documents", files={"file": ("a.pdf", make_invoice_pdf_bytes())}).json()
    new = client.get(DOC + "/" + old["doc_id"]).json()
    assert new["kind"] == "pdf" and new["pages"][0]["source"] == "native"
    assert [b["block_id"] for b in new["blocks"]] == [b["block_id"] for b in old["blocks"]]
    data = make_cropbox_pdf_bytes()
    native = finish(client, upload(client, data, "crop.pdf", "auto"))
    assert native["blocks"][0]["text"] == "LayoutGround ArXiv Preprint"
    assert native["blocks"][0]["bbox"][0] == pytest.approx(0.1)
    assert native["blocks"][0]["words"][0]["text"] == "LayoutGround"
    assert client.app.state.store.v2.ocr.started is False
    assert client.get(DOC + "/" + native["doc_id"] + "/file").content == data
    assert client.get(DOC + "/" + native["doc_id"] + "?revision=99").status_code == 409
    assert client.get(DOC + "/" + native["doc_id"] + "?page=2").status_code == 404


@pytest.mark.parametrize(
    "fmt,ext,mime",
    [
        ("PNG", "png", "image/png"),
        ("JPEG", "jpg", "image/jpeg"),
        ("BMP", "bmp", "image/bmp"),
        ("WEBP", "webp", "image/webp"),
        ("TIFF", "tif", "image/tiff"),
    ],
)
def test_original_and_preview(client, fmt, ext, mime):
    data = raster(fmt)
    doc = finish(client, upload(client, data, "a." + ext))
    assert doc["blocks"] == [] and doc["pages"][0]["status"] == "pending"
    original = client.get(f"{DOC}/{doc['doc_id']}/file")
    assert original.content == data and original.headers["content-type"] == mime
    assert doc["doc_id"] not in client.get("/api/documents").json()["doc_ids"]
    thumb = f"{DOC}/{doc['doc_id']}/pages/1/preview"
    response = client.get(thumb)
    assert "no-store" in response.headers["cache-control"]
    assert Image.open(BytesIO(response.content)).size == (280, 130)
    assert client.get(thumb + "?tile=80").status_code == 422
    assert client.get(thumb + "?scale=500").status_code == 422
    assert delete(client, doc).status_code == 200
    assert client.get(thumb).status_code == 404
    assert not list(client.app.state.store.temp_dir.rglob("*"))


def test_rejected_files_clean_up(client):
    data = raster()
    for name, contents, code in [
        ("oops.jpg", data, "UNSUPPORTED_FILE"),
        ("x.gif", raster("GIF"), "UNSUPPORTED_FILE"),
        ("logo.png", data[:100], "UNSUPPORTED_FILE"),
        ("x.pdf", data, "UNSUPPORTED_FILE"),
        ("huge.png", raster(size=(50001, 30)), "IMAGE_LIMIT_EXCEEDED"),
        ("private.pdf", make_encrypted_pdf_bytes(), "PDF_PARSE_FAILED"),
        (
            "frames.webp",
            raster("WEBP", save_all=True, append_images=[Image.new("RGB", (280, 130), "red")]),
            "UNSUPPORTED_FILE",
        ),
    ]:
        response = upload(client, contents, name)
        assert response.status_code == 422, name
        assert response.json()["error"]["code"] == code
    assert client.get(DOC).json()["documents"] == []
    assert not list(client.app.state.store.temp_dir.rglob("*"))


def test_exif_tiff_order_and_independent_merge(client):
    exif = Image.Exif()
    exif[274] = 6
    a = finish(client, upload(client, raster("JPEG", exif=exif), "a.jpg", idx=1))
    b = finish(
        client,
        upload(
            client,
            raster("TIFF", save_all=True, append_images=[Image.new("RGB", (180, 40), "red")]),
            "b.tiff",
            idx=0,
        ),
    )
    assert (a["pages"][0]["width"], a["pages"][0]["height"]) == (130, 280)
    assert b["page_count"] == 2 and b["pages"][1]["height"] == 40
    assert [d["doc_id"] for d in client.get(DOC).json()["documents"]] == [b["doc_id"], a["doc_id"]]
    payload = dict(
        filename="pages",
        sources=[
            dict(doc_id=b["doc_id"], revision=b["revision"], pages=[2, 1]),
            dict(doc_id=a["doc_id"], revision=a["revision"], pages=[1]),
        ],
        request_id="merge",
        import_batch_id="new",
        import_index=0,
        queue_order=12,
    )
    new = finish(client, client.post(DOC + "/merge", json=payload))
    assert new["kind"] == "image_set" and new["page_count"] == 3
    assert new["source_doc_ids"] == [b["doc_id"], a["doc_id"]]
    assert [p["page"] for p in new["pages"]] == [1, 2, 3]
    assert delete(client, b).status_code == 200
    assert client.post(DOC + "/merge", json={**payload, "request_id": "m2"}).status_code == 404
    assert len(client.get(DOC).json()["documents"]) == 2
    tile = client.get(f"{DOC}/{new['doc_id']}/pages/1/preview")
    assert Image.open(BytesIO(tile.content)).convert("RGB").getpixel((1, 1)) == (255, 0, 0)


def test_upload_receipts_and_versioned_delete(client):
    data = raster()
    d = finish(client, upload(client, data, key="req"))
    assert upload(client, data, key="req").json()["doc_id"] == d["doc_id"]
    assert upload(client, raster(color="blue"), key="req").status_code == 409
    receipt = client.get(API + "/requests/req").json()
    assert receipt["doc_id"] == d["doc_id"] and receipt["status"] == "succeeded"
    assert delete(client, {**d, "revision": 99}, "bad").status_code == 409
    deleted = delete(client, d).json()
    assert delete(client, d).json() == deleted
    assert upload(client, data, key="req").status_code == 409
    assert client.get(API + "/requests/req").status_code == 409


def test_cancel_cannot_publish_late_ocr_or_revive_delete(client, monkeypatch):
    started = []

    async def slow(*args, **kwargs):
        started.append(1)
        await asyncio.sleep(0.15)
        return []

    monkeypatch.setattr(client.app.state.store.v2.ocr, "recognize", slow)
    job = upload(client, raster(), mode="auto").json()
    deadline = time.monotonic() + 2
    while not started and time.monotonic() < deadline:
        time.sleep(0.01)
    assert started
    r = client.delete(f"{API}/jobs/{job['job_id']}", headers={"X-Request-ID": "cancel"})
    assert r.status_code == 200
    state = wait(client, job["job_id"])
    assert state["status"] == "cancelled"
    assert state["progress"]["done"] == state["progress"]["skipped"] == 1
    d = client.get(DOC + "/" + job["doc_id"]).json()
    assert d["blocks"] == [] and d["pages"][0]["status"] == "cancelled"
    delete(client, d)
    time.sleep(0.17)
    assert client.get(DOC).json()["documents"] == []


def test_mapping_tiles_and_rotations():
    from citegrid.geometry import PixelMap, tiles

    frames = list(tiles((0, 0, 1, 1), 1440, 18000))
    assert len(frames) == 10
    assert frames[2][1] == pytest.approx(3840 / 18000)
    for angle in range(0, 360, 90):
        m = PixelMap(frames[2], 1440, 2048, angle, 17)
        for point in ((0.1, 4000 / 18000), (0.5, 4090 / 18000)):
            assert m.unproject(*m.project(*point)) == pytest.approx(point, abs=1e-10)
        if not angle:
            assert m.unproject(144 + 17, 160 + 17) == pytest.approx((0.1, 4000 / 18000))


def test_overlap_and_dual_layer_decision():
    from citegrid.recognition import coalesce, decide

    page_number = dict(text="Page 1", bbox=(0.4, 0.94, 0.52, 0.97), source="native")
    assert decide([page_number], [(0, 0, 1, 1)]) == ("sparse_layer", [(0, 0, 1, 1)])
    assert decide([{**page_number, "text": "\ufffd\ufffd1234"}], [])[0] == "damaged_layer"
    amount = dict(text="399.00", bbox=(0.25, 0.1, 0.36, 0.13), source="local_ocr", tile=1)
    items, conflict = coalesce(
        [page_number],
        [
            {**page_number, "source": "local_ocr", "tile": 1},
            {**amount, "edge": True},
            {**amount, "tile": 2},
            {**amount, "bbox": (0.25, 0.15, 0.36, 0.18), "tile": 2},
        ],
    )
    assert not conflict and len(items) == 3
    assert items[0]["tile"] == 2 and items[-1] == page_number
    items, conflict = coalesce([page_number], [{**page_number, "source": "local_ocr", "text": "Page 2"}])
    assert conflict and len(items) == 2 and sum(bool(b.get("alternative")) for b in items) == 1


def test_failures_retain_files_and_space_limit(client, monkeypatch):
    from citegrid import limits
    from citegrid.schemas import CiteGridError

    async def fail(*a, **kwargs):
        raise CiteGridError(503, "OCR_UNAVAILABLE", "missing")

    service = client.app.state.store.v2
    monkeypatch.setattr(service.ocr, "recognize", fail)
    content = raster()
    job = upload(client, content, mode="auto").json()
    state = wait(client, job["job_id"])
    assert state["status"] == "failed" and state["error"]["code"] == "OCR_UNAVAILABLE"
    assert client.get(f"{DOC}/{job['doc_id']}/file").content == content
    monkeypatch.setattr(limits, "MAX_SESSION_BYTES", len(content) + 1)
    assert upload(client, content).status_code == 413
    assert service.reserved == len(content)
    assert len(service.items) == 1
    monkeypatch.setenv("CITEGRID_MAX_UPLOAD_MB", "0.000001")
    assert upload(client, content).json()["error"]["code"] == "FILE_TOO_LARGE"


def test_merge_interrupt_leaves_no_asset(client, monkeypatch):
    import citegrid.documents as mod

    a, b = (finish(client, upload(client, raster(), idx=i)) for i in range(2))
    service = client.app.state.store.v2
    reserved = service.reserved
    old = mod.copy_asset

    def delayed(path, dest):
        time.sleep(0.1)
        old(path, dest)

    monkeypatch.setattr(mod, "copy_asset", delayed)
    payload = dict(
        filename="pages",
        sources=[dict(doc_id=d["doc_id"], revision=d["revision"], pages=[1]) for d in (a, b)],
        request_id="merge",
        import_batch_id="new",
        import_index=0,
        queue_order=12,
    )
    job = client.post(DOC + "/merge", json=payload).json()
    client.delete(f"{API}/jobs/{job['job_id']}", headers={"X-Request-ID": "stop"})
    assert wait(client, job["job_id"])["status"] == "cancelled"
    assert len(service.items) == 2 and service.reserved == reserved
    assert not (service.owner.temp_dir / job["doc_id"]).exists()


def test_retry_stages_until_apply_and_undo_uses_new_revision(client, monkeypatch):
    async def read(*args, **kwargs):
        return [dict(text="0007", score=0.93, quad=[[10, 10], [58, 10], [58, 32], [10, 32]])]

    service = client.app.state.store.v2
    monkeypatch.setattr(service.ocr, "recognize", read)
    d = finish(client, upload(client, raster()))
    root = f"{DOC}/{d['doc_id']}"
    rec = root + "/recognitions"
    params = dict(
        request_id="retry",
        base_revision=d["revision"],
        targets=[dict(page=1)],
        provider="local",
        mode="force",
    )
    r = client.post(rec, json=params)
    assert r.status_code == 202
    j = wait(client, r.json()["job_id"])
    assert j["status"] == "succeeded" and j["candidate"] == "staged"
    region = j["result"]["regions"][0]
    assert region["blocks"][0]["text"] == "0007"
    assert client.get(root).json()["blocks"] == []
    apply = rec + "/" + j["job_id"] + "/apply"
    body = dict(region_ids=[region["region_id"]], base_revision=d["revision"], request_id="use")
    changed = client.post(apply, json=body).json()
    assert changed["revision"] == d["revision"] + 1
    assert client.post(apply, json=body).json() == changed
    assert client.get(API + "/requests/use").json()["receipt"] == changed
    assert client.get(root).json()["blocks"][0]["text"] == "0007"
    assert client.post(rec, json={**params, "request_id": "old"}).status_code == 409
    undo = dict(undo_id=changed["undo_id"], base_revision=changed["revision"], request_id="undo")
    restored = client.post(rec + "/undo", json=undo).json()
    assert restored["revision"] == changed["revision"] + 1
    assert client.get(root).json()["blocks"] == []
    assert client.post(rec + "/undo", json={**undo, "request_id": "again"}).status_code == 409
