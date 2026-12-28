"""S7 / S11. No network. Check the bytes at the HTTP transport boundary."""

import asyncio
import base64
import logging
import time
from copy import deepcopy
from email.parser import BytesParser
from email.policy import default
from io import BytesIO
from urllib.parse import parse_qs

import httpx
import pytest
from PIL import Image, ImageDraw, PngImagePlugin
from test_documents_v2 import API, DOC, finish, upload, wait
from test_selection import accept

HOST = "aip.baidubce.com"
TOKEN = "temporary-mock-access"
SECRET = "fake-app-secret-5591"
KEY = "fake-ocr-only-2188"
LINE = dict(text="0007", quad=[[12, 9], [91, 9], [91, 38], [12, 38]], score=0.98)
HTTP_OK = dict(width=600, height=120, lines=[LINE])
BAIDU_OK = dict(
    words_result_num=1,
    words_result=[
        dict(words="0007", location=dict(left=12, top=9, width=79, height=29), probability={"average": 0.98})
    ],
)
CROP = [0.1, 0.2, 0.7, 0.6]


def confidential():
    image = Image.new("RGB", (1000, 300), "red")
    draw = ImageDraw.Draw(image)
    draw.rectangle((100, 60, 699, 179), fill="white")
    draw.text((120, 67), "0007", fill="black", font_size=24)
    with BytesIO() as buf:
        info = PngImagePlugin.PngInfo()
        info.add_text("Comment", "PRIVATE-METADATA")
        image.save(buf, "PNG", pnginfo=info)
        return buf.getvalue()


def payload(provider="http_v1", doc=None, key="ocr_test", box=CROP, rotation=0):
    base = dict(request_id=key, provider=provider)
    props = (
        dict(
            doc_id=doc["doc_id"],
            base_revision=doc["revision"],
            targets=[dict(page=1, bbox=box)],
            rotation=rotation,
        )
        if doc
        else {}
    )
    config = dict(credentials=dict(api_key=KEY), timeout_s=15)
    if provider == "http_v1":
        config["endpoint"] = "https://mock.invalid/recognize"
    else:
        config["credentials"]["secret_key"] = SECRET
    config["consent"] = dict(
        **base,
        purpose="recognize" if doc else "test",
        **props,
        host="mock.invalid" if provider == "http_v1" else HOST,
        expires_at=int(time.time()) + 255,
    )
    if doc:
        del props["doc_id"]
        base.update(mode="force", **props)
    return dict(**base, remote=config)


def intercept(monkeypatch, handler=None):
    log = []

    async def mock(_, req):
        await req.aread()
        log.append(req)
        if req.url.path == "/oauth/2.0/token":
            return httpx.Response(200, json={"access_token": TOKEN, "expires_in": 3600})
        if handler:
            return handler(req)
        return httpx.Response(200, json=BAIDU_OK if req.url.host == HOST else HTTP_OK)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", mock)
    return log


def form(req):
    msg = BytesParser(policy=default).parsebytes(
        b"Content-Type: " + req.headers["content-type"].encode() + b"\r\n\r\n" + req.content
    )
    return {
        p.get_param("name", header="Content-Disposition"): p.get_payload(decode=True)
        for p in msg.iter_parts()
    }


def test_only_authorized_bytes_delivered_no_credential_crossover(client, monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    requests = intercept(monkeypatch)
    doc = finish(client, upload(client, confidential(), "NOT_FOR_PROVIDER.png"))
    url = f"{DOC}/{doc['doc_id']}/recognitions"
    approved = payload(doc=doc)
    header = client.post(
        url + "/preview", json={k: approved[k] for k in ("base_revision", "targets", "rotation")}
    )
    assert header.status_code == 200
    assert header.headers["X-OCR-Tiles"] == "1" and not requests
    posted = client.post(url, json=approved)
    assert posted.status_code == 202, posted.text
    job = wait(client, posted.json()["job_id"])
    assert job["status"] == "succeeded", job.get("error")
    assert len(requests) == 1
    req = requests[0]
    assert req.method == "POST" and str(req.url) == "https://mock.invalid/recognize"
    assert req.headers["Authorization"] == "Bearer " + KEY
    assert "NOT_FOR_PROVIDER" not in req.content.decode("ascii", "ignore")
    assert b"PRIVATE-METADATA" not in req.content
    data = form(req)
    assert set(data) == {"request_id", "language", "image"} and data["language"] == b"zh_en"
    assert data["image"] == header.content
    expected = Image.open(BytesIO(confidential())).crop((100, 60, 700, 180))
    image = Image.open(BytesIO(data["image"]))
    assert not image.info and image.size == (600, 120)
    assert image.tobytes() == expected.tobytes()
    block = job["result"]["regions"][0]["blocks"][0]
    assert block["source"] == "remote_ocr" and block["ocr_confidence"] == 0.98
    assert block["bbox"] == pytest.approx([112 / 1000, 69 / 300, 191 / 1000, 98 / 300])
    assert client.get(f"{DOC}/{doc['doc_id']}").json() == doc
    assert client.post(url, json=approved).json()["job_id"] == job["job_id"] and len(requests) == 1
    assert accept(client, doc, job, url).status_code == 200
    receipt = client.get(API + "/requests/" + approved["request_id"])
    assert len(requests) == 1 and KEY not in str(receipt.json()) + str(job) + caplog.text
    p = client.get(f"{DOC}/{doc['doc_id']}").json()
    assert p["blocks"][0]["source"] == "remote_ocr"
    assert p["status"] == "partial"
    assert p["pages"][0]["status"] == "partial" and p["pages"][0]["read_regions"] == [CROP]
    result = client.post(
        API + "/extract",
        json=dict(
            request_id="limited",
            doc_id=doc["doc_id"],
            base_revision=p["revision"],
            template_revision=1,
            method="fixed",
            template=dict(
                name="partial",
                row_schema=[],
                default_method="fixed",
                structure="single",
                schema=[
                    dict(label="ID", key="id", type="String", desc=""),
                    dict(label="Outside", key="other", type="String", desc=""),
                ],
                regions=[
                    dict(
                        id=key,
                        kind="rect",
                        page_rule="first",
                        scope="document",
                        page_aspect=1000 / 300,
                        key=key,
                        bbox=box,
                    )
                    for key, box in [("id", CROP), ("other", [0.02, 0.01, 0.96, 0.99])]
                ],
            ),
        ),
    )
    assert result.status_code == 202, result.text
    candidate = wait(client, result.json()["job_id"])["result"]
    assert candidate["fields"]["id"]["value"] == "0007"
    assert candidate["fields"]["other"]["value"] is None and candidate["partial"]


@pytest.mark.parametrize("provider", ["http_v1", "baidu_general"])
def test_ocr_probe_only_builtin_and_one_time(client, monkeypatch, provider, caplog):
    caplog.set_level(logging.DEBUG)
    requests = intercept(monkeypatch)
    doc = finish(client, upload(client, confidential(), "NOT_FOR_PROVIDER.png"))
    assert doc
    probe = payload(provider)
    image = client.get(API + "/ocr/test-image")
    assert image.status_code == 200 and not requests
    r = client.post(API + "/ocr/test", json=probe)
    assert r.status_code == 200, r.text
    assert r.json()["ok"] and r.json()["line_count"] == 1 and r.json()["has_boxes"] and r.json()["has_scores"]
    assert client.post(API + "/ocr/test", json=probe).json() == r.json()
    if provider == "http_v1":
        assert len(requests) == 1
        png = form(requests[0])["image"]
    else:
        assert len(requests) == 2
        auth, ocr = requests
        assert (auth.method, auth.url.host, auth.url.path) == ("POST", HOST, "/oauth/2.0/token")
        assert dict(auth.url.params) == dict(
            grant_type="client_credentials", client_id=KEY, client_secret=SECRET
        )
        assert (ocr.method, ocr.url.host, ocr.url.path) == ("POST", HOST, "/rest/2.0/ocr/v1/general")
        assert dict(ocr.url.params) == {"access_token": TOKEN} and "authorization" not in ocr.headers
        assert ocr.headers["content-type"] == "application/x-www-form-urlencoded"
        params = parse_qs(ocr.content.decode())
        png = base64.b64decode(params.pop("image")[0], validate=True)
        assert params == {
            "language_type": ["CHN_ENG"],
            "probability": ["true"],
            "detect_direction": ["false"],
            "recognize_granularity": ["small"],
        }
    assert png == image.content
    assert Image.open(BytesIO(png)).size == (600, 120)
    assert b"PRIVATE-METADATA" not in png
    for secret in (KEY, SECRET, TOKEN, "0007"):
        assert secret not in caplog.text + r.text + str(client.app.state.store.v2.jobs.requests)


@pytest.mark.parametrize(
    "problem",
    [
        "missing",
        "test",
        "expired",
        "long",
        "host",
        "doc",
        "provider",
        "key",
        "rotation",
        "box",
        "revision",
        "local",
        "mode",
        "endpoint",
        "language",
        "count",
    ],
)
def test_consent_is_scoped_before_dispatch(client, monkeypatch, problem):
    requests = intercept(monkeypatch)
    d = finish(client, upload(client, confidential()))
    req = payload(doc=d)
    config = req["remote"]
    consent = config["consent"]
    if problem == "missing":
        del config["consent"]
    elif problem == "local":
        req["provider"] = "local"
    elif problem == "mode":
        req["mode"] = "auto"
    elif problem == "endpoint":
        config["endpoint"] = "https://not-the-approved-host.invalid/ocr"
    else:
        k, v = {
            "test": ("purpose", "test"),
            "expired": ("expires_at", time.time() - 1),
            "long": ("expires_at", time.time() + 301),
            "host": ("host", HOST),
            "doc": ("doc_id", "different"),
            "provider": ("provider", "baidu_general"),
            "key": ("request_id", "new"),
            "rotation": ("rotation", 90),
            "box": ("targets", [dict(page=1)]),
            "revision": ("base_revision", 999),
            "language": ("language", "en"),
            "count": ("max_requests", 0),
        }[problem]
        consent[k] = v
    r = client.post(f"{DOC}/{d['doc_id']}/recognitions", json=req)
    assert r.status_code in (403, 422), r.text
    assert not requests and KEY not in r.text
    if problem not in ("local", "mode"):
        assert r.json()["error"]["code"] == "REMOTE_CONSENT_REQUIRED"


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://ocr.invalid/foo",
        "ftp://ocr.invalid",
        "https://user:pw@ocr.invalid",
        "https://ocr.invalid/path#hidden",
        "https://127.0.0.1\\@example.com/test",
        "https://ocr.invalid/path?access_token=secret",
        "http://127.0.0.1.example.net/test",
        "http://localhost.example.com",
        "https://localhost:99999/",
    ],
)
def test_invalid_endpoint_never_dispatched(client, monkeypatch, endpoint):
    requests = intercept(monkeypatch)
    req = payload()
    req["remote"]["endpoint"] = endpoint
    r = client.post(API + "/ocr/test", json=req)
    assert r.status_code in (403, 422) and not requests
    assert KEY not in r.text and endpoint not in r.text


@pytest.mark.parametrize(
    "code,expected",
    [
        (6, "OCR_AUTH_FAILED"),
        (110, "OCR_AUTH_FAILED"),
        (111, "OCR_AUTH_FAILED"),
        (17, "OCR_QUOTA_EXCEEDED"),
        (18, "OCR_RATE_LIMITED"),
        (19, "OCR_QUOTA_EXCEEDED"),
        (282000, "OCR_UPSTREAM_ERROR"),
    ],
)
def test_baidu_http_200_business_errors_are_terminal(client, monkeypatch, caplog, code, expected):
    caplog.set_level(logging.DEBUG)
    requests = intercept(
        monkeypatch, lambda _: httpx.Response(200, json=dict(error_code=code, error_msg="secret-upstream"))
    )
    req = payload("baidu_general")
    r = client.post(API + "/ocr/test", json=req)
    assert r.status_code >= 400 and r.json()["error"]["code"] == expected
    assert len(requests) == 2
    assert client.post(API + "/ocr/test", json=req).status_code >= 400 and len(requests) == 2
    for secret in (KEY, SECRET, TOKEN, "secret-upstream"):
        assert secret not in caplog.text + r.text


@pytest.mark.parametrize(
    "problem",
    [
        "score",
        "missing",
        "crossed",
        "outside",
        "nan",
        "size",
        "zero",
        "width",
        "huge",
        "encoding",
        "timeout",
        "redirect",
        "http429",
        "http401",
        "broken",
        "duplicate",
        "bad_baidu",
        "baidu_count",
    ],
)
def test_reject_error_and_invalid_positions_without_writes(client, monkeypatch, problem):
    doc = finish(client, upload(client, confidential()))
    expected = "OCR_INVALID_RESPONSE"
    if problem.startswith("http"):
        expected = "OCR_RATE_LIMITED" if problem == "http429" else "OCR_AUTH_FAILED"
    elif problem == "timeout":
        expected = "OCR_TIMEOUT"
    elif problem == "redirect":
        expected = "OCR_UPSTREAM_ERROR"

    def reply(req):
        value = deepcopy(HTTP_OK)
        line = value["lines"][0]
        if problem == "score":
            line["score"] = 1.1
        if problem == "missing":
            del line["quad"]
        if problem == "crossed":
            line["quad"][1], line["quad"][2] = line["quad"][2], line["quad"][1]
        if problem == "outside":
            line["quad"][2][0] = 601
        if problem == "nan":
            return httpx.Response(200, content=b'{"width":600,"height":120,"lines":[{"score":NaN}]}')
        if problem == "size":
            value["height"] = 119
        if problem == "zero":
            line["quad"][2] = line["quad"][1]
        if problem == "width":
            value["width"] = "600"
        if problem == "huge":
            return httpx.Response(200, content=b"x" * (8 * 1024**2 + 1))
        if problem == "encoding":
            return httpx.Response(200, content=b"{}", headers={"Content-Encoding": "invalid"})
        if problem == "timeout":
            raise httpx.ReadTimeout("sensitive")
        if problem == "redirect":
            return httpx.Response(307, headers={"Location": "https://elsewhere.invalid"})
        if problem.startswith("http"):
            return httpx.Response(int(problem[-3:]))
        if problem == "duplicate":
            data = httpx.Response(200, json=value).content
            return httpx.Response(200, content=b'{"width":1,' + data[1:])
        if problem == "broken":
            return httpx.Response(200, content=b"oops")
        if problem in ("bad_baidu", "baidu_count"):
            value = deepcopy(BAIDU_OK)
            if problem == "bad_baidu":
                del value["words_result"][0]["location"]
            else:
                value["words_result_num"] = 2
        return httpx.Response(200, json=value)

    requests = intercept(monkeypatch, reply)
    provider = "baidu_general" if "baidu" in problem else "http_v1"
    r = client.post(f"{DOC}/{doc['doc_id']}/recognitions", json=payload(provider, doc))
    assert r.status_code == 202, r.text
    job = wait(client, r.json()["job_id"])
    assert job["status"] == "failed" and job["error"]["code"] == expected, job["error"]
    assert not (job.get("result") or {}).get("regions")
    assert len(requests) == (2 if provider == "baidu_general" else 1)
    assert client.get(f"{DOC}/{doc['doc_id']}").json() == doc


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
def test_exact_inward_crop_then_rotation(client, monkeypatch, rotation):
    from citegrid.geometry import PixelMap

    box = [0.1001, 0.2001, 0.6999, 0.5999]
    doc = finish(client, upload(client, confidential()))
    path = f"{DOC}/{doc['doc_id']}/recognitions"
    req = payload(doc=doc, box=box, rotation=rotation)
    req["remote"]["credentials"] = {}

    def reply(r):
        actual = form(r)["image"]
        im = Image.open(BytesIO(actual))
        expected = (
            Image.open(BytesIO(confidential())).crop((101, 61, 699, 179)).rotate(-rotation, expand=True)
        )
        assert im.size == expected.size and im.tobytes() == expected.tobytes()
        assert "authorization" not in r.headers and not im.info
        return httpx.Response(
            200, json=dict(width=im.width, height=im.height, lines=[{"quad": LINE["quad"], "text": "ok"}])
        )

    requests = intercept(monkeypatch, reply)
    job = wait(client, client.post(path, json=req).json()["job_id"])
    assert job["status"] == "succeeded" and len(requests) == 1, job.get("error")
    item = job["result"]["regions"][0]["blocks"][0]
    assert item["ocr_confidence"] is None
    expected = PixelMap((101 / 1000, 61 / 300, 699 / 1000, 179 / 300), 598, 118, rotation).locate(
        LINE["quad"]
    )
    assert item["bbox"] == pytest.approx(expected["bbox"])


def test_baidu_token_is_reused_only_within_task_and_complete_chars(client, monkeypatch):
    with BytesIO() as raw:
        im = Image.open(BytesIO(confidential()))
        im.save(raw, "TIFF", save_all=True, append_images=[im.copy()])
        doc = finish(client, upload(client, raw.getvalue(), "mixed.tiff"))
    req = payload("baidu_general", doc)
    req["language"] = req["remote"]["consent"]["language"] = "en"
    req["remote"]["consent"]["max_requests"] = 3
    req["targets"].append(dict(page=2, bbox=CROP))

    def reply(r):
        values = parse_qs(r.content.decode())
        assert values["language_type"] == ["ENG"]
        png = base64.b64decode(values["image"][0], validate=True)
        assert Image.open(BytesIO(png)).size == (600, 120)
        result = deepcopy(BAIDU_OK)
        result["words_result"][0]["chars"] = [
            dict(char=c, location=dict(left=12 + i * 19, top=9, width=18, height=29))
            for i, c in enumerate("0007")
        ]
        return httpx.Response(200, json=result)

    requests = intercept(monkeypatch, reply)
    url = f"{DOC}/{doc['doc_id']}/recognitions"
    for key in ["direct1", "direct2"]:
        req["request_id"] = req["remote"]["consent"]["request_id"] = key
        job = wait(client, client.post(url, json=req).json()["job_id"])
        assert job["status"] == "succeeded", job
        assert len(job["result"]["regions"]) == 2
        for region in job["result"]["regions"]:
            b = region["blocks"][0]
            assert b["bbox"] == pytest.approx([0.112, 69 / 300, 0.191, 98 / 300])
            assert len(b["words"]) == 4
            assert "".join(w["text"] for w in b["words"]) == "0007"
    assert [r.url.path.endswith("/token") for r in requests] == [True, False, False] * 2


def test_connection_limits_and_denial_do_not_leak(client, monkeypatch, caplog):
    calls = []

    async def denied(_, r):
        calls.append(r)
        return httpx.Response(400, json={"error": "invalid_client", "error_description": "PRIVATE-AUTH"})

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", denied)
    req = payload("baidu_general")
    wrong = deepcopy(req)
    wrong["request_id"] = wrong["remote"]["consent"]["request_id"] = "wrong"
    wrong["remote"]["endpoint"] = "https://elsewhere.invalid/"
    assert client.post(API + "/ocr/test", json=wrong).status_code == 422
    assert not calls
    doc = finish(client, upload(client, confidential()))
    path = f"{DOC}/{doc['doc_id']}/recognitions"
    assert (
        client.post(path, json=payload("baidu_general", doc, key="tiny", box=[0, 0, 0.01, 0.1])).status_code
        == 422
    )
    assert not calls
    res = client.post(API + "/ocr/test", json=req)
    assert res.json()["error"]["code"] == "OCR_AUTH_FAILED"
    assert "PRIVATE-AUTH" not in res.text + caplog.text
    assert len(calls) == 1


def test_timeout_stops_second_target_and_never_switches_to_local(client, monkeypatch):
    with BytesIO() as raw:
        im = Image.open(BytesIO(confidential()))
        im.save(raw, "TIFF", save_all=True, append_images=[im.copy()])
        doc = finish(client, upload(client, raw.getvalue(), "two.tiff"))
    req = payload(doc=doc)
    req["targets"].append(dict(page=2, bbox=CROP))

    async def blocked(*args, **kwargs):
        pytest.fail("unexpected local fallback")

    monkeypatch.setattr(client.app.state.store.v2.ocr, "recognize", blocked)
    calls = []

    async def timeout(_, request):
        calls.append(request)
        raise asyncio.TimeoutError

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", timeout)
    url = f"{DOC}/{doc['doc_id']}/recognitions"
    job = wait(client, client.post(url, json=req).json()["job_id"])
    assert job["status"] == "failed" and job["error"]["code"] == "OCR_TIMEOUT"
    assert len(calls) == 1
    assert (job["progress"]["done"], job["progress"]["failed"], job["progress"]["skipped"]) == (2, 1, 1)


def test_empty_words_in_nonblank_content_is_not_blank_success(client, monkeypatch):
    doc = finish(client, upload(client, confidential()))
    calls = intercept(monkeypatch, lambda _: httpx.Response(200, json=dict(width=600, height=120, lines=[])))
    url = f"{DOC}/{doc['doc_id']}/recognitions"
    job = wait(client, client.post(url, json=payload(doc=doc)).json()["job_id"])
    assert len(calls) == 1
    assert job["status"] == "failed" and job["error"]["code"] == "OCR_NO_TEXT"
    assert client.get(f"{DOC}/{doc['doc_id']}").json() == doc


def test_http_over_loopback_with_real_multipart(client, monkeypatch):
    import json
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    requests = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers["content-length"]))
            requests.append(
                httpx.Request("POST", "http://localhost", headers=self.headers.items(), content=body)
            )
            data = json.dumps(HTTP_OK).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args):
            pass

    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:1")
    monkeypatch.setenv("NO_PROXY", "")
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as stub:
        thread = threading.Thread(target=stub.serve_forever, daemon=True)
        thread.start()
        try:
            req = payload()
            host = f"127.0.0.1:{stub.server_port}"
            req["remote"]["endpoint"] = "http://" + host + "/test"
            req["remote"]["consent"]["host"] = host
            result = client.post(API + "/ocr/test", json=req)
            assert result.status_code == 200, result.text
            assert len(requests) == 1 and form(requests[0])["language"] == b"zh_en"
        finally:
            stub.shutdown()
            thread.join(2)
