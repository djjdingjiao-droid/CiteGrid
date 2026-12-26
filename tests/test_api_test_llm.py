"""API tests for POST /api/test-llm minimal-token connectivity probe."""

from __future__ import annotations

from types import SimpleNamespace

from fastapi.testclient import TestClient
import httpx
from openai import APIStatusError
import pytest

import citegrid.app as app_module
from citegrid.schemas import CiteGridError, LLMConfig, TestLLMResponse as ProbeResponse


def _make_status_error(status_code: int, message: str) -> APIStatusError:
    req = httpx.Request("POST", "https://api.example.com/v1/chat/completions")
    resp = httpx.Response(status_code, request=req, json={"error": {"message": message}})
    return APIStatusError(message=message, response=resp, body={"error": {"message": message}})


def test_test_llm_success_accepts_empty_reasoning_content(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    captured: dict[str, object] = {}

    class FakeCompletions:
        async def create(self, **kwargs):
            captured.update(kwargs)
            return SimpleNamespace(
                model="deepseek-v4.1-flash",
                choices=[SimpleNamespace(message=SimpleNamespace(content=""))],
            )

    class FakeClient:
        def __init__(self):
            self.chat = SimpleNamespace(completions=FakeCompletions())

        async def close(self):
            pass

    monkeypatch.setattr("citegrid.extractor.create_openai_client", lambda llm_config, timeout_sec=None: FakeClient())

    resp = client.post(
        "/api/test-llm",
        json={
            "llm_config": {
                "base_url": "https://relay.example.com/v1",
                "model": "deepseek-v4.1-flash",
                "api_key": "sk-test",
            }
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is True
    assert body["model"] == "deepseek-v4.1-flash"
    assert isinstance(body["latency_ms"], int) and body["latency_ms"] >= 0
    assert captured["max_tokens"] == 1
    assert captured["messages"] == [{"role": "user", "content": "ping"}]


def test_test_llm_retries_with_max_completion_tokens(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    calls: list[dict[str, object]] = []

    class FakeCompletions:
        async def create(self, **kwargs):
            calls.append(dict(kwargs))
            if "max_tokens" in kwargs:
                raise _make_status_error(400, "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens'.")
            return SimpleNamespace(model="gpt-5-mini", choices=[SimpleNamespace(message=SimpleNamespace(content=""))])

    class FakeClient:
        def __init__(self):
            self.chat = SimpleNamespace(completions=FakeCompletions())

        async def close(self):
            pass

    monkeypatch.setattr("citegrid.extractor.create_openai_client", lambda llm_config, timeout_sec=None: FakeClient())

    resp = client.post(
        "/api/test-llm",
        json={
            "llm_config": {
                "base_url": "https://api.openai.com/v1",
                "model": "gpt-5-mini",
                "api_key": "sk-test",
            }
        },
    )
    assert resp.status_code == 200
    assert resp.json()["ok"] is True
    assert resp.json()["model"] == "gpt-5-mini"
    assert len(calls) == 2
    assert calls[0]["max_tokens"] == 1
    assert calls[1]["max_completion_tokens"] == 1


def test_test_llm_maps_401_to_502_error_contract(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    async def fake_probe(llm_config: LLMConfig) -> ProbeResponse:
        raise CiteGridError(502, "LLM_UPSTREAM_ERROR", "模型接口返回错误（HTTP 401，API Key 无效或未授权）：bad key")

    monkeypatch.setattr(app_module, "test_llm_connection", fake_probe)

    resp = client.post(
        "/api/test-llm",
        json={"llm_config": {"base_url": "https://api.openai.com/v1", "model": "gpt-4o-mini", "api_key": "bad"}},
    )
    assert resp.status_code == 502
    assert resp.json()["error"]["code"] == "LLM_UPSTREAM_ERROR"
    assert "401" in resp.json()["error"]["message"]


def test_test_llm_rejects_blank_model(client: TestClient):
    resp = client.post(
        "/api/test-llm",
        json={"llm_config": {"base_url": "https://api.openai.com/v1", "model": "   ", "api_key": "sk-test"}},
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "INVALID_REQUEST"
