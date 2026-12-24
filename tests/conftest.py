"""Shared pytest fixtures and dynamic PDF generators for CiteGrid tests."""

from __future__ import annotations

import pymupdf
from fastapi.testclient import TestClient
import pytest

from citegrid.app import create_app


@pytest.fixture()
def client():
    app = create_app()
    with TestClient(app) as test_client:
        yield test_client


def make_invoice_pdf_bytes() -> bytes:
    """Create a 2-page PDF containing Chinese & English text lines."""
    doc = pymupdf.open()

    # Page 1 (A4: 595 x 842)
    p1 = doc.new_page(width=595, height=842)
    p1.insert_text((38, 60), "电子发票（普通发票）", fontname="china-ss", fontsize=16)
    p1.insert_text((345, 60), "发票号码：263120000008914521", fontname="china-ss", fontsize=11)
    p1.insert_text((38, 120), "购买方：杭州极简创新网络有限公司", fontname="china-ss", fontsize=11)
    p1.insert_text((38, 160), "   ", fontname="helv", fontsize=11)  # pure whitespace line

    # Page 2
    p2 = doc.new_page(width=595, height=842)
    p2.insert_text((38, 80), "备注：订单号 #CLD-99201", fontname="china-ss", fontsize=11)

    data = doc.tobytes()
    doc.close()
    return data


def make_cropbox_pdf_bytes() -> bytes:
    """Create an ArXiv-style PDF with a non-zero CropBox origin and margin text outside CropBox."""
    doc = pymupdf.open()
    page = doc.new_page(width=600, height=800)

    # Margin text completely outside CropBox (drawn in MediaBox coords before cropping)
    page.insert_text((10, 40), "HIDDEN_OUTSIDE_CROPBOX", fontname="helv", fontsize=10)

    # Visible text inside CropBox [50, 100, 550, 700] at MediaBox (x=100, y=160) -> relative (50, 60) on 500x600
    page.insert_text((100, 160), "LayoutGround ArXiv Preprint", fontname="helv", fontsize=12)

    # Apply non-zero CropBox: x:[50, 550] (w=500), y:[100, 700] (h=600)
    page.set_cropbox(pymupdf.Rect(50, 100, 550, 700))

    data = doc.tobytes()
    doc.close()
    return data


def make_rotated_pdf_bytes() -> bytes:
    """Create a 90-degree rotated page PDF to verify rotated viewport dimensions and [0, 1] bbox."""
    doc = pymupdf.open()
    page = doc.new_page(width=600, height=800)
    page.insert_text((80, 120), "Rotated Invoice Header", fontname="helv", fontsize=12)
    page.set_rotation(90)
    data = doc.tobytes()
    doc.close()
    return data


def make_same_line_tolerance_pdf_bytes() -> bytes:
    """Create two separate blocks on the same visual row with slight y0 jitter (< 0.003 normalized)."""
    doc = pymupdf.open()
    # Height = 1000 -> 0.003 tolerance = 3.0 pt
    page = doc.new_page(width=600, height=1000)
    # Right block slightly higher by 1.2 pt (normalized delta ~0.0012 < 0.003)
    page.insert_textbox(pymupdf.Rect(340, 100.0, 540, 130.0), "RIGHT_CELL", fontname="helv", fontsize=11)
    page.insert_textbox(pymupdf.Rect(40, 101.2, 240, 131.2), "LEFT_CELL", fontname="helv", fontsize=11)
    # Second row well below (>= 0.003)
    page.insert_textbox(pymupdf.Rect(40, 160.0, 240, 190.0), "SECOND_ROW", fontname="helv", fontsize=11)

    data = doc.tobytes()
    doc.close()
    return data


def make_blank_scanned_pdf_bytes(with_first_text_page: bool = False) -> bytes:
    """Create a PDF with pages having no text layer (simulating scanned pages)."""
    doc = pymupdf.open()
    if with_first_text_page:
        p1 = doc.new_page(width=595, height=842)
        p1.insert_text((40, 60), "Cover Page With Text", fontname="helv", fontsize=12)

    blank = doc.new_page(width=595, height=842)
    # Draw vector shape only, zero text layer
    blank.draw_rect(pymupdf.Rect(50, 50, 300, 200), color=(0.2, 0.4, 0.8))

    data = doc.tobytes()
    doc.close()
    return data


def make_encrypted_pdf_bytes() -> bytes:
    """Create an AES-256 password-protected PDF."""
    doc = pymupdf.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((40, 60), "Confidential Content", fontname="helv", fontsize=12)
    data = doc.tobytes(
        encryption=pymupdf.PDF_ENCRYPT_AES_256,
        owner_pw="owner-secret",
        user_pw="user-secret",
    )
    doc.close()
    return data
