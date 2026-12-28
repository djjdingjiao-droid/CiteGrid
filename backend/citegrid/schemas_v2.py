"""Versioned, lossless contracts shared by import, extraction and delivery.

Keep wire types separate from the v1 PDF models. In particular, never let
Pydantic silently discard an unfamiliar level of a table.
"""

from __future__ import annotations

import math
from typing import Annotated, Literal, Union

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StrictFloat,
    StrictInt,
    model_validator,
)

from citegrid.schemas import BBox, ExportFormat, FieldType, Lang, LLMConfig

Id = Annotated[str, Field(min_length=1, pattern=r"\S")]
Revision = Annotated[int, Field(strict=True, ge=0)]
PageNumber = Annotated[int, Field(strict=True, ge=1)]
Fraction = Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]
Structure = Literal["single", "records", "master_detail"]
Method = Literal["fixed", "smart"]
Source = Literal["native", "local_ocr", "remote_ocr", "manual_region"]
Origin = Literal["smart", "fixed", "manual", "selection"]
Point = tuple[Fraction, Fraction]
Quad = tuple[Point, Point, Point, Point]
Value = Union[str, StrictInt, StrictFloat, list[str], None]


def validate_box(box: BBox) -> BBox:
    x, y, right, bottom = box
    if not (0 <= x < right <= 1 and 0 <= y < bottom <= 1):
        raise ValueError("Invalid normalized rectangle")
    return box


Box = Annotated[BBox, AfterValidator(validate_box)]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, populate_by_name=True)


class ModelConfig(LLMConfig):
    model_config = ConfigDict(extra="forbid")
    api_key: str | None = Field(default="", repr=False)


class Definition(Contract):
    key: Id
    label: Id
    type: FieldType
    desc: str = ""
    label_en: str | None = None
    desc_en: str | None = None
    required: bool = False


class Region(Contract):
    id: Id
    page_rule: Literal["first", "last", "each", "number"]
    page: PageNumber | None = None
    bbox: Box

    @model_validator(mode="after")
    def page_rule_matches(self):
        if (self.page_rule == "number") != (self.page is not None):
            raise ValueError("page_rule and page disagree")
        return self


class RectRegion(Region):
    kind: Literal["rect"]
    scope: Literal["document"]
    key: Id
    page_aspect: float = Field(gt=0)


class Anchor(Contract):
    text: Id
    bbox: Box
    side: Literal["right", "below"]


class LabelRegion(Region):
    kind: Literal["label"]
    scope: Literal["document"]
    key: Id
    anchor: Anchor
    search_bbox: Box | None = None


class Column(Contract):
    key: Id
    x: tuple[Fraction, Fraction]
    header_center: Fraction | None = None

    @model_validator(mode="after")
    def check_interval(self):
        left, right = self.x
        if left >= right or self.header_center is not None and not left <= self.header_center <= right:
            raise ValueError("Invalid column interval or header center")
        return self


class TableRegion(Region):
    kind: Literal["table"]
    scope: Literal["table"]
    columns: list[Column] = Field(min_length=1)
    header: list[Id] | None
    row_start_key: Id
    line_height: float = Field(gt=0)
    stop_labels: list[Id]
    continuation: Literal["repeat_header", "continuous"] = "repeat_header"
    stop_key: Id | None = None
    wrap_keys: list[Id] = Field(default_factory=list)
    end_y: Fraction | None = None
    page_aspect: float | None = Field(default=None, gt=0)

    @model_validator(mode="after")
    def check_columns(self):
        keys = {c.key for c in self.columns}
        if len(keys) != len(self.columns) or self.row_start_key not in keys:
            raise ValueError("Duplicate column or unknown row start")
        if self.stop_key and self.stop_key not in keys or not set(self.wrap_keys) <= keys:
            raise ValueError("Unknown stop or wrap key")
        if any(a.x[1] > b.x[0] for a, b in zip(self.columns, self.columns[1:])):
            raise ValueError("Overlapping columns")
        if self.header is None and self.page_aspect is None:
            raise ValueError("A headerless table needs page_aspect")
        if self.header is not None and len(self.header) != len(self.columns):
            raise ValueError("Header and columns differ")
        if self.end_y is not None and self.end_y <= self.bbox[1]:
            raise ValueError("end_y must be below the start")
        return self


class SumCheck(Contract):
    kind: Literal["sum"]
    row_field: Id
    document_field: Id
    tolerance: str = Field(default="0.01", max_length=40, pattern=r"^\d+(\.\d+)?$")


Rule = Annotated[Union[RectRegion, LabelRegion, TableRegion], Field(discriminator="kind")]


class Template(Contract):
    name: Id
    name_en: str | None = None
    structure: Structure
    fields_schema: list[Definition] = Field(alias="schema")
    row_schema: list[Definition]
    row_key: list[Id] = Field(default_factory=list)
    default_method: Method = "smart"
    regions: list[Rule] = Field(default_factory=list)
    checks: list[SumCheck] = Field(default_factory=list)

    @model_validator(mode="after")
    def check_dependencies(self):
        main = {f.key: f.type for f in self.fields_schema}
        rows = {f.key: f.type for f in self.row_schema}
        if (bool(main), bool(rows)) != (self.structure != "records", self.structure != "single"):
            raise ValueError("Template levels do not match structure")
        if len(main | rows) != len(self.fields_schema) + len(self.row_schema):
            raise ValueError("Duplicate field keys")
        if len(set(self.row_key)) != len(self.row_key) or not set(self.row_key) <= rows.keys():
            raise ValueError("Invalid row_key")
        if len({r.id for r in self.regions}) != len(self.regions):
            raise ValueError("Duplicate region ID")
        bound = set()
        table = False
        for region in self.regions:
            if isinstance(region, TableRegion):
                if table or any(c.key not in rows for c in region.columns):
                    raise ValueError("Invalid table or missing column")
                if any(rows[k] != "String" for k in region.wrap_keys):
                    raise ValueError("Only text columns can wrap")
                table = True
            elif region.key not in main or region.key in bound:
                raise ValueError("Missing or duplicate document field")
            else:
                bound.add(region.key)
        if len({(c.row_field, c.document_field) for c in self.checks}) != len(self.checks):
            raise ValueError("Duplicate sum check")
        for check in self.checks:
            if main.get(check.document_field) != "Number" or rows.get(check.row_field) != "Number":
                raise ValueError("Sum checks need two numeric fields")
        if not self.name_en:
            self.name_en = self.name
        return self


class CitationV2(Contract):
    page: PageNumber
    text_revision: Revision
    block_id: Id | None
    bbox: Box
    source: Source
    quad: Quad | None = None
    span: tuple[int, int] | None = None
    ocr_confidence: Fraction | None = None
    evidence_id: Id | None = None
    parent_block_ids: list[Id] | None = None
    text: str | None = None

    @model_validator(mode="after")
    def check_source(self):
        if not self.block_id and self.source != "manual_region" and not self.evidence_id:
            raise ValueError("Missing evidence identity")
        if self.span and not 0 <= self.span[0] < self.span[1]:
            raise ValueError("Invalid character range")
        return self


class Confirmation(Contract):
    cell_revision: Revision
    evidence_revision: Revision
    schema_fingerprint: str


class Cell(Contract):
    value: Value
    state: Literal["pending", "present", "not_found", "unreadable", "failed", "blocked"]
    origin: Origin
    citations: list[CitationV2]
    model_confidence: Fraction | None = None
    ocr_confidence: Fraction | None = None
    evidence_status: Literal["matched", "partial", "mismatch", "missing", "unverified"]
    issues: list[str] = Field(default_factory=list)
    edited: bool = False
    source_edited: bool = False
    cell_revision: Revision = 0
    evidence_revision: Revision = 0
    schema_fingerprint: str = ""
    confirmed_revision: Confirmation | None = None
    needs_review: bool = False

    @property
    def confirmed(self) -> bool:
        c = self.confirmed_revision
        return (
            c is not None
            and c.cell_revision == self.cell_revision
            and c.evidence_revision == self.evidence_revision
            and c.schema_fingerprint == self.schema_fingerprint
        )

    @property
    def review(self) -> bool:
        if self.confirmed:
            return False
        return bool(
            self.needs_review
            or set(self.issues) - {"NATIVE_TEXT", "OPTIONAL_EMPTY", "MANUAL_SOURCE"}
            or self.model_confidence is not None
            and self.model_confidence < 0.80
            or self.ocr_confidence is not None
            and self.ocr_confidence < 0.85
            or self.value is not None
            and self.evidence_status != "matched"
        )


class CoverageRange(Contract):
    page: PageNumber
    bbox: Box | None = None
    reason: Id
    row_id: Id | None = None
    key: Id | None = None
    revision: Revision | None = None


class Coverage(Contract):
    requested_pages: list[PageNumber]
    completed_pages: list[PageNumber]
    missing_ranges: list[CoverageRange]
    truncated: bool
    expected_rows: Revision | None
    observed_rows: Revision
    count_status: Literal["not_applicable", "exact", "unknown", "confirmed"]
    exclusions: list[CoverageRange]


class Issue(Contract):
    issue_id: Id
    code: Id
    severity: Literal["block", "review", "info"]
    page: PageNumber | None = None
    bbox: Box | None = None
    row_id: Id | None = None
    candidate_id: Id | None = None
    key: Id | None = None
    resolution: str | None = None
    difference: str | None = None


class ExportRow(Contract):
    row_id: Id
    order: PageNumber
    fields: dict[Id, Cell]


class ExportDocumentV2(Contract):
    doc_id: Id
    filename: Id
    structure: Structure
    verified: bool
    result_revision: Revision
    run_state: Literal["never", "complete", "partial", "failed"]
    coverage: Coverage
    fields: dict[Id, Cell]
    rows: list[ExportRow]
    issues: list[Issue]


class PartialAck(Contract):
    doc_id: Id
    result_revision: Revision
    issue_ids: list[Id]


def check_fields(fields: dict[str, Cell], schema: list[Definition]):
    if fields.keys() != {f.key for f in schema}:
        raise ValueError("Missing or unexpected fields")
    for f in schema:
        cell = fields[f.key]
        v = cell.value
        if (v is not None) != (cell.state == "present"):
            raise ValueError("State and value disagree")
        if v is None:
            continue
        if f.type == "Number":
            if type(v) not in (float, int) or isinstance(v, float) and not math.isfinite(v):
                raise ValueError("Invalid numeric field")
        elif f.type == "List":
            if not isinstance(v, list):
                raise ValueError("Expected a list")
        elif not isinstance(v, str):
            raise ValueError("Expected text")


class ExportRequestV2(Contract):
    request_id: Id
    template: Template
    documents: list[ExportDocumentV2]
    format: ExportFormat
    lang: Lang = "zh"
    include_citations: bool = False
    verified_only: bool = False
    allow_partial: bool = False
    partial_ack: list[PartialAck] | None = None

    @model_validator(mode="after")
    def verify_hierarchy(self):
        if len({d.doc_id for d in self.documents}) != len(self.documents):
            raise ValueError("Duplicate documents")
        for d in self.documents:
            if d.structure != self.template.structure or (d.structure == "single" and d.rows):
                raise ValueError("Mixed result structures")
            if len({r.row_id for r in d.rows}) != len(d.rows):
                raise ValueError("Duplicate row identity")
            if {r.order for r in d.rows} != set(range(1, len(d.rows) + 1)):
                raise ValueError("Invalid row order")
            if len({i.issue_id for i in d.issues}) != len(d.issues):
                raise ValueError("Duplicate issue IDs")
            check_fields(d.fields, self.template.fields_schema)
            for row in d.rows:
                check_fields(row.fields, self.template.row_schema)
        return self
