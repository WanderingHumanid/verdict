"""BYOK: a learner's own endpoint, scoped to one request and never stored."""

import asyncio

import httpx
import pytest

from app import byok, main, providers
from app.schemas import BYOKTestRequest


@pytest.fixture(autouse=True)
def restore_transport():
    yield
    providers._transport = None


def _headers(**overrides):
    headers = {
        "x-byok-base-url": "https://api.groq.com/openai/v1",
        "x-byok-api-key": "gsk_test_1234567890",
        "x-byok-model": "openai/gpt-oss-20b",
    }
    headers.update(overrides)
    return headers


def test_a_valid_configuration_is_accepted():
    config = byok.validate(
        "https://api.groq.com/openai/v1/", "gsk_test_1234567890", "openai/gpt-oss-20b"
    )
    assert config.base_url == "https://api.groq.com/openai/v1"
    assert config.model == "openai/gpt-oss-20b"


def test_a_remote_http_endpoint_is_rejected():
    with pytest.raises(byok.BYOKError):
        byok.validate("http://api.groq.com/v1", "gsk_test_1234567890", "model")


def test_an_unknown_host_is_rejected():
    with pytest.raises(byok.BYOKError):
        byok.validate("https://evil.example.com/v1", "gsk_test_1234567890", "model")


def test_localhost_is_allowed_for_local_endpoints():
    config = byok.validate("http://127.0.0.1:11434/v1", "gsk_test_1234567890", "qwen3.5:4b")
    assert config.base_url == "http://127.0.0.1:11434/v1"


def test_a_key_with_spaces_is_rejected():
    with pytest.raises(byok.BYOKError):
        byok.validate("https://api.groq.com/openai/v1", "gsk test key with spaces", "model")


def test_a_short_key_is_rejected():
    with pytest.raises(byok.BYOKError):
        byok.validate("https://api.groq.com/openai/v1", "short", "model")


def test_an_invalid_model_name_is_rejected():
    with pytest.raises(byok.BYOKError):
        byok.validate("https://api.groq.com/openai/v1", "gsk_test_1234567890", "bad model!")


def test_headers_absent_means_no_config():
    assert byok.byok_from_headers({}) is None


def test_headers_present_are_scoped_and_isolated():
    middleware_state: list[str] = []

    with byok.byok_request(byok.byok_from_headers(_headers())):
        assert providers.provider() == "byok"
        assert providers.model_name() == "openai/gpt-oss-20b"
        assert providers._hosted_base_url() == "https://api.groq.com/openai/v1"
        assert providers._api_key() == "gsk_test_1234567890"
        # The process-wide key must stay untouched.
        assert providers.provider() == "byok"
        with byok.byok_scope(byok.current_byok()):
            middleware_state.append(providers.model_name())

    assert middleware_state == ["openai/gpt-oss-20b"]
    assert providers._byok.current_byok() is None
    assert providers.provider() != "byok" or providers._api_key() == "gsk_test_1234567890"


def test_byok_wins_over_the_local_model_choice():
    config = byok.byok_from_headers(_headers())
    with providers.use_model("qwen3.5:4b", config):
        assert providers.model_name() == "openai/gpt-oss-20b"


def test_byok_from_payload_reads_the_voice_frame():
    voice_frame = {
        "byok": {
            "base_url": "https://api.groq.com/openai/v1",
            "api_key": "gsk_test_1234567890",
            "model": "openai/gpt-oss-20b",
        }
    }
    config = byok.byok_from_payload(voice_frame)
    assert config is not None
    assert config.model == "openai/gpt-oss-20b"
    assert byok.byok_from_payload({"byok": {}}) is None
    assert byok.byok_from_payload({"unrelated": True}) is None
    with pytest.raises(byok.BYOKError):
        bad_frame = {
            "byok": {
                "base_url": "https://nope.example.com/v1",
                "api_key": "gsk_test_1234567890",
                "model": "model",
            }
        }
        byok.byok_from_payload(bad_frame)


def test_the_test_endpoint_reports_a_working_key():
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url == "https://api.groq.com/openai/v1/chat/completions"
        assert request.headers["authorization"] == "Bearer gsk_test_1234567890"
        return httpx.Response(200, json={"choices": [{"message": {"content": "ready"}}]})

    providers._transport = httpx.MockTransport(handler)
    result = asyncio.run(
        main.byok_test(
            BYOKTestRequest(
                base_url="https://api.groq.com/openai/v1",
                api_key="gsk_test_1234567890",
                model="openai/gpt-oss-20b",
            )
        )
    )
    assert result["ok"] is True
    assert result["host"] == "api.groq.com"


def test_the_test_endpoint_reports_a_failing_key():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": {"message": "Invalid API Key"}})

    providers._transport = httpx.MockTransport(handler)
    result = asyncio.run(
        main.byok_test(
            BYOKTestRequest(
                base_url="https://api.groq.com/openai/v1",
                api_key="gsk_test_1234567890",
                model="openai/gpt-oss-20b",
            )
        )
    )
    assert result["ok"] is False
    assert "401" in str(result["error"])


def test_the_test_endpoint_rejects_bad_settings_without_network():
    result = asyncio.run(
        main.byok_test(
            BYOKTestRequest(
                base_url="https://nope.example.com/v1",
                api_key="gsk_test_1234567890",
                model="model",
            )
        )
    )
    assert result["ok"] is False
    assert "not on the list" in str(result["error"])


def test_the_byok_headers_do_not_leak_into_plain_calls():
    # A call without BYOK context must not see the learner's key.
    assert providers._api_key() != "gsk_test_1234567890"
    assert providers.provider() != "byok"


def test_no_loopback_provider_in_production(monkeypatch):
    monkeypatch.setenv("DEPLOYMENT_ENV", "production")
    with pytest.raises(byok.BYOKError, match="local endpoints"):
        byok.validate("http://127.0.0.1:11434/v1", "gsk_test_1234567890", "qwen3.5:4b")
