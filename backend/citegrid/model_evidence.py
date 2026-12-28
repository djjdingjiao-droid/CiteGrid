"""Validate the three model-controlled properties. Everything else comes from the local source."""

from __future__ import annotations

import math
import re
from collections import defaultdict

from citegrid.evidence import cell, parse_number


def source_id(ref):
    """Two pieces of a single original block must be independently addressable by the model."""
    if ref.get("evidence_id"):
        return ref["evidence_id"]
    span = ref.get("span")
    return ref["block_id"] + (f"@{span[0]}-{span[1]}" if span else "")


def visible(ref):
    return dict(
        id=source_id(ref), page=ref["page"], text=ref["text"], bbox=[round(v, 6) for v in ref["bbox"]]
    )


def ids(raw):
    if not isinstance(raw, dict):
        return []
    values = raw.get("source_block_ids", [])
    return values if isinstance(values, list) and all(isinstance(s, str) for s in values) else []


def typed_value(field, value):
    if value is None or isinstance(value, str) and not value.strip():
        return None
    if field.type == "Number":
        result = parse_number(value)
        if result is not None:
            return result
    elif field.type == "List":
        if isinstance(value, list) and all(isinstance(v, str) for v in value):
            return [v.strip() for v in value if v.strip()] or None
    elif isinstance(value, str):
        return value.strip()
    raise ValueError("Invalid field type")


def conflicting_numbers(raw, definitions):
    used = defaultdict(set)
    for k, field in definitions.items():
        if field.type == "Number":
            for ident in ids(raw.get(k)):
                used[ident].add(k)
    return set().union(*(v for v in used.values() if len(v) > 1))


def _single_number(text):
    """Permit a textual prefix such as 'Total: $3.00' but never concatenate independent digits."""
    if parse_number(text) is not None:
        return True
    # A native block often contains both a descriptive label and its amount. Do not
    # strip signs, digits, decimal points or arithmetic operators from the label.
    for boundary in re.finditer(r"[:：]|\s+", text):
        label = text[: boundary.start()]
        if (
            label.strip()
            and not re.search(r"[\d+−\-./,]", label)
            and parse_number(text[boundary.end() :]) is not None
        ):
            return True
    return False


def _score(raw):
    if (
        not isinstance(raw, (float, int))
        or isinstance(raw, bool)
        or not 0 <= raw <= 1
        or not math.isfinite(raw)
    ):
        return None
    return raw


def evaluate(field, raw, allowed, *, fixed=None, shared=False, ambiguous=()):
    """A raw value cannot introduce coordinates, verification, an ID or a score for OCR."""

    def blocked(code):
        return cell(field, origin="smart", blocked=code)

    if fixed and fixed["state"] in ("blocked", "unreadable") and "REGION_MISSING" not in fixed["issues"]:
        return {**fixed, "origin": "smart"}
    if not isinstance(raw, dict) or "value" not in raw:
        return blocked("INVALID_MODEL_VALUE")
    try:
        value = typed_value(field, raw["value"])
    except ValueError:
        return blocked("INVALID_MODEL_VALUE")
    identifiers = ids(raw)
    valid = (
        identifiers == raw.get("source_block_ids", [])
        and len(set(identifiers)) == len(identifiers)
        and all(ident in allowed for ident in identifiers)
    )
    score = _score(raw.get("confidence"))
    if field.type == "Number" and value is not None:
        # A successful geometric split is stronger than a joined value guessed from its parent.
        if (
            fixed
            and fixed["state"] == "present"
            and len(fixed["citations"]) == 1
            and (fixed["citations"][0].get("evidence_id") or fixed["citations"][0].get("span"))
            and (not valid or shared or fixed["value"] != value)
        ):
            return cell(
                field,
                fixed["citations"],
                origin="smart",
                predicted=fixed["value"],
                codes=["MODEL_DISAGREEMENT"],
                model_score=score,
            )
        if shared or len(identifiers) > 1 or set(identifiers).intersection(ambiguous):
            return blocked("COLUMN_CONFLICT")
    if not valid:
        return blocked("INVALID_CITATION")
    refs = [allowed[i] for i in identifiers]
    if field.type == "Number" and value is not None:
        if not refs:
            return blocked("EVIDENCE_MISSING")
        if not _single_number(refs[0]["text"]):
            return blocked("COLUMN_CONFLICT")
        if fixed and fixed["value"] != value:
            # A number cannot be supplied by a different row, a neighbouring column or the model alone.
            return blocked("EVIDENCE_MISMATCH")
    flags = []
    if value is not None and score is None:
        flags.append("MODEL_SCORE_UNKNOWN")
    if value is None and refs:
        flags.append("EVIDENCE_MISMATCH")
    return cell(
        field,
        refs,
        origin="smart",
        predicted=value,
        model_score=score if value is not None else None,
        codes=flags,
    )
