"""Sign-in verification: no anonymous path, and no import-time crash.

Verdict is a signed-in product, so every practice route needs a verified
token. The module must still import without Supabase credentials, because the
test suite and the CLI tooling load the app with no `.env` present.
"""

import importlib
import os

import pytest
from fastapi import HTTPException

from app import auth


def test_importing_auth_never_fails_without_credentials(monkeypatch):
    # A fresh import with no Supabase configuration must not raise: the CI job
    # has no `.env`, and a module-level failure would break collection.
    keys = ("SUPABASE_URL", "SUPABASE_JWKS_URL", "SUPABASE_JWT_ISSUER")
    saved = {key: os.environ.get(key) for key in keys}
    for key in keys:
        monkeypatch.delenv(key, raising=False)

    module = importlib.reload(auth)

    assert module.configured() is False
    # Restore the real configuration for the rest of the suite.
    monkeypatch.undo()
    for key, value in saved.items():
        if value is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = value
    importlib.reload(auth)


def test_the_api_reports_a_missing_token_as_unauthorised():
    with pytest.raises(HTTPException) as raised:
        import asyncio

        asyncio.run(auth.require_token(None))

    assert raised.value.status_code == 401


def test_the_api_reports_missing_configuration_as_unavailable(monkeypatch):
    monkeypatch.setattr(auth, "jwks_client", None)

    with pytest.raises(HTTPException) as raised:
        import asyncio

        asyncio.run(auth.require_token("some-token"))

    assert raised.value.status_code == 503
    assert "SUPABASE_URL" in str(raised.value.detail)


def test_the_app_refuses_to_start_without_credentials(monkeypatch):
    from app import main

    monkeypatch.setattr(main, "auth_configured", lambda: False)

    with pytest.raises(RuntimeError, match="SUPABASE_URL"):
        import asyncio

        async def run():
            async with main.lifespan(main.app):
                pass

        asyncio.run(run())
