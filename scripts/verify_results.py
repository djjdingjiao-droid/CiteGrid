"""Bridge the browser result fixtures into the Python API, without seeding the app."""

from __future__ import annotations

import csv
import json
import subprocess
from io import BytesIO, StringIO
from pathlib import Path

import openpyxl
from citegrid.app import create_app
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]


def run():
    requests = json.loads(
        subprocess.check_output(
            ["node", "--experimental-strip-types", "tests/roundtrip.mjs"], cwd=ROOT / "frontend"
        )
    )
    with TestClient(create_app()) as client:
        for entry in requests:
            payload = entry["payload"]
            fmt = payload["format"]
            table = entry["template"] == "records_5x2"
            empty = entry["template"] == "master_empty"
            result = client.post("/api/v2/export", json=payload)
            assert result.is_success, result.text[:300]
            n = 10 if table else 0 if empty else 3
            if fmt == "json":
                response = result.json()
                assert response == json.loads(entry["local"])
                rows = [r for d in response["documents"] for r in d["rows"]]
                assert len(rows) == n
                if rows:
                    assert rows[0]["row_id"].endswith(":r2")
                    assert rows[0]["fields"]["amount"]["value"] == 399
                continue
            if fmt == "csv":
                body = result.content.decode("utf-8-sig")
                assert body == entry["local"].removeprefix("\ufeff")
                header, *rows = list(csv.reader(StringIO(body)))
                assert len(rows) == (n or 1)
                if empty:
                    assert rows[0][3:5] == ["empty", "0008"] and rows[0][header.index("main.合计")] == "0"
                continue
            wb = openpyxl.load_workbook(BytesIO(result.content))
            if not table:
                assert wb["Main"]["C2"].value == ("0008" if empty else "0007")
                assert wb["Main"]["C2"].data_type == "s"
            sheet = wb["Records" if table else "Details"]
            data = list(sheet.values)
            assert len(data) - 1 == n
            col = data[0].index("金额" if table else "小计")
            assert sum(r[col] for r in data[1:]) == (1852 if table else 0 if empty else 687)
            if n:
                assert data[1][2].endswith(":r2") and data[1][col] == 399
    print(f"{len(requests)} browser-to-API files checked, including offline CSV/JSON parity")


if __name__ == "__main__":
    run()
