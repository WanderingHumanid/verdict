"""Reuse connections for one hosted application lifespan."""
from contextlib import asynccontextmanager

import httpx

_pool: httpx.AsyncClient | None = None


@asynccontextmanager
async def connections():
    global _pool
    async with httpx.AsyncClient(
        limits=httpx.Limits(keepalive_expiry=120), timeout=httpx.Timeout(35, connect=10)
    ) as client:
        _pool = client
        try:
            yield
        finally:
            _pool = None


@asynccontextmanager
async def session():
    if _pool is not None:
        yield _pool
    else:
        async with httpx.AsyncClient(timeout=30) as client:
            yield client

