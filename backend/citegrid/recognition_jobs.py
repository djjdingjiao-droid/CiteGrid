"""Read candidates have no side effects. One conditional write accepts a selection of them."""

from __future__ import annotations

from dataclasses import replace
from typing import Literal

from pydantic import Field

from citegrid.geometry import FULL, area, bounds, center, inside, intersect, overlap
from citegrid.jobs import Job, conflict, digest, expired, new_id
from citegrid.limits import MAX_PAGES
from citegrid.ocr.remote import Language, Remote, Target, check_config, layout, required
from citegrid.recognition import order_blocks, read_page, warning
from citegrid.schemas import CiteGridError
from citegrid.schemas_v2 import Contract, Id, Revision


class Write(Contract):
    request_id: Id
    base_revision: Revision


class Recognition(Write):
    mode: Literal["auto", "force", "native"]
    provider: Literal["local", "http_v1", "baidu_general"] = "local"
    remote: Remote | None = None
    language: Language = "zh_en"
    targets: list[Target] = Field(min_length=1, max_length=MAX_PAGES)
    rotation: Literal[0, 90, 180, 270] = 0


class Accept(Write):
    region_ids: list[Id] = Field(min_length=1, max_length=MAX_PAGES)


class Undo(Write):
    undo_id: Id


def affected(block, box):
    # OCR polygons include detector padding. Ignore a grazing edge when both centres
    # fall outside the other area and only a small fraction touches.
    a = block["bbox"]
    return overlap(a, box) >= 0.15 or inside(box, *center(a)) or inside(a, *center(box))


def reread(service, doc_id, params):
    jobs = service.jobs
    fp = digest([doc_id, params.model_dump()])
    replay = jobs.replay(params.request_id, "recognize", fp)
    if replay is not None:
        return replay
    doc = service.get(doc_id, params.base_revision)
    if doc.active_job_id:
        raise conflict()
    adapter = None
    if params.provider == "local":
        if params.remote is not None:
            raise CiteGridError(422, "INVALID_REQUEST", "本地识别不接受外部配置")
    else:
        if params.mode != "force":
            raise required()
        if len({t.page for t in params.targets}) != len(params.targets):
            raise CiteGridError(422, "INVALID_REQUEST", "每页每次只能确认一个外部识别选区")
        count = len(layout(doc, params))
        adapter = check_config(params, doc_id=doc_id, count=count)
    if params.mode == "native" and doc.kind != "pdf":
        raise CiteGridError(422, "UNSUPPORTED_FILE", "图片没有原生文字层，请选择自动识别")
    for target in params.targets:
        doc.page(target.page)
        if target.bbox and target.bbox != FULL and params.mode != "force":
            raise CiteGridError(422, "INVALID_REQUEST", "选区重读需要使用图像识别")

    async def work(job):
        regions = []
        for target in params.targets:
            job.check()
            service.get(doc_id, params.base_revision)
            p = doc.page(target.page)
            job.page = target.page
            box = target.bbox or FULL
            try:
                reading = await read_page(
                    service, p, params.mode, job, region=box, rotation=params.rotation, adapter=adapter
                )
                if box != FULL and not reading.blocks and reading.status != "failed":
                    raise CiteGridError(422, "OCR_NO_TEXT", "选区未发现文字，请扩大范围或手动填写")
                if reading.status == "failed":
                    job.warnings.extend(reading.warnings)
                    job.error = reading.warnings[0]
                    job.advance(failed=True)
                    continue
                regions.append(
                    dict(
                        region_id=new_id("region"),
                        page=target.page,
                        bbox=box,
                        blocks=reading.blocks,
                        warnings=reading.warnings,
                        reason=reading.reason,
                        rotation=reading.rotation,
                        status=reading.status,
                        affected_block_ids=[b["block_id"] for b in p.blocks if affected(b, box)],
                    )
                )
                job.warnings.extend(reading.warnings)
                job.advance()
            except CiteGridError as exc:
                job.error = warning(exc.code, target.page, exc.message, True)
                job.warnings.append(job.error)
                job.advance(failed=True)
                if adapter and exc.code in (
                    "OCR_AUTH_FAILED",
                    "OCR_RATE_LIMITED",
                    "OCR_QUOTA_EXCEEDED",
                    "OCR_TIMEOUT",
                    "OCR_UPSTREAM_ERROR",
                ):
                    # A terminal provider error must stop further charges in this operation.
                    if not regions:
                        raise
                    break
        service.get(doc_id, params.base_revision)
        return dict(doc_id=doc_id, base_revision=params.base_revision, regions=regions)

    job = Job("recognize", doc_id, len(params.targets), preview_ready=True)
    return jobs.record(params.request_id, "recognize", fp, jobs.start(job, work, stage=True))


def equivalent(a, b):
    if (
        a["text"] != b["text"]
        or a["source"] != b["source"]
        or bool(a.get("alternative")) != bool(b.get("alternative"))
    ):
        return False
    x, y = a["bbox"], b["bbox"]
    inter = area(intersect(x, y))
    return inter > 0.91 * (area(x) + area(y) - inter)


def _fragments(block, region):
    """Split only reliable native character runs. Never interpolate OCR glyphs."""
    chars = block.get("chars")
    if not chars or len(chars) != len(block["text"]) or not all(chars):
        return None
    keep = [not inside(region, *center(b)) for b in chars]
    if all(keep):
        return [block]
    pieces = []
    start = 0
    for i, retained in enumerate(keep + [False]):
        if retained:
            continue
        end = i
        while start < end and block["text"][start].isspace():
            start += 1
        while end > start and block["text"][end - 1].isspace():
            end -= 1
        if start < end:
            words = []
            for w in block.get("words", ()):
                l, r = w["span"]
                if start <= l and r <= end:
                    words.append({**w, "span": (l - start, r - start)})
            pieces.append(
                dict(
                    page=block["page"],
                    text=block["text"][start:end],
                    source="native",
                    bbox=bounds(chars[start:end]),
                    chars=chars[start:end],
                    words=words,
                    ocr_confidence=None,
                    parent_block_ids=[block["block_id"]],
                    parent_span=(start, end),
                )
            )
        start = i + 1
    return pieces


def _local_layer(old, region, invalid):
    box = region["bbox"]
    blocks = []
    crossing = []
    for b in old.blocks:
        inter = area(intersect(b["bbox"], box))
        if not affected(b, box):
            blocks.append(b)
        elif inter < area(b["bbox"]) - 1e-12:
            pieces = _fragments(b, box)
            if pieces is not None:
                blocks.extend(pieces)
            else:
                # Keep the inseparable line as historical evidence for its neighbours.
                # Its replacement is local and must not make a second record.
                parent = b.get("block_id")
                if parent:
                    crossing.append(parent)
                    invalid.add(parent)
                blocks.append({**b, "occluded": [*b.get("occluded", []), box]})
    for b in region["blocks"]:
        if crossing:
            b = dict(b, independent=True, evidence_id=new_id("ev"), parent_block_ids=crossing)
        blocks.append(b)
    partial = old.status not in ("ready", "blank")
    return replace(
        old,
        blocks=order_blocks(blocks),
        warnings=old.warnings + region["warnings"],
        read_regions=[*old.read_regions, box] if partial else [],
        reason="region_only" if partial else old.reason,
        status="partial" if partial else "ready",
    )


def replace_layers(service, doc, changed, undoing=False, invalid=None):
    """Untouched IDs are stable. Rebind replaced evidence only on a unique match."""
    invalid = invalid or set()
    span_map = {}
    block_map = {}
    invalidated = []
    before = {}
    pages = doc.pages.copy()
    for number, replacement in changed.items():
        old = doc.page(number)
        before[number] = old
        version = old.text_revision + 1
        blocks = [
            dict(
                b,
                page=number,
                text_revision=version,
                block_id=b.get("block_id") or f"P{number}V{version}B{i}",
            )
            for i, b in enumerate(replacement.blocks, 1)
        ]
        for b in blocks:
            if "parent_span" in b:
                span_map.setdefault(b["parent_block_ids"][0], []).append(
                    dict(block_id=b["block_id"], span=b["parent_span"])
                )
        index = {}
        for b in blocks:
            index.setdefault(b["text"], []).append(b)
        used = set()
        for b in old.blocks:
            candidates = [n for n in index.get(b["text"], []) if equivalent(b, n)]
            if (
                b["block_id"] not in invalid
                and len(candidates) == 1
                and candidates[0]["block_id"] not in used
            ):
                block_map[b["block_id"]] = candidates[0]["block_id"]
                used.add(candidates[0]["block_id"])
            else:
                invalidated.append(b["block_id"])
        if undoing:
            for original, new in zip(replacement.blocks, blocks):
                block_map[original["block_id"]] = new["block_id"]
        pages[number - 1] = replace(replacement, blocks=blocks, text_revision=version)
    doc.revision += 1
    doc.pages = pages
    doc.update_status()
    undo_id = None if undoing else new_id("undo")
    doc.undo = None if undoing else {"id": undo_id, "before": before, "revision": doc.revision}
    service.owner._docs.pop(doc.doc_id, None)
    if doc.kind == "pdf" and all(p.source == "native" and p.status == "ready" for p in pages):
        service.owner.expose_native(doc)
    return dict(
        doc_id=doc.doc_id,
        revision=doc.revision,
        changed_pages=sorted(changed),
        block_map=block_map,
        span_map=span_map,
        invalidated_ids=invalidated,
        undo_id=undo_id,
    )


def apply(service, doc_id, job_id, params):
    jobs = service.jobs
    fp = digest([doc_id, job_id, params.model_dump()])
    replay = jobs.replay(params.request_id, "apply", fp)
    if replay is not None:
        return replay
    doc = service.get(doc_id, params.base_revision)
    job = jobs.get(job_id)
    if (
        job.doc_id != doc_id
        or job.operation != "recognize"
        or job.candidate != "staged"
        or not job.result
        or job.result["base_revision"] != doc.revision
    ):
        raise expired()
    selected = [r for r in job.result["regions"] if r["region_id"] in params.region_ids]
    if not selected or len(selected) != len(params.region_ids):
        raise CiteGridError(422, "INVALID_REQUEST", "请选择当前候选中的有效区域")
    changed = {}
    invalid = set()
    for i, r in enumerate(selected):
        number = r["page"]
        if any(o["page"] == number and area(intersect(o["bbox"], r["bbox"])) for o in selected[:i]):
            raise CiteGridError(422, "INVALID_REQUEST", "重叠区域请分次提交")
        old = changed.get(number, doc.page(number))
        if r["bbox"] == FULL:
            changed[number] = replace(
                old,
                blocks=r["blocks"],
                warnings=r["warnings"],
                status=r["status"],
                rotation=r["rotation"],
                reason=r["reason"],
                read_regions=[],
            )
        else:
            changed[number] = _local_layer(old, r, invalid)
    receipt = replace_layers(service, doc, changed, invalid=invalid)
    receipt["changed_regions"] = [dict(page=r["page"], bbox=r["bbox"]) for r in selected]
    if doc.undo:
        doc.undo["regions"] = receipt["changed_regions"]
    job.discard("applied")
    return jobs.record(params.request_id, "apply", fp, receipt)


def undo(service, doc_id, params):
    jobs = service.jobs
    fp = digest([doc_id, params.model_dump()])
    replay = jobs.replay(params.request_id, "undo", fp)
    if replay is not None:
        return replay
    doc = service.get(doc_id, params.base_revision)
    if not doc.undo or doc.undo["id"] != params.undo_id or doc.undo["revision"] != doc.revision:
        raise conflict()
    regions = doc.undo.get("regions", [])
    receipt = replace_layers(service, doc, doc.undo["before"], undoing=True)
    receipt["changed_regions"] = regions
    return jobs.record(params.request_id, "undo", fp, receipt)
