"""Semantic proposals grounded on the current, visible text layer, never on model-supplied geometry."""

from __future__ import annotations

from collections import defaultdict

from citegrid import extractor
from citegrid.column_reader import row_sources
from citegrid.evidence import cell, parse_number
from citegrid.extraction_jobs import limit_targets
from citegrid.geometry import bounds
from citegrid.jobs import new_id
from citegrid.model_batches import SYSTEM, plan
from citegrid.model_evidence import conflicting_numbers, evaluate, ids, source_id
from citegrid.schemas import CiteGridError
from citegrid.smart_layout import SmartLayout


def indexed(refs):
    return {source_id(r): r for r in refs}


def row_fields(raw):
    if not isinstance(raw, dict):
        return {}
    fields = raw.get("fields", raw)
    return fields if isinstance(fields, dict) else {}


def align(groups, outputs, columns):
    """Use block lineage, not the sequence or the model's suggested business row ID."""
    positions = defaultdict(set)
    for index, row in enumerate(groups):
        for ref in row["source_refs"]:
            positions[source_id(ref)].add(index)
    attempts = defaultdict(list)
    invalid = False
    for item in outputs:
        raw = row_fields(item)
        owners = {i for k, c in raw.items() if k in columns for ident in ids(c) for i in positions[ident]}
        if not owners and len(groups) == len(outputs) == 1 and raw and groups[0].get("target_row_id"):
            # A single explicitly bound incremental target can return an empty value.
            owners = {0}
        if len(owners) != 1:
            invalid = True
            continue
        attempts[next(iter(owners))].append(raw)
    return attempts, invalid


class SmartReader(SmartLayout):
    def __init__(self, service, doc, params, job):
        super().__init__(service, doc, params, job)
        self.truncated = False
        self.batches = []
        self.warned = set()
        self.proposals = []

    def warn(self, code):
        if code not in self.warned:
            self.job.warnings.append(
                dict(
                    code=code,
                    message={
                        "UNKNOWN_FIELD": "已忽略不在请求内的字段",
                        "INVALID_CITATION": "部分模型引用无法对应当前原文",
                        "MODEL_DISAGREEMENT": "模型值与独立列证据不同，请核对原图",
                    }[code],
                )
            )
            self.warned.add(code)

    def validate(self, raw, definitions, sources, *, known=None, page=1, row=None, ambiguous=()):
        if not isinstance(raw, dict):
            raw = {}
        if raw.keys() - definitions.keys():
            self.warn("UNKNOWN_FIELD")
        # Row-level text can support a semantic description, never an extra numeric
        # column. Reject it before detecting duplicate citations so a false guess
        # does not invalidate the independently verified cell that it copied.
        unbound = {
            k
            for k, f in definitions.items()
            if row and f.type == "Number" and known and "REGION_MISSING" in known[k]["issues"]
        }
        shared = conflicting_numbers({k: v for k, v in raw.items() if k not in unbound}, definitions)
        fields = {}
        for k, definition in definitions.items():
            fixed = known.get(k) if known else None
            location = dict(page=page, key=k)
            if row:
                location.update(row=row["candidate_id"], box=row["bbox"])
            if k in unbound:
                self.issue("REGION_MISSING", **location)
                fields[k] = cell(definition, blocked="REGION_MISSING", origin="smart")
                continue
            scoped = fixed and "REGION_MISSING" not in fixed["issues"]
            allowed = indexed(fixed["citations"]) if scoped else sources
            if k not in raw:
                self.issue("PARTIAL_COVERAGE", **location, gap=True)
                fields[k] = cell(definition, blocked="PARTIAL_COVERAGE", origin="smart")
                continue
            result = evaluate(
                definition,
                raw[k],
                allowed,
                fixed=fixed if scoped else None,
                shared=k in shared,
                ambiguous=ambiguous,
            )
            if result["state"] == "blocked" and not (fixed and fixed["state"] == "blocked" and scoped):
                self.issue(result["issues"][0], **location)
            for code in result["issues"]:
                if code in ("INVALID_CITATION", "MODEL_DISAGREEMENT"):
                    self.warn(code)
            fields[k] = result
        return fields

    def table_response(self, batch, outputs):
        attempts, invalid = align(batch.groups, outputs, self.row_keys)
        if invalid:
            self.issue("ROW_CONFLICT", page=batch.page, gap=True)
        for i, row in enumerate(batch.groups):
            matches = attempts[i]
            if len(matches) != 1:
                self.issue(
                    "DUPLICATE_ROW" if matches else "PARTIAL_COVERAGE",
                    page=row["page"],
                    box=row["bbox"],
                    gap=True,
                )
                continue
            definitions = {k: self.defs[k] for k in row["fields"]}
            fields = self.validate(
                matches[0],
                definitions,
                indexed(row["source_refs"]),
                known=row["fields"],
                page=row["page"],
                row=row,
            )
            self.proposals.append({**row, "fields": fields})

    def free_response(self, batch, outputs):
        visible = {}
        bands = {}
        ambiguous = set()
        numeric = sum(f.type == "Number" for f in self.defs.values())
        for i, refs in enumerate(batch.free):
            visible.update(indexed(refs))
            bands.update({source_id(r): i for r in refs})
            numbers = [r for r in refs if parse_number(r["text"]) is not None]
            # Without proven column boundaries a singleton OCR token can still span
            # several numeric fields. Never use the model's confidence to disambiguate.
            if len(numbers) > 1 or numeric > 1:
                ambiguous.update(source_id(r) for r in numbers)
        used = set()
        for item in outputs:
            raw = row_fields(item)
            evidence = {
                ident
                for key, c in raw.items()
                if key in self.row_keys
                for ident in ids(c)
                if ident in visible
            }
            if not evidence or evidence & used:
                self.issue("ROW_CONFLICT", page=batch.page, gap=True)
                continue
            lines = {bands[ident] for ident in evidence}
            if max(lines) - min(lines) + 1 != len(lines):
                self.issue("ROW_CONFLICT", page=batch.page, gap=True)
                continue
            used.update(evidence)
            row = dict(
                candidate_id=new_id("candidate"),
                page=batch.page,
                order=min(lines) + 1,
                bbox=bounds(visible[ident]["bbox"] for ident in evidence),
            )
            fields = self.validate(
                raw,
                {k: v for k, v in self.defs.items() if k in self.row_keys},
                visible,
                page=batch.page,
                row=row,
                ambiguous=ambiguous,
            )
            self.proposals.append(dict(**row, fields=fields, source_refs=row_sources(fields)))

    async def request(self, batch):
        self.job.check()
        self.service.get(self.doc.doc_id, self.params.base_revision)
        self.job.page = min(batch.pages)
        data, truncated = await extractor.structured_request(
            self.service,
            self.params.llm_config,
            SYSTEM,
            batch.serialize(),
            extractor._get_llm_timeout_sec(),
            self.job,
        )
        self.job.check()
        self.service.get(self.doc.doc_id, self.params.base_revision)
        if truncated:
            self.truncated = True
            self.issue("PARTIAL_COVERAGE", page=self.job.page, gap=True)
        before = len(self.proposals)
        if batch.main:
            raw = data.get("fields")
            if raw is None and any(k in data for k in self.main_keys):
                raw = data
            if not isinstance(raw, dict) and not truncated:
                raise extractor._invalid_output()
            defs = {k: v for k, v in self.main.items() if k in self.main_keys}
            self.fields = self.validate(raw, defs, indexed(batch.main), known=self.fields, page=self.job.page)
        if batch.groups or batch.free:
            outputs = data.get("rows")
            if not isinstance(outputs, list):
                if not truncated:
                    raise extractor._invalid_output()
                outputs = []
            if batch.groups:
                self.table_response(batch, outputs)
            else:
                self.free_response(batch, outputs)
        self.batches.append(
            dict(
                pages=sorted(batch.pages),
                expected_rows=None if batch.free else len(batch.groups),
                observed_rows=len(self.proposals) - before,
                truncated=truncated,
            )
        )
        self.job.advance()

    async def read(self):
        layout = await self.prepare()
        if self.params.targets:
            # Limit before serialization. A cell retry cannot disclose unrelated rows or master values.
            limit_targets(self.params, layout)
            self.issues = layout["issues"]
        send = []
        for row in layout["rows"]:
            if (
                self.params.targets
                and row["fields"]
                and all(
                    (c["state"] == "not_found" and not c["citations"])
                    or ("REGION_MISSING" in c["issues"] and self.defs[k].type == "Number")
                    for k, c in row["fields"].items()
                )
            ):
                # An empty physical cell has no source ID. It cannot be matched to
                # an anonymous model response by position. Retain its geometry locally.
                fields = {k: {**c, "origin": "smart"} for k, c in row["fields"].items()}
                for k, c in fields.items():
                    if "REGION_MISSING" in c["issues"]:
                        self.issue(
                            "REGION_MISSING",
                            key=k,
                            row=row["candidate_id"],
                            page=row["page"],
                            box=row["bbox"],
                        )
                self.proposals.append({**row, "fields": fields})
            else:
                send.append(row)
        batches = list(plan(self, send))
        if self.params.request_budget and len(batches) > self.params.request_budget:
            raise CiteGridError(
                413,
                "REQUEST_BUDGET_EXCEEDED",
                "文档所需模型请求超过已确认上限，请缩小范围",
                requests=len(batches),
            )
        if self.main_keys and not self.whole:
            for k in self.main_keys:
                if k not in self.fields:
                    self.fields[k] = cell(
                        self.main[k], origin="smart", state="unreadable", codes=["PARTIAL_COVERAGE"]
                    )
                    self.issue("PARTIAL_COVERAGE", key=k, gap=True)
        self.job.total = max(1, len(batches))
        self.job.unit = "batch"
        for batch in batches:
            await self.request(batch)
        self.proposals.sort(key=lambda r: (r["page"], r["bbox"][1], r["order"]))
        self.rows = self.proposals
        result = self.snapshot(bool(self.row_keys))
        result.update(method="smart", batches=self.batches)
        coverage = result["coverage"]
        coverage["expected_rows"] = layout["coverage"]["expected_rows"]
        coverage["truncated"] = self.truncated
        gap_pages = {r["page"] for r in self.missing}
        coverage["completed_pages"] = [p for p in coverage["completed_pages"] if p not in gap_pages]
        return result
