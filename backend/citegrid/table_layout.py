"""Page-coordinate row bands and local, editable column suggestions."""

from __future__ import annotations

import re
from dataclasses import dataclass
from io import BytesIO
from statistics import median

from PIL import Image
from pydantic import Field

from citegrid.evidence import compact, intersects, parse_number
from citegrid.geometry import FULL, area, bounds, center, inside, intersect
from citegrid.raster import render
from citegrid.recognition import pdf_scale
from citegrid.schemas import CiteGridError
from citegrid.schemas_v2 import Box, Contract, PageNumber, Revision


class LayoutRequest(Contract):
    base_revision: Revision
    page: PageNumber
    bbox: Box
    header_index: int | None = Field(default=None, ge=-1)


@dataclass
class Band:
    blocks: list[dict]
    bbox: tuple
    y: float
    height: float
    ambiguous: bool = False
    top: float = 0
    bottom: float = 1

    @property
    def text(self):
        return " ".join(b["text"] for b in self.blocks)

    def box(self, columns):
        return min(c[0] for c in columns.values()), self.top, max(c[2] for c in columns.values()), self.bottom


def usable(page):
    # A crossing parent is kept for provenance but is not a second row.
    return [b for b in page.blocks if not b.get("alternative") and not b.get("occluded")]


def height(block):
    b = block["bbox"]
    return b[3] - b[1]


def row_bands(blocks):
    if not blocks:
        return []
    typical = median(height(b) for b in blocks)
    groups = []

    def aligns(a, b):
        aa, bb = a["bbox"], b["bbox"]
        diff = abs(center(aa)[1] - center(bb)[1])
        return (
            diff <= typical * 0.5 and min(aa[3], bb[3]) - max(aa[1], bb[1]) >= min(height(a), height(b)) * 0.5
        )

    for block in sorted(blocks, key=lambda b: center(b["bbox"])[1]):
        if groups and aligns(groups[-1][0], block):
            groups[-1].append(block)
        else:
            groups.append([block])
    bands = []
    for group in groups:
        box = bounds(b["bbox"] for b in group)
        band = Band(
            sorted(group, key=lambda b: b["bbox"][0]),
            box,
            median(center(b["bbox"])[1] for b in group),
            median(height(b) for b in group),
        )
        if bands:
            # The final block in the preceding band might also fit this one.
            prev = bands[-1]
            if any(aligns(b, group[0]) for b in prev.blocks):
                prev.ambiguous = band.ambiguous = True
            prev.bottom = band.top = (prev.y + band.y) / 2
        bands.append(band)
    bands[0].top = max(0.0, bands[0].bbox[1] - 0.2 * bands[0].height)
    bands[-1].bottom = min(1.0, bands[-1].bbox[3] + 0.2 * bands[-1].height)
    return bands


def label_box(page, rule):
    anchor = rule.anchor
    a = anchor.bbox
    search = rule.search_bbox or intersect(FULL, (a[0] - 0.15, a[1] - 0.15, a[2] + 0.15, a[3] + 0.15))
    hits = []
    wanted = compact(anchor.text).rstrip(":")
    if not wanted:
        return None
    for line in row_bands([b for b in usable(page) if inside(search, *center(b["bbox"]))]):
        candidates = []
        for b in line.blocks:
            # Only whole words or a fully labelled prefix followed by a colon.
            words = b.get("words")
            if len(words or []) > 1 and compact("".join(w["text"] for w in words)) == compact(b["text"]):
                candidates.extend(words)
            elif b.get("chars") and (match := re.match(r"^(.{1,100}?[：:])", b["text"])):
                boxes = b["chars"][: match.end()]
                if boxes and all(boxes):
                    candidates.append(dict(text=match[0], bbox=bounds(boxes)))
            else:
                candidates.append(b)
        for i in range(len(candidates)):
            string = ""
            pieces = []
            for block in candidates[i:]:
                box = block["bbox"]
                if pieces and (box[0] - pieces[-1][2]) * page.width > 1.5 * line.height * page.height:
                    break
                pieces.append(box)
                string += compact(block["text"])
                if string.rstrip(":") == wanted:
                    hits.append(bounds(pieces))
                    break
                if not wanted.startswith(string):
                    break
    if len(hits) != 1:
        return None
    target = hits[0]
    sx, sy = center(a)
    tx, ty = center(target)
    scale = (target[3] - target[1]) / (a[3] - a[1])
    if max(abs(sx - tx), abs(sy - ty)) > 0.15 + 1e-9 or not 0.8 - 1e-9 <= scale <= 1.25 + 1e-9:
        return None
    l, t, r, b = rule.bbox
    box = tx + (l - sx) * scale, ty + (t - sy) * scale, tx + (r - sx) * scale, ty + (b - sy) * scale
    if min(box) < -1e-9 or max(box) > 1 + 1e-9:
        return None
    if (
        anchor.side == "right"
        and box[0] < target[2] - 1e-9
        or anchor.side == "below"
        and box[1] < target[3] - 1e-9
    ):
        return None
    return intersect(FULL, box)


def projection(page, box):
    """Projection of real ink. Use only for suggesting a gutter, never to infer text."""
    import numpy as np

    scale = pdf_scale(page)
    width, height = page.dimensions(scale)
    if (box[2] - box[0]) * width > 4096 or (box[3] - box[1]) * height > 3200:
        scale *= min(4096 / width / (box[2] - box[0]), 3200 / height / (box[3] - box[1]))
    if area(box) * page.width * page.height > 11_500_000 and page.unit == "px":
        return []
    try:
        frame = render(page, box, scale)
    except (CiteGridError, OSError, ValueError):
        return []
    with Image.open(BytesIO(frame.png)) as image:
        values = np.asarray(image.convert("L"))
    if min(values.shape) < 3 or frame.blank:
        return []
    bg = np.median(values)
    ink = (values < bg - 36) if bg > 120 else (values > bg + 36)
    ink[ink.mean(axis=1) > 0.65, :] = False
    ink[:, ink.mean(axis=0) > 0.78] = False
    dark = ink.any(axis=0)
    transitions = np.flatnonzero(np.diff(np.r_[True, dark, True].astype(np.int8)))
    l, _, r, _ = frame.transform.region
    size = dark.size
    return [
        (l + x * (r - l) / size, l + y * (r - l) / size)
        for x, y in zip(transitions[::2], transitions[1::2])
        if x and y < size
    ]


NUMERIC_LABEL = re.compile(
    r"数量|单价|金额|小计|总价|税额|合计|价格|费率|折扣|qty|quantity|amount|price|subtotal|total|cost|units?",
    re.I,
)
BASIC_LABEL = re.compile(
    r"(?:订单号|发票号|编号|收件人|总计|总额|姓名|日期|date|name|address|invoice|order(\s*id)?)\s*[:：]", re.I
)
ID_LABEL = re.compile(r"编号|号码?|电话|税号|code|\bid\b|\bno\.?|sku", re.I)
HEADER_LABEL = re.compile(
    r"订单|商品|编号|日期|时间|规格|名称|项目|数量|金额|单价|小计|产品|名称|品名|订单号|^id$|date|qty|amount|order|product|total|price|item|description|name|code|units?",
    re.I,
)


def sample_type(title, values):
    if ID_LABEL.search(title) or any(re.match(r"^0\d", v) for v in values):
        return "String"
    if NUMERIC_LABEL.fullmatch(title) or values and all(parse_number(v) is not None for v in values):
        return "Number"
    if values and all(re.fullmatch(r"\d{4}[-/.]\d{1,2}[-/.]\d{1,2}", v) for v in values):
        return "Date"
    return "String"


def _segments(band, gaps, threshold):
    """Split a merged heading only at a persistent physical gap or reliable word boundary."""
    parts = []
    for b in band.blocks:
        l, _, r, _ = b["bbox"]
        title = b["text"].strip()
        words = b.get("words") or []
        if len(words) > 1 and all(
            w["bbox"][0] - prev["bbox"][2] >= threshold for prev, w in zip(words, words[1:])
        ):
            parts.extend((w["bbox"][0], w["bbox"][2], w["text"], False) for w in words)
            continue
        known = list(NUMERIC_LABEL.finditer(title))
        glued = len(known) > 1 and compact("".join(m[0] for m in known)) == compact(title)
        min_gap = threshold * 0.52 if glued else threshold
        inside_gaps = [
            (a, z) for a, z in gaps if a - l > threshold and r - z > threshold and z - a >= min_gap
        ]
        if not inside_gaps:
            parts.append((l, r, title, glued))
            continue
        names = title.split()
        if glued:
            names = [m[0] for m in known]
        if len(names) != len(inside_gaps) + 1:
            names = [""] * (len(inside_gaps) + 1)
        for i, name in enumerate(names):
            parts.append(
                (
                    l if i == 0 else inside_gaps[i - 1][1],
                    r if i == len(names) - 1 else inside_gaps[i][0],
                    name,
                    True,
                )
            )
    return parts


def layout_hint(page, request):
    box = request.bbox
    blocks = [b for b in usable(page) if inside(box, *center(b["bbox"]))]
    bands = row_bands(blocks)
    if not bands:
        raise CiteGridError(422, "NO_TEXT_LAYER", "此区域暂无文字，请先识别或调整范围")
    indexes = [
        i
        for i, line in enumerate(bands[:6])
        if len(line.blocks) >= 2
        and any(HEADER_LABEL.search(b["text"]) for b in line.blocks)
        and not any(parse_number(b["text"]) is not None for b in line.blocks)
    ]
    header = request.header_index if request.header_index is not None else indexes[0] if indexes else -1
    if header >= len(bands):
        raise CiteGridError(422, "INVALID_REQUEST", "请选择当前范围内的表头行")
    body = bands[header + 1 :]
    seed = bands[header] if header >= 0 else max(bands[:30], key=lambda b: len(b.blocks))
    height_px = median(b.height for b in bands) * page.height
    sample = intersect(
        FULL,
        (
            box[0],
            max(box[1], seed.top if header >= 0 else bands[0].top),
            box[2],
            min(box[3], (body[15].bottom if len(body) > 15 else bands[-1].bottom)),
        ),
    )
    gaps = projection(page, sample) if area(sample) > 0 else []
    parts = _segments(seed, gaps, max(2.5, height_px * 0.165) / page.width)
    parts = [part for part in parts if part[0] < box[2] and part[1] > box[0]]
    if not parts:
        raise CiteGridError(422, "INVALID_REQUEST", "请扩大选区")
    edges = [box[0]]
    uncertain = False
    for a, b in zip(parts, parts[1:]):
        if a[1] > b[0]:
            uncertain = True
        edge = (a[1] + b[0]) / 2
        persistent = [
            (x, y)
            for x, y in gaps
            if x >= a[0] and y <= b[1] and x >= (a[0] + a[1]) / 2 and y <= (b[0] + b[1]) / 2
        ]
        if persistent:
            x, y = max(persistent, key=lambda p: p[1] - p[0])
            edge = (x + y) / 2
        if edges[-1] < edge < box[2]:
            edges.append(float(edge))
        else:
            uncertain = True
    edges.append(box[2])
    columns = []
    for i, (l, r) in enumerate(zip(edges, edges[1:])):
        _, _, title, split = parts[i]
        if header < 0:
            title = ""
        sample_values = []
        for line in body[:12]:
            contained = [b for b in line.blocks if l <= b["bbox"][0] and b["bbox"][2] <= r]
            if len(contained) == 1:
                sample_values.append(contained[0]["text"])
        uncertain |= split or not title
        c = max(l, min(r, (parts[i][0] + parts[i][1]) / 2))
        columns.append(
            dict(left=l, right=r, title=title, type=sample_type(title, sample_values), center=float(c))
        )
    spacings = [b.y - a.y for a, b in zip(body, body[1:])]
    step = median(spacings) if spacings else seed.height * 1.5
    repeated = (
        sum(
            sum(any(intersects(b, (c["left"], 0, c["right"], 1)) for b in line.blocks) for c in columns) >= 2
            for line in body
        )
        >= 2
    )
    outside = [
        b for b in usable(page) if not inside(box, *center(b["bbox"])) and BASIC_LABEL.search(b["text"])
    ]
    structure = ("master_detail" if outside else "records") if repeated else "single"
    return dict(
        structure=structure,
        columns=columns,
        header_index=header,
        needs_confirmation=bool(uncertain),
        line_height=step,
        estimated_rows=len(body),
        reason="fields_and_rows"
        if outside and repeated
        else "repeated_columns"
        if repeated
        else "limited_evidence",
        bands=[dict(text=line.text, bbox=line.bbox) for line in bands],
    )
