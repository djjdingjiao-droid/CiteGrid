"""Generate deterministic, unbranded input files and answers *before* running any OCR.

These are test inputs only. No font files are copied into source or the wheel.
"""

from __future__ import annotations

import json
import sys
from io import BytesIO
from pathlib import Path

import pymupdf
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tests" / "fixtures" / "v03"
S9 = json.loads((FIXTURES / "records_5x2.json").read_text("utf8"))
MANIFEST = json.loads((FIXTURES / "acceptance.json").read_text("utf8"))


def font(size, zh=False):
    paths = (
        [
            "/System/Library/Fonts/Supplemental/Songti.ttc",
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
            "simsun.ttc",
        ]
        if zh
        else ["/System/Library/Fonts/Helvetica.ttc", "DejaVuSans.ttf", "arial.ttf"]
    )
    for p in paths:
        try:
            return ImageFont.truetype(p, size)
        except OSError:
            pass
    return ImageFont.load_default(size=size)


def png(im):
    with BytesIO() as buf:
        im.save(buf, "PNG")
        return buf.getvalue()


def s9(count=5, gap=12, *, header=True, blank=None, total=False, height=None, start=0, lines=False):
    rows = S9["rows"]
    h = height or 60 + 38 * (count + int(blank is not None) + int(total))
    im = Image.new("RGB", (600, h), "white")
    g = ImageDraw.Draw(im)
    f, cn = font(16), font(16, True)
    if lines:
        for x in (100, 310, 365 + gap / 2):
            g.line((x, 8, x, h - 8), fill="#bbbbbb")
    for i in range(count + 1 + int(total)):
        if i == 0:
            if not header:
                continue
            values = S9["template"]["regions"][0]["header"]
        elif i > count:
            values = ["合计", "", "", "926.00"]
        else:
            order, stamp, qty, amount = rows[(i - 1 + start) % 5]
            values = [f"{7 + start + i - 1:04d}", stamp, str(qty) if qty is not None else "", f"{amount:.2f}"]
        y = 22 + 38 * (i + int(blank is not None and i > blank))
        for x, value in zip((20, 150, 365, 365 + gap), values):
            g.text(
                (x, y),
                value,
                font=cn if not i or i > count else f,
                fill="#252525",
                anchor="rt" if x == 365 else "lt",
            )
    return png(im)


def scans(name="invoice_saas_en", *, footer=False, overlay=False):
    with pymupdf.open(ROOT / "frontend/public/demo" / (name + ".pdf")) as src, pymupdf.open() as dst:
        page = src[0]
        original = page.get_pixmap(dpi=144).tobytes("png")
        if overlay:
            dst.insert_pdf(src)
            p = dst[0]
        else:
            p = dst.new_page(width=page.rect.width, height=page.rect.height)
        p.insert_image(p.rect, stream=original, overlay=False)
        if footer:
            p.insert_text((p.rect.width / 2, p.rect.height - 5), "Page 1", fontsize=10)
        return dst.tobytes()


def mixed():
    with pymupdf.open() as doc:
        p = doc.new_page(width=640, height=400)
        p.insert_text((30, 43), "CiteGrid Billing Summary", fontsize=21)
        p.insert_image(pymupdf.Rect(20, 77, 620, 327), stream=s9())
        p = doc.new_page(width=600, height=250)
        p.insert_image(p.rect, stream=s9())
        doc.new_page(width=600, height=250)
        return doc.tobytes()


def evaluation(kind, idx):
    spec = MANIFEST["evaluation"][kind]
    assert 0 <= idx < spec["count"]
    n = spec["rows_per_page"]
    zh = idx % 2 == 0
    size, xs, first, step, text_size = {
        "screens": ((1920, 1080), (106, 578, 1124, 1520), 253, 123, 40),
        "long": ((1440, 18000), (93, 480, 924, 1165), 65, 100, 37),
        "scans": ((1224, 1584), (74, 389, 742, 950), 626, 130, 31),
        "mixed": ((1200, 600), (52, 342, 730, 948), 155, 103, 32),
    }[kind]
    im = Image.new("RGB", size, "white")
    draw = ImageDraw.Draw(im)
    labels = ["订单编号", "下单日期", "数量", "金额"] if zh else ["Order ID", "Date", "Qty", "Amount"]
    normal = font(text_size)
    answer = dict(
        kind=kind, index=idx, size=size, fields=["order_no", "date", "qty", "amount"], lines=[], rows=[]
    )

    def write(x, y, text, style=normal):
        draw.text((x, y), text, font=style, fill="#20252d", anchor="lt")
        return dict(text=text, bbox=draw.textbbox((x, y), text, font=style, anchor="lt"))

    if kind in ("screens", "scans"):
        caption = (
            ("订单明细" if zh else "Order summary")
            if kind == "screens"
            else ("账单明细" if zh else "Invoice")
        )
        answer["lines"].append([write(xs[0], 46, caption, font(text_size + 10, zh))])
    for i in range(-1 if kind != "long" else 0, n):
        y = first + i * step
        vals = (
            labels
            if i == -1
            else [
                f"{70001 + 1000 * idx + i:08d}",
                f"2026-12-{i % 28 + 1:02d}",
                str(i % 21 + 1),
                f"{[20, 399, 90, 399, 18, 198][i % 6]:.2f}",
            ]
        )
        row = [write(x, y, v, font(text_size, zh) if i == -1 else normal) for x, v in zip(xs, vals)]
        answer["lines"].append(row)
        if i >= 0:
            answer["rows"].append(row)
        if i == -1:
            draw.line((xs[0], y + text_size + 25, size[0] - 56, y + text_size + 25), fill="#afbbc4", width=2)
    if kind in ("screens", "long"):
        return png(im), answer
    with pymupdf.open() as pdf:
        if kind == "mixed":
            p = pdf.new_page(width=650, height=510)
            p.insert_text((25, 56), "Monthly orders", fontsize=21)
            target = pymupdf.Rect(25, 100, 625, 400)
            answer["lines"].insert(0, [dict(text="Monthly orders", bbox=[50, 67, 339, 125])])
            for line in answer["lines"][1:]:
                for c in line:
                    x, y, r, b = c["bbox"]
                    c["bbox"] = [50 + x, 200 + y, 50 + r, 200 + b]
            answer["size"] = [1300, 1020]
        else:
            p = pdf.new_page(width=612, height=792)
            target = p.rect
        p.insert_image(target, stream=png(im))
        return pdf.tobytes(), answer


def examples(folder):
    root = Path(folder)
    root.mkdir(parents=True, exist_ok=True)
    for count in (3, 5, 12):
        (root / f"orders-{count:02}.png").write_bytes(s9(count))
    (root / "scan.pdf").write_bytes(scans(footer=True))
    (root / "mixed.pdf").write_bytes(mixed())
    (root / "screen.png").write_bytes(evaluation("screens", 0)[0])
    (root / "long.png").write_bytes(evaluation("long", 0)[0])


if __name__ == "__main__":
    examples(sys.argv[1])
