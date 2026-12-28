"""Page routing, tile OCR and evidence coalescing in normalized page coordinates."""

from __future__ import annotations

import math
import unicodedata
from dataclasses import dataclass, field

from citegrid.geometry import (
    FULL,
    area,
    center,
    inside,
    overlap,
    remote_tiles,
    tiles,
    union_area,
)
from citegrid.raster import Page, native_page, render
from citegrid.schemas import CiteGridError

BODY_MARGIN = 0.08
MIN_BODY_CHARS = 16
LARGE_SCAN = 0.60
ILLUSTRATION = 0.05
BAD_CHAR_RATIO = 0.10
PDF_SCALE = 2.0


def warning(code, page, message, retryable=False):
    return dict(code=code, pages=[page], message=message, retryable=retryable)


def compact(text):
    return "".join(unicodedata.normalize("NFKC", text).casefold().split())


def suspicious(text):
    return sum(
        ch == "\ufffd" or unicodedata.category(ch) in ("Co", "Cn", "Cc") for ch in text
    ) > BAD_CHAR_RATIO * max(1, len(text))


def decide(native, images, drawings=False):
    """OCR only unsupported parts of the page. Headers alone never prove body coverage."""
    body = [b for b in native if BODY_MARGIN < center(b["bbox"])[1] < 1 - BODY_MARGIN]
    letters = "".join(compact(b["text"]) for b in body)
    if any(suspicious(b["text"]) for b in native):
        return "damaged_layer", [FULL]
    if not native:
        return ("scan", [FULL]) if images or drawings else ("blank", [])
    if len(letters) < MIN_BODY_CHARS and union_area(images) > LARGE_SCAN:
        return "sparse_layer", [FULL]
    regions = []
    for image in sorted(images, key=area, reverse=True):
        if area(image) < ILLUSTRATION or any(overlap(image, r) > 0.98 for r in regions):
            continue
        covered = [b for b in body if inside(image, *center(b["bbox"]))]
        if covered:
            # A single title across an entire scanned page does not describe its content.
            span = max(b["bbox"][3] for b in covered) - min(b["bbox"][1] for b in covered)
            count = sum(len(compact(b["text"])) for b in covered)
            if count >= MIN_BODY_CHARS and (span >= (image[3] - image[1]) * 0.25 or len(covered) >= 5):
                continue
        regions.append(image)
    return ("illustration", regions) if regions else ("native", [])


def order_blocks(blocks: list[dict]) -> list[dict]:
    lines = []
    for item in sorted(blocks, key=lambda x: center(x["bbox"])[1]):
        b = item["bbox"]
        if lines:
            first = lines[-1][0]["bbox"]
            if abs(center(first)[1] - center(b)[1]) <= 0.46 * max(first[3] - first[1], b[3] - b[1]):
                lines[-1].append(item)
                continue
        lines.append([item])
    return [b for row in lines for b in sorted(row, key=lambda x: x["bbox"][0])]


def coalesce(native, recognized):
    """Deduplicate only spatially aligned evidence. Keep disagreements for review."""
    result = list(native)
    conflict = False
    for incoming in recognized:
        b = incoming["bbox"]
        hit = False
        for i, old in enumerate(result):
            a = old["bbox"]
            if a[3] < b[1] or b[3] < a[1] or overlap(a, b) < 0.57:
                continue
            if old.get("tile") == incoming.get("tile") and old["source"] != "native":
                continue
            existing, new = compact(old["text"]), compact(incoming["text"])
            if existing == new or (old["source"] == "native" and new in existing):
                if old["source"] != "native" and _quality(incoming) > _quality(old):
                    result[i] = incoming
                hit = True
                break
            if old["source"] != "native" and (old.get("edge") or incoming.get("edge")):
                if existing in new or new in existing or max(_quality(old)[0], _quality(incoming)[0]):
                    if _quality(incoming) > _quality(old):
                        result[i] = incoming
                    hit = True
                    break
            if old["source"] == "native" and suspicious(old["text"]):
                result[i] = {**old, "alternative": True}
            else:
                incoming = {**incoming, "alternative": True}
            conflict = True
        if not hit:
            result.append(incoming)
    return order_blocks(result), conflict


def _quality(b):
    return (not b.get("edge"), b.get("ocr_confidence") or 0)


def _project(line, frame, page, tile_number, source):
    score = line.get("score")
    if not isinstance(line.get("text"), str) or not line["text"].strip():
        return None
    if score is not None and (not isinstance(score, (int, float)) or not 0 <= score <= 1):
        raise ValueError("Score")
    tr = frame.transform
    pos = tr.locate(line["quad"])
    box = pos["bbox"]
    edge = any(
        (abs(v - tr.region[i]) * (page.width if i % 2 == 0 else page.height)) < 5
        and tr.region[i] not in (0.0, 1.0)
        for i, v in enumerate(box)
    )
    words = []
    for word in line.get("words", ()):
        try:
            words.append(dict(text=word["text"], ocr_confidence=word.get("score"), **tr.locate(word["quad"])))
        except (KeyError, TypeError, ValueError):
            continue
    return dict(
        **pos,
        page=page.page,
        source=source,
        text=line["text"].strip(),
        words=words,
        ocr_confidence=score,
        tile=tile_number,
        edge=edge,
    )


@dataclass
class Reading:
    page: int
    blocks: list[dict] = field(default_factory=list)
    status: str = "ready"
    warnings: list[dict] = field(default_factory=list)
    reason: str = ""
    rotation: int = 0


def pdf_scale(page):
    # Limit extreme engineering sheets while preserving a sliced, explicitly
    # identified scan. Raster pages use the native pixel grid.
    return (
        min(
            PDF_SCALE,
            48_000 / max(page.width, page.height),
            math.sqrt(150_000_000 / (page.width * page.height)),
        )
        if page.unit == "pt"
        else 1.0
    )


def crop_scale(page, region):
    """Narrow crops often hold a single short price or identifier. Zoom only after cropping."""
    scale = pdf_scale(page)
    width, height = page.dimensions(scale)
    edge = max((region[2] - region[0]) * width, (region[3] - region[1]) * height)
    return scale * (3 if edge < 240 else 2 if edge < 640 else 1)


async def read_pixels(service, page, regions, job, *, rotation=0, adapter=None, pad=0, scale=None):
    scale = scale or pdf_scale(page)
    w, h = page.dimensions(scale)
    if any(round(b[0] * w) >= round(b[2] * w) or round(b[1] * h) >= round(b[3] * h) for b in regions):
        raise CiteGridError(422, "INVALID_REQUEST", "请扩大选区后重试")
    lines = []
    tile_number = 0
    nonblank = False
    for region in regions:
        parts = remote_tiles(region, w, h) if adapter is not None else tiles(region, w, h)
        for tile in parts:
            job.check()
            frame = await service.run(render, page, tile, scale, rotation, pad, adapter is not None)
            if frame.blank:
                continue
            job.check()
            nonblank = True
            provider = adapter or service.ocr
            options = {"size": frame.size} if adapter is not None else {}
            results = await provider.recognize(frame.png, cancelled=job.cancelled, **options)
            job.check()
            tile_number += 1
            try:
                for line in results:
                    block = _project(line, frame, page, tile_number, "remote_ocr" if adapter else "local_ocr")
                    if block is not None:
                        lines.append(block)
            except (ValueError, KeyError, TypeError, IndexError) as exc:
                raise CiteGridError(
                    502, "OCR_INVALID_RESPONSE", "识别返回的坐标或分数无效，可重试指定区域"
                ) from exc
    return lines, nonblank


async def read_page(service, page: Page, mode: str, job, *, region=FULL, rotation=0, adapter=None):
    job.check()
    reading = Reading(page.page, rotation=rotation)
    if mode == "preview":
        reading.status = "pending"
        reading.reason = "preview"
        return reading
    native = []
    regions = [region]
    reading.reason = "force" if mode == "force" else "image"
    if mode == "native" or mode == "auto" and page.unit == "pt" and region == FULL:
        native, images, drawings = await service.run(native_page, page)
        if mode == "native":
            if page.unit != "pt":
                raise CiteGridError(422, "UNSUPPORTED_FILE", "图片没有 PDF 原生文字层，请选择自动识别")
            reading.reason, regions = "native", []
            if not native and (images or drawings):
                reading.warnings.append(
                    warning("NO_TEXT_LAYER", page.page, "本页没有原生文字，可使用本地识别", True)
                )
                reading.status = "failed"
        else:
            reading.reason, regions = decide(native, images, drawings)

    if not regions:
        reading.blocks = native
        if not native and reading.status != "failed":
            reading.status = "blank"
            reading.warnings.append(warning("BLANK_PAGE", page.page, "空白页"))
        return reading
    try:
        local_crop = region != FULL and adapter is None
        zoom = crop_scale(page, region) if local_crop else pdf_scale(page)
        lines, nonblank = await read_pixels(
            service,
            page,
            regions,
            job,
            rotation=rotation,
            adapter=adapter,
            scale=zoom,
            pad=14 if local_crop else 0,
        )
    except CiteGridError as exc:
        if not native:
            raise
        reading.blocks = native
        reading.status = "failed"
        reading.warnings.append(warning(exc.code, page.page, exc.message, True))
        return reading
    reading.blocks, conflict = coalesce(native, lines)
    if conflict:
        reading.warnings.append(warning("TEXT_CONFLICT", page.page, "同一位置有不同读数，请回看原件", True))
    if not lines and nonblank:
        reading.warnings.append(
            warning("OCR_NO_TEXT", page.page, "图像有内容但未识别出文字，可调整方向或选区重试", True)
        )
        if not native or reading.reason in ("sparse_layer", "damaged_layer"):
            reading.status = "failed"
    if not nonblank and not native:
        reading.status = "blank"
        reading.warnings.append(warning("BLANK_PAGE", page.page, "空白页"))
    if reading.reason == "damaged_layer":
        reading.warnings.append(
            warning("DAMAGED_TEXT", page.page, "原生文字可能含乱码，请对照图片复核", True)
        )
    return reading
