"""Stateless multi-format exporter (.xlsx, .csv with UTF-8 BOM, .json)."""

from __future__ import annotations

import csv
import io
import json
import re
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

from citegrid.schemas import Citation, ExportDocument, ExportFieldResult, ExportRequest, Lang, SchemaField

LOW_CONFIDENCE_THRESHOLD = 0.80
# Strip characters rejected by the XLSX XML writer
_ILLEGAL_XLSX_CHARS_RE = re.compile(r"[\x00-\x08\x0b-\x0c\x0e-\x1f\ufffe\uffff]")

_HEADER_FILL = PatternFill(start_color="E2E8F0", end_color="E2E8F0", fill_type="solid")
_HEADER_FONT = Font(bold=True)
_WARN_FILL = PatternFill(start_color="FEF3C7", end_color="FEF3C7", fill_type="solid")


def _sanitize_xlsx_str(text: str) -> str:
    return _ILLEGAL_XLSX_CHARS_RE.sub("", text)


def _filter_documents(req: ExportRequest) -> list[ExportDocument]:
    if req.verified_only:
        return [doc for doc in req.documents if doc.verified]
    return list(req.documents)


def _header_labels(lang: Lang) -> tuple[str, str, str]:
    if lang == "en":
        return ("Filename", "Source", "Confidence")
    return ("文件名", "出处", "置信度")


def _build_tabular_headers(schema: list[SchemaField], include_citations: bool, lang: Lang) -> list[str]:
    filename_col, source_suffix, conf_suffix = _header_labels(lang)
    headers = [filename_col]
    for field in schema:
        headers.append(field.label)
        if include_citations:
            headers.append(f"{field.label}_{source_suffix}")
            headers.append(f"{field.label}_{conf_suffix}")
    return headers


def _format_citation_pages(citations: list[Citation]) -> str:
    if not citations:
        return ""
    unique_pages = sorted({c.page for c in citations})
    return ";".join(f"P{p}" for p in unique_pages)


def _format_tabular_value(value: Any, *, for_xlsx: bool) -> Any:
    if value is None:
        return None if for_xlsx else ""
    if isinstance(value, list):
        joined = "; ".join(str(item) for item in value)
        return _sanitize_xlsx_str(joined) if for_xlsx else joined
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return value if for_xlsx else str(value)
    text = str(value)
    return _sanitize_xlsx_str(text) if for_xlsx else text


def _is_low_confidence_cell(field_res: ExportFieldResult | None) -> bool:
    if field_res is None:
        return False
    if field_res.needs_review:
        return True
    if field_res.value is not None and not field_res.not_found and field_res.confidence < LOW_CONFIDENCE_THRESHOLD:
        return True
    return False


def export_to_xlsx(req: ExportRequest) -> bytes:
    docs = _filter_documents(req)
    headers = _build_tabular_headers(req.fields_schema, req.include_citations, req.lang)

    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "CiteGrid"
    ws.freeze_panes = "A2"

    # Header row
    for col_idx, header in enumerate(headers, start=1):
        cell = ws.cell(row=1, column=col_idx, value=_sanitize_xlsx_str(header))
        cell.data_type = "s"
        cell.font = _HEADER_FONT
        cell.fill = _HEADER_FILL

    # Data rows
    for row_idx, doc in enumerate(docs, start=2):
        ws.cell(row=row_idx, column=1, value=_sanitize_xlsx_str(doc.filename)).data_type = "s"
        col_cursor = 2
        for schema_field in req.fields_schema:
            field_res = doc.fields.get(schema_field.key)
            val_cell = ws.cell(
                row=row_idx,
                column=col_cursor,
                value=_format_tabular_value(field_res.value if field_res else None, for_xlsx=True),
            )
            # Extracted text is data, even if openpyxl infers a formula or an error.
            if isinstance(val_cell.value, str):
                val_cell.data_type = "s"
            if _is_low_confidence_cell(field_res):
                val_cell.fill = _WARN_FILL
            col_cursor += 1

            if req.include_citations:
                source_str = _format_citation_pages(field_res.citations) if field_res else ""
                conf_val = round(float(field_res.confidence), 4) if field_res is not None else None
                ws.cell(row=row_idx, column=col_cursor, value=source_str or None)
                ws.cell(row=row_idx, column=col_cursor + 1, value=conf_val)
                col_cursor += 2

    # Reasonable column widths for readability in Excel/WPS
    for col_idx in range(1, len(headers) + 1):
        col_letter = get_column_letter(col_idx)
        max_len = max(
            (len(str(ws.cell(row=r, column=col_idx).value or "")) for r in range(1, len(docs) + 2)),
            default=12,
        )
        ws.column_dimensions[col_letter].width = min(48, max(12, max_len + 4))

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def export_to_csv(req: ExportRequest) -> bytes:
    docs = _filter_documents(req)
    headers = _build_tabular_headers(req.fields_schema, req.include_citations, req.lang)

    sio = io.StringIO()
    writer = csv.writer(sio, lineterminator="\r\n")
    writer.writerow(headers)

    for doc in docs:
        row: list[str] = [doc.filename]
        for schema_field in req.fields_schema:
            field_res = doc.fields.get(schema_field.key)
            row.append(str(_format_tabular_value(field_res.value if field_res else None, for_xlsx=False)))
            if req.include_citations:
                if field_res is None:
                    row.extend(["", ""])
                else:
                    row.append(_format_citation_pages(field_res.citations))
                    row.append(str(round(float(field_res.confidence), 4)))
        writer.writerow(row)

    # Prepend UTF-8 BOM (\ufeff) so Excel on Windows/macOS opens Chinese without mojibake
    return ("\ufeff" + sio.getvalue()).encode("utf-8")


def export_to_json(req: ExportRequest) -> bytes:
    docs = _filter_documents(req)
    payload: list[dict[str, Any]] = []

    for doc in docs:
        fields_out: dict[str, Any] = {}
        for schema_field in req.fields_schema:
            field_res = doc.fields.get(schema_field.key)
            raw_value = field_res.value if field_res is not None else None

            if req.include_citations:
                fields_out[schema_field.key] = {
                    "value": raw_value,
                    "confidence": round(float(field_res.confidence), 4) if field_res is not None else 0.0,
                    "edited": field_res.edited if field_res is not None else False,
                    "needs_review": field_res.needs_review if field_res is not None else False,
                    "citations": [
                        {
                            "page": c.page,
                            "block_id": c.block_id,
                            "bbox": list(c.bbox),
                        }
                        for c in (field_res.citations if field_res is not None else [])
                    ],
                }
            else:
                fields_out[schema_field.key] = {
                    "value": raw_value,
                }

        entry: dict[str, Any] = {
            "doc_id": doc.doc_id,
            "filename": doc.filename,
            "verified": doc.verified,
            "fields": fields_out,
        }
        payload.append(entry)

    return json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")


def generate_export_file(req: ExportRequest) -> tuple[bytes, str, str]:
    """Return `(content_bytes, media_type, download_filename)` for the requested export format."""
    if req.format == "xlsx":
        return (
            export_to_xlsx(req),
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "citegrid_export.xlsx",
        )
    if req.format == "csv":
        return (
            export_to_csv(req),
            "text/csv; charset=utf-8",
            "citegrid_export.csv",
        )
    if req.format == "json":
        return (
            export_to_json(req),
            "application/json; charset=utf-8",
            "citegrid_export.json",
        )
    raise ValueError(f"Unsupported format: {req.format}")
