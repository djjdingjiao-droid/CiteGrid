"""Offline benchmark. Run with .venv/bin/python scripts/verify_ocr.py --output /tmp/measure.

Only generated input files are used. Answers are generated from the frozen manifest
and drawing coordinates before the service is called. Samples are never retried here.
"""

from __future__ import annotations

import json
import platform
import re
import sys
import unicodedata
from argparse import ArgumentParser
from datetime import date
from decimal import Decimal, InvalidOperation
from importlib.metadata import version
from math import ceil
from pathlib import Path
from time import perf_counter

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "backend"), str(ROOT / "tests")]

from citegrid.app import create_app
from citegrid.geometry import center
from test_documents_v2 import DOC, delete, upload, wait
from v03_samples import MANIFEST, evaluation


def distance(a, b):
    # Levenshtein using a bit per character position.
    if not a:
        return len(b)
    ones, score = (1 << len(a)) - 1, len(a)
    last = 1 << (score - 1)
    flags = {}
    for i, ch in enumerate(a):
        flags[ch] = flags.get(ch, 0) | (1 << i)
    pos, neg = ones, 0
    for ch in b:
        eq = flags.get(ch, 0)
        x = eq | neg
        d = (((eq & pos) + pos) ^ pos) | eq
        h = neg | ~(d | pos)
        m = pos & d
        if h & last:
            score += 1
        if m & last:
            score -= 1
        h = (h << 1) | 1
        pos = ((m << 1) | ~(x | h)) & ones
        neg = x & h
    return score


def equivalent(key, actual, expected):
    if key == "order_no":
        return actual == expected
    if key == "date":
        try:
            return date.fromisoformat(actual.replace("/", "-")) == date.fromisoformat(expected)
        except ValueError:
            return False
    if key == "amount":
        try:
            return bool(re.fullmatch(r"\d+(?:\.\d+)?", actual)) and Decimal(actual) == Decimal(expected)
        except InvalidOperation:
            return False
    return False


def normalized(s):
    return unicodedata.normalize("NFKC", s.replace("\r\n", "\n").replace("\r", "\n"))


def compare(doc, answer):
    w, h = answer["size"]
    blocks = [b for b in doc["blocks"] if not b.get("alternative")]
    out = " ".join(normalized(b["text"]) for b in blocks)
    target = " ".join(normalized(c["text"]) for line in answer["lines"] for c in line)
    actual = "".join(out.split())
    clean = "".join(target.split())
    hits = {"order_no": 0, "date": 0, "amount": 0}
    misses = []
    for row_index, row in enumerate(answer["rows"]):
        for key, cell in zip(answer["fields"], row):
            if key not in hits:
                continue
            l, t, r, b = cell["bbox"]
            candidates = [
                block
                for block in blocks
                if l - 2 <= center(block["bbox"])[0] * w <= r + 2
                and t - 3 <= center(block["bbox"])[1] * h <= b + 3
            ]
            if len(candidates) == 1 and equivalent(key, normalized(candidates[0]["text"]), cell["text"]):
                hits[key] += 1
            else:
                misses.append([row_index, key, cell["text"], [b["text"] for b in candidates]])
    return dict(
        **hits,
        rows=len(answer["rows"]),
        blocks=len(blocks),
        edits=distance(actual, clean),
        chars=len(clean),
        edits_spaces=distance(out, target),
        chars_spaces=len(target),
        misses=misses,
    )


def summary(records):
    total = {
        k: sum(s[k] for s in records)
        for k in (
            "order_no",
            "date",
            "amount",
            "rows",
            "edits",
            "chars",
            "edits_spaces",
            "chars_spaces",
            "blocks",
        )
    }
    times = sorted(s["seconds"] for s in records)
    return dict(
        n=len(records),
        **total,
        cer=total["edits"] / total["chars"],
        cer_spaces=total["edits_spaces"] / total["chars_spaces"],
        p95_s=times[ceil(0.95 * len(times)) - 1],
        mean_s=sum(times) / len(times),
        preview_p95_s=sorted(s["preview_s"] for s in records)[ceil(0.95 * len(times)) - 1],
    )


def measure(client, kind, i, folder=None, tag="run"):
    data, truth = evaluation(kind, i)
    ext = "pdf" if kind in ("scans", "mixed") else "png"
    name = f"{kind}-{i:02}"
    if folder:
        (folder / (name + ".truth.json")).write_text(json.dumps(truth, ensure_ascii=False), encoding="utf8")
    start = perf_counter()
    accepted = upload(client, data, f"{name}.{ext}", "auto")
    assert accepted.status_code == 202, accepted.text[:200]
    pointer = accepted.json()
    url = DOC + "/" + pointer["doc_id"]
    preview = client.get(url + "/pages/1/preview" if ext == "png" else url + "/file")
    assert preview.status_code == 200
    first = perf_counter() - start
    job = wait(client, pointer["job_id"], 900)
    doc = client.get(url).json()
    elapsed = perf_counter() - start
    result = dict(
        id=name,
        seconds=round(elapsed, 4),
        preview_s=round(first, 4),
        status=job["status"],
        **compare(doc, truth),
    )
    if folder:
        (folder / (name + ".recognized.json")).write_text(
            json.dumps(doc, ensure_ascii=False), encoding="utf8"
        )
    print(
        name,
        result["seconds"],
        result["blocks"],
        result["edits"],
        len(result["misses"]),
        job["status"],
        flush=True,
    )
    assert delete(client, doc, tag + name).status_code == 200
    return result


def main():
    parser = ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--only", choices=list(MANIFEST["evaluation"]), nargs="+")
    args = parser.parse_args()
    folder = args.output
    folder.mkdir(exist_ok=True, parents=True)
    report = dict(
        platform=platform.platform(),
        machine=platform.machine(),
        python=platform.python_version(),
        packages={
            p: version(p) for p in ("rapidocr", "onnxruntime", "opencv-python-headless", "pillow", "pymupdf")
        },
    )
    with TestClient(create_app()) as client:
        report["cold"] = measure(client, "screens", 0, tag="cold")
        for kind, spec in MANIFEST["evaluation"].items():
            if args.only and kind not in args.only:
                continue
            batch = [measure(client, kind, i, folder) for i in range(spec["count"])]
            report[kind] = summary(batch)
            print(report[kind], flush=True)
            (folder / (kind + ".json")).write_text(
                json.dumps(batch, ensure_ascii=False, indent=2), encoding="utf8"
            )
            (folder / "summary.json").write_text(json.dumps(report, indent=2), encoding="utf8")
        assert not client.app.state.store.v2.reserved
    if sys.platform != "win32":
        import resource

        for name, who in (("parent", resource.RUSAGE_SELF), ("children", resource.RUSAGE_CHILDREN)):
            report[name + "_max_rss_mib"] = round(
                resource.getrusage(who).ru_maxrss / (1024**2 if sys.platform == "darwin" else 1024), 2
            )
    (folder / "summary.json").write_text(json.dumps(report, indent=2), encoding="utf8")


if __name__ == "__main__":
    main()
