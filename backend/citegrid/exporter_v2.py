"""Validate a frozen selection before projecting safe cells into each format."""

from __future__ import annotations

import csv
import io
import json
from collections import Counter
from dataclasses import dataclass
from typing import Iterator

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.utils import get_column_letter

from citegrid import limits
from citegrid.exporter import (
    _HEADER_FILL,
    _HEADER_FONT,
    _WARN_FILL,
    _format_tabular_value,
)
from citegrid.schemas import CiteGridError
from citegrid.schemas_v2 import (
    Cell,
    Definition,
    ExportDocumentV2,
    ExportRequestV2,
    ExportRow,
    Issue,
)

BLOCK_CODES = {
    "COLUMN_CONFLICT",
    "LAYOUT_MISMATCH",
    "ROW_CONFLICT",
    "PARTIAL_COVERAGE",
    "COUNT_UNKNOWN",
    "SOURCE_CHANGED",
    "BOUNDARY_CONFLICT",
}


def blockers(doc: ExportDocumentV2) -> list[Issue]:
    """Do not trust run_state or the UI's count of unresolved problems alone."""
    found = [i for i in doc.issues if not i.resolution and (i.severity == "block" or i.code in BLOCK_CODES)]
    c = doc.coverage
    excluded = {r.page for r in c.exclusions if not r.bbox and not r.row_id and not r.key}
    missing = set(c.requested_pages) - set(c.completed_pages) - excluded
    uncertain = doc.structure != "single" and (
        c.count_status not in ("confirmed", "exact")
        or c.observed_rows != len(doc.rows)
        or c.expected_rows != c.observed_rows
    )
    if (missing or c.missing_ranges or c.truncated or uncertain or doc.run_state == "partial") and not any(
        i.code in ("COUNT_UNKNOWN", "PARTIAL_COVERAGE") for i in found
    ):
        found.append(Issue(issue_id="coverage", code="PARTIAL_COVERAGE", severity="block"))
    for row_id, fields in [(None, doc.fields), *((r.row_id, r.fields) for r in doc.rows)]:
        for key, cell in fields.items():
            if any(e.row_id == row_id and (e.key == key or (row_id and not e.key)) for e in c.exclusions):
                continue
            if (
                cell.state in ("blocked", "unreadable", "failed") or BLOCK_CODES.intersection(cell.issues)
            ) and not any(i.row_id == row_id and i.key in (None, key) for i in found):
                target = json.dumps([row_id, key], ensure_ascii=False, separators=(",", ":"))
                found.append(
                    Issue(issue_id="cell:" + target, code="BLOCKED", severity="block", key=key, row_id=row_id)
                )
    return found


@dataclass
class SafeDocument:
    source: ExportDocumentV2
    rows: list[ExportRow]
    masked: set[tuple[str | None, str]]
    unverified: bool

    def cell(self, field: Definition, row: ExportRow | None) -> Cell | None:
        if (row.row_id if row else None, field.key) in self.masked:
            return None
        return (row or self.source).fields[field.key]


def prepare(req: ExportRequestV2) -> list[SafeDocument]:
    docs: list[SafeDocument] = []
    gaps = []
    scope = []
    row_count = 0
    for d in req.documents:
        if req.verified_only and not d.verified or d.run_state in ("never", "failed"):
            continue
        blocked = blockers(d)
        if blocked:
            ack = dict(
                doc_id=d.doc_id,
                result_revision=d.result_revision,
                issue_ids=sorted({i.issue_id for i in blocked}),
            )
            scope.append(ack)
            gaps.append(
                dict(**ack, ranges=[r.model_dump(exclude_none=True) for r in d.coverage.missing_ranges])
            )
        if req.verified_only and blocked:
            continue
        if any(i.code == "LAYOUT_MISMATCH" and not i.row_id and not i.key for i in blocked):
            continue
        if d.coverage.requested_pages and not d.coverage.completed_pages:
            continue
        excluded = {i.row_id for i in blocked if i.row_id and (not i.key or i.code == "ROW_CONFLICT")}
        masked = {(i.row_id, i.key) for i in blocked if i.key}
        excluded.update(e.row_id for e in d.coverage.exclusions if e.row_id and not e.key)
        masked.update((e.row_id, e.key) for e in d.coverage.exclusions if e.key)
        rows = sorted((r for r in d.rows if r.row_id not in excluded), key=lambda r: r.order)
        if d.structure == "records" and not rows and blocked:
            continue
        row_count += max(int(d.structure != "records"), len(rows))
        docs.append(SafeDocument(d, rows, masked, bool(blocked)))
    if scope:
        received = [
            dict(doc_id=a.doc_id, result_revision=a.result_revision, issue_ids=sorted(a.issue_ids))
            for a in req.partial_ack or []
        ]
        if not req.allow_partial or sorted(received, key=lambda x: x["doc_id"]) != sorted(
            scope, key=lambda x: x["doc_id"]
        ):
            raise CiteGridError(
                409, "PARTIAL_EXPORT_REQUIRES_CONFIRMATION", "请核对遗漏范围后重新确认导出", ranges=gaps
            )
    if not docs or not row_count and req.format != "json":
        raise CiteGridError(422, "NOTHING_TO_EXPORT", "没有可交付的记录，请检查筛选或使用 JSON 保存零行结果")
    if row_count > limits.MAX_EXPORT_ROWS:
        raise CiteGridError(
            413,
            "EXPORT_LIMIT_EXCEEDED",
            "导出记录过多，请按文档拆分",
            rows=row_count,
            limit=limits.MAX_EXPORT_ROWS,
        )
    return docs


def _json_field(cell: Cell | None, include: bool):
    if not include or not cell:
        return {"value": cell.value if cell else None}
    data = cell.model_dump(
        include={
            "value",
            "origin",
            "state",
            "citations",
            "edited",
            "source_edited",
            "model_confidence",
            "ocr_confidence",
            "evidence_status",
        }
    )
    data["citations"] = [c.model_dump(exclude_none=True) | {"block_id": c.block_id} for c in cell.citations]
    return dict(**data, confirmed=cell.confirmed, needs_review=cell.review)


def json_export(req: ExportRequestV2, docs: list[SafeDocument]) -> bytes:
    t = req.template
    output = [
        {
            "doc_id": d.source.doc_id,
            "filename": d.source.filename,
            "verified": d.source.verified and not d.unverified,
            "fields": {f.key: _json_field(d.cell(f, None), req.include_citations) for f in t.fields_schema},
            "rows": [
                {
                    "row_id": row.row_id,
                    "order": row.order,
                    "fields": {
                        f.key: _json_field(d.cell(f, row), req.include_citations) for f in t.row_schema
                    },
                }
                for row in d.rows
            ],
            **({"partial": True} if d.unverified else {}),
        }
        for d in docs
    ]
    return json.dumps(
        dict(version=2, structure=t.structure, documents=output), ensure_ascii=False, allow_nan=False
    ).encode("utf-8")


def _header(req: ExportRequestV2, title: str) -> list[str]:
    main, detail = req.template.fields_schema, req.template.row_schema
    if title == "CiteGrid":
        head = ["文件名" if req.lang == "zh" else "Filename"]
    else:
        head = ["filename", "doc_id"]
        if title != "Main":
            head.append("row_id")
        if title == "Combined":
            head.append("row_kind")
    if title in ("Records", "Details"):
        main = []
    elif title == "Main":
        detail = []
    suffixes = (
        (
            ["_页", "_来源", "_OCR", "_模型", "_复核"]
            if req.lang == "zh"
            else ["_pages", "_source", "_ocr", "_model", "_review"]
        )
        if req.include_citations
        else []
    )
    reserved = set(head)
    for prefix, fields in (("main.", main), ("detail.", detail)):
        labels = [f.label_en if req.lang == "en" and f.label_en else f.label for f in fields]
        counts = Counter(labels)
        for label, f in zip(labels, fields, strict=True):
            name = (prefix if title == "Combined" else "") + label
            if counts[label] > 1 or any(name + s in reserved for s in ["", *suffixes]):
                base = name + f" ({f.key})"
                name = base
                n = 2
                while any(name + s in reserved for s in ["", *suffixes]):
                    name = f"{base} {n}"
                    n += 1
            segment = [name, *(name + s for s in suffixes)]
            reserved.update(segment)
            head.extend(segment)
    if len(head) > 16_384:
        raise CiteGridError(413, "EXPORT_LIMIT_EXCEEDED", "导出列数超过上限，请拆分字段或关闭出处")
    return head


def _data(req: ExportRequestV2, docs: list[SafeDocument], title: str) -> Iterator[tuple[list, set[int]]]:
    main, detail = req.template.fields_schema, req.template.row_schema
    for d in docs:
        src = d.source
        for row in (
            [None] if title in ("Main", "CiteGrid") else d.rows or ([None] if title == "Combined" else [])
        ):
            values = [src.filename]
            warnings: set[int] = set()
            if title != "CiteGrid":
                values.append(src.doc_id)
            if title in ("Combined", "Records", "Details"):
                values.append(row.row_id if row else None)
            if title == "Combined":
                values.append("detail" if row else "partial" if d.unverified else "empty")
            groups = []
            if title not in ("Records", "Details"):
                groups.append((main, None))
            if title not in ("Main", "CiteGrid"):
                groups.append((detail, row))
            for fields, target in groups:
                for f in fields:
                    cell = d.cell(f, target) if target or fields is main else None
                    value = cell.value if cell else None
                    if cell and (cell.review or f.required and value is None and not cell.confirmed):
                        warnings.add(len(values))
                    values.append(_format_tabular_value(value, for_xlsx=req.format == "xlsx"))
                    if req.include_citations:
                        if cell is None:
                            values.extend([None] * 5)
                        else:
                            pages = ";".join(f"P{p}" for p in sorted({c.page for c in cell.citations}))
                            sources = ";".join(sorted({c.source for c in cell.citations}))
                            review = (
                                "confirmed"
                                if cell.confirmed
                                else "review"
                                if cell.review
                                else cell.evidence_status
                            )
                            values.extend(
                                [pages, sources, cell.ocr_confidence, cell.model_confidence, review]
                            )
            yield values, warnings


def xlsx_export(req: ExportRequestV2, docs: list[SafeDocument], titles: list[str]) -> bytes:
    headers = [_header(req, title) for title in titles]

    # Fail before creating worksheet streams. openpyxl otherwise silently truncates strings.
    # Validate the exact generated headings, identifiers, evidence and visible
    # fields. Excluded long values do not belong to the exported projection.
    def check_width(values):
        if any(isinstance(value, str) and len(value) > 32_767 for value in values):
            raise CiteGridError(
                413, "EXPORT_LIMIT_EXCEEDED", "Excel 单格文字超过 32767 字符，请改用 CSV 或 JSON"
            )

    for title, head in zip(titles, headers, strict=True):
        check_width(head)
        for values, _ in _data(req, docs, title):
            check_width(values)
    wb = Workbook(write_only=True)
    for title, head in zip(titles, headers, strict=True):
        ws = wb.create_sheet(title)
        ws.freeze_panes = "A2"
        for n, label in enumerate(head, 1):
            ws.column_dimensions[get_column_letter(n)].width = min(48, max(16, len(label) * 2 + 6))

        def append(values: list, warn: set[int], header=False, *, ws=ws):
            record = []
            for i, value in enumerate(values):
                cell = WriteOnlyCell(ws, value=_format_tabular_value(value, for_xlsx=True))
                if isinstance(cell.value, str):
                    cell.data_type = "s"
                if header:
                    cell.font, cell.fill = _HEADER_FONT, _HEADER_FILL
                elif i in warn:
                    cell.fill = _WARN_FILL
                record.append(cell)
            ws.append(record)

        append(head, set(), True)
        for values, warnings in _data(req, docs, title):
            append(values, warnings)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def generate_export_file_v2(req: ExportRequestV2) -> tuple[bytes, str, str]:
    docs = prepare(req)
    titles = {"single": ["CiteGrid"], "records": ["Records"], "master_detail": ["Main", "Details"]}[
        req.template.structure
    ]
    if req.format == "json":
        data, media = json_export(req, docs), "application/json"
    elif req.format == "xlsx":
        data = xlsx_export(req, docs, titles)
        media = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    else:
        title = "Combined" if len(titles) == 2 else titles[0]
        out = io.StringIO()
        writer = csv.writer(out, lineterminator="\r\n")
        writer.writerow(_header(req, title))
        writer.writerows(values for values, _ in _data(req, docs, title))
        data, media = out.getvalue().encode("utf-8-sig"), "text/csv; charset=utf-8"
    return data, media, f"citegrid_export.{req.format}"
