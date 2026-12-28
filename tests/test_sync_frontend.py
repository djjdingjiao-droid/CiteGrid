"""Distribution boundary between the offline sample site and the installed workbench."""

import pytest

from scripts import sync_frontend as sync


@pytest.fixture
def build(tmp_path, monkeypatch):
    dist, static = tmp_path / "dist", tmp_path / "static"
    (dist / "assets").mkdir(parents=True)
    (dist / "demo").mkdir()
    static.mkdir()
    (static / "index.html").write_text("previous")
    (dist / "index.html").write_text('<html data-citegrid="local">')
    (dist / "demo" / "orders.png").write_bytes(b"sample")
    (dist / "assets" / "pdf.worker-test.mjs").write_text("worker")
    monkeypatch.setattr(sync, "DIST_DIR", dist)
    monkeypatch.setattr(sync, "STATIC_DIR", static)
    return dist, static


@pytest.mark.parametrize("bad", ["demo", "mixed", "worker", "copy"])
def test_wrong_build_keeps_previous_assets(build, bad, monkeypatch):
    dist, static = build
    if bad == "demo":
        (dist / "index.html").write_text('<html data-citegrid="demo">')
    elif bad == "mixed":
        (dist / "assets" / "demoOrders.js").write_text("sample")
    elif bad == "worker":
        (dist / "assets" / "pdf.worker-test.mjs").unlink()
    else:

        def fail_copy(*args):
            raise OSError("disk full")

        monkeypatch.setattr(sync.shutil, "copy2", fail_copy)
    with pytest.raises((OSError, ValueError)):
        sync.sync_dist_to_static()
    assert (static / "index.html").read_text() == "previous"


def test_local_build_excludes_sample_documents(build):
    dist, static = build
    count, _ = sync.sync_dist_to_static()
    assert count == 2
    assert not (static / "demo").exists()
    assert (static / "index.html").read_bytes() == (dist / "index.html").read_bytes()
    assert (static / "assets" / "pdf.worker-test.mjs").is_file()
    assert (static / ".gitkeep").is_file()
    assert sync.sync_dist_to_static(include_demo=True)[0] == 3
    assert (static / "demo" / "orders.png").read_bytes() == b"sample"
