"""One chat transport for a local Ollama daemon or any OpenAI-compatible API.

Every model call in the app goes through this module, so the same code runs
against `ollama` in development and against a hosted OpenAI-compatible endpoint
when the app is deployed. Selection is explicit through `LLM_PROVIDER`, or
automatic: a configured `OPENAI_API_KEY` means hosted, otherwise Ollama.
"""

import json
import logging
import os
from collections.abc import AsyncIterator, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

import httpx

from . import byok as _byok
from .byok import BYOKConfig
from .local_models import DEFAULT_LOCAL_MODEL, LOCAL_MODELS
from .ollama_client import OLLAMA_BASE_URL
from .ollama_client import stream_chat as ollama_stream

logger = logging.getLogger(__name__)
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", DEFAULT_LOCAL_MODEL).strip() or DEFAULT_LOCAL_MODEL
DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1"

# One request's model choice, scoped by `use_model` so concurrent learners can
# use different local models without changing process-wide state.
_requested_model: ContextVar[str | None] = ContextVar("requested_model", default=None)

# Tests replace this with an httpx.MockTransport; production leaves it unset.
_transport: httpx.AsyncBaseTransport | None = None


def local_model() -> str:
    """The Ollama model this request selected, or the configured default."""
    return _requested_model.get() or OLLAMA_MODEL


@contextmanager
def use_model(model: str | None, byok: BYOKConfig | None = None) -> Iterator[None]:
    """Apply one learner's request to every provider call in this scope.

    The local model choice is scoped as before; the BYOK configuration travels
    with the request (middleware scope when absent, an explicit argument for
    the voice socket) and is all the provider transport is allowed to use.
    """
    config = byok if byok is not None else _byok.request_byok()
    token = _requested_model.set(model if model in LOCAL_MODELS else None)
    with _byok.byok_scope(config):
        try:
            yield
        finally:
            _requested_model.reset(token)


def provider() -> str:
    if _byok.active() is not None:
        return "byok"
    configured = os.getenv("LLM_PROVIDER", "auto").strip().lower()
    if configured in ("openai", "ollama"):
        return configured
    return "openai" if _api_key() else "ollama"


def _api_key() -> str:
    config = _byok.active()
    if config is not None:
        return config.api_key
    return os.getenv("OPENAI_API_KEY", "").strip()


def _hosted_base_url() -> str:
    config = _byok.active()
    if config is not None:
        return config.base_url
    configured = os.getenv("OPENAI_BASE_URL", DEFAULT_OPENAI_BASE_URL).strip()
    return (configured or DEFAULT_OPENAI_BASE_URL).rstrip("/")


def _hosted_json_mode() -> str:
    """`json_schema` on OpenAI; `json_object` for providers without schemas."""
    return os.getenv("OPENAI_JSON_MODE", "json_schema").strip().lower() or "json_schema"


def _reasoning_effort() -> str | None:
    """GPT-OSS spends its output budget on hidden reasoning before it writes the
    response; under `json_object` an exhausted budget comes back as an empty
    completion, which Groq rejects as `json_validate_failed`. Keep the effort
    low. The parameter is only sent for GPT-OSS models, which accept it; it is
    never sent to other models. ``OPENAI_REASONING_EFFORT`` overrides the
    auto-detection ("low", "medium", "high", or "" to disable)."""
    override = os.getenv("OPENAI_REASONING_EFFORT", "").strip().lower()
    if override:
        return override
    if "gpt-oss" in model_name().lower():
        return "low"
    return None


def model_name() -> str:
    config = _byok.active()
    if config is not None:
        return config.model
    if provider() == "openai":
        return os.getenv("OPENAI_MODEL", "gpt-4o-mini").strip() or "gpt-4o-mini"
    return local_model()


def provider_label() -> str:
    if _byok.active() is not None:
        return "Your API key"
    return "OpenAI-compatible endpoint" if provider() == "openai" else "Ollama"


def unavailable_hint() -> str:
    if _byok.active() is not None:
        return (
            "The API key or model in your settings did not answer. Open Settings, "
            "test the connection there, then try again."
        )
    if provider() == "openai":
        return (
            "The hosted model is unavailable. Check OPENAI_API_KEY, OPENAI_BASE_URL, "
            "and OPENAI_MODEL on the API."
        )
    selected = local_model()
    return (
        f"Ollama or model {selected} is unavailable. Start Ollama and pull the model "
        f"(`ollama pull {selected}`)."
    )


def _client(timeout: httpx.Timeout) -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=timeout, transport=_transport)


def _headers() -> dict[str, str]:
    headers = {"Content-Type": "application/json"}
    key = _api_key()
    if key:
        headers["Authorization"] = f"Bearer {key}"
    return headers


def _with_json_instruction(
    messages: list[dict[str, Any]], schema: dict[str, Any] | None = None
) -> list[dict[str, Any]]:
    """Teach the model the JSON payload we expect, whatever mode is configured.

    OpenAI-compatible endpoints reject json_object mode when the prompt never
    says the word 'json'. And a provider in json_object mode has no schema
    channel at all, so the model invents a nearby shape that fails validation;
    putting the schema in the prompt is the whole trick. The schema JSON is
    small (~1 KB), and the total payload is far below any context limit.
    """
    joined = " ".join(str(message.get("content", "")) for message in messages).lower()
    if "json" in joined and schema is None:
        return messages
    hint = "Respond with JSON only."
    if schema is not None:
        hint += (
            " Output exactly one JSON object matching this schema, with every required key "
            f"present:\n{json.dumps(schema, ensure_ascii=False, separators=(',', ':'))}"
        )
    new_messages = list(messages)
    system_index = next(
        (index for index, message in enumerate(new_messages) if message.get("role") == "system"),
        None,
    )
    if system_index is not None:
        new_messages[system_index] = {
            **new_messages[system_index],
            "content": f"{new_messages[system_index]['content']}\n{hint}",
        }
    else:
        new_messages.insert(0, {"role": "system", "content": hint})
    return new_messages


def _inline_schema_refs(schema: dict[str, Any]) -> dict[str, Any]:
    """Inline Pydantic's $defs/$ref before sending the schema to a hosted validator.

    Several OpenAI-compatible validators (Groq's best-effort mode among them)
    400 on a schema that still contains $ref/$defs, even though the JSON is
    perfectly valid. The subset of models we send here is a tree, so resolving
    references loses nothing.
    """
    defs = schema.get("$defs") if isinstance(schema.get("$defs"), dict) else {}
    memo: dict[str, Any] = {}

    def resolve(node: Any) -> Any:
        if isinstance(node, list):
            return [resolve(item) for item in node]
        if not isinstance(node, dict):
            return node
        ref = node.get("$ref")
        if isinstance(ref, str) and ref.startswith("#/$defs/"):
            name = ref[len("#/$defs/") :]
            target = defs.get(name)
            if isinstance(target, dict):
                if name not in memo:
                    memo[name] = resolve(dict(target))
                return memo[name]
        return {
            key: resolve(value) for key, value in node.items() if key != "$defs"
        }

    return resolve({key: value for key, value in schema.items() if key != "$defs"})


def _response_error(response: httpx.Response, what: str) -> None:
    """Log the provider's error body; Render only shows the status line otherwise."""
    if response.status_code < 400:
        return
    try:
        detail = (response.text or "")[:1000]
    except Exception:  # noqa: BLE001 - never swallow the original failure
        detail = "<unreadable body>"
    suffix = f": {detail}" if detail else ""
    logger.warning("Hosted %s failed (%d)%s", what, response.status_code, suffix)


def _hosted_payload(
    messages: list[dict[str, str]],
    temperature: float,
    num_predict: int,
    json_schema: dict[str, Any] | None,
    stream: bool,
) -> dict[str, Any]:
    if json_schema is not None:
        json_schema = _inline_schema_refs(json_schema)
        messages = _with_json_instruction(messages, json_schema)
    payload: dict[str, Any] = {
        "model": model_name(),
        "messages": messages,
        "temperature": temperature,
        "max_tokens": num_predict,
        "stream": stream,
    }
    if json_schema is not None:
        if _hosted_json_mode() == "json_object":
            payload["response_format"] = {"type": "json_object"}
        else:
            payload["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": "report", "schema": json_schema, "strict": False},
            }
    if stream:
        payload["stream_options"] = {"include_usage": False}
    effort = _reasoning_effort()
    if effort:
        payload["reasoning_effort"] = effort
    return payload


async def _ollama_chat(
    messages: list[dict[str, str]],
    temperature: float,
    num_predict: int,
    json_schema: dict[str, Any] | None,
) -> str:
    payload: dict[str, Any] = {
        "model": local_model(),
        "messages": messages,
        "stream": False,
        "think": False,
        "keep_alive": "10m",
        "options": {"temperature": temperature, "num_predict": num_predict, "num_ctx": 8192},
    }
    if json_schema is not None:
        payload["format"] = json_schema
    timeout = httpx.Timeout(connect=5, read=300, write=10, pool=10)
    async with _client(timeout) as client:
        response = await client.post(f"{OLLAMA_BASE_URL}/api/chat", json=payload)
        response.raise_for_status()
    return response.json().get("message", {}).get("content", "")


async def chat(
    messages: list[dict[str, str]],
    *,
    temperature: float = 0.2,
    num_predict: int = 1400,
    json_schema: dict[str, Any] | None = None,
) -> str:
    if provider() == "ollama":
        return await _ollama_chat(messages, temperature, num_predict, json_schema)
    payload = _hosted_payload(messages, temperature, num_predict, json_schema, stream=False)
    timeout = httpx.Timeout(connect=10, read=300, write=10, pool=10)
    async with _client(timeout) as client:
        response = await client.post(
            f"{_hosted_base_url()}/chat/completions", json=payload, headers=_headers()
        )
        _response_error(response, "chat completion")
        response.raise_for_status()
    choices = response.json().get("choices") or []
    content = (choices[0].get("message", {}).get("content") if choices else "") or ""
    return content


async def stream(
    messages: list[dict[str, str]],
    *,
    temperature: float = 0.75,
    num_predict: int = 240,
) -> AsyncIterator[str]:
    if provider() == "ollama":
        async for delta in ollama_stream(
            messages, num_predict=num_predict, model=local_model()
        ):
            yield delta
        return
    payload = _hosted_payload(messages, temperature, num_predict, None, stream=True)
    timeout = httpx.Timeout(connect=10, read=180, write=10, pool=10)
    async with _client(timeout) as client:
        async with client.stream(
            "POST",
            f"{_hosted_base_url()}/chat/completions",
            json=payload,
            headers=_headers(),
        ) as response:
            if response.status_code >= 400:
                try:
                    body = await response.aread()
                    detail = body.decode("utf-8", errors="ignore")[:1000]
                except Exception:  # noqa: BLE001 - never swallow the original failure
                    detail = "<unreadable body>"
                logger.warning("Hosted stream failed (%d): %s", response.status_code, detail)
            response.raise_for_status()
            async for line in response.aiter_lines():
                if not line.startswith("data: "):
                    continue
                data = line[6:].strip()
                if not data or data == "[DONE]":
                    continue
                try:
                    choices = json.loads(data).get("choices") or []
                except json.JSONDecodeError:
                    continue
                content = choices[0].get("delta", {}).get("content") if choices else ""
                if content:
                    yield content


async def is_available() -> bool:
    config = _byok.active()
    if config is not None:
        # Trusting the key rather than probing /models: polling it would charge
        # the learner a request per health check, and many endpoints do not
        # implement it. Errors surface on the first turn with a clear hint.
        return True
    if provider() == "openai":
        if not _api_key():
            return False
        try:
            async with _client(httpx.Timeout(5)) as client:
                response = await client.get(f"{_hosted_base_url()}/models", headers=_headers())
                return response.status_code == 200
        except (httpx.HTTPError, ValueError):
            return False
    try:
        async with _client(httpx.Timeout(1.5)) as client:
            response = await client.get(f"{OLLAMA_BASE_URL}/api/tags")
            response.raise_for_status()
            model_names = {model["name"] for model in response.json().get("models", [])}
            return local_model() in model_names
    except (httpx.HTTPError, ValueError, KeyError):
        return False


async def is_loaded() -> bool:
    """Hosted models need no warm-up; Ollama reports whether the model is resident."""
    if _byok.active() is not None or provider() == "openai":
        return await is_available()
    try:
        async with _client(httpx.Timeout(1.5)) as client:
            response = await client.get(f"{OLLAMA_BASE_URL}/api/ps")
            response.raise_for_status()
            model_names = {model["name"] for model in response.json().get("models", [])}
            return local_model() in model_names
    except (httpx.HTTPError, ValueError, KeyError):
        return False


async def warm() -> None:
    """Load a local model ahead of the first turn; a no-op for hosted endpoints."""
    if _byok.active() is not None or provider() == "openai":
        return
    try:
        async for _ in stream(
            [{"role": "user", "content": "Reply with ready."}], num_predict=1
        ):
            pass
    except (httpx.HTTPError, ValueError):
        return
