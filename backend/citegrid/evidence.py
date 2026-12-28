"""Cell evidence shared by spatial and semantic extraction. No guessed character positions."""

from __future__ import annotations

import math
import re
import unicodedata
from datetime import datetime
from decimal import Decimal, InvalidOperation

from citegrid.geometry import area, bounds, center, inside, intersect
from citegrid.schemas_v2 import Definition

NUMBER = re.compile(
    r"(?P<left>[-+])?\s*(?:(?:RMB|CNY|USD|EUR|GBP|HKD|[$¥€£])\s*)?(?P<right>[-+])?"
    r"(?P<digits>(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?)\s*(?:元)?",
    re.I,
)
DATE = re.compile(
    r"(\d{4})[-/.年](\d{1,2})(?:[-/.月](\d{1,2})日?|月)?"
    r"(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?"
)
MACHINE_TYPES = {"local_ocr", "remote_ocr"}


def canonical(text):
    return " ".join(unicodedata.normalize("NFKC", str(text)).casefold().split())


def compact(text):
    return "".join(canonical(text).split())


def parse_number(raw):
    if raw is None or isinstance(raw, bool):
        return None
    normalized = unicodedata.normalize("NFKC", str(raw)).strip().replace("−", "-")
    m = NUMBER.fullmatch(normalized)
    if not m or m["left"] and m["right"] or len(m["digits"]) > 256:
        return None
    try:
        n = Decimal((m["left"] or m["right"] or "") + m["digits"].replace(",", ""))
        if abs(n) > 2**53 - 1:
            return None
        # Reject numbers that would change after crossing the JSON / JavaScript boundary.
        result = int(n) if n == n.to_integral_value() else float(n)
        return result if Decimal(str(result)) == n else None
    except (InvalidOperation, OverflowError, ValueError):
        return None


def parse_date(text):
    m = DATE.fullmatch(canonical(text).upper())
    if not m or not m[3] and m[4]:
        return None
    parts = [int(x) for x in m.groups() if x is not None]
    try:
        datetime(*parts) if len(parts) > 2 else datetime(*parts, 1)
    except (ValueError, OverflowError):
        return None
    return tuple(parts)


def equivalent_value(kind, value, text):
    if value is None:
        return False
    if kind == "Number":
        n = parse_number(text)
        return n is not None and n == parse_number(value)
    if kind == "Date":
        date = parse_date(text)
        return bool(date and date == parse_date(value))
    if kind == "List":
        return isinstance(value, list) and [canonical(x) for x in value] == [
            canonical(x) for x in text.splitlines()
        ]
    return canonical(value) == canonical(text)


def corners(box):
    l, t, r, b = box
    return [(l, t), (r, t), (r, b), (l, b)]


def polygon_area(points):
    if len(points) < 3:
        return 0.0
    x0, y0 = points[0]
    return (
        abs(
            math.fsum(
                (a[0] - x0) * (b[1] - y0) - (a[1] - y0) * (b[0] - x0)
                for a, b in zip(points[1:-1], points[2:])
            )
        )
        * 0.5
    )


def intersects_column(quad, box):
    """Clip the actual polygon to the cell. Mere contact has zero area."""
    points = quad
    for i, edge in enumerate(box):
        if not points:
            return False
        axis = i % 2
        sign = 1 if i < 2 else -1
        clipped = []
        prev = points[-1]
        for p in points:
            out = sign * (p[axis] - edge) < 0
            if out != (sign * (prev[axis] - edge) < 0):
                fraction = (edge - prev[axis]) / (p[axis] - prev[axis])
                clipped.append(tuple(a + (b - a) * fraction for a, b in zip(prev, p)))
            if not out:
                clipped.append(p)
            prev = p
        points = clipped
    return polygon_area(points) > 1e-16


def intersects(block, box):
    if not area(intersect(block["bbox"], box)):
        return False
    return not block.get("quad") or intersects_column(block["quad"], box)


def reference(block, page):
    ref = {
        k: block[k]
        for k in (
            "text",
            "bbox",
            "quad",
            "span",
            "source",
            "ocr_confidence",
            "evidence_id",
            "parent_block_ids",
        )
        if block.get(k) is not None
    }
    return dict(ref, block_id=block.get("block_id"), page=page.page, text_revision=page.text_revision)


def units(block):
    """Reliable units in source order, covering every non-space code point exactly once."""
    text = block["text"]
    chars = block.get("chars")
    if chars and len(chars) == len(text):
        result = [(i, i + 1, b, None) for i, b in enumerate(chars) if not text[i].isspace()]
        if result and all(b and area(b) > 0 for _, _, b, _ in result):
            return result
    words = block.get("words")
    if not words:
        return []
    cursor = 0
    result = []
    for w in words:
        start = text.find(w["text"], cursor)
        if start < 0 or text[cursor:start].strip() or not w["text"].strip() or not area(w["bbox"]):
            return []
        end = start + len(w["text"])
        if w.get("span") and (start, end) != tuple(w["span"]):
            return []
        if not inside(block["bbox"], *center(w["bbox"])):
            return []
        result.append((start, end, w["bbox"], w.get("quad")))
        cursor = end
    return result if not text[cursor:].strip() else []


def fragment(block, selected):
    start = selected[0][0]
    end = selected[-1][1]
    offset = block.get("span", (0, 0))[0]
    part = {k: v for k, v in block.items() if k not in ("chars", "words", "quad", "span")}
    return dict(
        part,
        text=block["text"][start:end],
        bbox=bounds(b for _, _, b, _ in selected),
        span=(start + offset, end + offset),
    )


def clipped_text(block, box):
    """A fixed rectangle may contain a substring, but never a proportional slice."""
    if not intersects(block, box):
        return None
    items = units(block)
    if items:
        selected = [i for i, (_, _, b, _) in enumerate(items) if inside(box, *center(b))]
        if not selected or len(selected) != selected[-1] - selected[0] + 1:
            return None
        if len(selected) < len(items):
            return fragment(block, [items[i] for i in selected])
    l, t, r, b = block["bbox"]
    if inside(box, *center(block["bbox"])) and (
        items
        or (min(r, box[2]) - max(l, box[0])) >= 0.965 * (r - l)
        and (min(b, box[3]) - max(t, box[1])) >= 0.5 * (b - t)
    ):
        return block
    return None


def split_columns(block, columns):
    """Return pieces mapped to column keys, or the set needing independent evidence."""
    affected = [k for k, box in columns.items() if intersects(block, box)]
    if not affected:
        return {}, set()
    if len(affected) == 1:
        k = affected[0]
        left, _, right, _ = columns[k]
        if left - 1e-9 <= block["bbox"][0] and right + 1e-9 >= block["bbox"][2]:
            return {k: block}, set()
    parts = units(block)
    if not parts:
        return {}, set(affected)
    assigned = {}
    last = None
    for item in parts:
        _, _, box, quad = item
        matches = [k for k in affected if intersects_column(quad or corners(box), columns[k])]
        if (
            len(matches) != 1
            or not columns[matches[0]][0] - 1e-9 <= box[0] < box[2] <= columns[matches[0]][2] + 1e-9
        ):
            return {}, set(affected)
        k = matches[0]
        if last is not None and k != last and (k in assigned or columns[k][0] < columns[last][0]):
            return {}, set(affected)
        last = k
        assigned.setdefault(k, []).append(item)
    return {k: fragment(block, pieces) for k, pieces in assigned.items()}, set()


def cell(
    field: Definition,
    refs=(),
    *,
    blocked=None,
    state=None,
    origin="fixed",
    predicted=None,
    model_score=None,
    codes=(),
):
    """Keep evidence checks, OCR reliability and model ratings independent."""
    refs = list(refs)
    issues = list(codes)
    text = ("\n" if field.type == "List" else " ").join(r.get("text", "") for r in refs).strip()
    if blocked:
        issues.append(blocked)
        value = None
        state = state or "blocked"
        refs = []
        evidence = "unverified"
    else:
        value = predicted
        if origin == "fixed":
            if field.type == "Number":
                value = parse_number(text)
                if text and value is None:
                    issues.append("INVALID_NUMBER")
                    state = "blocked"
            elif field.type == "List":
                value = [r["text"] for r in refs if r.get("text", "").strip()] or None
            else:
                value = text or None
        if (
            field.type in ("String", "Date")
            and origin == "fixed"
            and any(r["source"] in MACHINE_TYPES for r in refs)
        ):
            stamp = re.fullmatch(r"(\d{4}[-/]\d{2}[-/]\d{2})(\d{2}:\d{2}(?::\d{2})?)", text)
            if stamp and parse_date(" ".join(stamp.groups())):
                # Only the comparison text changes. The raw OCR characters stay in the reference.
                value = text = " ".join(stamp.groups())
                issues.append("DATETIME_NORMALIZED")
        if field.type == "Date" and value is not None and parse_date(value) is None:
            issues.append("INVALID_DATE")
        state = state or ("present" if value is not None else "not_found")
        if value is None:
            evidence = "missing" if not text else "mismatch"
        elif not text:
            evidence = "missing"
        elif equivalent_value(field.type, value, text):
            evidence = "matched"
        elif field.type == "String" and len(str(value)) >= 100:
            evidence = "unverified"
        elif field.type == "String" and canonical(value) in canonical(text):
            evidence = "partial"
        else:
            evidence = "mismatch"
        if value is not None and evidence != "matched":
            issues.append("EVIDENCE_" + evidence.upper())
        if value is None and field.required:
            issues.append("REQUIRED_MISSING")
    scores = [r.get("ocr_confidence") for r in refs if r["source"] in MACHINE_TYPES]
    minimum = min((s for s in scores if s is not None), default=None)
    if None in scores:
        issues.append("OCR_SCORE_UNKNOWN")
    if minimum is not None and minimum < 0.85:
        issues.append("OCR_LOW_CONFIDENCE")
    if model_score is not None and model_score < 0.8:
        issues.append("MODEL_LOW_CONFIDENCE")
    return dict(
        value=value,
        state=state,
        origin=origin,
        citations=refs,
        model_confidence=model_score,
        ocr_confidence=minimum,
        evidence_status=evidence,
        issues=list(dict.fromkeys(issues)),
        edited=False,
        source_edited=False,
        needs_review=bool(issues),
    )
