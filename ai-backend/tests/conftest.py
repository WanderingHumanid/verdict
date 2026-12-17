import httpx
import pytest

_PROVIDER_ENV = (
    "LLM_PROVIDER",
    "LLM_LOCAL_FIRST",
    "OPENAI_API_KEY",
    "OPENAI_BASE_URL",
    "OPENAI_MODEL",
    "OPENAI_JSON_MODE",
    "OPENAI_REASONING_EFFORT",
)


@pytest.fixture(autouse=True)
def _hermetic_provider_env(monkeypatch):
    """Provider tests set their own env; the developer's .env must not leak in.

    app/__init__ loads ai-backend/.env at import, so a machine configured for
    a local llama.cpp server (LLM_PROVIDER=openai against a loopback base)
    would otherwise rewrite assertions that assume hosted defaults. This runs
    before each test body, so a test's own setenv still wins.
    """
    for name in _PROVIDER_ENV:
        monkeypatch.delenv(name, raising=False)
    # Keep real model calls out of unit tests, including background tasks.
    # ASGITransport and MockTransport still exercise their normal paths.
    async def offline(self, request):
        raise httpx.ConnectError("Network disabled in unit tests", request=request)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", offline)
