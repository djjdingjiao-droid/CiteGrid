"""Prepare evidence before model access. Keep column boundaries and row identity server-side."""

from __future__ import annotations

from citegrid.evidence import compact, reference
from citegrid.fixed_extractor import FixedReader, page_numbers
from citegrid.geometry import FULL, center
from citegrid.schemas import CiteGridError
from citegrid.schemas_v2 import TableRegion
from citegrid.table_layout import LayoutRequest, layout_hint, row_bands, usable


def _names(field):
    return {compact(name).replace("_", "") for name in (field.key, field.label, field.label_en) if name}


def infer_region(page, definitions, rule=None):
    """Accept a suggestion only when headings map uniquely. Never assume schema order."""
    names = {key: _names(f) for key, f in definitions.items()}
    if rule and rule.header:
        for c, title in zip(rule.columns, rule.header):
            names[c.key].add(compact(title))
    ambiguous = set()
    titles = {}
    for key, aliases in names.items():
        for name in aliases:
            if name in titles and titles[name] != key:
                ambiguous.add(name)
            titles[name] = key

    def lookup(value):
        name = compact(value).replace("_", "")
        return None if name in ambiguous else titles.get(name)

    for i, band in enumerate(row_bands(usable(page))):
        # Avoid rasterizing a whole page merely because it contains one related label.
        if len({lookup(b["text"]) for b in band.blocks} - {None}) < min(2, len(names)):
            continue
        try:
            hint = layout_hint(
                page, LayoutRequest(base_revision=0, page=page.page, bbox=FULL, header_index=i)
            )
        except CiteGridError:
            return None
        cols = hint["columns"]
        keys = [lookup(c["title"]) for c in cols]
        # A split heading here is only a proposal. FixedReader.header must independently
        # reread both pieces at the physical gutter before the first data row can be used.
        if (
            not keys
            or None in keys
            or len(set(keys)) != len(keys)
            or any(c["right"] <= c["left"] for c in cols)
        ):
            return None
        return TableRegion(
            id=rule.id if rule else "inferred",
            kind="table",
            scope="table",
            page_rule="each",
            bbox=FULL,
            header=[c["title"] for c in cols],
            row_start_key=keys[0],
            columns=[
                dict(key=k, x=(c["left"], c["right"]), header_center=c["center"]) for k, c in zip(keys, cols)
            ],
            stop_labels=rule.stop_labels if rule else [],
            line_height=hint["line_height"],
        )
    return None


def extend_numeric_columns(rule, columns, band, definitions, keys):
    """An omitted column may occupy an explicit gap, never another selected column.

    Use the same transform as the verified headings. There must be one independent
    heading inside the gap, and it must uniquely identify the new numeric field.
    Do not move the user's dividers or infer values from their order in the schema.
    """
    missing = {key for key in keys - columns.keys() if definitions[key].type == "Number"}
    if not missing or not rule.header:
        return columns
    first = rule.columns[0]
    sample_left, sample_right = first.x
    actual_left, _, actual_right, _ = columns[first.key]
    width = (actual_right - actual_left) / (sample_right - sample_left)
    start = actual_left - width * sample_left
    end = start + width
    if start < -1e-6 or end > 1 + 1e-6:
        return columns
    ordered = sorted(columns.values())
    lefts = [max(0.0, start), *(b[2] for b in ordered)]
    rights = [*(b[0] for b in ordered), min(1.0, end)]
    names = {key: _names(f) for key, f in definitions.items()}
    for col, title in zip(rule.columns, rule.header):
        names[col.key].add(compact(title).replace("_", ""))
    result = dict(columns)
    for left, right in zip(lefts, rights):
        if right - left < 1e-6:
            continue
        blocks = [b for b in band.blocks if b["bbox"][0] < right and b["bbox"][2] > left]
        if len(blocks) != 1:
            continue
        block = blocks[0]
        if block["bbox"][0] < left or block["bbox"][2] > right:
            continue
        heading = compact(block["text"]).replace("_", "")
        matches = [k for k, v in names.items() if heading and heading in v]
        if len(matches) != 1 or matches[0] not in missing:
            continue
        if sum(compact(b["text"]).replace("_", "") in names[matches[0]] for b in band.blocks) != 1:
            continue
        result[matches[0]] = (left, 0.0, right, 1.0)
    return dict(sorted(result.items(), key=lambda pair: pair[1][0]))


class SmartLayout(FixedReader):
    """Known regions are read by exactly the fixed-mode reader, including independent crop repair."""

    def __init__(self, service, doc, params, job):
        super().__init__(service, doc, params, job)
        self.free = []
        self.headers = {}
        self.whole = []
        self.main_keys = set(self.main) & self.required
        self.row_keys = set(self.defs) & self.required

    async def header(self, page, band, rule):
        columns = await super().header(page, band, rule)
        if not columns:
            return None
        return extend_numeric_columns(rule, columns, band, self.defs, self.row_keys)

    async def table_evidence(self, rule):
        for n in page_numbers(rule, self.doc) if rule else range(1, len(self.doc.pages) + 1):
            if self.table.ended:
                break
            page = self.page(n, rule.bbox if rule else FULL)
            if not page or page.status == "blank":
                continue
            current = rule
            if not current:
                current = await self.service.run(infer_region, page, self.defs)
            if current:
                self.headers[n] = current.header or []
                await self.table_page(page, current)
            else:
                # Unstructured page: the model may propose groups, but cannot attest to completeness.
                # In particular, adjacent numbers on such pages lack a proven column boundary.
                groups = row_bands(usable(page))
                if groups:
                    self.free.extend((n, [reference(b, page) for b in band.blocks]) for band in groups)
                self.issue("COUNT_UNKNOWN", page=n, box=FULL, gap=True)

    def main_evidence(self):
        linked = {k for k in self.main_keys if k in self.fields}
        broad = bool(self.main_keys - linked)
        if broad:
            zones = {}
            for row in self.rows:
                zones.setdefault(row["page"], []).append((row["bbox"][1], row["bbox"][3]))
            for n in range(1, len(self.doc.pages) + 1):
                page = self.page(n, FULL)
                if not page:
                    continue
                ranges = sorted(zones.get(n, []))
                index = 0
                for b in sorted(usable(page), key=lambda x: center(x["bbox"])[1]):
                    y = center(b["bbox"])[1]
                    while index < len(ranges) and y > ranges[index][1]:
                        index += 1
                    if index == len(ranges) or y < ranges[index][0]:
                        self.whole.append(reference(b, page))
        # Scoped fields are still restricted to their own evidence when other fields used the full text.
        for k in linked:
            self.whole.extend(self.fields[k]["citations"])

    async def prepare(self):
        table = None
        for rule in self.t.regions:
            if isinstance(rule, TableRegion):
                table = rule
            elif rule.key in self.main_keys:
                await self.document_field(rule)
        if self.row_keys:
            await self.table_evidence(table)
        if self.main_keys:
            self.main_evidence()
        self.service.get(self.doc.doc_id, self.params.base_revision)
        if not self.completed and not self.rows:
            raise CiteGridError(422, "NO_READABLE_TEXT", "选定范围没有可用文字，请等识别完成或先识别目标页")
        for order, row in enumerate(self.rows, 1):
            row["order"] = order
        return self.snapshot(bool(self.row_keys))
