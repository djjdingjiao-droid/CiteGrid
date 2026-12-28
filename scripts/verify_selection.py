"""S3. Read native and raster amounts, restore a selection and reopen the actual export bytes."""

from __future__ import annotations

import csv
import json
import subprocess
import sys
from io import BytesIO, StringIO
from pathlib import Path

import openpyxl
import pymupdf
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))
from citegrid.app import create_app
from PIL import Image, ImageDraw
from test_documents_v2 import finish, upload
from v03_samples import font, png, s9


def cases():
    yield s9(), "id.png", [0.014, 0.2, 0.14, 0.34], "0007", "String"
    with pymupdf.open() as pdf:
        p = pdf.new_page(width=600, height=250)
        p.insert_text((30, 91), "Amount due: 399.00", fontsize=22)
        x = 30 + pymupdf.get_text_length("Amount due: ", fontsize=22)
        yield pdf.tobytes(), "amount.pdf", [(x - 0.2) / 600, 0.25, 0.45, 0.42], "399.00", "Number"
    img = Image.new("RGB", (600, 250), "white")
    ImageDraw.Draw(img).text((180, 68), "399.00", anchor="lt", fill="black", font=font(22))
    yield png(img), "amount.png", [0.27, 0.20, 0.48, 0.42], "399.00", "Number"


def run():
    with TestClient(create_app()) as client:
        for source, filename, target, expected, field_type in cases():
            wire = finish(client, upload(client, source, filename, "auto"), 60)
            entries = json.loads(
                subprocess.check_output(
                    ["node", "--experimental-strip-types", "tests/roundtrip-pick.mjs"],
                    cwd=ROOT / "frontend",
                    input=json.dumps(
                        dict(wire=wire, target=target, expected=expected, type=field_type)
                    ).encode(),
                )
            )
            for item in entries:
                response = client.post("/api/v2/export", json=item["payload"])
                assert response.is_success, response.text[:280]
                kind = item["payload"]["format"]
                if kind == "json":
                    doc = response.json()
                    assert doc == json.loads(item["local"]), (doc, json.loads(item["local"]))
                    ref = doc["documents"][0]["fields"]["field"]["citations"][0]
                    assert ref["text"] == expected and ref["page"] == 1
                    if filename.endswith("pdf"):
                        assert ref["span"] == [12, 18]
                elif kind == "csv":
                    assert response.content.decode("utf8") == item["local"]
                    row = list(csv.reader(StringIO(item["local"])))[1]
                    assert row[1] == expected if field_type == "String" else float(row[1]) == float(expected)
                else:
                    book = openpyxl.load_workbook(BytesIO(response.content))
                    cell = book["CiteGrid"]["B2"]
                    assert cell.value == (expected if field_type == "String" else float(expected))
                    assert cell.data_type == ("s" if field_type == "String" else "n")
            print(filename, expected, "4 rotations + selection + restore + XLSX/CSV/JSON OK")


if __name__ == "__main__":
    run()
