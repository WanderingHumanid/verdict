import asyncio
import json

import httpx
import pytest

from app import providers


@pytest.fixture(autouse=True)
def restore_transport():
    providers.reset_local_probe()
    yield
    providers._transport = None
    providers.reset_local_probe()


def _env(monkeypatch, **values):
    for key, value in values.items():
        if value is None:
            monkeypatch.delenv(key, raising=False)
        else:
            monkeypatch.setenv(key, value)


def _transport(handler):
    providers._transport = httpx.MockTransport(handler)


def test_auto_selects_ollama_without_a_hosted_key(monkeypatch):
    _env(monkeypatch, LLM_PROVIDER=None, OPENAI_API_KEY=None)
    assert providers.provider() == "ollama"
    assert providers.model_name() == "qwen3.5:4b"


def test_auto_selects_the_hosted_provider_once_a_key_is_set(monkeypatch):
    _env(
        monkeypatch,
        LLM_PROVIDER=None,
        OPENAI_API_KEY="sk-test",
        OPENAI_MODEL="openai/gpt-4o-mini",
    )
    assert providers.provider() == "openai"
    assert providers.model_name() == "openai/gpt-4o-mini"


def test_an_explicit_provider_wins_over_the_key(monkeypatch):
    _env(monkeypatch, LLM_PROVIDER="ollama", OPENAI_API_KEY="sk-test")
    assert providers.provider() == "ollama"


def test_hosted_chat_sends_the_schema_and_reads_the_reply(monkeypatch):
    _env(
        monkeypatch,
        LLM_PROVIDER="openai",
        OPENAI_API_KEY="sk-test",
        OPENAI_BASE_URL="https://llm.example/v1",
        OPENAI_MODEL="test-model",
    )
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["auth"] = request.headers.get("authorization")
        seen["body"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": '{"ok": true}'}}],
                "usage": {"total_tokens": 10},
            },
        )

    _transport(handler)
    reply = asyncio.run(
        providers.chat(
            [{"role": "user", "content": "score it"}],
            temperature=0.1,
            num_predict=900,
            json_schema={"type": "object", "properties": {"ok": {"type": "boolean"}}},
        )
    )
    assert reply == '{"ok": true}'
    assert seen["url"] == "https://llm.example/v1/chat/completions"
    assert seen["auth"] == "Bearer sk-test"
    assert seen["body"]["model"] == "test-model"
    assert seen["body"]["max_tokens"] == 900
    assert seen["body"]["stream"] is False
    assert seen["body"]["response_format"]["type"] == "json_schema"
    assert seen["body"]["response_format"]["json_schema"]["schema"]["properties"]


def test_hosted_payload_merges_system_messages_to_the_front(monkeypatch):
    _env(
        monkeypatch,
        LLM_PROVIDER="openai",
        OPENAI_API_KEY="sk-test",
        OPENAI_BASE_URL="https://llm.example/v1",
        OPENAI_MODEL="test-model",
    )
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"choices": [{"message": {"content": "reply"}}]})

    _transport(handler)
    # The debate graph's shape: a persona system message, then its private
    # coaching brief as a second system message. Strict templates (llama.cpp)
    # reject the second one, so the payload must carry a single leading system.
    reply = asyncio.run(
        providers.chat(
            [
                {"role": "system", "content": "You are the Skeptic."},
                {"role": "system", "content": "Private coaching brief."},
                {"role": "user", "content": "Phones distract students."},
            ]
        )
    )
    assert reply == "reply"
    messages = seen["body"]["messages"]
    assert [message["role"] for message in messages] == ["system", "user"]
    assert "You are the Skeptic." in messages[0]["content"]
    assert "Private coaching brief." in messages[0]["content"]
    assert messages[1]["content"] == "Phones distract students."


def test_hosted_chat_can_use_plain_json_object_mode(monkeypatch):
    _env(
        monkeypatch,
        LLM_PROVIDER="openai",
        OPENAI_API_KEY="sk-test",
        OPENAI_JSON_MODE="json_object",
    )
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"choices": [{"message": {"content": "{}"}}]})

    _transport(handler)
    asyncio.run(
        providers.chat(
            [{"role": "user", "content": "return json"}],
            json_schema={"type": "object"},
        )
    )
    assert seen["body"]["response_format"] == {"type": "json_object"}


def test_hosted_schema_is_sent_without_ref_markup(monkeypatch):
    _env(monkeypatch, LLM_PROVIDER="openai", OPENAI_API_KEY="sk-test")
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"choices": [{"message": {"content": "{}"}}]})

    _transport(handler)
    schema = {
        "$defs": {
            "Inner": {
                "type": "object",
                "properties": {"x": {"type": "string"}},
                "required": ["x"],
            }
        },
        "type": "object",
        "properties": {"item": {"$ref": "#/$defs/Inner"}},
        "required": ["item"],
    }
    asyncio.run(
        providers.chat([{"role": "user", "content": "score it"}], json_schema=schema)
    )
    sent = seen["body"]["response_format"]["json_schema"]["schema"]
    payload = json.dumps(sent)
    assert "$defs" not in payload
    assert "$ref" not in payload
    assert sent["properties"]["item"]["properties"]["x"]["type"] == "string"
    assert "json" in " ".join(
        message["content"].lower() for message in seen["body"]["messages"]
    )


def test_schema_compaction_keeps_title_fields_and_constraints():
    schema = {
        "title": "Book",
        "type": "object",
        "properties": {"title": {"title": "Title", "type": "string", "minLength": 2}},
        "required": ["title"],
    }
    compact = providers._inline_schema_refs(schema)
    assert "title" not in compact
    assert compact["properties"]["title"] == {"type": "string", "minLength": 2}
    assert compact["required"] == ["title"]
    assert schema["title"] == "Book"


def test_json_object_mode_embeds_the_schema_in_the_prompt(monkeypatch):
    _env(
        monkeypatch,
        LLM_PROVIDER="openai",
        OPENAI_API_KEY="sk-test",
        OPENAI_JSON_MODE="json_object",
    )
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"choices": [{"message": {"content": "{}"}}]})

    _transport(handler)
    schema = {
        "type": "object",
        "properties": {
            "clarity": {
                "type": "object",
                "properties": {"score": {"type": "integer"}, "note": {"type": "string"}},
                "required": ["score", "note"],
            }
        },
        "required": ["clarity"],
    }
    asyncio.run(
        providers.chat(
            [
                {"role": "system", "content": "You are a careful debate coach."},
                {"role": "user", "content": "Score it."},
            ],
            json_schema=schema,
        )
    )
    system = seen["body"]["messages"][0]["content"].lower()
    assert "matching this schema" in system
    assert '"clarity"' in seen["body"]["messages"][0]["content"]
    assert seen["body"]["response_format"] == {"type": "json_object"}


def test_json_instruction_is_added_once_for_hosted_json_calls(monkeypatch):
    _env(
        monkeypatch,
        LLM_PROVIDER="openai",
        OPENAI_API_KEY="sk-test",
        OPENAI_JSON_MODE="json_object",
    )
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"choices": [{"message": {"content": "{}"}}]})

    _transport(handler)
    asyncio.run(
        providers.chat(
            [
                {"role": "system", "content": "You are a debate coach."},
                {"role": "user", "content": "Score it."},
            ],
            num_predict=120,
            json_schema={"type": "object"},
        )
    )
    messages = seen["body"]["messages"]
    assert any("json" in message["content"].lower() for message in messages)
    # The caller's message text is otherwise untouched.
    assert messages[0]["content"].startswith("You are a debate coach.")
    assert seen["body"]["response_format"] == {"type": "json_object"}


def test_json_instruction_is_not_used_for_streaming(monkeypatch):
    _env(
        monkeypatch,
        LLM_PROVIDER="openai",
        OPENAI_API_KEY="sk-test",
    )
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(request.content)
        body = "\n".join(
            [
                "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}",
                "data: [DONE]",
            ]
        )
        return httpx.Response(200, text=body, headers={"content-type": "text/event-stream"})

    _transport(handler)

    async def drain():
        async for _ in providers.stream([{"role": "user", "content": "hello"}]):
            pass

    asyncio.run(drain())
    messages = seen["body"]["messages"]
    assert not any("json" in message["content"].lower() for message in messages)
    assert "response_format" not in seen["body"]


def test_hosted_stream_yields_deltas_and_skips_keep_alives(monkeypatch):
    _env(monkeypatch, LLM_PROVIDER="openai", OPENAI_API_KEY="sk-test")
    body = "\n".join(
        [
            ": keep-alive",
            'data: {"choices":[{"delta":{"content":"Hel"}}]}',
            'data: {"choices":[{"delta":{"content":"lo"}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
            "data: [DONE]",
            "",
        ]
    )

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=body, headers={"content-type": "text/event-stream"})

    _transport(handler)

    async def collect():
        return [chunk async for chunk in providers.stream([{"role": "user", "content": "hi"}])]

    assert asyncio.run(collect()) == ["Hel", "lo"]


def test_hosted_health_needs_a_key_and_a_reachable_endpoint(monkeypatch):
    _env(monkeypatch, LLM_PROVIDER="openai", OPENAI_API_KEY=None)
    assert asyncio.run(providers.is_available()) is False

    _env(monkeypatch, OPENAI_API_KEY="sk-test")
    _transport(lambda request: httpx.Response(200, json={"data": []}))
    assert asyncio.run(providers.is_available()) is True
    # Hosted models are always resident, so ready is reported without warming.
    assert asyncio.run(providers.is_loaded()) is True

    _transport(lambda request: httpx.Response(401, json={"error": "bad key"}))
    assert asyncio.run(providers.is_available()) is False


def test_ollama_chat_keeps_the_local_payload(monkeypatch):
    _env(monkeypatch, LLM_PROVIDER="ollama")
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["path"] = request.url.path
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"message": {"content": "local reply"}})

    _transport(handler)
    reply = asyncio.run(
        providers.chat(
            [{"role": "user", "content": "hi"}],
            temperature=0.2,
            num_predict=300,
            json_schema={"type": "object"},
        )
    )
    assert reply == "local reply"
    assert seen["path"] == "/api/chat"
    assert seen["body"]["stream"] is False
    assert seen["body"]["format"] == {"type": "object"}
    assert seen["body"]["options"]["temperature"] == 0.2


def test_unavailable_hints_name_the_configured_provider(monkeypatch):
    _env(monkeypatch, LLM_PROVIDER="ollama")
    assert "ollama pull" in providers.unavailable_hint()
    _env(monkeypatch, LLM_PROVIDER="openai")
    assert "OPENAI_API_KEY" in providers.unavailable_hint()


def test_a_request_can_switch_to_an_installed_local_model(monkeypatch):
    _env(monkeypatch, LLM_PROVIDER="ollama")
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content)["model"])
        return httpx.Response(200, json={"message": {"content": "local reply"}})

    _transport(handler)
    with providers.use_model("gemma4:e4b"):
        assert providers.model_name() == "gemma4:e4b"
        asyncio.run(providers.chat([{"role": "user", "content": "hi"}]))
    # The override is scoped to the request, not process-wide.
    assert providers.model_name() == "qwen3.5:4b"
    assert seen == ["gemma4:e4b"]


def test_a_malformed_model_name_cannot_escape_the_schema(monkeypatch):
    _env(monkeypatch, LLM_PROVIDER="ollama")
    with providers.use_model("not a model; rm -rf /"):
        assert providers.local_model() == "qwen3.5:4b"
    assert providers.local_model() == "qwen3.5:4b"


def _daemon(monkeypatch, models):
    async def list_models():
        return [{"id": name, "label": name} for name in models]

    monkeypatch.setattr(providers, "ollama_models", list_models)


def test_auto_prefers_a_detected_local_daemon_over_a_configured_key(monkeypatch):
    _env(monkeypatch, LLM_PROVIDER=None, OPENAI_API_KEY="sk-test", LLM_LOCAL_FIRST=None)
    _daemon(monkeypatch, ["qwen3.5:4b", "gemma4:e4b"])

    assert asyncio.run(providers.ensure_provider()) == "ollama"
    assert providers.model_name() == "qwen3.5:4b"


def test_auto_falls_back_to_the_key_when_no_daemon_answers(monkeypatch):
    _env(monkeypatch, LLM_PROVIDER=None, OPENAI_API_KEY="sk-test", LLM_LOCAL_FIRST=None)
    _daemon(monkeypatch, [])

    assert asyncio.run(providers.ensure_provider()) == "openai"
    assert providers.model_name() == "gpt-4o-mini"


def test_an_explicit_provider_beats_a_detected_daemon(monkeypatch):
    _env(monkeypatch, LLM_PROVIDER="openai", OPENAI_API_KEY="sk-test")
    _daemon(monkeypatch, ["qwen3.5:4b"])

    assert asyncio.run(providers.ensure_provider()) == "openai"


def test_local_first_can_be_switched_off(monkeypatch):
    _env(
        monkeypatch,
        LLM_PROVIDER=None,
        OPENAI_API_KEY="sk-test",
        LLM_LOCAL_FIRST="0",
    )
    _daemon(monkeypatch, ["qwen3.5:4b"])

    assert asyncio.run(providers.ensure_provider()) == "openai"


def test_a_loopback_endpoint_is_keyless_and_local(monkeypatch):
    _env(
        monkeypatch,
        LLM_PROVIDER="openai",
        OPENAI_API_KEY=None,
        OPENAI_BASE_URL="http://127.0.0.1:8080/v1",
        OPENAI_MODEL="verdict-qwen35",
    )

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/models"
        assert "Authorization" not in request.headers
        return httpx.Response(200, json={"data": [{"id": "verdict-qwen35"}]})

    _transport(handler)
    assert providers.hosted_is_local() is True
    assert asyncio.run(providers.is_available()) is True
    assert asyncio.run(providers.list_hosted_models()) == [
        {
            "id": "verdict-qwen35",
            "label": "Verdict Qwen35",
            "size": None,
            "parameter_size": None,
            "quantization": None,
            "modified_at": None,
        }
    ]
    assert "llama-server" in providers.unavailable_hint()
