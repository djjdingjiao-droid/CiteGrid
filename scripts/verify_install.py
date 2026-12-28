"""Probe an installed CLI or a local Wheel via offline uvx. Uses only loopback and synthetic data."""

from __future__ import annotations

import argparse
import json
import os
import re
import signal
import socket
import subprocess
import sys
import tempfile
import time
from io import BytesIO
from pathlib import Path
from uuid import uuid4

import httpx
from openpyxl import load_workbook

ROOT = Path(__file__).resolve().parents[1]
API = "/api/v2"
VERSION = "0.3.0"


def job(client, response):
    assert response.status_code == 202, response.status_code
    key = response.json()["job_id"]
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        state = client.get(f"{API}/jobs/{key}").raise_for_status().json()
        if state["status"] in ("queued", "running"):
            time.sleep(0.03)
            continue
        assert state["status"] == "succeeded", state.get("error")
        return state
    raise TimeoutError("Job did not complete")


def verify(client, expected_version=VERSION):
    spec = client.get("/openapi.json").raise_for_status().json()
    assert spec["info"]["version"] == expected_version
    home = client.get("/").raise_for_status().text
    assert 'data-citegrid="local"' in home
    (script,) = re.findall(r'src="(/assets/[^"]+[.]js)"', home)
    js = client.get(script).raise_for_status().text
    worker = re.search(r"pdf[.]worker[^/ ]+?[.]mjs", js)
    assert worker and len(client.get("/assets/" + worker[0]).raise_for_status().content) > 100_000
    assert client.get("/demo/orders.png").status_code == 404
    templates = client.get("/api/templates").raise_for_status().json()["templates"]
    assert {t["id"] for t in templates} >= {"invoice", "paper", "resume"}
    caps = client.get(API + "/capabilities").raise_for_status().json()
    assert caps["local_ocr_ready"] and all(caps["features"].values())
    session = client.get(API + "/documents").json()["session_id"]
    src = ROOT / "frontend/public/demo"
    old = src / "invoice_saas_en.pdf"
    pdf = (
        client.post("/api/documents", files={"file": (old.name, old.read_bytes(), "application/pdf")})
        .raise_for_status()
        .json()
    )
    assert len(pdf["blocks"]) == 41
    sample = src / "orders.png"
    start = time.monotonic()
    scan = job(
        client,
        client.post(
            API + "/documents",
            files={"file": (sample.name, sample.read_bytes(), "image/png")},
            data=dict(
                request_id=uuid4().hex,
                recognition="auto",
                import_batch_id="preview",
                queue_order=1,
                import_index=0,
            ),
        ),
    )
    elapsed = time.monotonic() - start
    uri = API + "/documents/" + scan["doc_id"]
    doc = client.get(uri).raise_for_status().json()
    assert doc["status"] == "ready" and doc["blocks"]
    assert client.get(uri + "/pages/1/preview").raise_for_status().content.startswith(b"\x89PNG")
    s9 = json.loads((ROOT / "tests/fixtures/v03/records_5x2.json").read_text(encoding="utf8"))
    template = s9["template"]
    result = job(
        client,
        client.post(
            API + "/extract",
            json=dict(
                request_id=uuid4().hex,
                doc_id=doc["doc_id"],
                base_revision=doc["revision"],
                template_revision=1,
                method="fixed",
                intent="preview",
                template=template,
            ),
        ),
    )["result"]
    assert not result["partial"]
    data = [[r["fields"][f["key"]]["value"] for f in template["row_schema"]] for r in result["rows"]]
    assert data == s9["rows"]
    payload = subprocess.check_output(
        ["node", "--experimental-strip-types", "tests/roundtrip-wheel.mjs"],
        cwd=ROOT / "frontend",
        input=json.dumps(dict(doc=doc, session=session, template=template, candidate=result)).encode(),
    )
    xlsx = client.post(
        API + "/export", content=payload, headers={"Content-Type": "application/json"}
    ).raise_for_status()
    book = load_workbook(BytesIO(xlsx.content))
    assert book.sheetnames == ["Records"]
    rows = list(book.active.values)
    assert len(rows) == 6 and len(rows[0]) == 27
    assert [[r[col] for col in (3, 9, 15, 21)] for r in rows[1:]] == data
    assert len({r[2] for r in rows[1:]}) == 5 and sum(r[21] for r in rows[1:]) == 926
    print(
        f"v{expected_version}, 3 templates, worker, no demo, PDF 41 blocks, PNG cold job {elapsed:.3f}s, 5 rows × 4 values, Excel total 926"
    )


def run(args):
    if args.in_process:
        from fastapi.testclient import TestClient

        import citegrid
        from citegrid.app import create_app

        assert Path(citegrid.__file__).resolve().is_relative_to(Path(sys.prefix).resolve())
        with TestClient(create_app()) as client:
            verify(client, args.expected_version)
        return
    command = (
        [str(args.entry.resolve(strict=True))]
        if args.entry
        else [
            "uvx",
            "--offline",
            "--isolated",
            "--python",
            sys.executable,
            "--from",
            str(args.wheel.resolve(strict=True)),
            "citegrid",
        ]
    )
    with tempfile.TemporaryDirectory() as folder:
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        start = time.monotonic()
        proc = subprocess.Popen(
            [*command, "--no-browser", "--host", "127.0.0.1", "--port", str(port)],
            cwd=folder,
            start_new_session=True,
            stdout=subprocess.DEVNULL,
        )
        try:
            with httpx.Client(base_url=f"http://127.0.0.1:{port}", trust_env=False, timeout=15) as client:
                while proc.poll() is None and time.monotonic() - start < 60:
                    try:
                        client.get("/").raise_for_status()
                    except httpx.ConnectError:
                        time.sleep(0.05)
                        continue
                    print(f"CLI ready in {time.monotonic() - start:.3f}s")
                    verify(client, args.expected_version)
                    return
                raise RuntimeError(f"Startup failed (exit {proc.poll()})")
        finally:
            if proc.poll() is None:
                if os.name == "posix":
                    os.killpg(proc.pid, signal.SIGTERM)
                else:
                    proc.terminate()
                proc.wait(timeout=20)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--entry", type=Path, help="Path to citegrid in a fresh virtual environment")
    mode.add_argument("--wheel", type=Path, help="Local Wheel to launch with uvx")
    mode.add_argument("--in-process", action="store_true", help="Check the installed build without ports")
    parser.add_argument("--expected-version", default=VERSION, help="Expected installed version")
    run(parser.parse_args())
