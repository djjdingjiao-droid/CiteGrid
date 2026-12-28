"""Trusted file identification, page metadata and bounded rendering off the event loop."""

from __future__ import annotations

import math
import re
import warnings
from dataclasses import dataclass, field
from io import BytesIO
from pathlib import Path

import pymupdf
from PIL import Image, ImageOps, UnidentifiedImageError

from citegrid import limits
from citegrid.geometry import (
    FULL,
    PixelMap,
    area,
    bounds,
    intersect,
    pixels,
    tiles,
)
from citegrid.schemas import CiteGridError

FORMATS = {
    "PDF": ("application/pdf", {"pdf"}),
    "PNG": ("image/png", {"png"}),
    "JPEG": ("image/jpeg", {"jpg", "jpeg"}),
    "BMP": ("image/bmp", {"bmp"}),
    "TIFF": ("image/tiff", {"tiff", "tif"}),
    "WEBP": ("image/webp", {"webp"}),
}
# Only advertise a decoder if the installed Pillow build has actually registered it.
Image.init()
for fmt in ("HEIF", "HEIC"):
    if fmt in Image.OPEN:
        FORMATS[fmt] = ("image/" + fmt.lower(), {"heif", "heic"})
MIME_ALIASES = {"image/jpg": "image/jpeg", "image/x-ms-bmp": "image/bmp", "image/tif": "image/tiff"}
PREVIEW_EDGE = 2048


def unsupported(message="文件格式不支持或内容已损坏，请重新导出为 PDF、PNG 或 JPEG"):
    return CiteGridError(422, "UNSUPPORTED_FILE", message)


def too_large(message="图片尺寸超限，请缩小图片或分开导入", **details):
    return CiteGridError(422, "IMAGE_LIMIT_EXCEEDED", message, **details)


def check_pixels(width, height):
    if (
        width <= 0
        or height <= 0
        or width * height > limits.MAX_FRAME_PIXELS
        or max(width, height) > limits.MAX_EDGE_PX
    ):
        raise too_large(
            width=width, height=height, max_pixels=limits.MAX_FRAME_PIXELS, max_edge=limits.MAX_EDGE_PX
        )


def check_type(filename, mime, fmt):
    if fmt not in FORMATS:
        raise unsupported()
    expected, exts = FORMATS[fmt]
    suffix = Path(filename).suffix.lower().lstrip(".")
    mime = (mime or "").lower().split(";")[0]
    if suffix not in exts or MIME_ALIASES.get(mime, mime) not in ("", "application/octet-stream", expected):
        raise unsupported("文件扩展名或类型与实际内容不符，请核对原文件")
    return expected


@dataclass
class Page:
    page: int
    width: float
    height: float
    path: Path
    frame: int
    unit: str
    filename: str
    source_page: int
    status: str = "pending"
    text_revision: int = 0
    blocks: list[dict] = field(default_factory=list)
    warnings: list[dict] = field(default_factory=list)
    reason: str = ""
    rotation: int = 0
    read_regions: list[tuple] = field(default_factory=list)

    def covers(self, box):
        if self.status in ("ready", "blank"):
            return True
        return any(
            l <= box[0] and t <= box[1] and r >= box[2] and b >= box[3] for l, t, r, b in self.read_regions
        )

    @property
    def source(self):
        sources = {b["source"] for b in self.blocks if not b.get("alternative")}
        return next(iter(sources)) if len(sources) == 1 else "mixed" if sources else "none"

    def dimensions(self, scale=1.0):
        return max(1, round(self.width * scale)), max(1, round(self.height * scale))

    def preview_boxes(self):
        width, height = self.dimensions()
        return list(tiles(FULL, width, height, overlap_px=0, size=PREVIEW_EDGE))

    def info(self):
        data = dict(
            page=self.page,
            width=self.width,
            height=self.height,
            unit=self.unit,
            status=self.status,
            text_revision=self.text_revision,
            source=self.source,
            reason=self.reason,
            rotation=self.rotation,
            source_filename=self.filename,
            source_page=self.source_page,
            warnings=self.warnings,
            read_regions=self.read_regions,
        )
        data["preview"] = (
            dict(kind="pdf")
            if self.unit == "pt"
            else dict(kind="tiles", tiles=self.preview_boxes(), scales=[0.5, 1])
        )
        return data


def inspect_file(path: Path, filename: str, mime: str):
    with path.open("rb") as f:
        header = f.read(1024)
    if header.lstrip().startswith(b"%PDF-"):
        content_type = check_type(filename, mime, "PDF")
        try:
            with pymupdf.open(path, filetype="pdf") as doc:
                if doc.needs_pass and not doc.authenticate(""):
                    raise CiteGridError(422, "PDF_PARSE_FAILED", "PDF 已加密，请先解密再导入")
                if not doc.is_pdf or not doc.page_count:
                    raise ValueError("Invalid PDF")
                if doc.page_count > limits.MAX_PAGES:
                    raise too_large(
                        "PDF 页数超限，请拆分后导入", pages=doc.page_count, limit=limits.MAX_PAGES
                    )
                pages = []
                for idx, page in enumerate(doc):
                    w, h = page.rect.width, page.rect.height
                    if not math.isfinite(w * h) or min(w, h) <= 0 or max(w, h) > 1_000_000:
                        raise ValueError("Page size")
                    pages.append(Page(idx + 1, w, h, path, idx, "pt", filename, idx + 1))
            return "pdf", content_type, pages
        except CiteGridError:
            raise
        except Exception as exc:
            raise CiteGridError(422, "PDF_PARSE_FAILED", "PDF 损坏或无法打开，请重新导出") from exc
    if Path(filename).suffix.lower() in (".heif", ".heic") and not FORMATS.keys() & {"HEIF", "HEIC"}:
        raise unsupported("此环境无法解码 HEIC，请转为 PNG 或 JPEG 后导入")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(path, formats=[x for x in FORMATS if x != "PDF"]) as im:
                content_type = check_type(filename, mime, im.format)
                check_pixels(*im.size)
                if im.format != "TIFF" and getattr(im, "is_animated", False):
                    raise unsupported("动画图片不受支持，请选择一帧导出为静态图片")
                im.verify()
            with Image.open(path) as im:
                pages = []
                idx = 0
                while True:
                    try:
                        im.seek(idx)
                    except EOFError:
                        break
                    if idx >= limits.MAX_PAGES:
                        raise too_large("图片页数超限，请拆分后导入", limit=limits.MAX_PAGES)
                    check_pixels(*im.size)
                    im.load()
                    w, h = im.size
                    if im.getexif().get(274, 1) in (5, 6, 7, 8):
                        w, h = h, w
                    check_pixels(w, h)
                    pages.append(Page(idx + 1, w, h, path, idx, "px", filename, idx + 1))
                    idx += 1
        if not pages:
            raise unsupported()
        return "image", content_type, pages
    except (Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
        raise too_large() from exc
    except CiteGridError:
        raise
    except (
        UnidentifiedImageError,
        OSError,
        ValueError,
        RuntimeError,
        SyntaxError,
        EOFError,
        OverflowError,
    ) as exc:
        raise unsupported() from exc


def _normalize_pdf(page, rect):
    rect = pymupdf.Rect(rect) * page.rotation_matrix
    rect.normalize()
    view = page.rect
    return intersect(
        FULL,
        (
            (rect.x0 - view.x0) / view.width,
            (rect.y0 - view.y0) / view.height,
            (rect.x1 - view.x0) / view.width,
            (rect.y1 - view.y0) / view.height,
        ),
    )


def native_page(page: Page):
    """Extract character geometry once, retaining the v1 reading order and line text."""
    if page.unit != "pt":
        return [], [FULL], False
    with pymupdf.open(page.path, filetype="pdf") as doc:
        p = doc[page.frame]
        raw = p.get_text("rawdict", flags=pymupdf.TEXTFLAGS_RAWDICT & ~pymupdf.TEXT_PRESERVE_IMAGES)
        native = []
        for block in raw.get("blocks", []):
            for line in block.get("lines", []):
                chars = [
                    (ch["c"], _normalize_pdf(p, ch["bbox"]))
                    for span in line["spans"]
                    for ch in span["chars"]
                    if ch["c"] != "\0"
                ]
                text = "".join(c for c, _ in chars)
                chars = chars[len(text) - len(text.lstrip()) : len(text.rstrip())]
                text = text.strip()
                if not text:
                    continue
                char_boxes = [b if area(b) else None for c, b in chars for _ in c]
                valid = [b for b in char_boxes if b]
                if not valid:
                    continue
                words = []
                for match in re.finditer(r"\S+", text):
                    sub = [b for b in char_boxes[match.start() : match.end()] if b]
                    if sub:
                        words.append(dict(text=match.group(), bbox=bounds(sub), span=match.span()))
                native.append(
                    dict(
                        text=text,
                        page=page.page,
                        source="native",
                        bbox=bounds(valid),
                        chars=char_boxes,
                        words=words,
                        ocr_confidence=None,
                    )
                )
        images = [_normalize_pdf(p, info["bbox"]) for info in p.get_image_info()]
        images = [b for b in images if area(b)]
        # Thousands of small image fragments can also describe a scanned page.
        if len(images) > 512:
            images = [bounds(images)]
        drawings = not images and not native and bool(p.get_bboxlog())
    ordered = []
    row = []
    for line in sorted(native, key=lambda b: (round(b["bbox"][1], 4), b["bbox"][0])):
        if row and round(line["bbox"][1], 4) - round(row[0]["bbox"][1], 4) >= 0.003:
            ordered.extend(sorted(row, key=lambda b: b["bbox"][0]))
            row.clear()
        row.append(line)
    ordered.extend(sorted(row, key=lambda b: b["bbox"][0]))
    return ordered, images, drawings


@dataclass
class Raster:
    png: bytes
    transform: PixelMap
    blank: bool
    size: tuple[int, int]


def render(page: Page, region=FULL, scale=1.0, rotation=0, pad=0, strict=False):
    """Only the bounded tile enters the OCR worker or a remote adapter."""
    if not page.path.is_file():
        raise CiteGridError(404, "DOC_NOT_FOUND", "原件已删除，请重新导入")
    w, h = page.dimensions(scale)
    l, t, r, b = pixels(region, w, h)
    if l >= r or t >= b or (r - l + pad * 2) * (b - t + pad * 2) > limits.MAX_RENDER_PIXELS:
        raise too_large("渲染区域超出限制，请调整选区", limit=limits.MAX_RENDER_PIXELS)
    actual = (l / w, t / h, r / w, b / h)
    if page.unit == "pt":
        with pymupdf.open(page.path, filetype="pdf") as doc:
            pdf = doc[page.frame]
            matrix = pymupdf.Matrix(w / page.width, h / page.height)
            clip = pymupdf.Rect(l, t, r, b) * ~matrix
            pix = pdf.get_pixmap(matrix=matrix, clip=clip, alpha=False, colorspace=pymupdf.csRGB)
            im = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
            if (pix.x, pix.y, pix.width, pix.height) != (l, t, r - l, b - t):
                im = im.crop((l - pix.x, t - pix.y, r - pix.x, b - pix.y))
    else:
        with Image.open(page.path) as src:
            src.seek(page.frame)
            check_pixels(*src.size)
            src.load()
            if src.getexif().get(274, 1) != 1:
                ImageOps.exif_transpose(src, in_place=True)
            if src.size != (page.width, page.height):
                raise unsupported("图片尺寸发生变化，请重新导入")
            left, top, right, bottom = pixels(region, *src.size)
            if strict:
                # User-confirmed external crops must never include neighbouring pixels.
                left, top = math.ceil(region[0] * src.width - 1e-8), math.ceil(region[1] * src.height - 1e-8)
                right, bottom = (
                    math.floor(region[2] * src.width + 1e-8),
                    math.floor(region[3] * src.height + 1e-8),
                )
            if left >= right or top >= bottom or (right - left) * (bottom - top) > limits.MAX_RENDER_PIXELS:
                raise too_large("请调整选区大小")
            actual = (left / src.width, top / src.height, right / src.width, bottom / src.height)
            tile = src.crop((left, top, right, bottom))
            if "A" in tile.getbands() or "transparency" in tile.info:
                overlay = tile.convert("RGBA")
                tile = Image.new("RGB", overlay.size, "white")
                tile.paste(overlay, mask=overlay.getchannel("A"))
            im = tile.convert("RGB")
            if im.size != (r - l, b - t) and not strict:
                im = im.resize((r - l, b - t), Image.Resampling.LANCZOS)
    transform = PixelMap(actual, *im.size, rotation, pad)
    extrema = im.convert("L").getextrema()
    blank = extrema[1] - extrema[0] < 3
    if rotation:
        im = im.transpose(
            {90: Image.Transpose.ROTATE_270, 180: Image.Transpose.ROTATE_180, 270: Image.Transpose.ROTATE_90}[
                rotation
            ]
        )
    if pad:
        im = ImageOps.expand(im, border=pad, fill="white")
    if im.width * im.height > limits.MAX_RENDER_PIXELS:
        raise too_large()
    im.info.clear()
    with BytesIO() as buffer:
        im.save(buffer, "PNG", compress_level=2)
        return Raster(buffer.getvalue(), transform, blank, im.size)
