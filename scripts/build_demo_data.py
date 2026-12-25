#!/usr/bin/env python3
"""Generate sanitized bilingual demo PDFs, parse real bboxes via parser.py, and emit demoData.ts.

Usage:
    uv run python scripts/build_demo_data.py

Never hand-write `block_id` or `bbox` coordinates: every citation in `frontend/src/data/demoData.ts`
is resolved strictly from `backend/citegrid/parser.py:parse_pdf`.
"""

from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path
import sys
from typing import Any

import pymupdf

ROOT = Path(__file__).resolve().parent.parent
BACKEND_DIR = ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from citegrid.parser import parse_pdf  # noqa: E402
from citegrid.schemas import Block, get_builtin_templates  # noqa: E402

DEMO_PDF_DIR = ROOT / "frontend" / "public" / "demo"
DEMO_TS_PATH = ROOT / "frontend" / "src" / "data" / "demoData.ts"

CJK_FONT_CANDIDATES = (
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    "/System/Library/Fonts/STHeiti Light.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/Supplemental/Songti.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "C:/Windows/Fonts/msyh.ttc",
)


def find_cjk_font() -> str:
    for candidate in CJK_FONT_CANDIDATES:
        if Path(candidate).is_file():
            return candidate
    raise RuntimeError(
        "未找到可用中文字体，请安装 Noto Sans CJK 或检查 CJK_FONT_CANDIDATES。"
    )


def register_cjk_font(page: pymupdf.Page, font_path: str, fontname: str = "cjk") -> None:
    page.insert_font(fontname=fontname, fontfile=font_path)


def save_pdf(doc: pymupdf.Document, out_path: Path, *, has_cjk: bool = False) -> bytes:
    if has_cjk:
        doc.subset_fonts()
    pdf_bytes = doc.tobytes(garbage=4, deflate=True)
    doc.close()
    out_path.write_bytes(pdf_bytes)
    return pdf_bytes


def draw_rule(page: pymupdf.Page, x0: float, y: float, x1: float, color: tuple[float, float, float] = (0.82, 0.85, 0.90), width: float = 0.8) -> None:
    page.draw_line((x0, y), (x1, y), color=color, width=width)


def draw_box(
    page: pymupdf.Page,
    rect: tuple[float, float, float, float],
    fill: tuple[float, float, float] | None = None,
    color: tuple[float, float, float] | None = (0.82, 0.85, 0.90),
    width: float = 0.7,
) -> None:
    page.draw_rect(pymupdf.Rect(*rect), color=color, fill=fill, width=width)


# =============================================================================
# 1. English SaaS Invoice (1 page)
# =============================================================================
def build_invoice_saas_en(out_path: Path) -> bytes:
    doc = pymupdf.open()
    page = doc.new_page(width=595, height=842)

    # Top accent bar
    draw_box(page, (0, 0, 595, 8), fill=(0.01, 0.52, 0.78), color=None)

    # Header
    page.insert_text((44, 58), "CloudStack AI Inc.", fontsize=18, fontname="hebo", color=(0.06, 0.09, 0.16))
    page.insert_text((44, 76), "410 Townsend St, Suite 320, San Francisco, CA 94107", fontsize=8.5, fontname="helv", color=(0.35, 0.42, 0.52))
    page.insert_text((44, 89), "billing@cloudstack-ai.example  |  EIN: 88-4029173", fontsize=8.5, fontname="helv", color=(0.35, 0.42, 0.52))

    page.insert_text((430, 58), "INVOICE", fontsize=20, fontname="hebo", color=(0.01, 0.52, 0.78))
    page.insert_text((390, 78), "Invoice No.: INV-2026-408219", fontsize=9.5, fontname="hebo", color=(0.06, 0.09, 0.16))
    page.insert_text((390, 93), "Issue Date: 2026-11-18", fontsize=9.5, fontname="helv", color=(0.25, 0.31, 0.40))
    page.insert_text((390, 108), "Due Date: 2026-12-18  (Net 30)", fontsize=9, fontname="helv", color=(0.35, 0.42, 0.52))

    draw_rule(page, 44, 128, 551, color=(0.75, 0.80, 0.88), width=1.0)

    # Bill To / Seller summary cards
    draw_box(page, (44, 148, 288, 224), fill=(0.96, 0.97, 0.99), color=(0.85, 0.88, 0.92))
    page.insert_text((56, 166), "BILL TO", fontsize=7.5, fontname="hebo", color=(0.40, 0.47, 0.56))
    page.insert_text((56, 184), "Northstar Research Labs LLC", fontsize=11, fontname="hebo", color=(0.06, 0.09, 0.16))
    page.insert_text((56, 200), "Accounts Payable, 120 Broadway, Fl 14", fontsize=8.5, fontname="helv", color=(0.35, 0.42, 0.52))
    page.insert_text((56, 213), "New York, NY 10271", fontsize=8.5, fontname="helv", color=(0.35, 0.42, 0.52))

    draw_box(page, (307, 148, 551, 224), fill=(0.96, 0.97, 0.99), color=(0.85, 0.88, 0.92))
    page.insert_text((319, 166), "REFERENCE", fontsize=7.5, fontname="hebo", color=(0.40, 0.47, 0.56))
    page.insert_text((319, 184), "PO Ref: PO-2026-NL-7741", fontsize=10, fontname="hebo", color=(0.06, 0.09, 0.16))
    page.insert_text((319, 200), "Contract: CSA-ENTERPRISE-2026", fontsize=8.5, fontname="helv", color=(0.35, 0.42, 0.52))
    page.insert_text((319, 213), "Currency: USD", fontsize=8.5, fontname="helv", color=(0.35, 0.42, 0.52))

    # Line items table
    draw_box(page, (44, 252, 551, 278), fill=(0.06, 0.09, 0.16), color=None)
    page.insert_text((56, 269), "DESCRIPTION", fontsize=8.5, fontname="hebo", color=(1, 1, 1))
    page.insert_text((335, 269), "QTY", fontsize=8.5, fontname="hebo", color=(1, 1, 1))
    page.insert_text((400, 269), "UNIT PRICE", fontsize=8.5, fontname="hebo", color=(1, 1, 1))
    page.insert_text((488, 269), "AMOUNT", fontsize=8.5, fontname="hebo", color=(1, 1, 1))

    items = [
        ("CloudStack Team API Plan (Annual Seat Bundle)", "1", "$2,400.00", "$2,400.00"),
        ("Dedicated Vector Index Cluster (us-east-1)", "12", "$120.00", "$1,440.00"),
        ("SOC2 Audit Export & SSO Add-on", "1", "$360.00", "$360.00"),
    ]
    y = 304
    for idx, (desc, qty, unit, amt) in enumerate(items):
        if idx % 2 == 1:
            draw_box(page, (44, y - 16, 551, y + 12), fill=(0.97, 0.98, 1.0), color=None)
        page.insert_text((56, y), desc, fontsize=9.5, fontname="helv", color=(0.09, 0.13, 0.20))
        page.insert_text((338, y), qty, fontsize=9.5, fontname="helv", color=(0.25, 0.31, 0.40))
        page.insert_text((400, y), unit, fontsize=9.5, fontname="helv", color=(0.25, 0.31, 0.40))
        page.insert_text((484, y), amt, fontsize=9.5, fontname="hebo", color=(0.06, 0.09, 0.16))
        draw_rule(page, 44, y + 12, 551, color=(0.88, 0.90, 0.94))
        y += 32

    # Totals box
    draw_box(page, (340, 412, 551, 504), fill=(0.95, 0.98, 1.0), color=(0.68, 0.84, 0.95), width=1.0)
    page.insert_text((356, 434), "Subtotal", fontsize=9.5, fontname="helv", color=(0.30, 0.36, 0.45))
    page.insert_text((484, 434), "$4,200.00", fontsize=9.5, fontname="helv", color=(0.12, 0.16, 0.24))
    page.insert_text((356, 456), "Sales Tax (8.875%)", fontsize=9.5, fontname="helv", color=(0.30, 0.36, 0.45))
    page.insert_text((490, 456), "$372.75", fontsize=9.5, fontname="helv", color=(0.12, 0.16, 0.24))
    draw_rule(page, 354, 469, 537, color=(0.56, 0.78, 0.92), width=1.0)
    page.insert_text((356, 490), "Total Due (USD)", fontsize=11, fontname="hebo", color=(0.01, 0.40, 0.65))
    page.insert_text((476, 490), "$4,572.75", fontsize=11.5, fontname="hebo", color=(0.01, 0.40, 0.65))

    # Notes
    page.insert_text((44, 552), "PAYMENT NOTES", fontsize=8, fontname="hebo", color=(0.40, 0.47, 0.56))
    page.insert_text((44, 570), "Please wire funds to CloudStack AI Inc. referencing invoice INV-2026-408219.", fontsize=8.8, fontname="helv", color=(0.25, 0.31, 0.40))
    page.insert_text((44, 585), "ACH Routing: 021000021  |  Account: ****4829  |  Swift: CHASUS33", fontsize=8.5, fontname="cour", color=(0.35, 0.42, 0.52))

    # Footer
    draw_rule(page, 44, 780, 551, color=(0.86, 0.89, 0.93))
    page.insert_text((44, 798), "Sanitized sample invoice generated for CiteGrid interactive demo.", fontsize=7.5, fontname="helv", color=(0.50, 0.56, 0.64))

    return save_pdf(doc, out_path, has_cjk=False)


# =============================================================================
# 2. Chinese Electronic Invoice (1 page)
# =============================================================================
def build_invoice_cn(out_path: Path, cjk_font: str) -> bytes:
    doc = pymupdf.open()
    page = doc.new_page(width=595, height=842)
    register_cjk_font(page, cjk_font, "cjk")

    red = (0.76, 0.16, 0.16)
    ink = (0.10, 0.13, 0.20)
    muted = (0.38, 0.43, 0.52)

    # Outer VAT border
    draw_box(page, (34, 34, 561, 565), fill=None, color=red, width=1.1)
    draw_box(page, (38, 38, 557, 561), fill=None, color=red, width=0.4)

    # Title + Right meta
    page.insert_text((178, 78), "电子发票（普通发票）", fontsize=20, fontname="cjk", color=red)
    draw_rule(page, 172, 86, 404, color=red, width=1.4)
    draw_rule(page, 172, 90, 404, color=red, width=0.6)

    page.insert_text((394, 114), "发票号码：263120000008914521", fontsize=9.2, fontname="cjk", color=ink)
    page.insert_text((394, 132), "开票日期：2026-11-22", fontsize=9.2, fontname="cjk", color=ink)

    draw_rule(page, 38, 148, 557, color=red, width=0.8)

    # Buyer / Seller split row
    page.draw_line((297, 148), (297, 224), color=red, width=0.6)
    page.insert_text((48, 168), "购买方信息", fontsize=8.5, fontname="cjk", color=red)
    page.insert_text((48, 188), "名称：青禾人工智能有限公司", fontsize=9.5, fontname="cjk", color=ink)
    page.insert_text((48, 208), "统一社会信用代码：91310115MA1K99812X", fontsize=8.5, fontname="cjk", color=muted)

    page.insert_text((307, 168), "销售方信息", fontsize=8.5, fontname="cjk", color=red)
    page.insert_text((307, 188), "名称：星云算力科技有限公司", fontsize=9.5, fontname="cjk", color=ink)
    page.insert_text((307, 208), "统一社会信用代码：91330106MA2H77204Q", fontsize=8.5, fontname="cjk", color=muted)

    draw_rule(page, 38, 224, 557, color=red, width=0.8)

    # Table headers
    page.insert_text((48, 244), "项目名称", fontsize=8.8, fontname="cjk", color=red)
    page.insert_text((262, 244), "规格型号", fontsize=8.8, fontname="cjk", color=red)
    page.insert_text((336, 244), "数量", fontsize=8.8, fontname="cjk", color=red)
    page.insert_text((394, 244), "单价", fontsize=8.8, fontname="cjk", color=red)
    page.insert_text((456, 244), "金额", fontsize=8.8, fontname="cjk", color=red)
    page.insert_text((514, 244), "税额", fontsize=8.8, fontname="cjk", color=red)
    draw_rule(page, 38, 254, 557, color=red, width=0.5)

    # Rows
    page.insert_text((48, 282), "*信息服务*企业级 GPU 推理算力包", fontsize=9.0, fontname="cjk", color=ink)
    page.insert_text((262, 282), "A100-月包", fontsize=8.5, fontname="cjk", color=muted)
    page.insert_text((342, 282), "1", fontsize=9.0, fontname="cjk", color=ink)
    page.insert_text((390, 282), "9433.96", fontsize=8.8, fontname="cjk", color=ink)
    page.insert_text((450, 282), "9433.96", fontsize=8.8, fontname="cjk", color=ink)
    page.insert_text((512, 282), "566.04", fontsize=8.8, fontname="cjk", color=ink)

    page.insert_text((48, 314), "*技术服务*私有模型微调部署费", fontsize=9.0, fontname="cjk", color=ink)
    page.insert_text((262, 314), "标准版", fontsize=8.5, fontname="cjk", color=muted)
    page.insert_text((342, 314), "1", fontsize=9.0, fontname="cjk", color=ink)
    page.insert_text((390, 314), "2641.51", fontsize=8.8, fontname="cjk", color=ink)
    page.insert_text((450, 314), "2641.51", fontsize=8.8, fontname="cjk", color=ink)
    page.insert_text((512, 314), "158.49", fontsize=8.8, fontname="cjk", color=ink)

    draw_rule(page, 38, 412, 557, color=red, width=0.5)
    page.insert_text((48, 434), "合    计", fontsize=9.2, fontname="cjk", color=red)
    page.insert_text((446, 434), "¥12075.47", fontsize=9.2, fontname="cjk", color=ink)
    page.insert_text((508, 434), "¥724.53", fontsize=9.2, fontname="cjk", color=ink)

    draw_rule(page, 38, 452, 557, color=red, width=0.8)
    page.insert_text((48, 478), "价税合计（大写）：壹万贰仟捌佰圆整", fontsize=10.0, fontname="cjk", color=ink)
    page.insert_text((392, 478), "（小写）¥12,800.00", fontsize=10.8, fontname="cjk", color=red)

    draw_rule(page, 38, 496, 557, color=red, width=0.8)
    page.insert_text((48, 520), "备注：月度算力资源结算单（未填写外部订单号）", fontsize=8.8, fontname="cjk", color=muted)
    page.insert_text((48, 542), "开票人：张敏", fontsize=8.8, fontname="cjk", color=ink)

    page.insert_text((44, 798), "脱敏示例电子发票，仅供 CiteGrid 交互演示使用。", fontsize=8.0, fontname="cjk", color=muted)

    return save_pdf(doc, out_path, has_cjk=True)


# =============================================================================
# 3. English Two-Column ArXiv-style Paper #1 (2 pages)
# =============================================================================
def _draw_arxiv_margin_stamp(page: pymupdf.Page, stamp: str) -> None:
    page.insert_text(
        (22, 540),
        stamp,
        fontsize=10,
        fontname="helv",
        color=(0.55, 0.58, 0.65),
        rotate=90,
    )


def _insert_column_lines(
    page: pymupdf.Page,
    x: float,
    y: float,
    lines: list[str],
    *,
    fontsize: float = 8.4,
    line_height: float = 12.2,
    fontname: str = "tiro",
    color: tuple[float, float, float] = (0.10, 0.12, 0.18),
) -> float:
    for line in lines:
        page.insert_text((x, y), line, fontsize=fontsize, fontname=fontname, color=color)
        y += line_height
    return y


def build_paper_citegrid_en(out_path: Path) -> bytes:
    doc = pymupdf.open()

    # Page 1
    p1 = doc.new_page(width=612, height=792)
    _draw_arxiv_margin_stamp(p1, "arXiv:2604.01842v1  [cs.CL]  14 Apr 2026")

    p1.insert_text(
        (82, 72),
        "Deterministic Block-Anchor Grounding for Trustworthy",
        fontsize=16.5,
        fontname="tibo",
        color=(0.06, 0.08, 0.12),
    )
    p1.insert_text(
        (114, 93),
        "Structured Extraction from Layout-Rich PDFs",
        fontsize=16.5,
        fontname="tibo",
        color=(0.06, 0.08, 0.12),
    )
    p1.insert_text(
        (110, 118),
        "Maya Lin, Daniel Okafor, Kenji Sato  —  OpenDoc Research Lab",
        fontsize=10,
        fontname="tiro",
        color=(0.20, 0.24, 0.32),
    )
    p1.insert_text(
        (178, 132),
        "maya@opendoc.example  |  Code: github.com/citegrid/citegrid",
        fontsize=8.2,
        fontname="cour",
        color=(0.35, 0.42, 0.52),
    )
    draw_rule(p1, 56, 146, 568, color=(0.70, 0.74, 0.80), width=0.8)

    # Abstract box
    draw_box(p1, (72, 160, 552, 240), fill=(0.97, 0.98, 0.99), color=(0.86, 0.88, 0.92), width=0.6)
    p1.insert_text((284, 177), "Abstract", fontsize=10, fontname="tibo", color=(0.08, 0.10, 0.15))
    abstract_lines = [
        "Extracting structured tables from scientific and financial PDFs remains fragile when large language models",
        "are asked to regress raw pixel coordinates directly. We propose Block-Anchor Grounding, a lightweight",
        "two-stage pipeline that partitions PDF text lines into deterministic indexed blocks (B1..Bn) with CropBox-",
        "normalized coordinates before prompting an LLM to return only values and source_block_ids.",
    ]
    _insert_column_lines(p1, 86, 194, abstract_lines, fontsize=8.6, line_height=12.4)

    # Left column
    lx, rx = 56.0, 320.0
    p1.insert_text((lx, 268), "1  Introduction", fontsize=11, fontname="tibo", color=(0.06, 0.08, 0.12))
    _insert_column_lines(
        p1,
        lx,
        286,
        [
            "Modern RAG and document-automation workflows demand",
            "verifiable provenance for every extracted cell. Existing",
            "vision-language systems often hallucinate bounding boxes",
            "shifted by 15–40 pixels on multi-column ArXiv documents",
            "that carry non-zero CropBox offsets or page rotations.",
            "",
            "Our key observation is that deterministic PDF parsers",
            "already expose exact text-span geometry. Separating",
            "spatial parsing from semantic extraction eliminates",
            "coordinate regression errors across all LLM backbones.",
        ],
    )

    p1.insert_text((lx, 434), "2  Methodology", fontsize=11, fontname="tibo", color=(0.06, 0.08, 0.12))
    _insert_column_lines(
        p1,
        lx,
        452,
        [
            "Block-Anchor Grounding proceeds in three stages:",
            "(a) Line-level PyMuPDF partitioning assigns globally",
            "unique IDs (B1..Bn) sorted by visual reading order.",
            "(b) CropBox-adjusted normalization subtracts rect.x0",
            "and rect.y0 before projecting spans into [0, 1].",
            "(c) Substring verification caps model confidence at 0.60",
            "whenever an extracted scalar fails to appear inside",
            "its cited block text, flagging cells for human review.",
        ],
    )

    # Right column
    p1.insert_text((rx, 268), "3  Evaluation Setup", fontsize=11, fontname="tibo", color=(0.06, 0.08, 0.12))
    _insert_column_lines(
        p1,
        rx,
        286,
        [
            "We benchmark across three public document suites:",
            "DocLayNet, PubLayNet, and FinTabNet-Mini, spanning",
            "single-column invoices, two-column research preprints,",
            "and multi-page technical resumes. All experiments run",
            "with zero fine-tuning on Qwen2.5-14B and GPT-4o-mini.",
            "",
            "We measure Citation IoU@0.5, exact field F1, and",
            "median per-page CPU parse latency. Baseline VLM",
            "regressors predict normalized coordinates directly",
            "from rendered 150-DPI page images.",
        ],
    )

    p1.insert_text((rx, 434), "3.1  Implementation Details", fontsize=10, fontname="tibo", color=(0.06, 0.08, 0.12))
    _insert_column_lines(
        p1,
        rx,
        452,
        [
            "The reference server requires no GPU, Docker, or",
            "external database. A single FastAPI process serves",
            "PDF byte streams alongside normalized block maps.",
            "On a laptop CPU, 98% of 10-page papers parse in",
            "under 140 ms, enabling real-time interactive review.",
            "Full quantitative results appear on Page 2 (Table 1).",
        ],
    )

    # Page footer
    p1.insert_text((298, 760), "1", fontsize=9, fontname="tiro", color=(0.45, 0.48, 0.55))

    # Page 2
    p2 = doc.new_page(width=612, height=792)
    _draw_arxiv_margin_stamp(p2, "arXiv:2604.01842v1  [cs.CL]  14 Apr 2026")
    p2.insert_text((56, 62), "4  Experimental Results", fontsize=11.5, fontname="tibo", color=(0.06, 0.08, 0.12))
    draw_rule(p2, 56, 70, 568, color=(0.75, 0.78, 0.84))

    # Table 1 spanning full width
    p2.insert_text(
        (134, 98),
        "Table 1: Citation grounding accuracy and parse latency across three benchmark suites.",
        fontsize=9,
        fontname="tibo",
        color=(0.10, 0.12, 0.18),
    )
    draw_rule(p2, 72, 110, 552, color=(0.10, 0.12, 0.18), width=1.1)
    p2.insert_text((82, 127), "Method", fontsize=8.8, fontname="tibo")
    p2.insert_text((262, 127), "IoU@0.5", fontsize=8.8, fontname="tibo")
    p2.insert_text((342, 127), "Field F1", fontsize=8.8, fontname="tibo")
    p2.insert_text((424, 127), "Latency (ms)", fontsize=8.8, fontname="tibo")
    p2.insert_text((504, 127), "GPU", fontsize=8.8, fontname="tibo")
    draw_rule(p2, 72, 136, 552, color=(0.35, 0.40, 0.48), width=0.7)

    rows = [
        ("Direct VLM BBox Regression", "61.4%", "83.2%", "1,480", "Yes"),
        ("OCR + Heuristic Matching", "79.8%", "86.7%", "690", "No"),
        ("Block-Anchor Grounding (Ours)", "96.4%", "92.8%", "118", "No"),
    ]
    ry = 154
    for idx, (m, iou, f1, lat, gpu) in enumerate(rows):
        fn = "tibo" if idx == 2 else "tiro"
        if idx == 2:
            draw_box(p2, (72, ry - 12, 552, ry + 8), fill=(0.93, 0.97, 1.0), color=None)
        p2.insert_text((82, ry), m, fontsize=8.8, fontname=fn)
        p2.insert_text((266, ry), iou, fontsize=8.8, fontname=fn)
        p2.insert_text((346, ry), f1, fontsize=8.8, fontname=fn)
        p2.insert_text((438, ry), lat, fontsize=8.8, fontname=fn)
        p2.insert_text((506, ry), gpu, fontsize=8.8, fontname=fn)
        ry += 24
    draw_rule(p2, 72, ry - 8, 552, color=(0.10, 0.12, 0.18), width=1.1)

    p2.insert_text((lx, 260), "4.1  Key Findings", fontsize=10.5, fontname="tibo", color=(0.06, 0.08, 0.12))
    _insert_column_lines(
        p2,
        lx,
        278,
        [
            "Block-Anchor Grounding achieves 96.4% IoU@0.5 and",
            "92.8% Field F1 while cutting per-page latency to 118 ms.",
            "Compared with direct VLM bbox prediction, citation",
            "grounding improves by +35.0 points on two-column",
            "scientific PDFs with zero GPU requirement.",
            "",
            "Substring verification catches 88% of numeric drift",
            "hallucinations before human reviewers inspect them.",
        ],
    )

    p2.insert_text((rx, 260), "5  Conclusion", fontsize=10.5, fontname="tibo", color=(0.06, 0.08, 0.12))
    _insert_column_lines(
        p2,
        rx,
        278,
        [
            "We presented a simple, model-agnostic recipe for",
            "trustworthy PDF extraction: parse deterministically,",
            "ground semantically via block IDs, and verify visually",
            "inside a lightweight browser review workbench.",
            "",
            "Future work integrates local Docling OCR fallbacks",
            "for scanned archives and nested table-row schemas.",
        ],
    )

    p2.insert_text((298, 760), "2", fontsize=9, fontname="tiro", color=(0.45, 0.48, 0.55))
    return save_pdf(doc, out_path, has_cjk=False)


# =============================================================================
# 4. English Two-Column ArXiv-style Paper #2 (2 pages)
# =============================================================================
def build_paper_ragbench_en(out_path: Path) -> bytes:
    doc = pymupdf.open()

    p1 = doc.new_page(width=612, height=792)
    _draw_arxiv_margin_stamp(p1, "arXiv:2602.09415v2  [cs.IR]  27 Feb 2026")
    p1.insert_text((88, 72), "Compact Table-Aware Chunking for Low-Latency", fontsize=16.5, fontname="tibo", color=(0.06, 0.08, 0.12))
    p1.insert_text((130, 93), "Enterprise Retrieval-Augmented Generation", fontsize=16.5, fontname="tibo", color=(0.06, 0.08, 0.12))
    p1.insert_text((112, 118), "Sora Takahashi, Priya Nair  —  BayArea Systems Group", fontsize=10, fontname="tiro", color=(0.20, 0.24, 0.32))
    draw_rule(p1, 56, 138, 568, color=(0.70, 0.74, 0.80), width=0.8)

    lx, rx = 56.0, 320.0
    p1.insert_text((lx, 174), "1  Overview", fontsize=11, fontname="tibo")
    _insert_column_lines(
        p1,
        lx,
        192,
        [
            "Standard fixed-token chunking routinely splits PDF",
            "tables across arbitrary boundaries, severing column",
            "headers from numeric cells. We introduce Header-",
            "Pinned Semantic Chunking, which attaches row and",
            "column schema metadata to every indexed fragment.",
            "",
            "Our method preserves compact index sizes while",
            "improving numeric question answering on long",
            "financial filings and clinical trial appendices.",
        ],
    )

    p1.insert_text((rx, 174), "2  Benchmarks", fontsize=11, fontname="tibo")
    _insert_column_lines(
        p1,
        rx,
        192,
        [
            "Experiments evaluate retrieval recall and answer",
            "exact-match on TAT-QA and FinanceBench corpora.",
            "All PDFs are converted with deterministic layout",
            "bounds prior to embedding with BGE-M3 vectors.",
            "",
            "Table rows retain page pointers so downstream",
            "UI clients can jump directly to original cells.",
        ],
    )

    p1.insert_text((298, 760), "1", fontsize=9, fontname="tiro", color=(0.45, 0.48, 0.55))

    p2 = doc.new_page(width=612, height=792)
    _draw_arxiv_margin_stamp(p2, "arXiv:2602.09415v2  [cs.IR]  27 Feb 2026")
    p2.insert_text((lx, 76), "3  Quantitative Results", fontsize=11, fontname="tibo")
    _insert_column_lines(
        p2,
        lx,
        96,
        [
            "Across 1,200 multi-page filings, Header-Pinned",
            "Semantic Chunking improves Recall@5 by +11.2%",
            "and lowers p95 retrieval latency from 310 ms to",
            "184 ms compared with naive 512-token windows.",
            "",
            "On heavily scanned appendices, OCR noise still",
            "accounts for a small drop in numeric fidelity.",
        ],
    )
    p2.insert_text((298, 760), "2", fontsize=9, fontname="tiro", color=(0.45, 0.48, 0.55))
    return save_pdf(doc, out_path, has_cjk=False)


# =============================================================================
# 5. English Resume (2 pages)
# =============================================================================
def build_resume_en(out_path: Path) -> bytes:
    doc = pymupdf.open()

    # Page 1
    p1 = doc.new_page(width=595, height=842)
    draw_box(p1, (0, 0, 595, 92), fill=(0.08, 0.12, 0.22), color=None)
    p1.insert_text((44, 46), "Elena Vance", fontsize=22, fontname="hebo", color=(1, 1, 1))
    p1.insert_text((44, 68), "Staff Machine Learning Systems Engineer", fontsize=11, fontname="helv", color=(0.72, 0.84, 0.96))
    p1.insert_text((390, 46), "Seattle, WA  |  elena@example.org", fontsize=8.8, fontname="helv", color=(0.82, 0.87, 0.94))
    p1.insert_text((390, 62), "github.com/elenavance  |  7+ years exp.", fontsize=8.8, fontname="helv", color=(0.82, 0.87, 0.94))

    p1.insert_text((44, 130), "EXPERIENCE SUMMARY", fontsize=9.5, fontname="hebo", color=(0.01, 0.45, 0.72))
    draw_rule(p1, 44, 136, 551, color=(0.01, 0.45, 0.72), width=1.0)
    p1.insert_text((44, 158), "7 years of full-time engineering across distributed inference, RAG pipelines, and Python/Rust tooling.", fontsize=9.8, fontname="helv", color=(0.12, 0.16, 0.24))

    p1.insert_text((44, 198), "EDUCATION", fontsize=9.5, fontname="hebo", color=(0.01, 0.45, 0.72))
    draw_rule(p1, 44, 204, 551, color=(0.01, 0.45, 0.72), width=1.0)
    p1.insert_text((44, 226), "M.S. in Computer Science, University of Washington (2019)", fontsize=10, fontname="hebo", color=(0.08, 0.11, 0.18))
    p1.insert_text((44, 244), "B.S. in Electrical Engineering, UC San Diego (2017)", fontsize=9.5, fontname="helv", color=(0.30, 0.36, 0.45))

    p1.insert_text((44, 286), "CORE SKILLS", fontsize=9.5, fontname="hebo", color=(0.01, 0.45, 0.72))
    draw_rule(p1, 44, 292, 551, color=(0.01, 0.45, 0.72), width=1.0)
    p1.insert_text((44, 314), "Python, Rust, TypeScript, FastAPI, PyTorch, vLLM, PostgreSQL, Docker", fontsize=9.8, fontname="helv", color=(0.12, 0.16, 0.24))

    p1.insert_text((44, 356), "WORK HISTORY", fontsize=9.5, fontname="hebo", color=(0.01, 0.45, 0.72))
    draw_rule(p1, 44, 362, 551, color=(0.01, 0.45, 0.72), width=1.0)
    p1.insert_text((44, 386), "Cascade AI — Staff ML Engineer (2022 – Present)", fontsize=10.2, fontname="hebo", color=(0.08, 0.11, 0.18))
    p1.insert_text((52, 405), "• Architected batch PDF extraction pipelines processing 1.2M enterprise documents monthly.", fontsize=9.2, fontname="helv", color=(0.22, 0.27, 0.35))
    p1.insert_text((52, 422), "• Reduced p99 inference latency from 2.4s to 610ms via dynamic batching and speculative decoding.", fontsize=9.2, fontname="helv", color=(0.22, 0.27, 0.35))

    p1.insert_text((44, 464), "Pacific Cloud — Senior Software Engineer (2019 – 2022)", fontsize=10.2, fontname="hebo", color=(0.08, 0.11, 0.18))
    p1.insert_text((52, 483), "• Built zero-downtime deployment controllers in Rust managing 400+ GPU worker nodes.", fontsize=9.2, fontname="helv", color=(0.22, 0.27, 0.35))

    p1.insert_text((285, 806), "Page 1 of 2", fontsize=8, fontname="helv", color=(0.50, 0.56, 0.64))

    # Page 2
    p2 = doc.new_page(width=595, height=842)
    p2.insert_text((44, 62), "HIGHLIGHT PROJECTS", fontsize=9.5, fontname="hebo", color=(0.01, 0.45, 0.72))
    draw_rule(p2, 44, 68, 551, color=(0.01, 0.45, 0.72), width=1.0)
    p2.insert_text((44, 92), "DocVerify Engine — Visual Grounding for Contract Audits", fontsize=10.5, fontname="hebo", color=(0.08, 0.11, 0.18))
    p2.insert_text((44, 114), "Cut manual contract audit time by 64% across 45 legal analysts with 97.1% citation accuracy.", fontsize=9.8, fontname="helv", color=(0.14, 0.18, 0.26))
    p2.insert_text((44, 134), "Designed deterministic line-block indexing and human-in-the-loop keyboard review workflows.", fontsize=9.4, fontname="helv", color=(0.30, 0.36, 0.45))

    p2.insert_text((285, 806), "Page 2 of 2", fontsize=8, fontname="helv", color=(0.50, 0.56, 0.64))
    return save_pdf(doc, out_path, has_cjk=False)


# =============================================================================
# 6. Chinese Resume (2 pages)
# =============================================================================
def build_resume_cn(out_path: Path, cjk_font: str) -> bytes:
    doc = pymupdf.open()

    # Page 1
    p1 = doc.new_page(width=595, height=842)
    register_cjk_font(p1, cjk_font, "cjk")
    blue = (0.01, 0.45, 0.72)
    ink = (0.10, 0.13, 0.20)
    muted = (0.35, 0.41, 0.50)

    draw_box(p1, (0, 0, 595, 92), fill=(0.08, 0.12, 0.22), color=None)
    p1.insert_text((44, 48), "林知远", fontsize=22, fontname="cjk", color=(1, 1, 1))
    p1.insert_text((44, 72), "求职意向：资深 AI 工程研发 / Tech Lead", fontsize=10.5, fontname="cjk", color=(0.76, 0.87, 0.98))
    p1.insert_text((380, 48), "上海  |  zhiyuan.lin@example.cn", fontsize=9.0, fontname="cjk", color=(0.84, 0.89, 0.95))
    p1.insert_text((380, 68), "工作年限：6 年全职研发经验", fontsize=9.0, fontname="cjk", color=(0.84, 0.89, 0.95))

    p1.insert_text((44, 132), "教育背景", fontsize=10.5, fontname="cjk", color=blue)
    draw_rule(p1, 44, 139, 551, color=blue, width=1.0)
    p1.insert_text((44, 162), "上海交通大学 · 计算机技术 · 硕士（2020）", fontsize=10.0, fontname="cjk", color=ink)
    p1.insert_text((44, 182), "浙江大学 · 软件工程 · 本科（2018）", fontsize=9.5, fontname="cjk", color=muted)

    p1.insert_text((44, 224), "核心技术栈", fontsize=10.5, fontname="cjk", color=blue)
    draw_rule(p1, 44, 231, 551, color=blue, width=1.0)
    p1.insert_text((44, 254), "Python, TypeScript, FastAPI, React, PyMuPDF, vLLM, Docker", fontsize=9.8, fontname="cjk", color=ink)

    p1.insert_text((44, 298), "工作经历", fontsize=10.5, fontname="cjk", color=blue)
    draw_rule(p1, 44, 305, 551, color=blue, width=1.0)
    p1.insert_text((44, 330), "云帆智能科技 · AI 平台研发负责人（2023 – 至今）", fontsize=10.2, fontname="cjk", color=ink)
    p1.insert_text((52, 352), "• 主导企业知识库与合同结构化提取平台，日均解析 PDF 超 30,000 页。", fontsize=9.4, fontname="cjk", color=muted)
    p1.insert_text((52, 372), "• 构建本地 Ollama 推理调度网关，推理成本下降 52%，数据 100% 私有化部署。", fontsize=9.4, fontname="cjk", color=muted)

    p1.insert_text((44, 420), "期望薪资", fontsize=10.5, fontname="cjk", color=blue)
    draw_rule(p1, 44, 427, 551, color=blue, width=1.0)
    p1.insert_text((44, 450), "期望年包面议（参考区间：65–75W，视股票期权调整）", fontsize=9.6, fontname="cjk", color=muted)

    p1.insert_text((275, 806), "第 1 页 / 共 2 页", fontsize=8.2, fontname="cjk", color=muted)

    # Page 2
    p2 = doc.new_page(width=595, height=842)
    register_cjk_font(p2, cjk_font, "cjk")
    p2.insert_text((44, 62), "代表项目成果", fontsize=10.5, fontname="cjk", color=blue)
    draw_rule(p2, 44, 69, 551, color=blue, width=1.0)
    p2.insert_text((44, 96), "财务发票与合同自动化审校系统", fontsize=10.2, fontname="cjk", color=ink)
    p2.insert_text((44, 120), "将财务团队月度发票对账耗时从 5 人日压缩至 4 小时，关键金额字段准确率达 98.6%。", fontsize=9.6, fontname="cjk", color=ink)
    p2.insert_text((44, 142), "通过双屏高亮溯源与置信度预警机制，人工复核吞吐量提升 3.8 倍。", fontsize=9.4, fontname="cjk", color=muted)

    p2.insert_text((275, 806), "第 2 页 / 共 2 页", fontsize=8.2, fontname="cjk", color=muted)
    return save_pdf(doc, out_path, has_cjk=True)


# =============================================================================
# Citation matcher: resolve REAL block_id + page + bbox from parsed blocks
# =============================================================================
@dataclass(frozen=True)
class FieldSpec:
    value: str | int | float | list[str] | None
    confidence: float
    matchers: list[tuple[int | None, str]]  # (optional 1-based page, required substring)
    needs_review: bool = False
    warning: str | None = None


@dataclass(frozen=True)
class DocSpec:
    doc_id: str
    template_id: str
    pdf_file: str
    display_filename: str
    verified: bool
    fields: dict[str, FieldSpec]


def resolve_citations(blocks: list[Block], matchers: list[tuple[int | None, str]], *, doc_id: str, field_key: str) -> list[dict[str, Any]]:
    citations: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for target_page, needle in matchers:
        found = None
        for b in blocks:
            if target_page is not None and b.page != target_page:
                continue
            if needle in b.text:
                found = b
                break
        if found is None:
            available = "\n  ".join(f"[{b.block_id}|p{b.page}] {b.text}" for b in blocks[:60])
            raise RuntimeError(
                f"Citation matcher failed for {doc_id}.{field_key}: page={target_page}, needle={needle!r}\n"
                f"Parsed blocks:\n  {available}"
            )
        x0, y0, x1, y1 = found.bbox
        assert 0.0 <= x0 <= x1 <= 1.0 and 0.0 <= y0 <= y1 <= 1.0, f"Invalid bbox for {found.block_id}: {found.bbox}"
        if found.block_id not in seen_ids:
            seen_ids.add(found.block_id)
            citations.append({
                "page": found.page,
                "block_id": found.block_id,
                "bbox": [x0, y0, x1, y1],
            })
    return citations


def build_demo_specs() -> list[DocSpec]:
    return [
        # ---- Invoice (bilingual: EN SaaS + CN Electronic) ----
        DocSpec(
            doc_id="demo_inv_en_1",
            template_id="invoice",
            pdf_file="invoice_saas_en.pdf",
            display_filename="INV-2026-408219_CloudStack_AI.pdf",
            verified=True,
            fields={
                "invoice_no": FieldSpec("INV-2026-408219", 0.99, [(1, "INV-2026-408219")]),
                "issue_date": FieldSpec("2026-11-18", 0.98, [(1, "2026-11-18")]),
                "buyer": FieldSpec("Northstar Research Labs LLC", 0.97, [(1, "Northstar Research Labs LLC")]),
                "seller": FieldSpec("CloudStack AI Inc.", 0.99, [(1, "CloudStack AI Inc.")]),
                "item_summary": FieldSpec("CloudStack Team API Plan (Annual Seat Bundle)", 0.93, [(1, "CloudStack Team API Plan")]),
                "buyer_tax_id": FieldSpec(None, 0.0, []),
                "total_amount": FieldSpec(4572.75, 0.99, [(1, "$4,572.75")]),
                "seller_tax_id": FieldSpec("88-4029173", 0.98, [(1, "EIN: 88-4029173")]),
            },
        ),
        DocSpec(
            doc_id="demo_inv_cn_1",
            template_id="invoice",
            pdf_file="invoice_cn_electronics.pdf",
            display_filename="INV-2026-0891_星云算力.pdf",
            verified=False,
            fields={
                "invoice_no": FieldSpec("263120000008914521", 0.99, [(1, "263120000008914521")]),
                "issue_date": FieldSpec("2026-11-22", 0.98, [(1, "2026-11-22")]),
                "buyer": FieldSpec("青禾人工智能有限公司", 0.97, [(1, "青禾人工智能有限公司")]),
                "seller": FieldSpec("星云算力科技有限公司", 0.98, [(1, "星云算力科技有限公司")]),
                "item_summary": FieldSpec(
                    "企业级 GPU 推理算力包；私有模型微调部署费",
                    0.76,
                    [(1, "GPU 推理算力包"), (1, "私有模型微调部署费")],
                    needs_review=True,
                    warning="跨多行汇总明细，置信度低于 80%，请核对",
                ),
                "buyer_tax_id": FieldSpec("91310115MA1K99812X", 0.98, [(1, "91310115MA1K99812X")]),
                "total_amount": FieldSpec(12800.0, 0.99, [(1, "12,800.00")]),
                "seller_tax_id": FieldSpec("91330106MA2H77204Q", 0.98, [(1, "91330106MA2H77204Q")]),
            },
        ),
        # ---- Paper (EN two-column ArXiv papers, multi-page) ----
        DocSpec(
            doc_id="demo_paper_1",
            template_id="paper",
            pdf_file="paper_citegrid_en.pdf",
            display_filename="2604.01842_BlockAnchorGrounding.pdf",
            verified=False,
            fields={
                "title": FieldSpec(
                    "Deterministic Block-Anchor Grounding for Trustworthy Structured Extraction from Layout-Rich PDFs",
                    0.99,
                    [(1, "Deterministic Block-Anchor Grounding"), (1, "Structured Extraction from Layout-Rich PDFs")],
                ),
                "authors": FieldSpec(
                    "Maya Lin, Daniel Okafor, Kenji Sato — OpenDoc Research Lab",
                    0.97,
                    [(1, "Maya Lin, Daniel Okafor")],
                ),
                "method": FieldSpec(
                    "Line-level PyMuPDF partitioning (B1..Bn) + CropBox normalization + LLM source_block_ids + substring verification",
                    0.94,
                    [(1, "Block-Anchor Grounding proceeds"), (1, "CropBox-adjusted normalization")],
                ),
                "dataset": FieldSpec(
                    ["DocLayNet", "PubLayNet", "FinTabNet-Mini"],
                    0.96,
                    [(1, "DocLayNet, PubLayNet, and FinTabNet-Mini")],
                ),
                "key_result": FieldSpec(
                    "96.4% IoU@0.5, 92.8% Field F1 at 118 ms/page (no GPU, +35.0 pts vs VLM regression)",
                    0.95,
                    [(2, "Block-Anchor Grounding (Ours)"), (2, "96.4% IoU@0.5")],
                ),
            },
        ),
        DocSpec(
            doc_id="demo_paper_2",
            template_id="paper",
            pdf_file="paper_ragbench_en.pdf",
            display_filename="2602.09415_TableAwareChunking.pdf",
            verified=False,
            fields={
                "title": FieldSpec(
                    "Compact Table-Aware Chunking for Low-Latency Enterprise Retrieval-Augmented Generation",
                    0.98,
                    [(1, "Compact Table-Aware Chunking"), (1, "Enterprise Retrieval-Augmented Generation")],
                ),
                "authors": FieldSpec(
                    "Sora Takahashi, Priya Nair — BayArea Systems Group",
                    0.96,
                    [(1, "Sora Takahashi, Priya Nair")],
                ),
                "method": FieldSpec(
                    "Header-Pinned Semantic Chunking attaching row/column schema metadata",
                    0.92,
                    [(1, "Pinned Semantic Chunking")],
                ),
                "dataset": FieldSpec(
                    ["TAT-QA", "FinanceBench"],
                    0.95,
                    [(1, "TAT-QA and FinanceBench")],
                ),
                "key_result": FieldSpec(
                    "+11.2% Recall@5; p95 latency reduced from 310 ms to 184 ms",
                    0.74,
                    [(2, "Recall@5 by +11.2%"), (2, "184 ms compared")],
                    needs_review=True,
                    warning="跨行指标摘要，置信度 74%，请核对原表",
                ),
            },
        ),
        # ---- Resume (bilingual: EN + CN, multi-page) ----
        DocSpec(
            doc_id="demo_resume_en_1",
            template_id="resume",
            pdf_file="resume_en_engineer.pdf",
            display_filename="Elena_Vance_Staff_ML_Resume.pdf",
            verified=True,
            fields={
                "candidate_name": FieldSpec("Elena Vance", 0.99, [(1, "Elena Vance")]),
                "target_role": FieldSpec("Staff Machine Learning Systems Engineer", 0.98, [(1, "Staff Machine Learning Systems Engineer")]),
                "years_exp": FieldSpec("7 years", 0.95, [(1, "7 years of full-time engineering")]),
                "education": FieldSpec("M.S. in Computer Science, University of Washington (2019)", 0.97, [(1, "University of Washington")]),
                "core_skills": FieldSpec(
                    ["Python", "Rust", "TypeScript", "FastAPI", "PyTorch", "vLLM", "PostgreSQL", "Docker"],
                    0.96,
                    [(1, "Python, Rust, TypeScript, FastAPI")],
                ),
                "highlight_project": FieldSpec(
                    "Cut manual contract audit time by 64% across 45 legal analysts with 97.1% citation accuracy",
                    0.94,
                    [(2, "Cut manual contract audit time by 64%")],
                ),
                "expected_salary": FieldSpec(None, 0.0, []),
            },
        ),
        DocSpec(
            doc_id="demo_resume_cn_1",
            template_id="resume",
            pdf_file="resume_cn_engineer.pdf",
            display_filename="林知远_资深AI研发工程师.pdf",
            verified=False,
            fields={
                "candidate_name": FieldSpec("林知远", 0.99, [(1, "林知远")]),
                "target_role": FieldSpec("资深 AI 工程研发 / Tech Lead", 0.98, [(1, "资深 AI 工程研发")]),
                "years_exp": FieldSpec("6 年", 0.96, [(1, "6 年全职研发经验")]),
                "education": FieldSpec("上海交通大学 · 计算机技术 · 硕士（2020）", 0.98, [(1, "上海交通大学")]),
                "core_skills": FieldSpec(
                    ["Python", "TypeScript", "FastAPI", "React", "PyMuPDF", "vLLM", "Docker"],
                    0.97,
                    [(1, "Python, TypeScript, FastAPI, React")],
                ),
                "highlight_project": FieldSpec(
                    "将财务团队月度发票对账耗时从 5 人日压缩至 4 小时，关键金额字段准确率达 98.6%",
                    0.95,
                    [(2, "将财务团队月度发票对账耗时从 5 人日压缩至 4 小时")],
                ),
                "expected_salary": FieldSpec(
                    "65–75W（面议）",
                    0.73,
                    [(1, "65–75W")],
                    needs_review=True,
                    warning="薪资为参考区间，请人工确认最终口径",
                ),
            },
        ),
    ]


def main() -> None:
    DEMO_PDF_DIR.mkdir(parents=True, exist_ok=True)
    DEMO_TS_PATH.parent.mkdir(parents=True, exist_ok=True)

    cjk_font = find_cjk_font()
    print(f"Using CJK font: {cjk_font}")

    generated_bytes: dict[str, bytes] = {
        "invoice_saas_en.pdf": build_invoice_saas_en(DEMO_PDF_DIR / "invoice_saas_en.pdf"),
        "invoice_cn_electronics.pdf": build_invoice_cn(DEMO_PDF_DIR / "invoice_cn_electronics.pdf", cjk_font),
        "paper_citegrid_en.pdf": build_paper_citegrid_en(DEMO_PDF_DIR / "paper_citegrid_en.pdf"),
        "paper_ragbench_en.pdf": build_paper_ragbench_en(DEMO_PDF_DIR / "paper_ragbench_en.pdf"),
        "resume_en_engineer.pdf": build_resume_en(DEMO_PDF_DIR / "resume_en_engineer.pdf"),
        "resume_cn_engineer.pdf": build_resume_cn(DEMO_PDF_DIR / "resume_cn_engineer.pdf", cjk_font),
    }

    for fname, raw in generated_bytes.items():
        print(f"  Generated {fname:32s} {len(raw) / 1024:6.1f} KB")

    templates = [tpl.model_dump(by_alias=True, exclude_none=True) for tpl in get_builtin_templates()]
    docs_by_template: dict[str, list[dict[str, Any]]] = {tpl["id"]: [] for tpl in templates}
    pdf_files_map: dict[str, str] = {}

    for spec in build_demo_specs():
        pdf_bytes = generated_bytes[spec.pdf_file]
        parsed = parse_pdf(pdf_bytes)
        assert parsed.blocks, f"No text blocks parsed for {spec.pdf_file}"
        pdf_files_map[spec.doc_id] = spec.pdf_file

        fields_out: dict[str, Any] = {}
        for field_key, fspec in spec.fields.items():
            citations = resolve_citations(parsed.blocks, fspec.matchers, doc_id=spec.doc_id, field_key=field_key)
            is_not_found = fspec.value is None
            if not is_not_found:
                assert len(citations) > 0, f"Non-null field {spec.doc_id}.{field_key} must have >=1 citation"
            fields_out[field_key] = {
                "value": fspec.value,
                "original_value": fspec.value,
                "edited": False,
                "confidence": fspec.confidence,
                "not_found": is_not_found,
                "needs_review": fspec.needs_review,
                "warning": fspec.warning,
                "citations": citations,
            }

        doc_state = {
            "doc_id": spec.doc_id,
            "filename": spec.display_filename,
            "page_count": parsed.page_count,
            "pages": [p.model_dump() for p in parsed.pages],
            "blocks": [b.model_dump() for b in parsed.blocks],
            "warnings": [w.model_dump() for w in parsed.warnings],
            "status": "extracted",
            "fields": fields_out,
            "verified": spec.verified,
        }
        docs_by_template[spec.template_id].append(doc_state)
        print(
            f"  Parsed    {spec.pdf_file:32s} {parsed.page_count}p / {len(parsed.blocks):3d} blocks / "
            f"{sum(len(v['citations']) for v in fields_out.values()):2d} citations"
        )

    bundle = {
        "templates": templates,
        "docsByTemplate": docs_by_template,
        "pdfFiles": pdf_files_map,
    }

    ts_content = (
        "// AUTO-GENERATED by scripts/build_demo_data.py — DO NOT EDIT MANUALLY.\n"
        "// Every block_id and normalized bbox is produced directly by backend/citegrid/parser.py.\n\n"
        'import type { DocState, TemplatePreset } from "../types";\n\n'
        "export interface DemoBundle {\n"
        "  templates: TemplatePreset[];\n"
        "  docsByTemplate: Record<string, DocState[]>;\n"
        "  pdfFiles: Record<string, string>;\n"
        "}\n\n"
        f"export const DEMO_BUNDLE: DemoBundle = {json.dumps(bundle, ensure_ascii=False, indent=2)};\n"
    )
    DEMO_TS_PATH.write_text(ts_content, encoding="utf-8")
    print(f"Wrote {DEMO_TS_PATH.relative_to(ROOT)} ({len(ts_content) / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
