"""Session-scoped asynchronous work and replay receipts. Mutate on the event loop only."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import time
from dataclasses import dataclass, field
from uuid import uuid4

from citegrid import limits
from citegrid.schemas import CiteGridError

_TERMINAL = {"cancelled", "failed", "succeeded", "partial"}
_SENSITIVE = {
    "api_key",
    "secret",
    "token",
    "access_token",
    "secret_key",
    "authorization",
    "headers",
    "password",
}
log = logging.getLogger(__name__)


def new_id(prefix):
    return f"{prefix}_{uuid4().hex}"


def digest(value):
    def clean(x):
        if isinstance(x, dict):
            return {k: clean(v) for k, v in x.items() if k.lower() not in _SENSITIVE}
        if isinstance(x, (list, tuple)):
            return [clean(v) for v in x]
        return x

    return hashlib.sha256(
        json.dumps(clean(value), sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def expired():
    return CiteGridError(409, "CANDIDATE_EXPIRED", "原任务已过期或对应的文档已删除，请重新预览")


def conflict():
    return CiteGridError(409, "REVISION_CONFLICT", "文档版本已变化，请刷新并核对最新内容")


def queue_full():
    return CiteGridError(
        429, "QUEUE_FULL", "识别队列已满，请稍后重试", limit=limits.MAX_QUEUE, retryable=True
    )


@dataclass
class Job:
    operation: str
    doc_id: str | None
    total: int
    unit: str = "page"
    job_id: str = field(default_factory=lambda: new_id("job"))
    status: str = "queued"
    done: int = 0
    failed: int = 0
    skipped: int = 0
    page: int | None = None
    cancel_requested: bool = False
    warnings: list = field(default_factory=list)
    error: dict | None = None
    result: dict | None = None
    candidate: str | None = None
    expires_at: float | None = None
    size: int = 0
    preview_ready: bool = False
    version: int = 1

    def cancelled(self):
        return self.cancel_requested

    def check(self):
        if self.cancel_requested:
            raise asyncio.CancelledError

    def advance(self, failed=False, skipped=False):
        self.done += 1
        self.failed += int(failed)
        self.skipped += int(skipped)
        self.version += 1

    def finish_progress(self):
        self.skipped += max(0, self.total - self.done)
        self.done = self.total
        self.page = None
        self.version += 1

    def discard(self, status):
        self.candidate = status
        self.size = 0
        self.result = None
        self.version += 1

    def response(self):
        return dict(job_id=self.job_id, doc_id=self.doc_id, status=self.status)

    def info(self):
        return dict(
            **self.response(),
            operation=self.operation,
            version=self.version,
            progress=dict(
                unit=self.unit,
                total=self.total,
                done=self.done,
                failed=self.failed,
                skipped=self.skipped,
                page=self.page,
                preview_ready=self.preview_ready,
            ),
            warnings=self.warnings,
            error=self.error,
            result=self.result,
            candidate=self.candidate,
            expires_at=self.expires_at,
        )


@dataclass
class Receipt:
    operation: str
    fingerprint: str
    response: dict
    invalid: bool = False
    pending: bool = False
    failure: tuple[int, str, str] | None = None


class Jobs:
    def __init__(self):
        self.items: dict[str, Job] = {}
        self.requests: dict[str, Receipt] = {}
        self.tasks: dict[str, asyncio.Task] = {}
        self.timers = {}

    def get(self, job_id: str):
        job = self.items.get(job_id)
        if not job:
            raise CiteGridError(404, "JOB_NOT_FOUND", "任务不存在或会话已结束")
        if job.expires_at and job.expires_at <= time.time() and job.candidate == "staged":
            job.discard("expired")
        if job.candidate == "expired":
            raise expired()
        return job

    def lookup(self, request_id):
        receipt = self.requests.get(request_id)
        if receipt is None:
            raise CiteGridError(404, "REQUEST_NOT_FOUND", "未找到该请求，请先检查任务记录")
        if receipt.invalid:
            raise expired()
        if receipt.pending:
            raise CiteGridError(409, "REQUEST_IN_PROGRESS", "请求正在处理中，请稍后查看回执")
        if receipt.failure:
            raise CiteGridError(*receipt.failure)
        response = receipt.response
        if response.get("job_id") and receipt.operation != "cancel":
            job = self.get(response["job_id"])
            return dict(
                operation=receipt.operation,
                **job.response(),
                expires_at=job.expires_at,
                candidate=job.candidate,
            )
        return dict(
            operation=receipt.operation,
            status="succeeded",
            doc_id=response.get("doc_id"),
            revision=response.get("revision"),
            receipt=response,
        )

    def replay(self, request_id, operation, fingerprint):
        if not isinstance(request_id, str) or not request_id.strip() or len(request_id) > 180:
            raise CiteGridError(422, "INVALID_REQUEST", "缺少有效的请求编号")
        record = self.requests.get(request_id)
        if record is not None:
            if record.operation != operation or record.fingerprint != fingerprint:
                raise CiteGridError(409, "REQUEST_CONFLICT", "该请求编号已经用于其他操作")
            self.lookup(request_id)
            return record.response

    def record(self, request_id, op, fingerprint, response):
        self.requests[request_id] = Receipt(op, fingerprint, response)
        return response

    async def once(self, request_id, operation, fingerprint, work):
        """Reserve before the first await, including synchronous endpoints that may incur a charge."""
        previous = self.replay(request_id, operation, fingerprint)
        if previous is not None:
            return previous
        record = Receipt(operation, fingerprint, {}, pending=True)
        self.requests[request_id] = record
        try:
            response = await work()
            record.response = response
            return response
        except CiteGridError as exc:
            record.failure = (exc.status_code, exc.code, exc.message)
            raise
        except BaseException:
            record.invalid = True
            raise
        finally:
            record.pending = False

    def capacity(self):
        if len(self.tasks) >= limits.MAX_QUEUE:
            raise queue_full()

    def start(self, job, work, *, on_finish=None, stage=False):
        self.capacity()
        self.items[job.job_id] = job

        async def execute():
            try:
                job.check()
                job.status = "running"
                job.version += 1
                data = await asyncio.wait_for(work(job), limits.JOB_TIMEOUT_S)
                job.check()
                if stage and data is not None and (not job.failed or job.failed < job.total):
                    self.stage(job, data)
                else:
                    job.result = data
                job.status = (
                    "failed"
                    if job.failed == job.total and job.failed
                    else "partial"
                    if job.failed or (data or {}).get("partial")
                    else "succeeded"
                )
            except asyncio.CancelledError:
                job.status = "cancelled"
            except (asyncio.TimeoutError, CiteGridError) as exc:
                job.status = "cancelled" if job.cancelled() else "failed"
                if isinstance(exc, CiteGridError):
                    job.error = dict(code=exc.code, message=exc.message, **exc.details)
                else:
                    job.error = dict(code="JOB_TIMEOUT", message="任务超时，请缩小范围重试")
            except Exception as exc:
                log.error("Unexpected %s job failure (%s)", job.operation, type(exc).__name__)
                job.status = "failed"
                job.error = dict(code="JOB_FAILED", message="任务未完成，请检查原件后重试")
            finally:
                if job.status == "failed" and job.done < job.total and not job.failed:
                    job.advance(failed=True)
                job.finish_progress()
                self.tasks.pop(job.job_id, None)
                if on_finish:
                    on_finish(job)

        self.tasks[job.job_id] = asyncio.create_task(execute())
        return job.response()

    def stage(self, job, data):
        size = len(json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode())
        live = [x for x in self.items.values() if x.candidate == "staged"]
        if (
            len(live) >= limits.MAX_CANDIDATES
            or sum(x.size for x in live) + size > limits.MAX_CANDIDATE_BYTES
        ):
            raise CiteGridError(429, "CANDIDATE_LIMIT", "暂存空间不足，请使用或放弃已有预览后重试")
        job.size = size
        job.result = data
        job.candidate = "staged"
        job.expires_at = time.time() + limits.CANDIDATE_TTL_S

        def expire():
            self.timers.pop(job.job_id, None)
            if job.candidate == "staged":
                job.discard("expired")

        self.timers[job.job_id] = asyncio.get_running_loop().call_later(limits.CANDIDATE_TTL_S, expire)

    def cancel(self, job_id):
        job = self.get(job_id)
        if job.candidate == "applied":
            raise conflict()
        if job.candidate == "staged":
            job.discard("discarded")
        elif job.status not in _TERMINAL:
            job.cancel_requested = True
            job.version += 1
        return job.response()

    def invalidate(self, doc_id):
        for job in self.items.values():
            if job.doc_id == doc_id:
                job.cancel_requested = True
                job.discard("expired")
        for record in self.requests.values():
            if record.response.get("doc_id") == doc_id and record.operation != "delete":
                record.invalid = True

    async def close(self):
        for h in self.timers.values():
            h.cancel()
        pending = list(self.tasks.values())
        for job in self.items.values():
            job.cancel_requested = True
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
        self.requests.clear()
        self.items.clear()
