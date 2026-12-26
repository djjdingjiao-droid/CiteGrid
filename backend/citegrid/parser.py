"""PyMuPDF deterministic line-level parser with CropBox & rotation alignment."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import time

import pymupdf

from citegrid.schemas import BBox, Block, CiteGridError, PageDimension, WarningItem

SAME_LINE_Y_TOLERANCE = 0.003


@dataclass(slots=True)
class ParsedPdfResult:
    page_count: int
    parse_ms: int
    pages: list[PageDimension]
    blocks: list[Block]
    warnings: list[WarningItem]


def _clamp01_round(val: float) -> float:
    return round(min(1.0, max(0.0, val)), 4)


def normalize_bbox(
    raw_bbox: tuple[float, float, float, float],
    rect_x0: float,
    rect_y0: float,
    rect_width: float,
    rect_height: float,
) -> BBox:
    """Normalize PDF page coordinates to [0.0, 1.0] subtracting CropBox/rect origin offset."""
    x0, y0, x1, y1 = raw_bbox
    rx0, rx1 = (x0, x1) if x0 <= x1 else (x1, x0)
    ry0, ry1 = (y0, y1) if y0 <= y1 else (y1, y0)

    nx0 = _clamp01_round((rx0 - rect_x0) / rect_width)
    ny0 = _clamp01_round((ry0 - rect_y0) / rect_height)
    nx1 = _clamp01_round((rx1 - rect_x0) / rect_width)
    ny1 = _clamp01_round((ry1 - rect_y0) / rect_height)
    return (nx0, ny0, nx1, ny1)


def _sort_lines_reading_order(
    lines: list[tuple[str, BBox]],
    y_tolerance: float = SAME_LINE_Y_TOLERANCE,
) -> list[tuple[str, BBox]]:
    """Sort lines top-to-bottom, grouping lines within `y_tolerance` into the same visual row sorted left-to-right."""
    if len(lines) <= 1:
        return lines

    by_y = sorted(lines, key=lambda item: (item[1][1], item[1][0]))

    rows: list[list[tuple[str, BBox]]] = []
    anchor_y0 = by_y[0][1][1]
    current_row: list[tuple[str, BBox]] = []

    for item in by_y:
        ny0 = item[1][1]
        if not current_row or (ny0 - anchor_y0) < y_tolerance:
            if not current_row:
                anchor_y0 = ny0
            current_row.append(item)
        else:
            rows.append(current_row)
            anchor_y0 = ny0
            current_row = [item]

    if current_row:
        rows.append(current_row)

    ordered: list[tuple[str, BBox]] = []
    for row in rows:
        row.sort(key=lambda item: (item[1][0], item[1][1]))
        ordered.extend(row)
    return ordered


def parse_pdf(source: bytes | str | Path) -> ParsedPdfResult:
    """Parse a PDF into 1-based pages and deterministic line-level blocks (B1..Bn)."""
    started = time.perf_counter()

    try:
        if isinstance(source, bytes):
            doc = pymupdf.open(stream=source, filetype="pdf")
        else:
            doc = pymupdf.open(str(source))
    except Exception as exc:
        raise CiteGridError(422, "PDF_PARSE_FAILED", f"PDF 损坏或无法打开：{exc}") from exc

    try:
        if doc.needs_pass:
            authenticated = doc.authenticate("")
            if not authenticated:
                raise CiteGridError(422, "PDF_PARSE_FAILED", "PDF 已加密，无法打开解析")

        if doc.page_count <= 0:
            raise CiteGridError(422, "PDF_PARSE_FAILED", "PDF 不包含有效页面")

        pages: list[PageDimension] = []
        blocks: list[Block] = []
        warnings: list[WarningItem] = []
        next_block_index = 1

        for page_idx in range(doc.page_count):
            page_num = page_idx + 1
            page = doc.load_page(page_idx)
            rect = page.rect
            width = float(rect.width)
            height = float(rect.height)

            if width <= 0 or height <= 0:
                raise CiteGridError(422, "PDF_PARSE_FAILED", f"第 {page_num} 页尺寸异常")

            pages.append(
                PageDimension(
                    page=page_num,
                    width=round(width, 2),
                    height=round(height, 2),
                )
            )

            page_dict = page.get_text("dict", flags=pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES)
            page_lines: list[tuple[str, BBox]] = []

            for raw_block in page_dict.get("blocks", []):
                if raw_block.get("type") != 0:
                    continue

                for line in raw_block.get("lines", []):
                    spans = line.get("spans", [])
                    if not spans:
                        continue

                    merged_text = "".join(span.get("text", "") for span in spans).replace("\x00", "").strip()
                    if not merged_text:
                        continue

                    non_empty_spans = [
                        span for span in spans if span.get("text", "").replace("\x00", "").strip() and "bbox" in span
                    ]
                    bbox_spans = non_empty_spans or [span for span in spans if "bbox" in span]

                    if bbox_spans:
                        raw_x0 = min(float(s["bbox"][0]) for s in bbox_spans)
                        raw_y0 = min(float(s["bbox"][1]) for s in bbox_spans)
                        raw_x1 = max(float(s["bbox"][2]) for s in bbox_spans)
                        raw_y1 = max(float(s["bbox"][3]) for s in bbox_spans)
                    elif "bbox" in line:
                        lx0, ly0, lx1, ly1 = line["bbox"]
                        raw_x0, raw_y0, raw_x1, raw_y1 = float(lx0), float(ly0), float(lx1), float(ly1)
                    else:
                        continue

                    # get_text("dict") 坐标位于未旋转页面空间；旋转页需映射到 page.rect（与 pdf.js 视口一致）
                    if page.rotation:
                        rotated = pymupdf.Rect(raw_x0, raw_y0, raw_x1, raw_y1) * page.rotation_matrix
                        rotated.normalize()
                        raw_x0, raw_y0, raw_x1, raw_y1 = rotated.x0, rotated.y0, rotated.x1, rotated.y1
                    # Ignore lines completely outside the visible CropBox/page.rect
                    if raw_x1 <= rect.x0 or raw_x0 >= rect.x1 or raw_y1 <= rect.y0 or raw_y0 >= rect.y1:
                        continue

                    norm_box = normalize_bbox(
                        (raw_x0, raw_y0, raw_x1, raw_y1),
                        rect.x0,
                        rect.y0,
                        width,
                        height,
                    )
                    page_lines.append((merged_text, norm_box))

            if not page_lines:
                warnings.append(
                    WarningItem(
                        code="NO_TEXT_LAYER",
                        message=f"第 {page_num} 页无文字层（可能是扫描件），暂不支持 OCR",
                        pages=[page_num],
                    )
                )
                continue

            ordered_lines = _sort_lines_reading_order(page_lines)
            for text, bbox in ordered_lines:
                blocks.append(
                    Block(
                        block_id=f"B{next_block_index}",
                        page=page_num,
                        text=text,
                        bbox=bbox,
                    )
                )
                next_block_index += 1

        elapsed_ms = max(0, int(round((time.perf_counter() - started) * 1000)))
        return ParsedPdfResult(
            page_count=doc.page_count,
            parse_ms=elapsed_ms,
            pages=pages,
            blocks=blocks,
            warnings=warnings,
        )
    except CiteGridError:
        raise
    except Exception as exc:
        raise CiteGridError(422, "PDF_PARSE_FAILED", f"PDF 解析失败：{exc}") from exc
    finally:
        doc.close()
