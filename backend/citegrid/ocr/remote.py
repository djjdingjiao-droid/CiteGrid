"""Authorization is reconstructed and checked for every operation. No provider is a fallback."""

from __future__ import annotations

import time
from functools import lru_cache
from io import BytesIO
from typing import Literal

from PIL import Image, ImageDraw
from pydantic import Field, SecretStr

from citegrid.geometry import FULL, remote_tiles
from citegrid.jobs import digest
from citegrid.limits import MAX_PAGES, MAX_REMOTE_TILES, OCR_CONSENT_SECONDS
from citegrid.ocr.baidu import HOST, BaiduOCR, size_error
from citegrid.ocr.http import HttpOCR, endpoint_host, invalid_config
from citegrid.raster import render
from citegrid.recognition import pdf_scale
from citegrid.schemas import CiteGridError
from citegrid.schemas_v2 import Box, Contract, Id, PageNumber, Revision

Provider = Literal["http_v1", "baidu_general"]
Language = Literal["zh_en", "en"]
Rotation = Literal[0, 90, 180, 270]


class Target(Contract):
    page: PageNumber
    bbox: Box | None = None


class Credentials(Contract):
    api_key: SecretStr | None = None
    secret_key: SecretStr | None = None


class Consent(Contract):
    purpose: Literal["test", "recognize"]
    request_id: Id
    provider: Provider
    host: Id
    expires_at: float = Field(strict=True)
    doc_id: Id | None = None
    base_revision: Revision | None = None
    targets: list[Target] | None = None
    rotation: Rotation | None = None
    language: Language = "zh_en"
    max_requests: Revision | None = None
    config_revision: Revision = 0


class Remote(Contract):
    endpoint: str | None = None
    credentials: Credentials = Field(default_factory=Credentials)
    timeout_s: int = Field(default=30, ge=5, le=120, strict=True)
    config_revision: Revision = 0
    consent: Consent | None = None


class Probe(Contract):
    request_id: Id
    provider: Provider
    remote: Remote
    language: Language = "zh_en"


class Preview(Contract):
    base_revision: Revision
    targets: list[Target] = Field(min_length=1, max_length=MAX_PAGES)
    rotation: Rotation = 0
    tile: Revision = 0


def required():
    return CiteGridError(403, "REMOTE_CONSENT_REQUIRED", "外部识别范围或服务已变化，请重新查看裁片并确认发送")


def check_config(params, *, doc_id=None, count=1):
    conf = params.remote
    if conf is None or conf.consent is None:
        raise required()
    consent = conf.consent
    key = conf.credentials.api_key
    secret = conf.credentials.secret_key
    if params.provider == "http_v1":
        if "secret_key" in conf.credentials.model_fields_set or not conf.endpoint:
            raise invalid_config()
        host = endpoint_host(conf.endpoint)
    else:
        if "endpoint" in conf.model_fields_set or not key or not secret:
            raise invalid_config()
        host = HOST
    if (
        consent.purpose != ("test" if doc_id is None else "recognize")
        or consent.request_id != params.request_id
        or consent.provider != params.provider
        or consent.host != host
        or consent.language != params.language
        or consent.doc_id != doc_id
        or consent.base_revision != getattr(params, "base_revision", None)
        or consent.targets != getattr(params, "targets", None)
        or consent.rotation != getattr(params, "rotation", None)
        or consent.config_revision != conf.config_revision
        or consent.max_requests is not None
        and consent.max_requests != count + int(params.provider == "baidu_general")
        or not 0 < consent.expires_at - time.time() <= OCR_CONSENT_SECONDS
    ):
        raise required()
    if any(
        v and (len(v.get_secret_value()) > 8192 or not v.get_secret_value().strip()) for v in (key, secret)
    ):
        raise invalid_config()
    if params.provider == "http_v1":
        return HttpOCR(
            conf.endpoint,
            key.get_secret_value() if key else "",
            conf.timeout_s,
            params.language,
            params.request_id,
        )
    return BaiduOCR(key.get_secret_value(), secret.get_secret_value(), conf.timeout_s, params.language)


@lru_cache(maxsize=1)
def test_image():
    with BytesIO() as out, Image.new("RGB", (600, 120), "white") as image:
        ImageDraw.Draw(image).text((12, 9), "0007", fill="black", font_size=34, anchor="lt")
        image.save(out, "PNG")
        return out.getvalue()


async def probe(service, params):
    async def work():
        adapter = check_config(params)
        start = time.monotonic()
        lines = await adapter.recognize(test_image(), size=(600, 120), cancelled=lambda: False)
        if not lines:
            raise CiteGridError(422, "OCR_NO_TEXT", "服务已响应但未从内置样例读到文字，请检查识别能力")
        return dict(
            ok=True,
            provider=params.provider,
            line_count=len(lines),
            has_boxes=True,
            has_scores=all(item.get("score") is not None for item in lines),
            latency_ms=round(1000 * (time.monotonic() - start)),
        )

    return await service.jobs.once(params.request_id, "ocr_test", digest(params.model_dump()), work)


def layout(doc, params):
    frames = []
    for target in params.targets:
        page = doc.page(target.page)
        scale = pdf_scale(page)
        w, h = page.dimensions(scale)
        try:
            parts = remote_tiles(target.bbox or FULL, w, h)
        except ValueError:
            raise CiteGridError(422, "INVALID_REQUEST", "选区太小，请扩大后重试") from None
        for region in parts:
            if getattr(params, "provider", None) == "baidu_general":
                if min(round((region[2] - region[0]) * w), round((region[3] - region[1]) * h)) < 15:
                    raise size_error()
            frames.append((page, region, scale))
            if len(frames) > MAX_REMOTE_TILES:
                raise CiteGridError(422, "IMAGE_LIMIT_EXCEEDED", "本次外部识别裁片过多，请分次选择")
    return frames


async def preview(service, doc_id, params):
    doc = service.get(doc_id, params.base_revision)
    frames = layout(doc, params)
    if params.tile >= len(frames):
        raise CiteGridError(422, "INVALID_REQUEST", "裁片编号超出范围")
    page, region, scale = frames[params.tile]
    frame = await service.run(render, page, region, scale, params.rotation, 0, True)
    service.get(doc_id, params.base_revision)
    return frame, len(frames), page.page
