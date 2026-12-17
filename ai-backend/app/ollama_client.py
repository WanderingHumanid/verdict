import json
import os
from collections.abc import AsyncIterator
from typing import Any

import httpx

from .local_models import DEFAULT_LOCAL_MODEL, model_label

OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", DEFAULT_LOCAL_MODEL).strip() or DEFAULT_LOCAL_MODEL

# Probing a local daemon must never be the reason a hosted request stalls.
_PROBE_TIMEOUT = httpx.Timeout(connect=0.6, read=2.0, write=1.0, pool=1.0)


def _client(timeout: httpx.Timeout = _PROBE_TIMEOUT) -> httpx.AsyncClient:
    # trust_env=False: an HTTP(S)_PROXY for a hosted provider must not be
    # applied to the machine's own Ollama daemon.
    return httpx.AsyncClient(timeout=timeout, trust_env=False)


def _tag_fields(tag: dict[str, Any]) -> dict[str, Any]:
    details = tag.get("details") if isinstance(tag.get("details"), dict) else {}
    name = str(tag.get("name") or tag.get("model") or "").strip()
    return {
        "id": name,
        "label": model_label(name),
        "size": tag.get("size") if isinstance(tag.get("size"), int) else None,
        "parameter_size": details.get("parameter_size") or None,
        "quantization": details.get("quantization_level") or None,
        "modified_at": tag.get("modified_at") or None,
    }


async def list_models() -> list[dict[str, Any]]:
    """Every model pulled into the daemon.

    An unreachable daemon is an empty list, not an error: callers use this to
    decide whether local inference is available at all.
    """
    try:
        async with _client() as client:
            response = await client.get(f"{OLLAMA_BASE_URL}/api/tags")
            response.raise_for_status()
            tags = response.json().get("models", [])
    except (httpx.HTTPError, ValueError, KeyError):
        return []
    models: list[dict[str, Any]] = []
    for tag in tags if isinstance(tags, list) else []:
        if isinstance(tag, dict):
            entry = _tag_fields(tag)
            if entry["id"]:
                models.append(entry)
    return models


async def is_available(model: str | None = None) -> bool:
    """True when the daemon answers and the named (or default) model is pulled."""
    target = model or OLLAMA_MODEL
    return any(entry["id"] == target for entry in await list_models())


async def is_loaded(model: str | None = None) -> bool:
    """Whether the named model is resident in memory (not merely pulled)."""
    target = model or OLLAMA_MODEL
    try:
        async with _client() as client:
            response = await client.get(f"{OLLAMA_BASE_URL}/api/ps")
            response.raise_for_status()
            model_names = {item["name"] for item in response.json().get("models", [])}
            return target in model_names
    except (httpx.HTTPError, ValueError, KeyError):
        return False


async def stream_chat(
    messages: list[dict[str, str]], num_predict: int = 240, *, model: str | None = None
) -> AsyncIterator[str]:
    payload = {
        "model": model or OLLAMA_MODEL,
        "messages": messages,
        "stream": True,
        "think": False,
        "keep_alive": "10m",
        "options": {"temperature": 0.75, "num_predict": num_predict, "num_ctx": 16384},
    }
    timeout = httpx.Timeout(connect=5, read=180, write=10, pool=10)
    async with _client(timeout) as client:
        async with client.stream("POST", f"{OLLAMA_BASE_URL}/api/chat", json=payload) as response:
            response.raise_for_status()
            async for line in response.aiter_lines():
                if not line:
                    continue
                chunk = json.loads(line)
                content = chunk.get("message", {}).get("content", "")
                if content:
                    yield content


async def warm_model(model: str | None = None) -> None:
    try:
        async for _ in stream_chat(
            [{"role": "user", "content": "Reply with ready."}], num_predict=1, model=model
        ):
            pass
    except (httpx.HTTPError, ValueError):
        return
