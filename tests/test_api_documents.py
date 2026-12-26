"""API tests for POST /api/documents, GET /api/documents/{doc_id}/file, and DELETE /api/documents/{doc_id}."""

from __future__ import annotations

from fastapi.testclient import TestClient
import pytest

from tests.conftest import (
    make_blank_scanned_pdf_bytes,
    make_encrypted_pdf_bytes,
    make_invoice_pdf_bytes,
)


def test_document_lifecycle_upload_fetch_and_delete(client: TestClient):
    pdf_bytes = make_invoice_pdf_bytes()
    resp = client.post(
        "/api/documents",
        files={"file": ("INV-2026-0891_星云算力.pdf", pdf_bytes, "application/pdf")},
    )
    assert resp.status_code == 200
    body = resp.json()

    assert body["doc_id"].startswith("doc_")
    assert body["filename"] == "INV-2026-0891_星云算力.pdf"
    assert body["engine"] == "pymupdf"
    assert isinstance(body["parse_ms"], int) and body["parse_ms"] >= 0
    assert body["page_count"] == 2
    assert body["warnings"] == []
    assert len(body["pages"]) == 2
    assert len(body["blocks"]) == 4
    assert body["blocks"][0]["block_id"] == "B1"

    doc_id = body["doc_id"]

    # Session document index returns live session_id + uploaded doc_ids
    list_resp = client.get("/api/documents")
    assert list_resp.status_code == 200
    list_body = list_resp.json()
    assert isinstance(list_body["session_id"], str) and list_body["session_id"]
    assert list_body["doc_ids"] == [doc_id]

    # Fetch parsed metadata for refresh recovery
    meta_resp = client.get(f"/api/documents/{doc_id}")
    assert meta_resp.status_code == 200
    meta_body = meta_resp.json()
    assert meta_body["doc_id"] == doc_id
    assert meta_body["filename"] == body["filename"]
    assert meta_body["page_count"] == body["page_count"]
    assert meta_body["pages"] == body["pages"]
    assert meta_body["blocks"] == body["blocks"]

    # Fetch original PDF stream for pdf.js
    file_resp = client.get(f"/api/documents/{doc_id}/file")
    assert file_resp.status_code == 200
    assert file_resp.headers["content-type"].startswith("application/pdf")
    assert file_resp.content == pdf_bytes

    # Verify temporary file exists prior to deletion and is removed after DELETE
    store = client.app.state.store  # type: ignore[attr-defined]
    saved_path = store.temp_dir / f"{doc_id}.pdf"
    assert saved_path.is_file()

    del_resp = client.delete(f"/api/documents/{doc_id}")
    assert del_resp.status_code == 200
    assert del_resp.json() == {"deleted": True, "doc_id": doc_id}
    assert not saved_path.exists()

    # Subsequent GET or DELETE returns 404 DOC_NOT_FOUND
    list_after_del = client.get("/api/documents")
    assert list_after_del.status_code == 200
    assert list_after_del.json()["doc_ids"] == []

    missing_meta = client.get(f"/api/documents/{doc_id}")
    assert missing_meta.status_code == 404
    assert missing_meta.json()["error"]["code"] == "DOC_NOT_FOUND"

    missing_get = client.get(f"/api/documents/{doc_id}/file")
    assert missing_get.status_code == 404
    assert missing_get.json()["error"]["code"] == "DOC_NOT_FOUND"

    missing_del = client.delete(f"/api/documents/{doc_id}")
    assert missing_del.status_code == 404
    assert missing_del.json()["error"]["code"] == "DOC_NOT_FOUND"


def test_session_id_changes_on_new_app_instance(tmp_path):
    from citegrid.app import create_app

    with TestClient(create_app(static_dir=tmp_path)) as c1, TestClient(create_app(static_dir=tmp_path)) as c2:
        r1 = c1.get("/api/documents")
        r2 = c2.get("/api/documents")
        assert r1.status_code == 200 and r2.status_code == 200
        assert r1.json()["session_id"] != r2.json()["session_id"]
        assert r1.json()["doc_ids"] == []
        assert r2.json()["doc_ids"] == []


def test_upload_scanned_pdf_returns_200_with_no_text_layer_warning(client: TestClient):
    resp = client.post(
        "/api/documents",
        files={"file": ("scan.pdf", make_blank_scanned_pdf_bytes(False), "application/pdf")},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["blocks"] == []
    assert body["warnings"] == [
        {
            "code": "NO_TEXT_LAYER",
            "message": "第 1 页无文字层（可能是扫描件），暂不支持 OCR",
            "pages": [1],
        }
    ]


def test_upload_error_contracts_400_413_415_422(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    # 400 INVALID_REQUEST when missing `file` form field (overrides FastAPI default 422)
    r_400 = client.post("/api/documents", data={})
    assert r_400.status_code == 400
    assert r_400.json()["error"]["code"] == "INVALID_REQUEST"

    # 415 UNSUPPORTED_FILE when extension is not .pdf (even with %PDF header)
    r_415_ext = client.post(
        "/api/documents",
        files={"file": ("document.txt", make_invoice_pdf_bytes(), "text/plain")},
    )
    assert r_415_ext.status_code == 415
    assert r_415_ext.json()["error"]["code"] == "UNSUPPORTED_FILE"

    # 415 UNSUPPORTED_FILE when extension is .pdf but magic header is not %PDF
    r_415_magic = client.post(
        "/api/documents",
        files={"file": ("fake.pdf", b"NOT_A_PDF_HEADER", "application/pdf")},
    )
    assert r_415_magic.status_code == 415
    assert r_415_magic.json()["error"]["code"] == "UNSUPPORTED_FILE"

    # 422 PDF_PARSE_FAILED for corrupted PDF & password-encrypted PDF
    r_422_corrupt = client.post(
        "/api/documents",
        files={"file": ("broken.pdf", b"%PDF-1.5\n%%broken", "application/pdf")},
    )
    assert r_422_corrupt.status_code == 422
    assert r_422_corrupt.json()["error"]["code"] == "PDF_PARSE_FAILED"

    r_422_enc = client.post(
        "/api/documents",
        files={"file": ("locked.pdf", make_encrypted_pdf_bytes(), "application/pdf")},
    )
    assert r_422_enc.status_code == 422
    assert r_422_enc.json()["error"]["code"] == "PDF_PARSE_FAILED"

    # 413 FILE_TOO_LARGE controlled by CITEGRID_MAX_UPLOAD_MB
    monkeypatch.setenv("CITEGRID_MAX_UPLOAD_MB", "0.0005")  # ~524 bytes
    r_413 = client.post(
        "/api/documents",
        files={"file": ("large.pdf", make_invoice_pdf_bytes(), "application/pdf")},
    )
    assert r_413.status_code == 413
    assert r_413.json()["error"]["code"] == "FILE_TOO_LARGE"


@pytest.mark.parametrize("invalid_limit", ["NaN", "inf", "1e308", "1e-12"])
def test_invalid_upload_limit_uses_default(client: TestClient, monkeypatch, invalid_limit):
    monkeypatch.setenv("CITEGRID_MAX_UPLOAD_MB", invalid_limit)
    response = client.post("/api/documents", files={"file": ("valid.pdf", make_invoice_pdf_bytes())})
    assert response.status_code == 200
