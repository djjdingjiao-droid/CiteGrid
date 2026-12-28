"""Real CPU tests. No remote services, OCR fixture responses or network credentials."""

from test_documents_v2 import finish, upload
from v03_samples import ROOT, mixed, s9, scans


def test_offline_pages(client):
    runner = client.app.state.store.v2.ocr
    original = (ROOT / "frontend/public/demo/invoice_saas_en.pdf").read_bytes()
    native = finish(client, upload(client, original, "invoice.pdf", "auto"))
    dual = finish(client, upload(client, scans(overlay=True), "dual.pdf", "auto"))
    assert len(native["blocks"]) == len(dual["blocks"]) == 41
    assert not runner.started
    for chinese, footer in ((False, False), (False, True), (True, True)):
        name = "invoice_cn_electronics" if chinese else "invoice_saas_en"
        data = scans(name, footer=footer)
        result = finish(client, upload(client, data, name + ".pdf", "auto"), 100)
        lines = [b for b in result["blocks"] if not b.get("alternative")]
        assert sum("Page 1" in b["text"] for b in lines) == int(footer)
        price = "12800.00" if chinese else "4572.75"
        amount = [b for b in lines if price in b["text"].replace(",", "").replace("，", "").replace(" ", "")]
        assert len(amount) == 1, [b["text"] for b in lines]
        assert amount[0]["bbox"][1] > 0.4 and amount[0]["source"] == "local_ocr"
        assert result["pages"][0]["source"] == ("mixed" if footer else "local_ocr")
    assert runner.calls == 3
    doc = finish(client, upload(client, mixed(), "mixed.pdf", "auto"), 100)
    assert [p["source"] for p in doc["pages"]] == ["mixed", "local_ocr", "none"]
    assert doc["pages"][2]["status"] == "blank"
    assert runner.calls == 5
    assert sum(b["text"] == "CiteGrid Billing Summary" for b in doc["blocks"]) == 1
    assert {b["page"] for b in doc["blocks"] if "0010" in b["text"]} == {1, 2}
    assert not any(w["code"] == "NO_TEXT_LAYER" for w in doc["warnings"])
    image = finish(client, upload(client, s9(), "orders.png", "auto"), 60)
    assert len([b for b in image["blocks"] if "0007" in b["text"]]) == 1
    assert runner.calls == 6


def test_worker_opts_out_before_importing_inference_runtime(tmp_path):
    """Verify import order in an isolated interpreter with an empty HOME."""
    import os
    import subprocess
    import sys

    guard = """
import os
import sys
from citegrid.ocr.local import _engine, _offline
assert 'onnxruntime' not in sys.modules

def check(event, args):
    if event == "import" and args[0] == "onnxruntime":
        assert os.environ.get('ORT_DISABLE_TELEMETRY') == '1', 'late runtime opt-out'
    _offline(event, args)

sys.addaudithook(check)
assert _engine() is not None
assert 'onnxruntime' in sys.modules
"""
    env = dict(os.environ, HOME=str(tmp_path), PYTHONPATH=str(ROOT / "backend"), ORT_DISABLE_TELEMETRY="0")
    result = subprocess.run(
        [sys.executable, "-c", guard], cwd=tmp_path, env=env, capture_output=True, text=True, timeout=120
    )
    assert result.returncode == 0, result.stderr
    assert "Failed to persist telemetry" not in result.stderr


def test_reordered_image_set_keeps_highlight_bands_and_survives_original_removal(client):
    from test_documents_v2 import DOC, delete

    originals = [
        finish(client, upload(client, s9(start=n * 5), f"orders{n}.png", mode="auto", idx=n), 90)
        for n in range(3)
    ]
    ordered = [originals[2], originals[0], originals[1]]
    payload = dict(
        filename="sorted",
        request_id="merge-set",
        import_batch_id="sorted",
        import_index=0,
        queue_order=30,
        sources=[dict(doc_id=d["doc_id"], revision=d["revision"], pages=[1]) for d in ordered],
    )
    merged = finish(client, client.post(DOC + "/merge", json=payload))
    assert delete(client, originals[0]).status_code == 200
    after = client.get(f"{DOC}/{merged['doc_id']}").json()
    assert after["blocks"] == merged["blocks"]
    for page, source in enumerate(ordered, 1):
        copies = [b for b in after["blocks"] if b["page"] == page]
        assert copies and all(b["block_id"].startswith(f"P{page}V1B") for b in copies)
        assert [(b["bbox"], b["text"]) for b in copies] == [(b["bbox"], b["text"]) for b in source["blocks"]]
        assert client.get(f"{DOC}/{merged['doc_id']}/pages/{page}/preview").status_code == 200
    for source in originals[1:]:
        assert client.get(f"{DOC}/{source['doc_id']}").json()["blocks"] == source["blocks"]
