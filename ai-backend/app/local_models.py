"""Local Ollama models: the default, name validation, and display labels.

The product no longer ships a fixed allowlist of local models. Whatever the
learner has pulled into the Ollama daemon on this machine can answer a turn,
so validation is about the *shape* of a model id rather than a hardcoded set:
Ollama names look like ``qwen3.5:4b``, ``hf.co/org/repo:Q4_K_M`` or an
``@sha256:`` digest, which is all the request schemas need to accept.
"""

import re
from typing import Annotated

from pydantic import StringConstraints

DEFAULT_LOCAL_MODEL = "qwen3.5:4b"

# One path segment or a namespaced name, an optional tag, and an optional
# digest. No spaces or quotes, so the value is safe in a JSON payload and can
# never be mistaken for a second instruction.
_LOCAL_MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$")

# The request-schema type for a local model choice.
LocalModel = Annotated[str, StringConstraints(pattern=_LOCAL_MODEL_RE.pattern)]


def is_local_model(value: object) -> bool:
    """True for a syntactically valid Ollama model id (not necessarily pulled)."""
    return isinstance(value, str) and bool(_LOCAL_MODEL_RE.fullmatch(value))


def model_label(model: str) -> str:
    """A human label for a model id: ``qwen3.5:4b`` becomes ``Qwen3.5 4B``."""
    base = model.split("@", 1)[0]
    repo, _, tag = base.partition(":")
    name = repo.rsplit("/", 1)[-1].replace("_", " ").replace("-", " ")
    words = [word[:1].upper() + word[1:] if word else word for word in name.split()]
    label = " ".join(words) or model
    return f"{label} {tag.upper()}" if tag else label
