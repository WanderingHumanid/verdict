"""`/api/models` is what Settings trusts to decide local vs API key."""

import asyncio

import pytest
from starlette.requests import Request

from app import main, providers


@pytest.fixture(autouse=True)
def reset_probe():
    providers.reset_local_probe()
    yield
    providers.reset_local_probe()


def _request(host: str) -> Request:
    return Request(
        {
            "type": "http",
            "http_version": "1.1",
            "method": "GET",
            "scheme": "http",
            "path": "/api/models",
            "raw_path": b"/api/models",
            "query_string": b"",
            "headers": [(b"host", host.encode())],
            "server": (host, 80),
            "client": ("127.0.0.1", 12345),
        }
    )


def _installed(monkeypatch, models):
    async def installed_local_models():
        return [{"id": name, "label": name, "size": None} for name in models]

    monkeypatch.setattr(main, "installed_local_models", installed_local_models)


def test_a_loopback_request_reports_the_installed_models(monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "ollama")
    _installed(monkeypatch, ["qwen3.5:4b", "gemma4:e4b"])

    result = asyncio.run(main.local_models(_request("localhost:8000")))

    assert result["local"] is True
    assert [model["id"] for model in result["models"]] == ["qwen3.5:4b", "gemma4:e4b"]
    assert result["hint"] == ""


def test_a_public_host_never_offers_local_models(monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "ollama")
    _installed(monkeypatch, ["qwen3.5:4b"])

    result = asyncio.run(main.local_models(_request("verdict.onrender.com")))

    assert result["local"] is False
    assert result["models"] == []


def test_a_public_deployment_is_never_local_even_over_loopback(monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "ollama")
    monkeypatch.setattr(main, "DEPLOYMENT_ENV", "public")
    _installed(monkeypatch, ["qwen3.5:4b"])

    result = asyncio.run(main.local_models(_request("localhost:8000")))

    assert result["local"] is False
    assert result["models"] == []


def test_a_configured_hosted_provider_is_reported_to_the_ui(monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "openai")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    _installed(monkeypatch, ["qwen3.5:4b"])

    result = asyncio.run(main.local_models(_request("127.0.0.1:8000")))

    assert result["provider"] == "openai"
    # The machine is local, so the picker still appears; the hint explains
    # that an explicit hosted provider currently overrides it.
    assert "LLM_PROVIDER" in str(result["hint"])


def test_the_default_moves_to_a_model_that_is_actually_pulled(monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "ollama")
    # The configured default is qwen3.5:4b, but this machine only has gemma.
    _installed(monkeypatch, ["gemma4:e4b"])

    result = asyncio.run(main.local_models(_request("127.0.0.1:8000")))

    assert result["default"] == "gemma4:e4b"


def test_a_loopback_llama_server_is_the_local_model(monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "openai")
    monkeypatch.setenv("OPENAI_BASE_URL", "http://127.0.0.1:8080/v1")

    async def list_hosted_models():
        return [{"id": "verdict-qwen35", "label": "Verdict Qwen35", "size": None}]

    monkeypatch.setattr(main, "list_hosted_models", list_hosted_models)

    result = asyncio.run(main.local_models(_request("127.0.0.1:8000")))

    assert result["local"] is True
    assert [model["id"] for model in result["models"]] == ["verdict-qwen35"]
    assert result["hint"] == ""
    assert result["default"] == "verdict-qwen35"


def test_an_empty_daemon_explains_how_to_start_it(monkeypatch):
    monkeypatch.setenv("LLM_PROVIDER", "ollama")
    _installed(monkeypatch, [])

    result = asyncio.run(main.local_models(_request("127.0.0.1:8000")))

    assert result["local"] is True
    assert result["models"] == []
    assert "ollama pull" in str(result["hint"])
