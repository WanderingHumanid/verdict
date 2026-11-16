"""Speech synthesis: Kokoro on the laptop, Groq Orpheus in a deployment.

Why in process: the laptop GPU is 6 GB and shared with the 4B debate model. A
second GPU resident would push the LLM into system memory, so speech runs on the
CPU (measured cost is in docs/VOICE.md). Why Kokoro: Apache-2.0 weights and
runtime, 82M parameters, and 54 English voices that can be blended.

A free deployment has neither the memory nor the CPU for Kokoro. ``VOICE_TTS=groq``
uses the same Groq key as the debate model and Groq's hosted Orpheus voices. A
hosted engine is *batched*: the pipeline renders the reply in as few requests as
the model allows, because Groq's free TTS allowance is counted in requests.

The engine is optional. If no weights or hosted key are available, ``available``
is False and the browser falls back to its own ``speechSynthesis``; the debate
still works, it is just silent on the server.
"""

import asyncio
import io
import logging
import os
import re
import wave
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import httpx

logger = logging.getLogger(__name__)

DEFAULT_MODEL = "models/kokoro/kokoro-v1.0.onnx"
DEFAULT_VOICES = "models/kokoro/voices-v1.0.bin"
# espeak-ng 1.50+ on Debian/Arch keeps its data here; kokoro's bundled copy is
# not always complete, so the system copy is preferred when it exists.
SYSTEM_ESPEAK_DATA = "/usr/share/espeak-ng-data"
SYSTEM_ESPEAK_LIB = "libespeak-ng.so.1"


@dataclass(frozen=True)
class VoiceProfile:
    """A persona's speaking identity: which voices, how they blend, how fast."""

    names: tuple[str, ...]
    weights: tuple[float, ...]
    speed: float
    lang: str
    description: str

    def __post_init__(self) -> None:
        if len(self.names) != len(self.weights):
            raise ValueError("every blended voice needs a weight")
        if abs(sum(self.weights) - 1.0) > 0.001:
            raise ValueError("blend weights must sum to 1")


# Chosen by listening to single voices and then to blends; the choice is
# recorded in docs/VOICE.md. Speeds differ so the three opponents are separable
# even when the words are not visible.
VOICES: dict[str, VoiceProfile] = {
    "strategist": VoiceProfile(
        ("am_michael", "am_onyx"),
        (0.7, 0.3),
        0.94,
        "en-us",
        "lower, even, deliberate",
    ),
    "skeptic": VoiceProfile(
        ("af_heart", "af_nicole"),
        (0.65, 0.35),
        1.08,
        "en-us",
        "brighter and quicker",
    ),
    "diplomat": VoiceProfile(
        ("bf_emma", "bf_isabella"),
        (0.7, 0.3),
        0.9,
        "en-gb",
        "unhurried and warm",
    ),
    "moderator": VoiceProfile(("am_puck",), (1.0,), 1.0, "en-us", "neutral announcer"),
}

# Groq's hosted Orpheus voices. One voice per persona keeps the three opponents
# separable by timbre, not only by their words; speed is the same cue Kokoro uses.
GROQ_BASE_URL = "https://api.groq.com/openai/v1"
GROQ_MODEL = "canopylabs/orpheus-v1-english"
# Hard per-request limit, stated in the Groq Orpheus docs. Enforced verbatim.
GROQ_INPUT_LIMIT = 200
GROQ_VOICES: dict[str, str] = {
    "strategist": "troy",
    "skeptic": "hannah",
    "diplomat": "daniel",
    "moderator": "austin",
}
GROQ_DESCRIPTIONS: dict[str, str] = {
    "strategist": "troy — lower, even, deliberate",
    "skeptic": "hannah — brighter and quicker",
    "diplomat": "daniel — unhurried and warm",
    "moderator": "austin — neutral announcer",
}
GROQ_SPEEDS: dict[str, float] = {
    "strategist": 0.94,
    "skeptic": 1.06,
    "diplomat": 0.92,
    "moderator": 1.0,
}

_MARKUP = re.compile(r"[*_`]+|^[ \t]*[#>]+[ \t]*", re.MULTILINE)
_SENTENCE_END = re.compile(r"(?<=[.!?])\s+")
_CLAUSE_END = re.compile(r"(?<=[,;:])\s+")


@dataclass(frozen=True)
class AudioClip:
    """One synthesised sentence as a WAV file, ready to send as a binary frame."""

    data: bytes
    text: str
    sample_rate: int
    duration_ms: int


class SpeechEngine(Protocol):
    """What the voice pipeline needs from a synthesiser. Fakes implement this."""

    available: bool
    label: str

    async def synthesise(self, text: str, persona: str) -> AudioClip | None: ...


def strip_markup(text: str) -> str:
    """Speech reads the words, not the formatting."""
    return _MARKUP.sub("", text or "").strip()


def split_sentences(text: str, *, max_words: int = 34, min_words: int = 3) -> list[str]:
    """Split a reply into speakable sentences.

    Sentences are the unit of synthesis, so the first one can start playing
    while the rest render. Very short fragments are merged forward so a reply is
    not read out as a series of one-word clips, and a long sentence is cut at a
    comma rather than dropped.
    """
    cleaned = " ".join(strip_markup(text).split())
    if not cleaned:
        return []
    merged: list[str] = []
    for part in (piece.strip() for piece in _SENTENCE_END.split(cleaned)):
        if not part:
            continue
        if merged and len(part.split()) < min_words:
            merged[-1] = f"{merged[-1]} {part}"
        else:
            merged.append(part)
    # A short opening fragment ("Fine.") joins the sentence that follows it.
    if len(merged) > 1 and len(merged[0].split()) < min_words:
        merged[1] = f"{merged[0]} {merged[1]}"
        merged.pop(0)
    sentences: list[str] = []
    for part in merged:
        sentences.extend(_split_long(part, max_words))
    return [sentence for sentence in sentences if sentence.strip()]


def _split_long(sentence: str, max_words: int) -> list[str]:
    if len(sentence.split()) <= max_words:
        return [sentence]
    chunks: list[str] = []
    current = ""
    for clause in _CLAUSE_END.split(sentence):
        candidate = f"{current} {clause}".strip()
        if current and len(candidate.split()) > max_words:
            chunks.append(current)
            current = clause
        else:
            current = candidate
    if current:
        chunks.append(current)
    return chunks


def wav_bytes(samples, sample_rate: int) -> bytes:
    """16-bit PCM mono WAV. Small, and every browser decodes it natively."""
    import numpy as np

    array = np.asarray(samples, dtype=np.float32)
    pcm = np.clip(array, -1.0, 1.0)
    pcm = (pcm * 32767).astype(np.int16)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(sample_rate)
        handle.writeframes(pcm.tobytes())
    return buffer.getvalue()


def wav_meta(data: bytes) -> tuple[int, int]:
    """Sample rate and duration of a WAV clip; a safe estimate for anything else."""
    try:
        with wave.open(io.BytesIO(data), "rb") as handle:
            rate = handle.getframerate()
            frames = handle.getnframes()
            return rate, int(round(frames / rate * 1000)) if rate else 0
    except (wave.Error, EOFError):
        # The API asks for WAV, but a proxy or a provider change may return MP3.
        # Duration only drives captions and timing, so an estimate is enough.
        return 24000, max(0, len(data) // 32)


def group_sentences(sentences: list[str], max_chars: int) -> list[str]:
    """Join sentences into hosted requests without cutting a word.

    Orpheus rejects any input over 200 characters, so callers pass 200. Groups
    are never cut mid-sentence; a sentence longer than the budget is split on
    words. Sending one request per sentence would be chattier and no cheaper.
    """
    limit = max(1, int(max_chars))
    groups: list[str] = []
    current = ""
    for sentence in sentences:
        clean = " ".join(sentence.split())
        if not clean:
            continue
        pieces = _split_text(clean, limit) if len(clean) > limit else [clean]
        for piece in pieces:
            candidate = f"{current} {piece}".strip()
            if current and len(candidate) > limit:
                groups.append(current)
                current = piece
            else:
                current = candidate
    if current:
        groups.append(current)
    return groups


def _split_text(text: str, limit: int) -> list[str]:
    words = text.split()
    pieces: list[str] = []
    current = ""
    for word in words:
        candidate = f"{current} {word}".strip()
        if current and len(candidate) > limit:
            pieces.append(current)
            current = word
        else:
            current = candidate
    if current:
        pieces.append(current)
    return pieces


def persona_voice_descriptions(engine: "SpeechEngine") -> dict[str, str]:
    """What the room shows about each persona's voice, whoever is speaking."""
    descriptions = getattr(engine, "voice_descriptions", None)
    if isinstance(descriptions, dict) and descriptions:
        return descriptions
    return {key: profile.description for key, profile in VOICES.items()}


async def _post_speech(
    url: str, headers: dict[str, str], payload: dict
) -> httpx.Response:
    """Single seam for the hosted request, so tests never touch the network."""
    timeout = max(15, _int_env("TTS_TIMEOUT", 90))
    async with httpx.AsyncClient(timeout=timeout) as client:
        return await client.post(url, headers=headers, json=payload)


class KokoroEngine:
    """Lazy, single-flight Kokoro wrapper. One ONNX session for the process."""

    batch = False

    def __init__(
        self,
        model_path: str | None = None,
        voices_path: str | None = None,
        *,
        enabled: bool = True,
    ) -> None:
        self.model_path = model_path or os.getenv("KOKORO_MODEL", DEFAULT_MODEL)
        self.voices_path = voices_path or os.getenv("KOKORO_VOICES", DEFAULT_VOICES)
        self._enabled = enabled
        self._kokoro = None
        self._lock = asyncio.Lock()
        self._blends: dict[str, object] = {}
        self.label = "kokoro-82m-cpu"
        self.available = enabled and self._files_present()

    def _files_present(self) -> bool:
        return Path(self.model_path).is_file() and Path(self.voices_path).is_file()

    def _load_sync(self):
        from kokoro_onnx import Kokoro
        from kokoro_onnx.config import EspeakConfig

        data_path = os.getenv("ESPEAK_DATA_PATH", "").strip() or (
            SYSTEM_ESPEAK_DATA if Path(SYSTEM_ESPEAK_DATA).is_dir() else ""
        )
        lib_path = os.getenv("ESPEAK_LIBRARY", "").strip() or SYSTEM_ESPEAK_LIB
        config = EspeakConfig(data_path=data_path, lib_path=lib_path) if data_path else None
        return Kokoro(self.model_path, self.voices_path, espeak_config=config)

    async def _ensure(self):
        if self._kokoro is not None:
            return self._kokoro
        async with self._lock:
            if self._kokoro is None:
                self._kokoro = await asyncio.to_thread(self._load_sync)
                logger.info("Kokoro speech engine loaded from %s", self.model_path)
        return self._kokoro

    def _voice(self, persona: str):
        import numpy as np

        profile = VOICES.get(persona, VOICES["skeptic"])
        key = profile.names
        if key in self._blends:
            return self._blends[key]
        kokoro = self._kokoro
        available = getattr(kokoro, "voices", {}) or {}
        parts = []
        for name, weight in zip(profile.names, profile.weights, strict=True):
            voicing = available.get(name)
            if voicing is None:
                continue
            parts.append((np.asarray(voicing, dtype=np.float32), weight))
        if not parts:
            blend = profile.names[0]
        else:
            total = sum(weight for _, weight in parts)
            blended = sum(array * weight for array, weight in parts) / total
            blend = blended.astype(np.float32)
        self._blends[key] = blend
        return blend

    async def synthesise(self, text: str, persona: str) -> AudioClip | None:
        """Render one sentence. Returns None when speech is unavailable."""
        if not self.available:
            return None
        spoken = " ".join(strip_markup(text).split())
        if not spoken:
            return None
        try:
            kokoro = await self._ensure()
            profile = VOICES.get(persona, VOICES["skeptic"])
            voice = self._voice(persona)
            samples, rate = await asyncio.to_thread(
                kokoro.create,
                spoken,
                voice=voice,
                speed=profile.speed,
                lang=profile.lang,
            )
            data = wav_bytes(samples, rate)
            duration_ms = int(round(len(samples) / rate * 1000)) if rate else 0
            return AudioClip(data=data, text=spoken, sample_rate=rate, duration_ms=duration_ms)
        except Exception as error:  # noqa: BLE001 - speech must never break a turn
            # One bad sentence must not switch off speech for the whole process:
            # a later clip may still render, and the browser fallback remains.
            logger.warning("Kokoro synthesis failed (%s); continuing without audio.", error)
            return None


class SilentEngine:
    """The 'no TTS' configuration: every sentence returns None, and the client speaks."""

    available = False
    label = "none"
    batch = False

    async def synthesise(self, text: str, persona: str) -> AudioClip | None:
        return None


class GroqEngine:
    """Hosted Orpheus speech, in 200-character requests.

    ``batch`` tells the pipeline not to ask for a clip per sentence. Orpheus
    rejects any input over 200 characters, so a reply is rendered in as few
    ≤200-character chunks as it needs. Groq's free TTS allowance is 10
    requests/minute and 100/day; per-sentence requests would waste that on a
    six-sentence reply.
    """

    batch = True

    def __init__(self) -> None:
        base = os.getenv("TTS_API_BASE", "").strip() or GROQ_BASE_URL
        key = os.getenv("TTS_API_KEY", "").strip() or os.getenv("OPENAI_API_KEY", "").strip()
        self.api_base = base.rstrip("/")
        self.api_key = key
        self.model = os.getenv("TTS_MODEL", GROQ_MODEL).strip() or GROQ_MODEL
        # Orpheus is a 200-character-per-request model. Clamp, not just default.
        requested = _int_env("TTS_MAX_CHARS", 200)
        self.max_chars = max(100, min(GROQ_INPUT_LIMIT, requested))
        self.label = "groq-orpheus"
        self.available = bool(self.api_key and self.api_base)
        self.voice_descriptions = dict(GROQ_DESCRIPTIONS)
        self._learned_limit = False
        self._voices = {
            persona: (os.getenv(f"TTS_VOICE_{persona.upper()}", "").strip() or default)
            for persona, default in GROQ_VOICES.items()
        }
        self._cache: OrderedDict[tuple[str, float, str], AudioClip] = OrderedDict()
        self._cache_limit = 12
        self._lock = asyncio.Lock()

    def _voice_name(self, persona: str) -> str:
        return self._voices.get(persona, self._voices["moderator"])

    def _speed(self, persona: str) -> float:
        return GROQ_SPEEDS.get(persona, 1.0)

    def _cache_get(self, key: tuple[str, float, str]) -> AudioClip | None:
        clip = self._cache.get(key)
        if clip is not None:
            self._cache.move_to_end(key)
        return clip

    def _cache_put(self, key: tuple[str, float, str], clip: AudioClip) -> None:
        self._cache[key] = clip
        self._cache.move_to_end(key)
        while len(self._cache) > self._cache_limit:
            self._cache.popitem(last=False)

    async def synthesise(self, text: str, persona: str) -> AudioClip | None:
        """Render one reply, or one moderator line, through Groq."""
        if not self.available:
            return None
        spoken = " ".join(strip_markup(text).split())
        if not spoken:
            return None
        voice = self._voice_name(persona)
        speed = self._speed(persona)
        key = (voice, speed, spoken)
        cached = self._cache_get(key)
        if cached is not None:
            return cached
        async with self._lock:
            # A second sentence may have asked for the same line while the first
            # request was in flight.
            cached = self._cache_get(key)
            if cached is not None:
                return cached
            if len(spoken) > self.max_chars:
                clip = await self._synthesise_long(spoken, voice, speed)
            else:
                clip = await self._request(spoken, voice, speed)
            if clip is not None:
                self._cache_put(key, clip)
            return clip

    async def _synthesise_long(
        self, text: str, voice: str, speed: float
    ) -> AudioClip | None:
        """Split an unusually long reply across a few requests and join the WAVs."""
        pieces = _split_text(text, self.max_chars)
        clips: list[AudioClip] = []
        for piece in pieces:
            clip = await self._request(piece, voice, speed)
            if clip is None:
                return None
            clips.append(clip)
        return _join_wav(clips)

    async def _request(self, text: str, voice: str, speed: float) -> AudioClip | None:
        payload = {
            "model": self.model,
            "input": text,
            "voice": voice,
            "response_format": "wav",
            "speed": speed,
        }
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        try:
            response = await _post_speech(f"{self.api_base}/audio/speech", headers, payload)
            if response.status_code == 429:
                delay = _retry_after(response)
                logger.warning("Hosted TTS is rate-limited; retrying in %.1fs.", delay)
                await asyncio.sleep(delay)
                response = await _post_speech(f"{self.api_base}/audio/speech", headers, payload)
        except httpx.TimeoutException:
            logger.warning("Hosted TTS timed out; continuing without audio.")
            return None
        except httpx.HTTPError as error:
            logger.warning("Hosted TTS is unreachable (%s); continuing without audio.", error)
            return None

        if response.status_code >= 400:
            logger.warning(
                "Hosted TTS failed (%d)%s", response.status_code, _error_detail(response)
            )
            if response.status_code in (401, 403):
                # No later turn can succeed with this key. Stop spending a
                # request per reply; the socket has already told the client to
                # use its own voice.
                self.available = False
                logger.warning("Hosted TTS disabled for this process: the API key was rejected.")
            # Providers sometimes enforce a smaller input than their docs say.
            # Learn it once, then split the same text instead of failing a turn.
            if (
                response.status_code in (400, 413)
                and not self._learned_limit
                and len(text) > GROQ_INPUT_LIMIT
            ):
                self._learned_limit = True
                self.max_chars = max(100, min(GROQ_INPUT_LIMIT, len(text) // 2))
                logger.warning(
                    "Hosted TTS rejected a %d-character input; retrying in <=%d-character chunks.",
                    len(text),
                    self.max_chars,
                )
                return await self._synthesise_long(text, voice, speed)
            return None

        if not response.content:
            logger.warning("Hosted TTS returned an empty clip; continuing without audio.")
            return None
        content_type = response.headers.get("content-type", "")
        if "application/json" in content_type:
            logger.warning("Hosted TTS returned JSON instead of audio%s.", _error_detail(response))
            return None

        sample_rate, duration_ms = wav_meta(response.content)
        return AudioClip(
            data=response.content,
            text=text,
            sample_rate=sample_rate,
            duration_ms=duration_ms,
        )


def _int_env(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        return default


def _retry_after(response: httpx.Response) -> float:
    raw = response.headers.get("retry-after", "")
    try:
        return min(20.0, max(1.0, float(raw)))
    except (TypeError, ValueError):
        return 7.0


def _error_detail(response: httpx.Response) -> str:
    try:
        body = response.json()
        if isinstance(body, dict):
            error = body.get("error")
            message = error.get("message") if isinstance(error, dict) else error
            if message:
                return f": {str(message)[:200]}"
    except (ValueError, AttributeError):
        pass
    text = (response.text or "").strip()
    return f": {text[:200]}" if text else ""


def _join_wav(clips: list[AudioClip]) -> AudioClip | None:
    """Join same-format WAV clips into one, preserving the caption text."""
    if not clips:
        return None
    if len(clips) == 1:
        return clips[0]
    try:
        output = io.BytesIO()
        with wave.open(output, "wb") as merged:
            with wave.open(io.BytesIO(clips[0].data), "rb") as first:
                merged.setnchannels(first.getnchannels())
                merged.setsampwidth(first.getsampwidth())
                merged.setframerate(first.getframerate())
            for clip in clips:
                with wave.open(io.BytesIO(clip.data), "rb") as source:
                    merged.writeframes(source.readframes(source.getnframes()))
        data = output.getvalue()
        sample_rate, duration_ms = wav_meta(data)
        return AudioClip(
            data=data,
            text=" ".join(clip.text for clip in clips),
            sample_rate=sample_rate,
            duration_ms=duration_ms,
        )
    except (wave.Error, EOFError) as error:
        logger.warning("Hosted TTS clips could not be joined (%s).", error)
        return None


def build_engine() -> SpeechEngine:
    """The engine for this process, honouring VOICE_TTS."""
    mode = os.getenv("VOICE_TTS", "auto").strip().lower()
    if mode in ("off", "none", "0", "false"):
        logger.info("Voice synthesis disabled by VOICE_TTS=%s", mode)
        return SilentEngine()
    if mode in ("groq", "orpheus", "hosted", "openai"):
        hosted = GroqEngine()
        if hosted.available:
            logger.info("Voice synthesis uses hosted Groq Orpheus (%s).", hosted.model)
            return hosted
        logger.warning(
            "VOICE_TTS=%s needs OPENAI_API_KEY or TTS_API_KEY; using browser speech.",
            mode,
        )
        return SilentEngine()
    kokoro = KokoroEngine()
    if kokoro.available:
        return kokoro
    if mode not in ("kokoro",):
        hosted = GroqEngine()
        configured = bool(os.getenv("TTS_API_KEY", "").strip()) or (
            "groq" in os.getenv("OPENAI_BASE_URL", "").lower()
            and bool(os.getenv("OPENAI_API_KEY", "").strip())
        )
        if hosted.available and configured:
            logger.info(
                "Kokoro weights are absent; using hosted Groq Orpheus (%s).",
                hosted.model,
            )
            return hosted
    logger.info("No server speech engine is available; the browser will speak.")
    return SilentEngine()
