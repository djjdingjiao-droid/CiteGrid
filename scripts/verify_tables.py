"""Independent evaluation of row identity, exact cell values and locations on rendered inputs."""

import argparse
import json
import sys
import time
from collections import Counter
from copy import deepcopy
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))
sys.path.insert(0, str(ROOT / "backend"))
from citegrid.app import create_app
from test_documents_v2 import delete, finish, upload
from test_fixed import extract, matrix
from v03_samples import MANIFEST, S9, evaluation


def rule_for(answer):
    t = deepcopy(S9["template"])
    rule = t["regions"][0]
    w, h = answer["size"]
    rows = answer["rows"]
    head = None if answer["kind"] == "long" else answer["lines"][-len(rows) - 1]
    # Edges and centres are derived from the separately drawn reference boxes, never
    # from the page's OCR output. Keep the same rule for each language and layout.
    annotated = [head, *rows] if head else rows
    boundaries = [0.005]
    for i in range(3):
        right = max(row[i]["bbox"][2] for row in annotated)
        left = min(row[i + 1]["bbox"][0] for row in annotated)
        boundaries.append((right + left) / 2 / w)
    boundaries.append(0.995)
    step = (
        (rows[1][0]["bbox"][1] - rows[0][0]["bbox"][1])
        if len(rows) > 1
        else (rows[0][0]["bbox"][3] - rows[0][0]["bbox"][1]) * 1.5
    )
    rule.update(
        bbox=[0.005, 0, 0.995, 1],
        line_height=step / h,
        page_aspect=w / h,
        header=[v["text"] for v in head] if head else None,
    )
    for i, c in enumerate(rule["columns"]):
        c["x"] = [(v - 0.005) / 0.99 for v in boundaries[i : i + 2]]
        if head:
            l, _, r, _ = head[i]["bbox"]
            c["header_center"] = ((l + r) / 2 / w - 0.005) / 0.99
        else:
            c.pop("header_center", None)
    return t


def check_result(result, answer, t):
    actual = matrix(result, t)
    w, h = answer["size"]
    truth = {row[0]["text"]: row for row in answer["rows"]}
    used = set()
    counts = Counter(
        files=1,
        expected=len(truth),
        observed=len(actual),
        exact=0,
        mislocated=0,
        partial=int(result["partial"]),
    )
    for values, row in zip(actual, result["rows"]):
        ident = values[0]
        src = truth.get(ident)
        if not src or ident in used:
            continue
        used.add(ident)
        expected = [src[0]["text"], src[1]["text"], int(src[2]["text"]), float(src[3]["text"])]
        counts["aligned"] += 1
        counts["exact"] += int(values == expected)
        for label, cell in zip(src, t["row_schema"]):
            refs = row["fields"][cell["key"]]["citations"]
            l, y, r, b = label["bbox"]
            hit = False
            for ref in refs:
                left, top, right, bottom = ref["bbox"]
                hit |= (
                    ref["page"] == 1 and l <= (left + right) * w / 2 <= r and y <= (top + bottom) * h / 2 <= b
                )
            counts["mislocated"] += int(not hit)
            counts["cells"] += 1
    return counts


def run(out, small=False):
    all_results = {}
    with TestClient(create_app()) as client:
        for kind in ("screens", "scans", "mixed", "long"):
            acc = Counter()
            fail = []
            elapsed = 0
            rules = {}
            for i in range(
                min(2, MANIFEST["evaluation"][kind]["count"])
                if small
                else MANIFEST["evaluation"][kind]["count"]
            ):
                data, answer = evaluation(kind, i)
                t = rules.setdefault(i % 2, rule_for(answer))
                doc = finish(
                    client,
                    upload(client, data, kind + (".pdf" if data.startswith(b"%PDF") else ".png"), "auto"),
                    180,
                )
                start = time.monotonic()
                candidate = extract(client, doc, t)
                elapsed += time.monotonic() - start
                count = check_result(candidate, answer, t)
                acc.update(count)
                if count["expected"] != count["exact"] or count["mislocated"] or count["partial"]:
                    fail.append(
                        dict(index=i, counts=dict(count), issues=[v["code"] for v in candidate["issues"][:4]])
                    )
                assert delete(client, doc, key="remove_" + kind + str(i)).status_code == 200
            all_results[kind] = dict(
                counts=dict(acc),
                failures=fail,
                seconds=round(elapsed, 4),
                precision=acc["aligned"] / max(1, acc["observed"]),
                recall=acc["aligned"] / acc["expected"],
            )
            print(kind, dict(acc), fail[:1], flush=True)
            if out:
                Path(out).write_text(json.dumps(all_results, indent=2))
    if any(item["failures"] for item in all_results.values()):
        raise SystemExit(1)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output")
    parser.add_argument("--small", action="store_true")
    args = parser.parse_args()
    run(args.output, args.small)
