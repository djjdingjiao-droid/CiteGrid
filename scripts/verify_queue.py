"""Thirty-document mixed import, cancellation, and resource cleanup. Synthetic inputs only."""

from __future__ import annotations

import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from time import perf_counter

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "backend"), str(ROOT / "tests")]

from citegrid.app import create_app
from test_documents_v2 import API, DOC, delete, upload, wait
from v03_samples import evaluation, s9, scans


def main():
    inputs = [
        evaluation("long", 0)[0],
        scans(footer=True),
        s9(),
        (ROOT / "frontend/public/demo/invoice_saas_en.pdf").read_bytes(),
        evaluation("screens", 1)[0],
        evaluation("mixed", 0)[0],
    ]
    with TestClient(create_app()) as client:
        service = client.app.state.store.v2
        folder = service.owner.temp_dir

        def add(i):
            index = i % len(inputs)
            if i > 0 and index == 0:
                index = 2
            ext = ".png" if index in (0, 2, 4) else ".pdf"
            r = upload(client, inputs[index], f"batch-{i:02}" + ext, "auto", idx=i)
            assert r.status_code == 202, r.text[:200]
            return r.json()

        start = perf_counter()
        with ThreadPoolExecutor(4) as pool:
            jobs = list(pool.map(add, range(30)))
        docs = client.get(DOC).json()["documents"]
        assert [d["import_index"] for d in docs] == list(range(30))
        print("uploaded", round(perf_counter() - start, 3), "s", service.reserved, "bytes", flush=True)
        stop = perf_counter()
        client.delete(f"{API}/jobs/{jobs[0]['job_id']}", headers={"X-Request-ID": "abort"})
        cancelled = wait(client, jobs[0]["job_id"], 60)
        assert cancelled["status"] == "cancelled" and cancelled["progress"]["skipped"] == 1, cancelled[
            "status"
        ]
        print("cancel", round(perf_counter() - stop, 3), "s", flush=True)
        for j in jobs[1:]:
            state = wait(client, j["job_id"], 180)
            assert state["status"] == "succeeded", str(state)[:300]
        print("29 ready", round(perf_counter() - start, 3), "s", service.ocr.calls, "inferences", flush=True)
        for i, d in enumerate(client.get(DOC).json()["documents"]):
            assert delete(client, d, "remove" + str(i)).status_code == 200
        assert not service.reserved and not service.items and not service.jobs.tasks
        assert not list(folder.iterdir())
        print("after deletion", service.reserved, "bytes", len(service.jobs.tasks), "active jobs")
    assert not folder.exists() and service.ocr.process is None
    if sys.platform != "win32":
        import resource

        for who in (resource.RUSAGE_SELF, resource.RUSAGE_CHILDREN):
            print(
                "peak MiB",
                round(resource.getrusage(who).ru_maxrss / (1024**2 if sys.platform == "darwin" else 1024), 2),
            )


if __name__ == "__main__":
    main()
