"""Produce independently located evidence for ambiguous columns without editing the page."""

from __future__ import annotations

import math
from io import BytesIO

from PIL import Image

from citegrid.evidence import (
    compact,
    intersects,
    parse_number,
    reference,
    split_columns,
)
from citegrid.geometry import area, bounds, center, inside, intersect, pixels
from citegrid.jobs import new_id
from citegrid.raster import render
from citegrid.recognition import _project, crop_scale, order_blocks, pdf_scale
from citegrid.schemas import CiteGridError
from citegrid.table_layout import projection

BORDER = 14


def _validate_crop(frame):
    """A gutter through dark glyphs cannot safely delimit a number.

    Ignore solid table rules. Prefer review if it is unclear whether a character was cut.
    """
    with Image.open(BytesIO(frame.png)) as source:
        gray = source.convert("L")
    w, h = gray.size
    if min(w, h) <= 2 * BORDER:
        return False
    top = BORDER + 1
    bottom = h - BORDER - 1
    for x in (BORDER, w - BORDER - 1):
        if bottom <= top:
            return False
        edge = gray.crop((x, top, x + 1, bottom))
        ink = sum(edge.histogram()[:125]) / (bottom - top)
        if 0.035 < ink < 0.78:
            return False
    return True


class ColumnReader:
    def __init__(self, service, job):
        self.service = service
        self.job = job
        self.cache = {}
        self.rereads = 0

    async def _read(self, page, box):
        # Quantize at the source grid before zooming. Both neighbours use the
        # very same edge, even when their zoom factors differ.
        w, h = page.dimensions(pdf_scale(page))
        x, y, r, b = pixels(box, w, h)
        if r <= x or b <= y:
            raise ValueError("Empty crop")
        grid = x / w, y / h, r / w, b / h
        scale = crop_scale(page, grid)
        frame = await self.service.run(render, page, grid, scale, 0, BORDER)
        if frame.blank:
            return []
        if not _validate_crop(frame):
            raise ValueError("Clipped text")
        self.job.check()
        self.rereads += 1
        raw = await self.service.ocr.recognize(frame.png, cancelled=self.job.cancelled)
        self.job.check()
        lines = []
        for line in raw:
            if not line.get("text", "").strip():
                continue
            if not all(
                0 <= p[0] <= frame.size[0]
                and 0 <= p[1] <= frame.size[1]
                and math.isfinite(p[0])
                and math.isfinite(p[1])
                for p in line["quad"]
            ):
                raise ValueError("Out-of-frame text")
            part = _project(line, frame, page, 0, "local_ocr")
            if part is None:
                continue
            if not inside(box, *center(part["bbox"])):
                raise ValueError("Off-row text")
            # A crop may differ by half a source pixel from an unrounded UI edge.
            trimmed = intersect(part["bbox"], box)
            if not area(trimmed):
                raise ValueError("Off-column text")
            if part["bbox"] != trimmed:
                l, t, r, b = trimmed
                part.update(
                    bbox=trimmed, quad=[(min(r, max(l, x)), min(b, max(t, y))) for x, y in part["quad"]]
                )
            part["evidence_id"] = new_id("evidence")
            lines.append(part)
        if not lines:
            raise ValueError("Ink with no corresponding text")
        return order_blocks(lines)

    async def crop(self, page, box, parents):
        key = (page.page, page.text_revision, box)
        if key not in self.cache:
            try:
                self.cache[key] = await self._read(page, box)
            except (CiteGridError, ValueError, TypeError, IndexError, KeyError, OSError):
                self.cache[key] = None
        items = self.cache[key]
        if items is None:
            return None
        return [
            dict(
                b,
                parent_block_ids=list(
                    dict.fromkeys(parent["block_id"] for parent in parents if parent.get("block_id"))
                ),
            )
            for b in items
        ]

    async def ambiguous_numbers(self, page, boxes, direct, definitions):
        """A displaced divider may put both printed values inside one OCR box.

        Look for an interior gutter beside an otherwise empty numeric column.
        A gap is a reason to stop, never a reason to split a numeric string.
        """
        keys = sorted(boxes, key=lambda k: boxes[k][0])
        failed = set()
        for i, key in enumerate(keys):
            items = direct[key]
            if definitions[key].type != "Number" or len(items) != 1:
                continue
            item = items[0]
            if item.get("source") not in ("local_ocr", "remote_ocr") or item.get("evidence_id"):
                continue
            neighbours = [
                keys[j]
                for j in (i - 1, i + 1)
                if 0 <= j < len(keys) and definitions[keys[j]].type == "Number" and not direct[keys[j]]
            ]
            if not neighbours and len(keys) > 1:
                continue
            left, top, right, bottom = item["bbox"]
            h = (bottom - top) * page.height
            # Wide numeric OCR boxes with interior whitespace are suspicious.
            if (right - left) * page.width < 1.25 * h:
                continue
            self.job.check()
            gaps = await self.service.run(projection, page, item["bbox"])
            if any(
                (b - a) * page.width >= max(2.0, 0.25 * h)
                and min(a - left, right - b) * page.width >= 0.42 * h
                for a, b in gaps
            ):
                failed.update([key, *neighbours])
        return failed

    async def resolve(self, page, band, columns, definitions, *, heading=False):
        boxes = {k: (a, band.top, b, band.bottom) for k, (a, _, b, _) in columns.items()}
        direct = {k: [] for k in boxes}
        affected = set()
        parents = []
        for block in band.blocks:
            pieces, problems = split_columns(block, boxes)
            if problems:
                affected.update(problems)
                parents.append(block)
            for k, part in pieces.items():
                direct[k].append(part)
        if not heading:
            for k, items in direct.items():
                if definitions[k].type == "Number" and len(items) > 1:
                    affected.add(k)
                    parents.extend(items)
        if affected:
            parts = {}
            for k in columns:
                if k not in affected:
                    continue
                related = [b for b in band.blocks if intersects(b, boxes[k])]
                parts[k] = await self.crop(page, boxes[k], related)
            success = True
            for k, items in parts.items():
                if items is None or any(
                    intersects(b, other) for b in items for name, other in boxes.items() if k != name
                ):
                    success = False
                    continue
                if not heading and definitions[k].type == "Number" and items:
                    if len(items) != 1 or parse_number(items[0]["text"]) is None:
                        success = False
                    for parent in parents:
                        if compact(items[0]["text"]) != compact(parent["text"]):
                            continue
                        for name, other in parts.items():
                            if name == k or not other:
                                continue
                            # Small overlapping detector margins are common on otherwise
                            # independent words. Reject an unchanged merged reading.
                            if (
                                inside(parent["bbox"], *center(other[0]["bbox"]))
                                or len(parents) == 1
                                and compact(other[0]["text"]) == compact(parent["text"])
                            ):
                                success = False
            if not any(parts.values()):
                success = False
            if success:
                direct.update(parts)
                affected.clear()
            else:
                for k in affected:
                    direct[k] = []
        if not heading:
            unclear = await self.ambiguous_numbers(page, boxes, direct, definitions)
            affected.update(unclear)
            for k in unclear:
                direct[k] = []
        refs = {k: [reference(b, page) for b in items] for k, items in direct.items()}
        return refs, affected


def row_sources(fields):
    """Only accepted cell references may identify a candidate row."""
    found = {}
    for c in fields.values():
        for ref in c["citations"]:
            key = (ref["page"], ref.get("evidence_id") or ref["block_id"], tuple(ref.get("span", ())))
            found[key] = ref
    return list(found.values())


def ref_box(refs):
    return bounds(r["bbox"] for r in refs) if refs else None
