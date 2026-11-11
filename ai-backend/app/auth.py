"""Bearer-token verification for every practice endpoint.

Verdict is a signed-in product: there is no guest practice path. The API
verifies a Supabase access token on every request except the health probe, so
a missing or invalid token is always a 401 rather than an anonymous session.

Importing this module never fails on missing configuration. The check belongs
at the point of use: the test suite and the CLI tooling import the app without
Supabase credentials, and a request without them must fail with a clear 503
rather than a crash while the module loads.
"""

import asyncio
import os
from typing import Annotated

import jwt
from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import PyJWKClient
from jwt.exceptions import InvalidTokenError, PyJWKClientConnectionError, PyJWKClientError

SUPABASE_URL = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
JWKS_URL = os.getenv("SUPABASE_JWKS_URL", "").strip() or (
    f"{SUPABASE_URL}/auth/v1/.well-known/jwks.json" if SUPABASE_URL else ""
)
JWT_ISSUER = os.getenv("SUPABASE_JWT_ISSUER", "").strip() or (
    f"{SUPABASE_URL}/auth/v1" if SUPABASE_URL else ""
)
bearer = HTTPBearer(auto_error=False)
jwks_client = PyJWKClient(JWKS_URL, cache_jwk_set=True, lifespan=3600) if JWKS_URL else None

# Set when the API starts without usable credentials, so the health probe can
# say so instead of every request failing with an opaque error.
CONFIG_ERROR = (
    "SUPABASE_URL or explicit JWKS and issuer URLs are required to verify sign-ins."
)


def configured() -> bool:
    """True when a token can actually be verified."""
    return bool(JWKS_URL and JWT_ISSUER and jwks_client is not None)


async def authenticate_request(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> str:
    """Return the verified subject of the signed-in learner."""
    return await require_token(credentials.credentials if credentials else None)


async def require_token(token: str | None) -> str:
    """Verify a bearer token supplied outside the Authorization header.

    A browser WebSocket handshake cannot set an Authorization header, so the
    token arrives in the first JSON frame of the voice socket. The checks are
    the same ones an HTTP request gets; only the transport of the token differs.
    """
    if not token:
        raise HTTPException(status_code=401, detail="Sign in to use the debate service.")

    if jwks_client is None or not JWT_ISSUER:
        raise HTTPException(status_code=503, detail=CONFIG_ERROR)

    try:
        signing_key = await asyncio.to_thread(
            jwks_client.get_signing_key_from_jwt,
            token,
        )
        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=["ES256", "RS256", "EdDSA"],
            audience="authenticated",
            issuer=JWT_ISSUER,
            options={"require": ["sub", "exp", "iss", "aud"]},
        )
        return str(claims["sub"])
    except PyJWKClientConnectionError as error:
        raise HTTPException(
            status_code=503,
            detail="Account token verification is temporarily unavailable.",
        ) from error
    except (InvalidTokenError, PyJWKClientError) as error:
        raise HTTPException(
            status_code=401,
            detail="Your sign-in has expired. Sign in again.",
        ) from error
