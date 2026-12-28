"""FastAPI application routes, session document store, and unified error handling."""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from dataclasses import dataclass
import math
import mimetypes
import os
from pathlib import Path
import shutil
import tempfile
from typing import AsyncIterator
import uuid

from fastapi import FastAPI, File, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from citegrid import __version__
from citegrid.api_v2 import api_v2
from citegrid.documents import Documents
from citegrid.exporter import generate_export_file
from citegrid.extractor import extract_document_fields, test_llm_connection
from citegrid.parser import ParsedPdfResult, parse_pdf
from citegrid.schema_generator import generate_schema_draft
from citegrid.schemas import (
    Block,
    CiteGridError,
    DeleteDocumentResponse,
    ExportRequest,
    ExtractRequest,
    ExtractResponse,
    GenerateSchemaRequest,
    GenerateSchemaResponse,
    ParseResponse,
    PageDimension,
    SessionDocumentsResponse,
    TemplatesResponse,
    TestLLMRequest,
    TestLLMResponse,
    get_builtin_templates,
)

DEFAULT_MAX_UPLOAD_MB = 50.0
BYTES_PER_MB = 1024 * 1024
READ_CHUNK_SIZE = BYTES_PER_MB

# 确保 pdf.js ES module worker (.mjs) 在各平台都以标准 JS MIME 类型返回
mimetypes.add_type("text/javascript", ".mjs")


@dataclass(slots=True)
class StoredDocument:
    doc_id: str
    filename: str
    file_path: Path
    parsed: ParsedPdfResult


class DocumentStore:
    """In-memory session store backed by an ephemeral temp directory for raw PDFs."""

    def __init__(self, temp_dir: Path | None = None) -> None:
        self._owns_dir = temp_dir is None
        self.session_id = uuid.uuid4().hex
        self.temp_dir = temp_dir or Path(tempfile.mkdtemp(prefix="citegrid_docs_"))
        self.temp_dir.mkdir(parents=True, exist_ok=True)
        self._docs: dict[str, StoredDocument] = {}
        # Keep all MuPDF work serialized, off the ASGI event loop.
        self._parser = ThreadPoolExecutor(max_workers=1, thread_name_prefix="citegrid-pdf")
        self.v2 = Documents(self)

    async def parse(self, pdf_bytes: bytes) -> ParsedPdfResult:
        return await asyncio.get_running_loop().run_in_executor(self._parser, parse_pdf, pdf_bytes)

    def list_doc_ids(self) -> list[str]:
        return [doc_id for doc_id, record in self._docs.items() if record.file_path.is_file()]

    def generate_doc_id(self) -> str:
        while True:
            candidate = f"doc_{uuid.uuid4().hex[:8]}"
            if candidate not in self._docs:
                return candidate

    def save(self, filename: str, pdf_bytes: bytes, parsed: ParsedPdfResult) -> StoredDocument:
        doc_id = self.generate_doc_id()
        file_path = self.temp_dir / f"{doc_id}.pdf"
        file_path.write_bytes(pdf_bytes)
        record = StoredDocument(
            doc_id=doc_id,
            filename=filename,
            file_path=file_path,
            parsed=parsed,
        )
        self._docs[doc_id] = record
        self.v2.register_legacy(record)
        return record

    def expose_native(self, doc):
        """Only PDFs readable in full by the old, text-only client are listed there."""
        parsed = ParsedPdfResult(len(doc.pages), 0, [PageDimension(page=p.page, width=p.width, height=p.height)
            for p in doc.pages], [Block.model_validate(b) for p in doc.pages for b in p.blocks], [])
        self._docs[doc.doc_id] = StoredDocument(doc.doc_id, doc.filename, doc.path, parsed)

    def get(self, doc_id: str) -> StoredDocument:
        record = self._docs.get(doc_id)
        if record is None or not record.file_path.is_file():
            raise CiteGridError(404, "DOC_NOT_FOUND", f"文档 {doc_id} 不存在或已删除")
        return record

    def delete(self, doc_id: str) -> None:
        record = self._docs.pop(doc_id, None)
        if record is None:
            raise CiteGridError(404, "DOC_NOT_FOUND", f"文档 {doc_id} 不存在或已删除")
        self.v2.drop(doc_id)

    def cleanup(self) -> None:
        self._parser.shutdown(wait=True, cancel_futures=True)
        self._docs.clear()
        if self._owns_dir and self.temp_dir.exists():
            shutil.rmtree(self.temp_dir, ignore_errors=True)


def _get_max_upload_bytes() -> tuple[int, str]:
    raw_mb = os.getenv("CITEGRID_MAX_UPLOAD_MB", "").strip()
    try:
        max_mb = float(raw_mb) if raw_mb else DEFAULT_MAX_UPLOAD_MB
        max_bytes = max_mb * BYTES_PER_MB
        if not math.isfinite(max_bytes) or max_bytes < 1:
            max_mb = DEFAULT_MAX_UPLOAD_MB
    except ValueError:
        max_mb = DEFAULT_MAX_UPLOAD_MB

    label = str(int(max_mb)) if max_mb.is_integer() else f"{max_mb:g}"
    return int(max_mb * BYTES_PER_MB), label


def create_app(static_dir: Path | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        if not hasattr(application.state, "store") or application.state.store is None:
            application.state.store = DocumentStore()
        try:
            yield
        finally:
            store: DocumentStore | None = getattr(application.state, "store", None)
            if store is not None:
                await store.v2.close()
                store.cleanup()
                application.state.store = None

    application = FastAPI(
        title="CiteGrid API",
        version=__version__,
        lifespan=lifespan,
    )

    def get_store(request: Request) -> DocumentStore:
        store: DocumentStore | None = getattr(request.app.state, "store", None)
        if store is None:
            store = DocumentStore()
            request.app.state.store = store
        return store

    @application.exception_handler(CiteGridError)
    async def handle_citegrid_error(_request: Request, exc: CiteGridError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={"error": {"code": exc.code, "message": exc.message, **exc.details}},
        )

    @application.exception_handler(RequestValidationError)
    async def handle_validation_error(_request: Request, exc: RequestValidationError) -> JSONResponse:
        if _request.url.path.startswith("/api/v2/"):
            # Never include request values, credential keys or validation context in the reply.
            return JSONResponse(status_code=422, content={
                "error": {"code": "INVALID_REQUEST", "message": "请检查请求结构、字段类型和坐标范围"}
            })
        details = []
        for err in exc.errors():
            loc = ".".join(str(part) for part in err.get("loc", []) if part != "body")
            msg = err.get("msg", "参数不合法")
            details.append(f"{loc}: {msg}" if loc else msg)
        summary = "; ".join(details) if details else "请求参数校验失败"
        return JSONResponse(
            status_code=400,
            content={"error": {"code": "INVALID_REQUEST", "message": f"请求参数校验失败：{summary}"}},
        )

    @application.post("/api/documents", response_model=ParseResponse)
    async def upload_and_parse_document(
        request: Request,
        file: UploadFile = File(...),
    ) -> ParseResponse:
        filename = (file.filename or "").strip()
        max_bytes, max_mb_label = _get_max_upload_bytes()

        chunks: list[bytes] = []
        total_bytes = 0
        try:
            while True:
                chunk = await file.read(READ_CHUNK_SIZE)
                if not chunk:
                    break
                total_bytes += len(chunk)
                if total_bytes > max_bytes:
                    raise CiteGridError(
                        413,
                        "FILE_TOO_LARGE",
                        f"文件超过 {max_mb_label} MB 上限",
                    )
                chunks.append(chunk)
        finally:
            await file.close()

        pdf_bytes = b"".join(chunks)
        chunks.clear()

        # Both `.pdf` extension and `%PDF` magic bytes are required by contract
        is_pdf_ext = filename.lower().endswith(".pdf")
        has_pdf_magic = pdf_bytes.startswith(b"%PDF")
        if not is_pdf_ext or not has_pdf_magic:
            raise CiteGridError(
                415,
                "UNSUPPORTED_FILE",
                "仅支持上传有效的 PDF 文件（需具备 .pdf 扩展名与 %PDF 文件头）",
            )

        store = get_store(request)
        parsed = await store.parse(pdf_bytes)
        record = store.save(filename=Path(filename).name, pdf_bytes=pdf_bytes, parsed=parsed)

        return ParseResponse(
            doc_id=record.doc_id,
            filename=record.filename,
            engine="pymupdf",
            parse_ms=parsed.parse_ms,
            page_count=parsed.page_count,
            warnings=parsed.warnings,
            pages=parsed.pages,
            blocks=parsed.blocks,
        )

    @application.get("/api/documents", response_model=SessionDocumentsResponse)
    async def list_documents(request: Request) -> SessionDocumentsResponse:
        store = get_store(request)
        return SessionDocumentsResponse(
            session_id=store.session_id,
            doc_ids=store.list_doc_ids(),
        )

    @application.get("/api/documents/{doc_id}", response_model=ParseResponse)
    async def get_document(doc_id: str, request: Request) -> ParseResponse:
        store = get_store(request)
        record = store.get(doc_id)
        parsed = record.parsed
        return ParseResponse(
            doc_id=record.doc_id,
            filename=record.filename,
            engine="pymupdf",
            parse_ms=parsed.parse_ms,
            page_count=parsed.page_count,
            warnings=parsed.warnings,
            pages=parsed.pages,
            blocks=parsed.blocks,
        )

    @application.get("/api/documents/{doc_id}/file")
    async def get_document_file(doc_id: str, request: Request) -> FileResponse:
        store = get_store(request)
        record = store.get(doc_id)
        return FileResponse(
            path=record.file_path,
            media_type="application/pdf",
            filename=record.filename,
            content_disposition_type="inline",
        )

    @application.delete("/api/documents/{doc_id}", response_model=DeleteDocumentResponse)
    async def delete_document(doc_id: str, request: Request) -> DeleteDocumentResponse:
        store = get_store(request)
        store.delete(doc_id)
        return DeleteDocumentResponse(deleted=True, doc_id=doc_id)

    @application.get("/api/templates", response_model=TemplatesResponse)
    async def list_templates() -> TemplatesResponse:
        return TemplatesResponse(templates=get_builtin_templates())

    @application.post("/api/test-llm", response_model=TestLLMResponse)
    async def test_llm(payload: TestLLMRequest) -> TestLLMResponse:
        return await test_llm_connection(llm_config=payload.llm_config)

    @application.post("/api/schemas/generate", response_model=GenerateSchemaResponse)
    async def generate_schema(
        payload: GenerateSchemaRequest,
        request: Request,
    ) -> GenerateSchemaResponse:
        blocks: list[Block] | None = None
        if payload.doc_id is not None:
            store = get_store(request)
            record = store.get(payload.doc_id)
            blocks = record.parsed.blocks
        return await generate_schema_draft(
            payload=payload,
            blocks=blocks,
        )

    @application.post("/api/extract", response_model=ExtractResponse)
    async def extract_document(payload: ExtractRequest, request: Request) -> ExtractResponse:
        store = get_store(request)
        record = store.get(payload.doc_id)
        return await extract_document_fields(
            doc_id=record.doc_id,
            blocks=record.parsed.blocks,
            schema=payload.fields_schema,
            llm_config=payload.llm_config,
        )

    @application.post("/api/export")
    def export_documents(payload: ExportRequest) -> Response:
        content, media_type, download_filename = generate_export_file(payload)
        return Response(
            content=content,
            media_type=media_type,
            headers={
                "Content-Disposition": f'attachment; filename="{download_filename}"',
            },
        )

    application.include_router(api_v2(get_store, _get_max_upload_bytes))

    # Serve bundled frontend static files when present (Phase 4 wheel packaging)
    resolved_static_dir = static_dir if static_dir is not None else Path(__file__).resolve().parent / "static"
    index_html = resolved_static_dir / "index.html"
    if index_html.is_file():
        application.mount("/", StaticFiles(directory=str(resolved_static_dir), html=True), name="static")

    return application


app = create_app()
