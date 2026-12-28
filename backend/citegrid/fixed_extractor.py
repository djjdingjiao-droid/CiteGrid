"""Read-only fixed extraction. Covers the complete area, including unseen rows."""

from __future__ import annotations

from dataclasses import dataclass
from statistics import median

from citegrid.column_reader import ColumnReader, row_sources
from citegrid.evidence import (
    canonical,
    cell,
    clipped_text,
    compact,
    intersects,
    parse_number,
    reference,
)
from citegrid.geometry import FULL, area, center, inside, intersect
from citegrid.jobs import new_id
from citegrid.limits import MAX_EXPORT_ROWS
from citegrid.schemas import CiteGridError
from citegrid.schemas_v2 import TableRegion
from citegrid.table_layout import label_box, row_bands, usable


def page_numbers(rule, doc):
    if rule.page_rule == "each":
        return list(range(1, len(doc.pages) + 1))
    if rule.page_rule == "number":
        return [rule.page]
    return [len(doc.pages) if rule.page_rule == "last" else 1]


def aspect_matches(page, ratio):
    return bool(ratio and abs((page.width / page.height) / ratio - 1) <= 0.05 + 1e-10)


def column_boxes(rule, scale=1.0, shift=0.0):
    x, _, r, _ = rule.bbox

    def coord(v):
        return (x + v * (r - x)) * scale + shift

    return {col.key: (coord(col.x[0]), 0.0, coord(col.x[1]), 1.0) for col in rule.columns}


def header_text(refs):
    return canonical(" ".join(r["text"] for r in refs))


def projected_header(page, band, rule):
    """Use two distinct headers for scale. Detector jitter within the printed stroke
    margins isn't layout drift. Never derive a centre by dividing a glued string."""
    l, _, r, _ = rule.bbox
    sample = [
        l + (c.header_center if c.header_center is not None else sum(c.x) / 2) * (r - l) for c in rule.columns
    ]
    actual = []
    for i, title in enumerate(rule.header):
        matched = [b for b in band.blocks if canonical(b["text"]) == canonical(title)]
        if len(matched) == 1:
            actual.append((sample[i], center(matched[0]["bbox"])[0]))
    scale, shift = 1.0, 0.0
    tolerance = max(0.002, band.height * page.height / page.width * 0.16)
    if actual and any(abs(a - b) > tolerance for a, b in actual):
        if len(actual) > 1:
            distance = actual[-1][0] - actual[0][0]
            if distance <= 0:
                return None
            scale = (actual[-1][1] - actual[0][1]) / distance
        shift = actual[0][1] - scale * actual[0][0]
    if not 0.8 - 1e-9 <= scale <= 1.25 + 1e-9 or abs(shift) > 0.15 + 1e-9:
        return None
    result = column_boxes(rule, scale, shift)
    if any(box[0] < -1e-8 or box[2] > 1 + 1e-8 for box in result.values()):
        return None
    return {k: intersect(b, FULL) for k, b in result.items()}


def looks_like_header(band, rule):
    if not rule.header:
        return False
    text = compact(band.text)
    if not text:
        return False
    offset = 0
    for heading in rule.header:
        token = compact(heading)
        pos = text.find(token, offset)
        if pos < 0:
            return False
        offset = pos + len(token)
    return True


@dataclass
class TableState:
    columns: dict | None = None
    ratio: float | None = None
    last_page: int | None = None
    last_bottom: float = 0
    ended: bool = False
    seen_header: bool = False


class FixedReader:
    def __init__(self, service, doc, params, job):
        self.service = service
        self.doc = doc
        self.params = params
        self.job = job
        self.t = params.template
        self.defs = {f.key: f for f in self.t.row_schema}
        self.main = {f.key: f for f in self.t.fields_schema}
        self.reader = ColumnReader(service, job)
        self.fields = {}
        self.rows = []
        self.issues = []
        self.missing = []
        self.table = TableState()
        self.unknown = False
        self.requested = set()
        self.completed = set()
        self.targets = {t.key for t in params.targets or ()}
        self.required = self.targets or set(self.main) | set(self.defs)

    def issue(self, code, *, page=None, box=None, key=None, row=None, severity="block", gap=False):
        item = dict(issue_id=new_id("issue"), code=code, severity=severity)
        if page is not None:
            item["page"] = page
        if box is not None and area(box):
            item["bbox"] = box
        if key:
            item["key"] = key
        if row is not None:
            item["candidate_id"] = row
        self.issues.append(item)
        if gap:
            self.unknown = True
            self.missing.append(
                dict(reason=code, page=page or 1, **{k: item[k] for k in ("key", "bbox") if k in item})
            )

    def page(self, n, box, key=None):
        self.job.check()
        self.service.get(self.doc.doc_id, self.params.base_revision)
        self.requested.add(n)
        self.job.page = n
        if n > len(self.doc.pages):
            self.issue("LAYOUT_MISMATCH", page=n, box=box, key=key, gap=True)
            return None
        page = self.doc.page(n)
        if not page.covers(box):
            self.issue("PARTIAL_COVERAGE", page=n, box=box, key=key, gap=True)
            return None
        self.completed.add(n)
        return page

    async def document_field(self, rule):
        field = self.main[rule.key]
        refs = []
        issue = None
        for n in page_numbers(rule, self.doc):
            page = self.page(n, rule.bbox, field.key)
            if not page:
                issue = "PARTIAL_COVERAGE"
                continue
            box = (
                label_box(page, rule)
                if rule.kind == "label"
                else (rule.bbox if aspect_matches(page, rule.page_aspect) else None)
            )
            if not box:
                if rule.page_rule == "each" and rule.kind == "label":
                    continue
                self.issue("LAYOUT_MISMATCH", page=n, box=rule.bbox, key=field.key)
                issue = "LAYOUT_MISMATCH"
                continue
            selected = []
            crossing = []
            for block in page.blocks:
                if block.get("alternative") or not intersects(block, box):
                    continue
                if block.get("occluded") and any(area(intersect(b, box)) for b in block["occluded"]):
                    continue
                part = clipped_text(block, box)
                if part:
                    selected.append(part)
                elif area(intersect(block["bbox"], box)) > 0.15 * area(block["bbox"]):
                    crossing.append(block)
            if crossing:
                # A separately confirmed rectangular crop may hold part of an OCR line.
                selected = await self.reader.crop(page, box, [*crossing, *selected])
                if not selected:
                    self.issue("COLUMN_CONFLICT", page=n, box=box, key=field.key)
                    issue = "COLUMN_CONFLICT"
                    continue
            for part in selected:
                refs.append(reference(part, page))
        values = {canonical(r["text"]) for r in refs}
        if (
            len(refs) > 1
            and field.type != "List"
            and (len(values) > 1 or len({r["page"] for r in refs}) < len(refs))
        ):
            issue = "COLUMN_CONFLICT"
            self.issue(issue, page=refs[0]["page"], box=rule.bbox, key=field.key)
        if not refs and rule.kind == "label" and rule.page_rule == "each" and not issue:
            issue = "LAYOUT_MISMATCH"
            self.issue(issue, key=field.key, box=rule.bbox)
        if len(refs) > 1 and field.type != "List" and len(values) == 1:
            refs = refs[:1]
        result = cell(field, refs, blocked=issue, state="unreadable" if issue == "PARTIAL_COVERAGE" else None)
        if result["state"] == "blocked" and not issue:
            self.issue("COLUMN_CONFLICT", page=refs[0]["page"], box=rule.bbox, key=field.key)
        self.fields[field.key] = result

    async def header(self, page, band, rule):
        columns = projected_header(page, band, rule)
        if not columns:
            return None
        refs, failed = await self.reader.resolve(page, band, columns, self.defs, heading=True)
        if failed:
            return None
        for col, title in zip(rule.columns, rule.header):
            evidence = refs[col.key]
            if not evidence or header_text(evidence) != canonical(title):
                return None
            if not all(inside(columns[col.key], *center(r["bbox"])) for r in evidence):
                return None
        return columns

    def fail_layout(self, page, rule):
        self.issue("LAYOUT_MISMATCH", page=page.page, box=rule.bbox, gap=True)

    def may_wrap(self, rule, refs, previous, page, band, spacing, cross):
        keys = {key for key, v in refs.items() if v}
        if not self.rows or not keys or not keys <= set(rule.wrap_keys) or band.ambiguous:
            return False
        if not all(self.rows[-1]["fields"][key]["state"] in ("present", "not_found") for key in keys):
            return False
        if any(parse_number(r["text"]) is not None for key in keys for r in refs[key]):
            return False
        if cross:
            if (
                self.doc.kind != "pdf"
                or not self.table.last_page
                or self.table.last_page + 1 != page.page
                or self.table.last_bottom < 0.84
            ):
                return False
            # A high page position alone does not prove continuation.
            fields = self.rows[-1]["fields"]
            unfinished = any(
                str(fields[key]["value"] or "").endswith(("-", "‐", "–", "…", "、")) for key in keys
            )
            return unfinished and band.bbox[1] < 0.35
        return previous is not None and band.y - previous.y <= 1.5 * spacing and not previous.ambiguous

    def append_wrapped(self, refs):
        last = self.rows[-1]
        for key, extra in refs.items():
            if extra:
                prior = last["fields"][key]["citations"]
                last["fields"][key] = cell(self.defs[key], prior + extra)
        last["source_refs"] = row_sources(last["fields"])

    async def table_page(self, page, rule):
        bands = row_bands(usable(page))
        state = self.table
        index = 0
        if rule.header:
            entry = next((i for i, b in enumerate(bands) if looks_like_header(b, rule)), None)
            if entry is None:
                if not (
                    state.columns and rule.continuation == "continuous" and aspect_matches(page, state.ratio)
                ):
                    return self.fail_layout(page, rule)
                columns = state.columns
            else:
                columns = await self.header(page, bands[entry], rule)
                if not columns:
                    return self.fail_layout(page, rule)
                index = entry + 1
                state.seen_header = True
        else:
            if not aspect_matches(page, rule.page_aspect):
                return self.fail_layout(page, rule)
            columns = column_boxes(rule)
        state.columns = columns
        state.ratio = page.width / page.height
        candidates = [
            band
            for band in bands[index:]
            if (rule.header or band.bbox[3] > rule.bbox[1])
            and any(intersects(b, box) for b in band.blocks for box in columns.values())
        ]
        if not rule.header and not candidates:
            self.issue("COUNT_UNKNOWN", page=page.page, box=rule.bbox, gap=True)
            return
        starts = [
            b.y for b in candidates if any(intersects(v, columns[rule.row_start_key]) for v in b.blocks)
        ]
        gaps = [b - a for a, b in zip(starts, starts[1:])]
        spacing = median(gaps) if gaps else rule.line_height
        previous = None
        stop_key = rule.stop_key or rule.columns[0].key
        stop_labels = {canonical(v) for v in rule.stop_labels}
        for i, band in enumerate(candidates):
            self.job.check()
            if rule.end_y is not None and band.bbox[1] >= rule.end_y:
                break
            if (
                (rule.end_y is not None and band.bbox[3] > rule.end_y)
                or not rule.header
                and band.bbox[1] < rule.bbox[1]
                or band.bbox[3] >= 1 - 1e-8
            ):
                self.issue("BOUNDARY_CONFLICT", page=page.page, box=band.bbox, gap=True)
                if rule.end_y is not None and band.bbox[3] > rule.end_y:
                    break
                continue
            if looks_like_header(band, rule):
                repeated = await self.header(page, band, rule)
                if (
                    not repeated
                    or repeated.keys() != columns.keys()
                    or any(max(abs(repeated[k][i] - v[i]) for i in (0, 2)) > 0.01 for k, v in columns.items())
                ):
                    self.issue("LAYOUT_MISMATCH", page=page.page, box=band.bbox, gap=True)
                    return
                previous = None
                continue
            refs, affected = await self.reader.resolve(page, band, columns, self.defs)
            token = header_text(refs[stop_key])
            # An end label is a whole designated cell. Do not truncate on a product substring.
            nonempty = {k for k, v in refs.items() if v}
            independent = not (affected or any(self.defs[k].type != "Number" for k in nonempty - {stop_key}))
            if independent and token in stop_labels:
                state.ended = True
                break
            uncertain_stop = token in {"小计", "总计", "合计", "total", "subtotal", "grand total"}
            conflict = not refs[rule.row_start_key] or band.ambiguous or uncertain_stop
            if (
                conflict
                and not uncertain_stop
                and not affected
                and self.may_wrap(rule, refs, previous, page, band, spacing, cross=i == 0)
            ):
                next_is_start = i + 1 >= len(candidates) or any(
                    intersects(b, columns[rule.row_start_key]) for b in candidates[i + 1].blocks
                )
                if next_is_start:
                    self.append_wrapped(refs)
                    previous = band
                    state.last_bottom = band.bbox[3]
                    continue
            if previous and band.y - previous.y > 2 * spacing + 1e-7:
                self.issue("LARGE_GAP", page=page.page, box=band.bbox, severity="review")
            if len(self.rows) >= MAX_EXPORT_ROWS:
                raise CiteGridError(413, "EXTRACTION_LIMIT_EXCEEDED", "记录超出上限，请缩小范围后重试")
            candidate = new_id("candidate")
            if conflict:
                self.issue("ROW_CONFLICT", page=page.page, box=band.bbox, row=candidate, gap=True)
            fields = {}
            for key, definition in self.defs.items():
                if key not in columns:
                    fields[key] = cell(definition, blocked="REGION_MISSING")
                    continue
                fields[key] = cell(
                    definition, refs[key], blocked="COLUMN_CONFLICT" if key in affected else None
                )
                if fields[key]["state"] == "blocked":
                    l, _, r, _ = columns[key]
                    self.issue(
                        "COLUMN_CONFLICT",
                        page=page.page,
                        box=(l, band.top, r, band.bottom),
                        key=key,
                        row=candidate,
                    )
            self.rows.append(
                dict(
                    candidate_id=candidate,
                    fields=fields,
                    source_refs=row_sources(fields),
                    page=page.page,
                    bbox=band.bbox,
                    region_id=rule.id,
                )
            )
            previous = band
            state.last_bottom = band.bbox[3]
        state.last_page = page.page

    async def read(self):
        table = None
        for rule in self.t.regions:
            if isinstance(rule, TableRegion):
                table = rule
            elif rule.key in self.required:
                await self.document_field(rule)
        for k in self.main.keys() - self.fields.keys():
            if k in self.required:
                self.issue("REGION_MISSING", key=k, gap=True)
                self.fields[k] = cell(self.main[k], blocked="REGION_MISSING")
        multi = bool(self.defs and self.required & self.defs.keys())
        if multi and table:
            for key in self.required & self.defs.keys() - {c.key for c in table.columns}:
                self.issue("REGION_MISSING", key=key, gap=True)
            for n in page_numbers(table, self.doc):
                if self.table.ended:
                    break
                page = self.page(n, table.bbox)
                if page:
                    await self.table_page(page, table)
                if self.job.done < self.job.total:
                    self.job.advance()
        elif multi:
            self.issue("REGION_MISSING", gap=True)
        self.service.get(self.doc.doc_id, self.params.base_revision)
        return self.snapshot(multi)

    def snapshot(self, multi):
        count = None if self.unknown or not multi else len(self.rows)
        coverage = dict(
            requested_pages=sorted(self.requested),
            completed_pages=sorted(self.completed),
            missing_ranges=self.missing,
            truncated=False,
            expected_rows=count,
            observed_rows=len(self.rows),
            count_status="not_applicable" if not multi else "unknown" if self.unknown else "exact",
            exclusions=[],
        )
        partial = any(i["severity"] == "block" for i in self.issues)
        return dict(
            doc_id=self.doc.doc_id,
            base_revision=self.params.base_revision,
            template_revision=self.params.template_revision,
            method="fixed",
            fields=self.fields,
            rows=self.rows,
            coverage=coverage,
            issues=self.issues,
            warnings=self.job.warnings,
            partial=partial,
            local_rereads=self.reader.rereads,
        )
