"""Route registration is explicit so the static file mount never shadows the API."""

from __future__ import annotations

import time

from fastapi import APIRouter, File, Form, Header, Request, Response, UploadFile
from fastapi.responses import FileResponse

from citegrid import extraction_jobs, recognition_jobs, schema_generator
from citegrid.documents import Batch, Merge, Mode
from citegrid.exporter_v2 import generate_export_file_v2
from citegrid.jobs import digest
from citegrid.limits import limits
from citegrid.ocr import remote
from citegrid.ocr.local import resources
from citegrid.raster import FORMATS
from citegrid.schemas import CiteGridError
from citegrid.schemas_v2 import ExportRequestV2
from citegrid.table_layout import LayoutRequest, layout_hint


def api_v2(get_store, upload_size) -> APIRouter:
    router = APIRouter(prefix="/api/v2")

    @router.get("/capabilities")
    def capabilities(request: Request):
        ready = bool(resources()) and not get_store(request).v2.ocr.unavailable
        return dict(
            formats=[f.lower() for f in FORMATS],
            ocr_backends=["local", "http_v1", "baidu_general"],
            local_ocr_ready=ready,
            protocol_versions=[1, 2],
            limits=limits(upload_size()[0]),
            features=dict(
                results_v2=True,
                export_v2=True,
                image_import=True,
                recognition=True,
                selection=True,
                tables=True,
                batch_apply=True,
                smart_v2=True,
            ),
        )

    @router.get("/ocr/test-image")
    async def test_ocr_image():
        return Response(
            remote.test_image(),
            media_type="image/png",
            headers={"Cache-Control": "private, no-store", "X-Server-Time": str(int(time.time()))},
        )

    @router.post("/ocr/test")
    async def ocr_test(request: Request, payload: remote.Probe):
        return await remote.probe(get_store(request).v2, payload)

    @router.post("/documents/{doc_id}/recognitions/preview")
    async def preview_ocr(request: Request, doc_id: str, payload: remote.Preview):
        frame, count, page = await remote.preview(get_store(request).v2, doc_id, payload)
        return Response(
            frame.png,
            media_type="image/png",
            headers={
                "Cache-Control": "private, no-store",
                "X-Server-Time": str(int(time.time())),
                "X-Image-Width": str(frame.size[0]),
                "X-Image-Height": str(frame.size[1]),
                "X-OCR-Tiles": str(count),
                "X-OCR-Page": str(page),
            },
        )

    @router.post("/schemas/generate")
    async def generate(request: Request, payload: schema_generator.GenerateV2):
        return await schema_generator.generate_v2(get_store(request).v2, payload)

    @router.post("/extract", status_code=202)
    async def extract(request: Request, payload: extraction_jobs.Extract):
        return extraction_jobs.extract(get_store(request).v2, payload)

    @router.post("/documents", status_code=202)
    async def upload(
        request: Request,
        file: UploadFile = File(...),
        request_id: str = Form(..., pattern=r"\S"),
        import_batch_id: str = Form(..., pattern=r"\S"),
        import_index: int = Form(..., ge=0),
        queue_order: int = Form(..., ge=0),
        recognition: Mode = Form("auto"),
    ):
        batch = Batch(
            request_id=request_id,
            import_batch_id=import_batch_id,
            import_index=import_index,
            queue_order=queue_order,
        )
        return await get_store(request).v2.upload(file, batch, recognition, upload_size()[0])

    @router.get("/documents")
    async def documents(request: Request):
        store = get_store(request)
        return dict(session_id=store.session_id, documents=store.v2.summaries())

    @router.post("/documents/merge", status_code=202)
    async def merge(request: Request, payload: Merge):
        return get_store(request).v2.merge(payload)

    @router.get("/documents/{doc_id}")
    async def document(request: Request, doc_id: str, page: int | None = None, revision: int | None = None):
        return get_store(request).v2.get(doc_id, revision).info(page)

    @router.post("/documents/{doc_id}/layout")
    async def layout(request: Request, doc_id: str, payload: LayoutRequest):
        service = get_store(request).v2
        page = service.get(doc_id, payload.base_revision).page(payload.page)
        result = await service.run(layout_hint, page, payload)
        service.get(doc_id, payload.base_revision)
        return result

    @router.get("/documents/{doc_id}/file")
    async def original(request: Request, doc_id: str):
        doc = get_store(request).v2.get(doc_id)
        if doc.kind == "image_set":
            raise CiteGridError(404, "PAGE_RESOURCE_ONLY", "合并件请按页读取")
        return FileResponse(
            doc.path,
            media_type=doc.mime,
            filename=doc.filename,
            content_disposition_type="inline",
            headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
        )

    @router.get("/documents/{doc_id}/pages/{page}/preview")
    async def preview(request: Request, doc_id: str, page: int, tile: int = 0, scale: float = 1.0):
        frame = await get_store(request).v2.preview(doc_id, page, tile, scale)
        return Response(
            frame.png,
            media_type="image/png",
            headers={
                "Cache-Control": "private, no-store",
                "X-Image-Width": str(frame.size[0]),
                "X-Image-Height": str(frame.size[1]),
                "X-Preview-Version": f"{doc_id}.{page}.{tile}.{scale}",
            },
        )

    @router.delete("/documents/{doc_id}")
    async def delete(
        request: Request, doc_id: str, x_request_id: str = Header(...), if_match: str = Header(...)
    ):
        try:
            revision = int(if_match.strip('"'))
        except ValueError:
            raise CiteGridError(422, "INVALID_REQUEST", "请提供文档版本") from None
        return get_store(request).v2.delete(doc_id, revision, x_request_id)

    @router.post("/documents/{doc_id}/recognitions", status_code=202)
    async def reread(request: Request, doc_id: str, payload: recognition_jobs.Recognition):
        return recognition_jobs.reread(get_store(request).v2, doc_id, payload)

    @router.post("/documents/{doc_id}/recognitions/{job_id}/apply")
    async def apply_read(request: Request, doc_id: str, job_id: str, payload: recognition_jobs.Accept):
        return recognition_jobs.apply(get_store(request).v2, doc_id, job_id, payload)

    @router.post("/documents/{doc_id}/recognitions/undo")
    async def undo_read(request: Request, doc_id: str, payload: recognition_jobs.Undo):
        return recognition_jobs.undo(get_store(request).v2, doc_id, payload)

    @router.get("/jobs/{job_id}")
    async def job_status(request: Request, job_id: str):
        return get_store(request).v2.jobs.get(job_id).info()

    @router.delete("/jobs/{job_id}")
    async def cancel(request: Request, job_id: str, x_request_id: str = Header(...)):
        jobs = get_store(request).v2.jobs
        fp = digest(job_id)
        return jobs.replay(x_request_id, "cancel", fp) or jobs.record(
            x_request_id, "cancel", fp, jobs.cancel(job_id)
        )

    @router.get("/requests/{request_id}")
    async def receipt(request: Request, request_id: str):
        return get_store(request).v2.jobs.lookup(request_id)

    @router.post("/export")
    def export_documents(payload: ExportRequestV2):
        content, media_type, filename = generate_export_file_v2(payload)
        return Response(
            content,
            media_type=media_type,
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
                "Cache-Control": "no-store",
            },
        )

    return router
