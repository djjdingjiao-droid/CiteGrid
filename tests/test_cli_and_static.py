"""Tests for CLI options/port fallback and static frontend serving."""

from __future__ import annotations

from pathlib import Path
import socket

from fastapi.testclient import TestClient
import pytest

from citegrid import cli
from citegrid.app import create_app


def test_find_available_port_skips_occupied_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as blocker:
        blocker.bind(("127.0.0.1", 0))
        blocker.listen(1)
        occupied_port = blocker.getsockname()[1]

        found = cli._find_available_port("127.0.0.1", occupied_port, max_tries=10)
        assert found != occupied_port
        assert occupied_port < found < occupied_port + 10


def test_find_available_port_raises_when_range_exhausted():
    sockets: list[socket.socket] = []
    try:
        s1 = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s1.bind(("127.0.0.1", 0))
        s1.listen(1)
        sockets.append(s1)
        port = s1.getsockname()[1]

        with pytest.raises(RuntimeError, match="无法在 127.0.0.1 上找到可用端口"):
            cli._find_available_port("127.0.0.1", port, max_tries=1)
    finally:
        for sock in sockets:
            sock.close()


def test_cli_default_flags_and_no_browser(monkeypatch: pytest.MonkeyPatch):
    captured: dict[str, object] = {}

    monkeypatch.setattr(cli, "_find_available_port", lambda host, port: port)
    monkeypatch.setattr(
        cli.uvicorn,
        "run",
        lambda app, host, port: captured.update({"app": app, "host": host, "port": port}),
    )

    def fail_open(_url: str) -> bool:
        raise AssertionError("webbrowser.open should not be called with --no-browser")

    monkeypatch.setattr(cli.webbrowser, "open", fail_open)

    cli.main(["--no-browser"])
    assert captured == {"app": "citegrid.app:app", "host": "127.0.0.1", "port": 8765}


def test_cli_warns_on_0_0_0_0_and_auto_increments_port(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
):
    captured: dict[str, object] = {}

    monkeypatch.setattr(cli, "_find_available_port", lambda host, port: port + 1)
    monkeypatch.setattr(
        cli.uvicorn,
        "run",
        lambda app, host, port: captured.update({"app": app, "host": host, "port": port}),
    )

    cli.main(["--host", "0.0.0.0", "--port", "9000", "--no-browser"])
    err = capsys.readouterr().err
    assert "安全警告" in err
    assert "0.0.0.0" in err
    assert captured == {"app": "citegrid.app:app", "host": "0.0.0.0", "port": 9001}


def test_cli_opens_browser_on_loopback_for_wildcard_host(monkeypatch: pytest.MonkeyPatch):
    opened: list[str] = []

    class ImmediateTimer:
        def __init__(self, _interval: float, fn):
            self.fn = fn
            self.daemon = False

        def start(self) -> None:
            opened.append("started")
            self.fn()

    monkeypatch.setattr(cli, "_find_available_port", lambda host, port: port)
    monkeypatch.setattr(cli.threading, "Timer", ImmediateTimer)
    monkeypatch.setattr(cli.webbrowser, "open", lambda url: opened.append(url) or True)
    monkeypatch.setattr(cli.uvicorn, "run", lambda *_args, **_kwargs: None)

    cli.main(["--host", "0.0.0.0", "--port", "8765"])
    assert opened == ["started", "http://127.0.0.1:8765"]


def test_static_hosting_serves_index_assets_and_preserves_api(tmp_path: Path):
    assets = tmp_path / "assets"
    assets.mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><html><body>CiteGrid UI</body></html>", encoding="utf-8")
    (assets / "pdf.worker.min.mjs").write_text("export default {};", encoding="utf-8")

    app = create_app(static_dir=tmp_path)
    with TestClient(app) as test_client:
        root_resp = test_client.get("/")
        assert root_resp.status_code == 200
        assert "CiteGrid UI" in root_resp.text

        worker_resp = test_client.get("/assets/pdf.worker.min.mjs")
        assert worker_resp.status_code == 200
        assert "javascript" in worker_resp.headers["content-type"]

        # API routes must still take precedence over StaticFiles mount
        api_resp = test_client.get("/api/templates")
        assert api_resp.status_code == 200
        assert [t["id"] for t in api_resp.json()["templates"]] == ["invoice", "paper", "resume"]

        # Missing assets return 404
        assert test_client.get("/assets/missing.js").status_code == 404
