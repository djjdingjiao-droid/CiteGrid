"""Unit tests for PyMuPDF line-level parser, CropBox alignment, reading order, and warnings."""

from __future__ import annotations

import pytest

from citegrid.parser import normalize_bbox, parse_pdf
from citegrid.schemas import CiteGridError
from tests.conftest import (
    make_blank_scanned_pdf_bytes,
    make_cropbox_pdf_bytes,
    make_encrypted_pdf_bytes,
    make_invoice_pdf_bytes,
    make_rotated_pdf_bytes,
    make_same_line_tolerance_pdf_bytes,
)


def test_parse_multipage_chinese_pdf_and_filter_whitespace():
    result = parse_pdf(make_invoice_pdf_bytes())

    assert result.page_count == 2
    assert result.warnings == []
    assert len(result.pages) == 2
    assert result.pages[0].page == 1
    assert result.pages[0].width == 595.0
    assert result.pages[0].height == 842.0

    # Pure whitespace line must be filtered; IDs sequential B1..B4
    assert [b.block_id for b in result.blocks] == ["B1", "B2", "B3", "B4"]
    assert result.blocks[0].page == 1
    assert "电子发票" in result.blocks[0].text
    assert "263120000008914521" in result.blocks[1].text
    assert "杭州极简创新网络有限公司" in result.blocks[2].text
    assert result.blocks[3].page == 2
    assert "#CLD-99201" in result.blocks[3].text

    for block in result.blocks:
        x0, y0, x1, y1 = block.bbox
        assert 0.0 <= x0 < x1 <= 1.0
        assert 0.0 <= y0 < y1 <= 1.0


def test_parse_nonzero_cropbox_subtracts_origin_offset():
    result = parse_pdf(make_cropbox_pdf_bytes())

    assert result.page_count == 1
    assert result.pages[0].width == 500.0
    assert result.pages[0].height == 600.0

    # Hidden text outside CropBox must be excluded
    texts = [b.text for b in result.blocks]
    assert texts == ["LayoutGround ArXiv Preprint"]

    x0, y0, x1, y1 = result.blocks[0].bbox
    # Inserted at x=100 on CropBox [50, 550] -> (100 - 50) / 500 = 0.10 (without offset fix it would be 100/500 = 0.20!)
    assert 0.09 <= x0 <= 0.11
    # Baseline y=160 on CropBox [100, 700] -> top y0 around (147 - 100) / 600 ~= 0.078 (without offset fix it would be ~0.245!)
    assert 0.06 <= y0 <= 0.11
    assert 0.0 <= x0 < x1 <= 1.0
    assert 0.0 <= y0 < y1 <= 1.0

    # Direct formula check when page.rect itself has non-zero (x0, y0) origin + boundary clamping
    assert normalize_bbox((100.0, 160.0, 350.0, 190.0), 50.0, 100.0, 500.0, 600.0) == (0.1, 0.1, 0.6, 0.15)
    assert normalize_bbox((30.0, 80.0, 600.0, 750.0), 50.0, 100.0, 500.0, 600.0) == (0.0, 0.0, 1.0, 1.0)


def test_parse_rotated_page_uses_rotated_viewport():
    result = parse_pdf(make_rotated_pdf_bytes())

    assert result.page_count == 1
    # Original 600x800 rotated 90 deg -> visible viewport 800x600
    assert result.pages[0].width == 800.0
    assert result.pages[0].height == 600.0
    assert len(result.blocks) == 1
    x0, y0, x1, y1 = result.blocks[0].bbox
    assert 0.0 <= x0 <= x1 <= 1.0
    assert 0.0 <= y0 <= y1 <= 1.0


def test_same_line_y0_tolerance_orders_left_to_right_without_merging_blocks():
    result = parse_pdf(make_same_line_tolerance_pdf_bytes())

    # Blocks must NOT merge across table columns, and LEFT_CELL must precede RIGHT_CELL despite slightly larger y0
    assert [b.text for b in result.blocks] == ["LEFT_CELL", "RIGHT_CELL", "SECOND_ROW"]
    assert [b.block_id for b in result.blocks] == ["B1", "B2", "B3"]


def test_no_text_layer_warnings_partial_and_full():
    partial = parse_pdf(make_blank_scanned_pdf_bytes(with_first_text_page=True))
    assert partial.page_count == 2
    assert len(partial.blocks) == 1
    assert len(partial.warnings) == 1
    assert partial.warnings[0].code == "NO_TEXT_LAYER"
    assert partial.warnings[0].pages == [2]
    assert "第 2 页" in partial.warnings[0].message

    full_blank = parse_pdf(make_blank_scanned_pdf_bytes(with_first_text_page=False))
    assert full_blank.page_count == 1
    assert full_blank.blocks == []
    assert len(full_blank.warnings) == 1
    assert full_blank.warnings[0].code == "NO_TEXT_LAYER"
    assert full_blank.warnings[0].pages == [1]


def test_encrypted_and_corrupted_pdfs_raise_422():
    with pytest.raises(CiteGridError) as enc_exc:
        parse_pdf(make_encrypted_pdf_bytes())
    assert enc_exc.value.status_code == 422
    assert enc_exc.value.code == "PDF_PARSE_FAILED"

    with pytest.raises(CiteGridError) as bad_exc:
        parse_pdf(b"%PDF-1.7\nnot-a-valid-pdf-xref")
    assert bad_exc.value.status_code == 422
    assert bad_exc.value.code == "PDF_PARSE_FAILED"


def test_rotated_page_bbox_uses_rotation_matrix():
    """旋转页 bbox 必须映射到旋转后可视坐标系（与 pdf.js 视口对齐）。"""
    import pymupdf

    from citegrid.parser import parse_pdf

    doc = pymupdf.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((100, 150), "Rotated page", fontsize=16)
    page.set_rotation(90)
    result = parse_pdf(doc.tobytes())
    block = result.blocks[0]
    # 未旋转位置 (100,150) 旋转 90° 后位于右上区域：x≈0.82, y≈0.14
    assert 0.78 < block.bbox[0] < 0.86
    assert 0.10 < block.bbox[1] < 0.18
