"""AC15 and AC30. Run the original v0.2.0 package in isolation, with no external HTTP."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]


def run() -> None:
    wheel = ROOT / "dist/citegrid-0.2.0-py3-none-any.whl"
    if not wheel.exists():
        raise SystemExit("Provide the original 0.2.0 wheel under dist/.")
    with tempfile.TemporaryDirectory() as temp, zipfile.ZipFile(wheel) as archive:
        archive.extractall(temp)
        sys.path.insert(0, temp)
        import citegrid
        from citegrid.app import create_app

        assert Path(citegrid.__file__).is_relative_to(temp)
        assert citegrid.__version__ == "0.2.0"
        sample = ROOT / "frontend/public/demo/invoice_saas_en.pdf"
        with TestClient(create_app()) as legacy:
            response = legacy.get("/api/v2/capabilities")
            assert response.status_code == 404
            pdf = legacy.post(
                "/api/documents", files={"file": (sample.name, sample.read_bytes(), "application/pdf")}
            )
            assert pdf.is_success and len(pdf.json()["blocks"]) == 41
            assert legacy.get("/api/documents").json()["doc_ids"] == [pdf.json()["doc_id"]]
            result = json.loads(
                subprocess.check_output(
                    ["node", "--experimental-strip-types", "tests/roundtrip-legacy.mjs"],
                    input=json.dumps(dict(status=response.status_code, pdf=pdf.json())).encode(),
                    cwd=ROOT / "frontend",
                )
            )
            output = legacy.post("/api/export", json=result["legacy"])
            assert output.is_success, output.text[:150]
            doc = output.json()[0]
            assert [doc["fields"][f]["value"] for f in ("order_no", "date", "total", "tags")] == [
                "0007",
                "2026-12-15",
                687,
                ["a", "b"],
            ]
            lists = [d for d in result["backup"] if len(d["rows"]) == 5]
            details = [d for d in result["backup"] if len(d["rows"]) == 3]
            assert len(lists) == 2 and len(details) == 1
            assert all(len(set(r["row_id"] for r in d["rows"])) == len(d["rows"]) for d in lists + details)
            assert all(sum(r["fields"]["amount"]["value"] for r in d["rows"]) == 926 for d in lists)
            assert details[0]["fields"]["order_no"]["value"] == "0007"
            assert sum(r["fields"]["amount"]["value"] for r in details[0]["rows"]) == 687
            print(
                "v0.2.0: capabilities 404, 41 PDF blocks, A 4 types. B 5+5, C 1+3 via local JSON. Legacy B/C writes blocked."
            )


if __name__ == "__main__":
    run()
