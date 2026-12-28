"""S10. Bridge the production TS batch runner to TestClient with real local OCR, no network.

Run with PYTHONPATH=backend .venv/bin/python scripts/verify_batch.py after npm ci.
"""

from __future__ import annotations

import argparse
import json
import socket
import subprocess
import sys
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
from threading import Lock
from unittest.mock import patch
from uuid import uuid4

import httpx
import openpyxl
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))
from citegrid.app import create_app
from citegrid.fixed_extractor import FixedReader
from citegrid.schemas import CiteGridError
from smart_stub import envelope
from smart_stub import reply as model_reply
from test_documents_v2 import API, DOC, finish, upload, wait
from test_fixed import assert_real_order, extract
from v03_samples import S9, s9


def run(smart=False):
    attempts = []

    def offline(event, args):
        if (
            event == "socket.getaddrinfo"
            or event == "socket.connect"
            and args[0].family in (socket.AF_INET, socket.AF_INET6)
        ):
            attempts.append(event)
            raise AssertionError("unexpected external access")

    sys.addaudithook(offline)
    with TestClient(create_app()) as client:
        pending = [
            upload(client, s9(start=i * 5), f"D{i + 1:02d}.png", mode="auto", idx=i) for i in range(20)
        ]
        wires = [finish(client, reply, 120) for reply in pending]
        by_id = {d["doc_id"]: i for i, d in enumerate(wires)}
        session_id = client.get(DOC).json()["session_id"]
        sample = extract(client, wires[0])
        assert_real_order(sample, 5)
        template = S9["template"]
        preset = dict(template, id="sample", template_revision=1)
        method = "smart" if smart else "fixed"
        config = (
            {
                "llm_config": {
                    "base_url": "https://test.invalid/v1",
                    "model": "fixture",
                    "api_key": "fake-test",
                }
            }
            if smart
            else {}
        )
        calls = []
        sent = Counter()
        original = FixedReader.read
        delivered = []

        async def faulty(reader):
            i = by_id[reader.doc.doc_id]
            sent[i] += 1
            if i in (18, 19) and sent[i] == 1:
                raise CiteGridError(503, "TEST_UPSTREAM_FAILED", "Injected first attempt")
            return await original(reader)

        async def simulated_model(transport, request):
            assert str(request.url) == "https://test.invalid/v1/chat/completions"
            data = json.loads(json.loads(await request.aread())["messages"][1]["content"])
            assert data["task"] == "extract" and not data["blocks"] and len(data["rows"]) == 5
            assert "20399.00" not in str(data)
            i = (int(data["rows"][0]["cells"]["order_no"][0]["text"]) - 7) // 5
            assert 1 <= i < 20
            sent[i] += 1
            if i in (18, 19) and sent[i] == 1:
                return httpx.Response(503, json={"error": "injected"})
            return httpx.Response(200, json=envelope(model_reply(data)))

        def serve(item):
            action = item.pop("action")
            if action == "start":
                return dict(session_id=session_id, wires=wires, preset=preset, sample=sample, method=method)
            if action == "extract":
                calls.append(item.copy())
                index = by_id[item["doc_id"]]
                assert index != 0
                res = client.post(
                    API + "/extract",
                    json=dict(item, template=template, template_revision=1, method=method, **config),
                )
                assert res.status_code == 202, res.text[:160]
                # Simulate a lost first response. Lookup only. Never repeat the POST.
                if index == 1:
                    receipt = client.get(API + "/requests/" + item["request_id"]).json()
                else:
                    receipt = res.json()
                job = wait(client, receipt["job_id"], 120)
                if not job.get("error"):
                    assert_real_order(job["result"], 5, start=5 * index)
                return job
            if action == "check":
                return client.get(API + "/requests/" + item["request_id"]).json()
            if action == "release":
                res = client.delete(API + "/jobs/" + item["job_id"], headers={"X-Request-ID": uuid4().hex})
                assert res.is_success
                return {}
            if action == "export":
                res = client.post(API + "/export", json=item["payload"])
                assert res.is_success, res.text[:240]
                rows = list(openpyxl.load_workbook(BytesIO(res.content))["Records"].values)
                assert len(rows) == 101
                assert [r[3] for r in rows[1:]] == [f"{7 + i:04d}" for i in range(100)]
                assert sum(r[-1] for r in rows[1:]) == 926 * 20
                delivered.extend(rows[1:])
                return {}
            raise AssertionError(action)

        lock = Lock()
        replacement = (
            patch.object(httpx.AsyncHTTPTransport, "handle_async_request", simulated_model)
            if smart
            else patch.object(FixedReader, "read", faulty)
        )
        with (
            replacement,
            ThreadPoolExecutor(3) as pool,
            subprocess.Popen(
                ["node", "--experimental-strip-types", "tests/roundtrip-batch.mjs"],
                cwd=ROOT / "frontend",
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                text=True,
            ) as node,
        ):

            def reply(item):
                seq = item.pop("seq")
                try:
                    data = serve(item)
                except BaseException as error:
                    with lock:
                        print(json.dumps(dict(seq=seq, error=str(error))), file=node.stdin, flush=True)
                    raise
                with lock:
                    print(json.dumps(dict(seq=seq, data=data)), file=node.stdin, flush=True)

            tasks = [pool.submit(reply, json.loads(line)) for line in node.stdout]
            for task in tasks:
                task.result()
            assert node.wait(15) == 0
        assert len(delivered) == 100
        assert len(calls) == len(set(c["request_id"] for c in calls)) == 21
        assert {by_id[c["doc_id"]] for c in calls[:19]} == set(range(1, 20))
        assert {by_id[c["doc_id"]] for c in calls[19:]} == {18, 19}
        assert [by_id[c["doc_id"]] for c in calls if c["intent"] == "preview"] == [1, 18]
        assert not attempts
        assert sent == Counter(list(range(1, 20)) + [18, 19])
        print(f"S10 {method} local OCR + TS + IndexedDB: 19 calls, 17 committed, 2 failed. Retry 2/2.")
        print("100 distinct row IDs, 0007..0106, workbook amount 18520. No external connections.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--smart", action="store_true", help="Run remote model failure and retry with an in-process stub"
    )
    run(parser.parse_args().smart)
