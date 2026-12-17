"""BYOK: a learner's own OpenAI-compatible endpoint, scoped to one request.

Settings can store API credentials in the browser. The key travels to the API
only as request headers (or in the voice ``start`` frame), is validated here,
and is kept in a context variable for the lifetime of the request. It is never
written to disk, never logged, and never mixed with another learner's request;
the authentication middleware does not see it.
"""

import ipaddress
import logging
import os
import re
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlparse

logger = logging.getLogger(__name__)

HEADER_BASE_URL = "x-byok-base-url"
HEADER_API_KEY = "x-byok-api-key"
HEADER_MODEL = "x-byok-model"
HEADER_NAMES = (HEADER_BASE_URL, HEADER_API_KEY, HEADER_MODEL)

# Hosts the deployment trusts with user-supplied credentials, because the
# base URL decides where the learner's key is sent. Self-hosters extend this
# with BYOK_ALLOWED_HOSTS (comma-separated). Local endpoints on http are
# allowed for developers.
DEFAULT_ALLOWED_HOSTS = (
    "api.groq.com",
    "api.openai.com",
    "openrouter.ai",
    "api.mistral.ai",
    "api.deepseek.com",
    "api.together.xyz",
    "api.x.ai",
    "api.cloudflare.com",
)

_MODEL_RE = re.compile(r"^[A-Za-z0-9._:/+-]{1,128}$")
_MIN_KEY = 8
_MAX_KEY = 512


@dataclass(frozen=True)
class BYOKConfig:
    base_url: str
    api_key: str
    model: str


class BYOKError(ValueError):
    """The settings sent by the browser cannot be used. The detail is safe to show."""


def allowed_hosts() -> set[str]:
    extra = os.getenv("BYOK_ALLOWED_HOSTS", "")
    hosts = {host.strip().lower() for host in DEFAULT_ALLOWED_HOSTS}
    hosts.update(host.strip().lower() for host in extra.split(",") if host.strip())
    return hosts


def _is_loopback(host: str) -> bool:
    if host in ("localhost", "[::1]"):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def validate(base_url: object, api_key: object, model: object) -> BYOKConfig:
    base = str(base_url or "").strip().rstrip("/")
    key = str(api_key or "").strip()
    name = str(model or "").strip()
    if not base:
        raise BYOKError("a base URL for your provider is required")
    try:
        parsed = urlparse(base)
    except ValueError as error:
        raise BYOKError("the base URL is not a valid URL") from error
    host = (parsed.hostname or "").lower()
    if parsed.scheme == "http":
        if os.getenv("DEPLOYMENT_ENV", "").strip().lower() in {"public", "production"}:
            raise BYOKError("local endpoints are unavailable on the hosted service")
        if not _is_loopback(host):
            raise BYOKError("http is only allowed for local endpoints; use https://")
    elif parsed.scheme == "https":
        if host not in allowed_hosts():
            raise BYOKError(
                f"'{host}' is not on the list of providers this deployment can reach; "
                "ask for it to be added or use one of the presets"
            )
    else:
        raise BYOKError("the base URL must start with https://, or http:// for a local endpoint")
    if not host:
        raise BYOKError("the base URL does not name a host")
    if re.search(r"\s", key) or not (_MIN_KEY <= len(key) <= _MAX_KEY):
        raise BYOKError(
            f"the API key looks wrong; it needs {_MIN_KEY}-{_MAX_KEY} characters and no spaces"
        )
    if not _MODEL_RE.fullmatch(name):
        raise BYOKError("the model name looks wrong; use the exact model id from your provider")
    return BYOKConfig(base, key, name)


def _present(values: dict[str, object | None]) -> bool:
    return any(values.get(name) for name in (HEADER_BASE_URL, HEADER_API_KEY, HEADER_MODEL))


def byok_from_headers(headers: Any) -> BYOKConfig | None:
    """Parse BYOK headers from an HTTP request. None when absent; BYOKError when broken."""
    values: dict[str, object | None] = {}
    for name in HEADER_NAMES:
        value = headers.get(name) if hasattr(headers, "get") else None
        if value is None:
            value = headers.get(name.upper()) if hasattr(headers, "get") else None
        values[name] = value
    if not _present(values):
        return None
    return validate(values[HEADER_BASE_URL], values[HEADER_API_KEY], values[HEADER_MODEL])


def byok_from_payload(payload: Any) -> BYOKConfig | None:
    """Parse the ``byok`` object from a voice ``start`` frame.

    None when absent; BYOKError when present but unusable.
    """
    if not isinstance(payload, dict):
        return None
    cfg = payload.get("byok")
    if not isinstance(cfg, dict):
        return None
    base = cfg.get("base_url") or cfg.get("baseUrl")
    if not any([base, cfg.get("api_key"), cfg.get("model")]):
        return None
    return validate(base, cfg.get("api_key"), cfg.get("model"))


_request_byok: ContextVar[BYOKConfig | None] = ContextVar("request_byok", default=None)
_current: ContextVar[BYOKConfig | None] = ContextVar("current_byok", default=None)


@contextmanager
def byok_request(config: BYOKConfig | None) -> Iterator[None]:
    """Middleware scope: remember the parsed config for the request that carries it."""
    token = _request_byok.set(config)
    try:
        yield
    finally:
        _request_byok.reset(token)


@contextmanager
def byok_scope(config: BYOKConfig | None) -> Iterator[BYOKConfig | None]:
    """Provider scope: provider helpers read this instead of the process-wide key."""
    token = _current.set(config)
    try:
        yield config
    finally:
        _current.reset(token)


def request_byok() -> BYOKConfig | None:
    return _request_byok.get()


def current_byok() -> BYOKConfig | None:
    return _current.get()


def active() -> BYOKConfig | None:
    """The BYOK config in scope, whether the middleware stored it for this request
    or a turn wrapped its own."""
    return _current.get() or _request_byok.get()
