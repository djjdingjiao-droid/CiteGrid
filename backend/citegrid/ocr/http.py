"""HTTP OCR v1. Stream exactly one authorized PNG without ambient auth, retries or redirects."""

from __future__ import annotations

import asyncio
import ipaddress
import json
from math import isfinite
from urllib.parse import parse_qsl, urlsplit

import httpx

from citegrid.limits import MAX_OCR_RESPONSE_BYTES
from citegrid.schemas import CiteGridError

_MAX_LINES = 20_000
_MAX_CHARS = 1_000_000


def auth_failed():
    return CiteGridError(401, "OCR_AUTH_FAILED", "文字识别服务认证失败，请检查该服务的密钥与应用权限")


def rate_limited():
    return CiteGridError(429, "OCR_RATE_LIMITED", "文字识别请求过于频繁，请稍后手动重试")


def quota_exceeded():
    return CiteGridError(429, "OCR_QUOTA_EXCEEDED", "文字识别服务额度不足，请检查额度后重试")


def invalid():
    return CiteGridError(502, "OCR_INVALID_RESPONSE", "文字识别响应无效，请检查尺寸、位置和分数")


def upstream():
    return CiteGridError(502, "OCR_UPSTREAM_ERROR", "无法完成外部文字识别，请检查服务地址和状态")


def invalid_config():
    return CiteGridError(422, "INVALID_OCR_CONFIG", "请填写有效的文字识别配置，仅本机回环服务可用 HTTP")


def endpoint_host(address: str) -> str:
    """Normalize host and port exactly as they will go on the wire."""
    try:
        if (
            not address
            or len(address) > 4096
            or any(c.isspace() or ord(c) < 32 or c in "\\#" for c in address)
        ):
            raise invalid_config()
        parts = urlsplit(address)
        url = httpx.URL(address)
        if (
            not parts.hostname
            or parts.username is not None
            or parts.password is not None
            or "%" in parts.netloc
            or parts.port == 0
            or url.userinfo
            or any(
                k.lower().replace("-", "_")
                in {
                    "token",
                    "api_key",
                    "apikey",
                    "access_token",
                    "password",
                    "authorization",
                    "secret_key",
                    "client_secret",
                    "key",
                }
                for k, _ in parse_qsl(parts.query)
            )
        ):
            raise invalid_config()
        try:
            loopback = ipaddress.ip_address(url.host).is_loopback
        except ValueError:
            loopback = url.host.lower() == "localhost"
        if url.scheme != "https" and not (loopback and url.scheme == "http"):
            raise invalid_config()
        if not url.is_absolute_url or not url.host:
            raise invalid_config()
        return url.netloc.decode("ascii").lower()
    except (ValueError, UnicodeError, httpx.InvalidURL):
        raise invalid_config() from None


async def _read(request, timeout, oauth):
    # Use the documented transport interface directly. No client-level URL access
    # logger (Baidu puts credentials in its query), redirects, cookies or env proxies.
    request.extensions["timeout"] = httpx.Timeout(timeout).as_dict()
    request.headers["Accept-Encoding"] = "identity"
    async with httpx.AsyncHTTPTransport(retries=0, trust_env=False) as transport:
        response = await transport.handle_async_request(request)
        try:
            if response.status_code in (401, 403) or oauth and response.status_code == 400:
                raise auth_failed()
            if response.status_code == 429:
                raise rate_limited()
            if response.status_code == 402:
                raise quota_exceeded()
            if not 200 <= response.status_code < 300:
                raise upstream()
            if response.headers.get("content-encoding", "identity").lower() != "identity":
                raise invalid()
            if int(response.headers.get("content-length", "0")) > MAX_OCR_RESPONSE_BYTES:
                raise invalid()
            if response.is_stream_consumed:
                data = response.content
            else:
                data = bytearray()
                async for chunk in response.aiter_raw():
                    if len(data) + len(chunk) > MAX_OCR_RESPONSE_BYTES:
                        raise invalid()
                    data.extend(chunk)
            if len(data) > MAX_OCR_RESPONSE_BYTES:
                raise invalid()
            result = json.loads(data, parse_constant=_nonfinite, object_pairs_hook=_unique_object)
            if not isinstance(result, dict):
                raise invalid()
            return result
        finally:
            await response.aclose()


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise invalid()
        result[key] = value
    return result


def _nonfinite(_):
    raise invalid()


async def post(request: httpx.Request, timeout: int, *, oauth=False):
    try:
        return await asyncio.wait_for(_read(request, timeout, oauth), timeout=timeout)
    except (httpx.TimeoutException, asyncio.TimeoutError, TimeoutError):
        raise CiteGridError(
            504, "OCR_TIMEOUT", "文字识别超时，请先检查服务记录，已发送的请求可能计费"
        ) from None
    except (ValueError, UnicodeError, TypeError, RecursionError, httpx.DecodingError):
        raise invalid() from None
    except (httpx.HTTPError, OSError, RuntimeError):
        raise upstream() from None


def number(value):
    return type(value) in (float, int) and -1e12 < value < 1e12 and isfinite(value)


def validate_lines(lines, width, height):
    if not isinstance(lines, list) or len(lines) > _MAX_LINES:
        raise invalid()
    count = 0
    checked = []
    for line in lines:
        if not isinstance(line, dict):
            raise invalid()
        text, quad, score = line.get("text"), line.get("quad"), line.get("score")
        if not isinstance(text, str) or not text.strip() or "\x00" in text or len(text) > 65_536:
            raise invalid()
        try:
            text.encode()
        except UnicodeError:
            raise invalid() from None
        count += len(text)
        if count > _MAX_CHARS or score is not None and (not number(score) or not 0 <= score <= 1):
            raise invalid()
        if not isinstance(quad, list) or len(quad) != 4:
            raise invalid()
        for point in quad:
            if not isinstance(point, list) or len(point) != 2 or not all(map(number, point)):
                raise invalid()
            x, y = point
            if not (0 <= x <= width and 0 <= y <= height):
                raise invalid()
        for i in range(4):
            a, b, c = quad[i], quad[(i + 1) % 4], quad[(i + 2) % 4]
            if (b[0] - a[0]) * (c[1] - b[1]) <= (b[1] - a[1]) * (c[0] - b[0]):
                raise invalid()
        if (
            quad[0][0] + quad[3][0] >= quad[1][0] + quad[2][0]
            or quad[0][1] + quad[1][1] >= quad[2][1] + quad[3][1]
        ):
            raise invalid()
        checked.append(dict(text=text, quad=quad, score=score))
    return checked


class HttpOCR:
    def __init__(self, endpoint, key, timeout, language, request_id):
        endpoint_host(endpoint)
        if key and (not key.isascii() or not key.isprintable() or key.strip() != key):
            raise invalid_config()
        self.endpoint = endpoint
        self.key = key
        self.timeout = timeout
        self.language = language
        self.request_id = request_id
        self.part = 0

    async def recognize(self, image, *, size, cancelled):
        self.part += 1
        identifier = self.request_id if self.part == 1 else f"{self.request_id}.{self.part}"
        headers = {"Authorization": "Bearer " + self.key} if self.key else {}
        request = httpx.Request(
            "POST",
            self.endpoint,
            headers=headers,
            data={"language": self.language, "request_id": identifier},
            files={"image": ("image.png", image, "image/png")},
        )
        if cancelled():
            raise asyncio.CancelledError
        data = await post(request, self.timeout)
        width, height = size
        if (
            type(data.get("width")) is not int
            or type(data.get("height")) is not int
            or (data["width"], data["height"]) != size
        ):
            raise invalid()
        return validate_lines(data.get("lines"), width, height)
