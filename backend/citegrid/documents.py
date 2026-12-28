"""Session-owned assets. File identity, text revisions and user results are separate."""

from __future__ import annotations

import asyncio
import hashlib
import os
import shutil
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Literal

from pydantic import Field

from citegrid import limits
from citegrid.jobs import Job, Jobs, conflict, digest, new_id
from citegrid.ocr.local import LocalOCR
from citegrid.raster import Page, inspect_file, render, too_large, unsupported
from citegrid.recognition import Reading, read_page, warning
from citegrid.schemas import CiteGridError
from citegrid.schemas_v2 import Contract, Id, PageNumber, Revision

Mode = Literal["auto", "force", "native", "preview"]


class Batch(Contract):
    request_id: Id
    import_batch_id: Id
    import_index: int = Field(ge=0)
    queue_order: int = Field(ge=0)


class MergeSource(Contract):
    doc_id: Id
    revision: Revision
    pages: list[PageNumber] = Field(min_length=1, max_length=limits.MAX_PAGES)


class Merge(Batch):
    sources: list[MergeSource] = Field(min_length=2, max_length=limits.MAX_PAGES)
    filename: str = Field(min_length=1, max_length=255)


def display_name(name):
    name = Path((name or "").replace("\\", "/")).name.strip()
    if not name or name in (".", "..") or len(name) > 255 or any(ord(c) < 32 for c in name):
        raise unsupported("文件名无效，请重命名后重试")
    return name


def copy_asset(path: Path, dest: Path):
    try:
        os.link(path, dest)
    except OSError:
        shutil.copyfile(path, dest)


@dataclass
class Document:
    doc_id: str
    filename: str
    kind: str
    mime: str
    pages: list[Page]
    batch: Batch
    directory: Path | None = None
    size: int = 0
    revision: int = 0
    status: str = "preview_ready"
    source_doc_ids: list[str] = field(default_factory=list)
    active_job_id: str | None = None
    undo: dict | None = None
    legacy: bool = False

    @property
    def path(self):
        return self.pages[0].path

    def page(self, n: int):
        if not 1 <= n <= len(self.pages):
            raise CiteGridError(404, "PAGE_NOT_FOUND", "页码超出文档范围")
        return self.pages[n - 1]

    def summary(self):
        return dict(
            doc_id=self.doc_id,
            filename=self.filename,
            kind=self.kind,
            page_count=len(self.pages),
            status=self.status,
            revision=self.revision,
            source_doc_ids=self.source_doc_ids,
            active_job_id=self.active_job_id,
            legacy=self.legacy,
            **self.batch.model_dump(),
        )

    def info(self, page=None):
        selected = [self.page(page)] if page is not None else self.pages
        return dict(
            **self.summary(),
            pages=[p.info() for p in self.pages],
            blocks=[b for p in selected for b in p.blocks],
            warnings=[w for p in self.pages for w in p.warnings],
            undo_id=self.undo["id"] if self.undo else None,
        )

    def update_status(self):
        usable = sum(p.status in ("blank", "ready") for p in self.pages)
        if usable == len(self.pages):
            self.status = "ready"
        elif all(p.status == "pending" for p in self.pages):
            self.status = "preview_ready"
        elif usable or any(p.blocks for p in self.pages):
            self.status = "partial"
        else:
            self.status = "failed"


class Documents:
    def __init__(self, owner):
        self.owner = owner
        self.jobs = Jobs()
        self.ocr = LocalOCR()
        self.items: dict[str, Document] = {}
        self.reserved = 0
        self.upload_lock = asyncio.Lock()
        self.model_slots = asyncio.Semaphore(3)

    async def run(self, func, *args):
        return await asyncio.get_running_loop().run_in_executor(self.owner._parser, func, *args)

    def register_legacy(self, record):
        """The v1 store remains authoritative for original synchronous PDF imports."""
        parsed = record.parsed
        pages = []
        for dim in parsed.pages:
            n = dim.page
            p = Page(n, dim.width, dim.height, record.file_path, n - 1, "pt", record.filename, n)
            p.text_revision = 1
            p.blocks = [
                dict(**b.model_dump(), source="native", text_revision=1) for b in parsed.blocks if b.page == n
            ]
            p.status = "ready" if p.blocks else "failed"
            p.reason = "native"
            p.warnings = [w.model_dump() for w in parsed.warnings if n in (w.pages or [])]
            pages.append(p)
        key = record.doc_id
        batch = Batch(request_id=key, import_batch_id=key, import_index=0, queue_order=len(self.items))
        doc = Document(key, record.filename, "pdf", "application/pdf", pages, batch, revision=1, legacy=True)
        doc.update_status()
        self.items[key] = doc

    def summaries(self):
        return [
            d.summary()
            for d in sorted(self.items.values(), key=lambda d: d.batch.queue_order)
            if d.path.is_file()
        ]

    def get(self, doc_id: str, revision=None):
        d = self.items.get(doc_id)
        if d is None or not d.path.is_file():
            raise CiteGridError(404, "DOC_NOT_FOUND", "未找到文档，可能已经删除或会话已结束")
        if revision is not None and d.revision != revision:
            raise conflict()
        return d

    def reserve(self, size):
        if size + self.reserved > limits.MAX_SESSION_BYTES:
            raise CiteGridError(
                413,
                "SESSION_LIMIT",
                "会话临时空间不足，请先导出结果并移除不再需要的文档",
                limit=limits.MAX_SESSION_BYTES,
                used=self.reserved,
            )
        self.reserved += size

    async def upload(self, file, batch, mode, max_bytes):
        doc_id = new_id("doc")
        folder = self.owner.temp_dir / doc_id
        path = folder / "original"
        size = 0
        accepted = False
        try:
            name = display_name(file.filename)
            folder.mkdir()
            sha = hashlib.sha256()
            with path.open("wb") as output:
                while chunk := await file.read(1024 * 1024):
                    if size + len(chunk) > max_bytes:
                        raise CiteGridError(
                            413,
                            "FILE_TOO_LARGE",
                            f"文件超过 {max_bytes / 1024**2:g} MB 上限，请拆分后导入",
                            limit=max_bytes,
                        )
                    self.reserve(len(chunk))
                    size += len(chunk)
                    sha.update(chunk)
                    await asyncio.to_thread(output.write, chunk)
            fp = digest([batch.model_dump(), mode, name, sha.hexdigest()])
            key = batch.request_id
            replay = self.jobs.replay(key, "import", fp)
            if replay is not None:
                return replay
            self.jobs.capacity()
            kind, mime, pages = await self.run(inspect_file, path, name, file.content_type)
            if kind != "pdf" and mode == "native":
                raise unsupported("图片没有 PDF 原生文字层，请选择自动识别")
            # Recheck after each asynchronous boundary. Two identical uploads may race.
            replay = self.jobs.replay(key, "import", fp)
            if replay is not None:
                return replay
            self.jobs.capacity()
            doc = Document(doc_id, name, kind, mime, pages, batch, folder, size)
            job = Job("import", doc_id, len(pages), preview_ready=True)
            self.items[doc_id] = doc
            doc.active_job_id = job.job_id
            response = self.jobs.start(
                job, lambda j: self._initial(doc, j, mode), on_finish=lambda j: self._finish_import(doc, j)
            )
            accepted = True
            return self.jobs.record(key, "import", fp, response)
        finally:
            if not accepted:
                self.reserved -= size
                shutil.rmtree(folder, ignore_errors=True)
            await file.close()

    async def _initial(self, doc, job, mode):
        doc.status = "recognizing" if mode != "preview" else "preview_ready"
        native_id = 0
        for page in doc.pages:
            job.check()
            job.page = page.page
            page.status = "running"
            try:
                reading = await read_page(self, page, mode, job)
            except (CiteGridError, ValueError, OSError, RuntimeError) as exc:
                if not isinstance(exc, CiteGridError):
                    exc = CiteGridError(422, "OCR_INVALID_RESPONSE", "无法识别这一页，可重新识别或手工录入")
                reading = Reading(
                    page.page, status="failed", warnings=[warning(exc.code, page.page, exc.message, True)]
                )
            job.check()
            if self.items.get(doc.doc_id) is not doc:
                raise asyncio.CancelledError
            page.status, page.reason, page.warnings = reading.status, reading.reason, reading.warnings
            if reading.status in ("ready", "blank") or reading.blocks:
                doc.revision += 1
                page.text_revision = 1
                for i, block in enumerate(reading.blocks, 1):
                    if block["source"] == "native":
                        native_id += 1
                        bid = f"B{native_id}"
                    else:
                        bid = f"P{page.page}V1B{i}"
                    block.update(text_revision=1, block_id=bid)
                page.blocks = reading.blocks
            job.warnings.extend(page.warnings)
            if page.status == "failed" and page.warnings:
                job.error = page.warnings[0]
            job.advance(failed=page.status == "failed", skipped=mode == "preview")
        return dict(doc_id=doc.doc_id, revision=doc.revision)

    def _finish_import(self, doc, job):
        if self.items.get(doc.doc_id) is not doc:
            return
        if job.status in ("cancelled", "failed"):
            for p in doc.pages:
                if p.status in ("running", "pending"):
                    p.status = job.status
                    p.warnings = [
                        warning(
                            "CANCELLED" if job.status == "cancelled" else "OCR_FAILED",
                            p.page,
                            "本页识别未完成，可重试",
                            True,
                        )
                    ]
        doc.active_job_id = None
        doc.update_status()
        if doc.kind == "pdf" and doc.status == "ready" and all(p.source == "native" for p in doc.pages):
            self.owner.expose_native(doc)

    def _sources(self, payload):
        selected = []
        seen = set()
        for src in payload.sources:
            doc = self.get(src.doc_id, src.revision)
            if doc.active_job_id:
                raise conflict()
            if doc.kind == "pdf" or src.doc_id in seen or len(set(src.pages)) != len(src.pages):
                raise unsupported("请选择至少两份不同的图片文档，每页只能合并一次")
            seen.add(doc.doc_id)
            selected.extend(doc.page(n) for n in src.pages)
            if len(selected) > limits.MAX_PAGES:
                raise too_large("合并后页数超出上限，请分组合并", limit=limits.MAX_PAGES)
        return selected

    def merge(self, payload):
        key = payload.request_id
        fp = digest(payload.model_dump())
        replay = self.jobs.replay(key, "merge", fp)
        if replay is not None:
            return replay
        self.jobs.capacity()
        name = display_name(payload.filename)
        pages = self._sources(payload)
        files = list(dict.fromkeys(p.path for p in pages))
        size = sum(path.stat().st_size for path in files)
        doc_id = new_id("doc")
        folder = self.owner.temp_dir / doc_id
        self.reserve(size)
        doc = Document(
            doc_id,
            name,
            "image_set",
            "",
            [],
            Batch(**payload.model_dump(exclude={"sources", "filename"})),
            folder,
            size,
            source_doc_ids=[s.doc_id for s in payload.sources],
        )
        job = Job("merge", doc_id, len(pages))

        async def work(j):
            folder.mkdir()
            copies = {path: folder / f"source_{i}" for i, path in enumerate(files)}
            for path, dest in copies.items():
                j.check()
                await self.run(copy_asset, path, dest)
            for index, old in enumerate(pages, 1):
                j.check()
                blocks = [
                    dict(b, page=index, text_revision=1, block_id=f"P{index}V1B{i}")
                    for i, b in enumerate(old.blocks, 1)
                ]
                doc.pages.append(
                    replace(
                        old,
                        page=index,
                        path=copies[old.path],
                        blocks=blocks,
                        text_revision=1 if old.text_revision else 0,
                        warnings=[dict(w, pages=[index]) for w in old.warnings],
                    )
                )
                j.advance()
            doc.revision = 1
            doc.update_status()
            return dict(doc_id=doc_id, revision=1)

        def finish(j):
            if j.status == "succeeded":
                try:
                    self._sources(payload)
                except CiteGridError as exc:
                    j.status, j.error, j.result = "failed", dict(code=exc.code, message=exc.message), None
                else:
                    self.items[doc_id] = doc
                    return
            self.reserved -= size
            shutil.rmtree(folder, ignore_errors=True)

        return self.jobs.record(key, "merge", fp, self.jobs.start(job, work, on_finish=finish))

    def drop(self, doc_id):
        doc = self.items.pop(doc_id, None)
        self.jobs.invalidate(doc_id)
        if doc is not None:
            self.reserved -= doc.size
            if doc.directory:
                shutil.rmtree(doc.directory, ignore_errors=True)
            else:
                doc.path.unlink(missing_ok=True)

    def delete(self, doc_id, revision, key):
        fp = digest([doc_id, revision])
        replay = self.jobs.replay(key, "delete", fp)
        if replay is not None:
            return replay
        self.get(doc_id, revision)
        self.owner._docs.pop(doc_id, None)
        self.drop(doc_id)
        return self.jobs.record(key, "delete", fp, dict(deleted=True, doc_id=doc_id, revision=revision))

    async def preview(self, doc_id, number, tile, scale):
        page = self.get(doc_id).page(number)
        boxes = page.preview_boxes()
        if not 0 <= tile < len(boxes) or scale not in (0.5, 1):
            raise CiteGridError(422, "INVALID_REQUEST", "预览分片或缩放比例无效")
        return await self.run(render, page, boxes[tile], scale)

    async def close(self):
        await self.jobs.close()
        self.ocr.close()
        self.items.clear()
