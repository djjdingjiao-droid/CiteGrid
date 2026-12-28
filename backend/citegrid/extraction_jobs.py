"""The server stages immutable proposals. Accepting one is a versioned client transaction."""

from __future__ import annotations

from typing import Literal

from pydantic import AliasChoices, Field, model_validator

from citegrid.fixed_extractor import FixedReader
from citegrid.jobs import Job, conflict, digest
from citegrid.schemas import CiteGridError
from citegrid.schemas_v2 import Contract, Id, Method, ModelConfig, Revision, Template


class Target(Contract):
    scope: Literal["document", "row"]
    row_id: Id | None = None
    key: Id


class RowContext(Contract):
    row_id: Id
    keys: dict[Id, str | int | float] = Field(
        default_factory=dict, validation_alias=AliasChoices("key_values", "keys")
    )
    block_ids: list[Id] = Field(default_factory=list)


class Extract(Contract):
    request_id: Id
    doc_id: Id
    base_revision: Revision
    template_revision: Revision
    method: Method
    llm_config: ModelConfig | None = None
    provider_config_revision: Revision = 0
    request_budget: int | None = Field(default=None, ge=1, le=10000)
    intent: Literal["preview", "full", "incremental"] = "preview"
    template: Template
    targets: list[Target] | None = Field(default=None, min_length=1)
    row_context: list[RowContext] | None = None
    skip_edited: bool = True
    allow_partial: bool = False
    lang: Literal["zh", "en"] = "zh"

    @model_validator(mode="after")
    def validate_input(self):
        if (self.method == "smart") != (self.llm_config is not None):
            raise ValueError("Only smart extraction accepts and requires a model")
        if self.method == "fixed" and not self.template.regions:
            raise ValueError("A fixed extraction needs a region")
        if self.intent == "incremental" and not self.targets:
            raise ValueError("Incremental extraction needs target addresses")
        main = {f.key for f in self.template.fields_schema}
        columns = {f.key for f in self.template.row_schema}
        contexts = {r.row_id for r in self.row_context or []}
        for target in self.targets or []:
            if target.scope == "document":
                if target.key not in main or target.row_id:
                    raise ValueError("Invalid document field")
            elif target.key not in columns or target.row_id and target.row_id not in contexts:
                raise ValueError("Invalid row or missing row context")
        if len(contexts) != len(self.row_context or []):
            raise ValueError("Duplicate row context")
        labels = {(t.scope, t.key, t.row_id) for t in self.targets or []}
        if len(labels) != len(self.targets or []):
            raise ValueError("Duplicate target")
        if any(not set(ctx.keys) <= set(self.template.row_key) for ctx in self.row_context or []):
            raise ValueError("Row context needs confirmed keys")
        return self


def target_rows(params, rows):
    """Never guess a target from the ordinal or a repeated amount."""
    lookup = {}
    for ctx in params.row_context or []:
        ids = set(ctx.block_ids)
        matches = []
        for row in rows:
            source = {r.get("block_id") for r in row["source_refs"]}
            source.update(b for r in row["source_refs"] for b in r.get("parent_block_ids", []))
            if ids and not ids.intersection(source):
                continue
            if any(
                k not in params.template.row_key or str(row["fields"][k]["value"]) != str(v)
                for k, v in ctx.keys.items()
            ):
                continue
            if ids or ctx.keys:
                matches.append(row)
        if len(matches) != 1 or matches[0].get("target_row_id"):
            raise CiteGridError(409, "ROW_CONFLICT", "找不到唯一对应的记录，请重新指定目标行")
        matches[0]["target_row_id"] = ctx.row_id
        lookup[ctx.row_id] = matches[0]
    return lookup


def limit_targets(params, result):
    if not params.targets:
        return
    main = {t.key for t in params.targets if t.scope == "document"}
    result["fields"] = {k: v for k, v in result["fields"].items() if k in main}
    target_rows(params, result["rows"])
    rows = []
    for row in result["rows"]:
        cols = {
            t.key
            for t in params.targets
            if t.scope == "row" and (not t.row_id or row.get("target_row_id") == t.row_id)
        }
        if cols:
            row["fields"] = {k: v for k, v in row["fields"].items() if k in cols}
            rows.append(row)
    ids = {r["candidate_id"] for r in rows}
    result["rows"] = rows
    if params.row_context:
        coverage = result["coverage"]
        coverage["observed_rows"] = len(rows)
        if coverage["count_status"] == "exact":
            coverage["expected_rows"] = len(rows)
    result["issues"] = [
        i
        for i in result["issues"]
        if (not i.get("candidate_id") or i["candidate_id"] in ids)
        and (not i.get("key") or any(t.key == i["key"] for t in params.targets))
    ]
    result["partial"] = bool(
        result["coverage"]["missing_ranges"] or any(i["severity"] == "block" for i in result["issues"])
    )


def extract(service, params):
    jobs = service.jobs
    fp = digest(params.model_dump(by_alias=True))
    existing = jobs.replay(params.request_id, "extract", fp)
    if existing is not None:
        return existing
    doc = service.get(params.doc_id, params.base_revision)
    if doc.active_job_id:
        raise conflict()
    if params.row_context:
        ids = {b["block_id"] for p in doc.pages for b in p.blocks}
        if any(not set(c.block_ids) <= ids for c in params.row_context):
            raise conflict()

    async def work(job):
        if params.method == "smart":
            from citegrid.smart_extractor import SmartReader

            result = await SmartReader(service, doc, params, job).read()
        else:
            result = await FixedReader(service, doc, params, job).read()
            limit_targets(params, result)
        job.check()
        service.get(params.doc_id, params.base_revision)
        for i, row in enumerate(result["rows"], 1):
            row.setdefault("order", i)
        while job.done < job.total:
            job.advance()
        return result

    job = Job("extract", doc.doc_id, len(doc.pages), preview_ready=True)
    return jobs.record(params.request_id, "extract", fp, jobs.start(job, work, stage=True))
