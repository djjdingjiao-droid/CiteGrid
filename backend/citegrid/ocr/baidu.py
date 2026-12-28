"""Baidu standard OCR with locations. Credentials and token live for a single operation."""

from __future__ import annotations

import asyncio
import base64
import time

import httpx

from citegrid.ocr.http import (
    auth_failed,
    invalid,
    invalid_config,
    number,
    post,
    quota_exceeded,
    rate_limited,
    upstream,
    validate_lines,
)
from citegrid.schemas import CiteGridError

HOST = "aip.baidubce.com"
TOKEN_URL = "https://" + HOST + "/oauth/2.0/token"
OCR_URL = "https://" + HOST + "/rest/2.0/ocr/v1/general"


def _errors(data):
    if "error_code" not in data:
        return
    code = str(data["error_code"])
    if code in {"6", "14", "110", "111"}:
        raise auth_failed()
    if code in {"4", "18"}:
        raise rate_limited()
    if code in {"17", "19"}:
        raise quota_exceeded()
    if code == "216202":
        raise size_error()
    raise upstream()


def size_error():
    return CiteGridError(
        422,
        "IMAGE_LIMIT_EXCEEDED",
        "百度识别要求短边至少 15 像素、长边不超过 4096 像素，编码后不超过 8 MB，请调整选区",
    )


def _location(item):
    location = item.get("location")
    if not isinstance(location, dict):
        raise invalid()
    values = [location.get(k) for k in ("left", "top", "width", "height")]
    if not all(type(v) is int and 0 <= v <= 4096 for v in values):
        raise invalid()
    x, y, w, h = values
    if not w or not h:
        raise invalid()
    return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]


def _chars(row, line, width, height):
    chars = row.get("chars")
    if not isinstance(chars, list) or len(chars) != len(line["text"]):
        return []
    try:
        words = []
        x, y = line["quad"][0]
        right, bottom = line["quad"][2]
        for c, char in zip(chars, line["text"]):
            if not isinstance(c, dict) or c.get("char") != char:
                return []
            box = _location(c)
            if any(not (x <= i <= right and y <= j <= bottom) for i, j in box):
                return []
            words.append(dict(text=char, quad=box))
        return validate_lines(words, width, height)
    except CiteGridError:
        return []


def decode(data, size):
    _errors(data)
    rows = data.get("words_result")
    if (
        not isinstance(rows, list)
        or len(rows) > 20_000
        or type(data.get("words_result_num")) is not int
        or len(rows) != data["words_result_num"]
    ):
        raise invalid()
    lines = []
    for row in rows:
        if not isinstance(row, dict):
            raise invalid()
        prob = row.get("probability")
        if prob is not None and not isinstance(prob, dict):
            raise invalid()
        lines.append(
            dict(text=row.get("words"), quad=_location(row), score=prob.get("average") if prob else None)
        )
    checked = validate_lines(lines, *size)
    for row, line in zip(rows, checked):
        line["words"] = _chars(row, line, *size)
    return checked


class BaiduOCR:
    def __init__(self, key, secret, timeout, language):
        if not key or not secret:
            raise invalid_config()
        self.key = key
        self.secret = secret
        self.timeout = timeout
        self.language = "ENG" if language == "en" else "CHN_ENG"
        self.token = None
        self.expires = 0.0

    async def authorize(self):
        if self.token is not None:
            if self.expires <= time.monotonic():
                raise auth_failed()
            return
        req = httpx.Request(
            "POST",
            TOKEN_URL,
            params={"grant_type": "client_credentials", "client_id": self.key, "client_secret": self.secret},
        )
        data = await post(req, self.timeout, oauth=True)
        _errors(data)
        token, life = data.get("access_token"), data.get("expires_in")
        if (
            data.get("error")
            or not isinstance(token, str)
            or not token.strip()
            or not number(life)
            or life <= 0
        ):
            raise auth_failed()
        self.expires = time.monotonic() + life
        self.token = token

    async def recognize(self, image, *, size, cancelled):
        if min(size) < 15 or max(size) > 4096:
            raise size_error()
        fields = dict(
            image=base64.b64encode(image).decode("ascii"),
            language_type=self.language,
            recognize_granularity="small",
            probability="true",
            detect_direction="false",
        )
        if len(httpx.Request("POST", OCR_URL, data=fields).content) > 8_000_000:
            raise size_error()
        if cancelled():
            raise asyncio.CancelledError
        await self.authorize()
        if cancelled():
            raise asyncio.CancelledError
        req = httpx.Request("POST", OCR_URL, params={"access_token": self.token}, data=fields)
        return decode(await post(req, self.timeout), size)
