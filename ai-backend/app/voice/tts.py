"""Speech synthesis: Kokoro on the laptop, optional Pocket and hosted voices.

Why in process: the laptop GPU is 6 GB and shared with the 4B debate model. A
second GPU resident would push the LLM into system memory, so speech runs on the
CPU. Kokoro uses a fixed speaker embedding for each persona across turns.
Kokoro uses ONNX Runtime and an English phonemizer. Pocket shares STT's sherpa runtime.

A free deployment may still prefer the hosted path. ``VOICE_TTS=groq`` uses the
same Groq key as the debate model and Groq's hosted Orpheus voices. A hosted
engine is *batched*: the pipeline renders the reply in as few requests as the
model allows, because Groq's free TTS allowance is counted in requests.

The engine is optional. If no weights or hosted key are available, ``available``
is False and the browser falls back to its own ``speechSynthesis``; the debate
still works, it is just silent on the server.
"""

import asyncio
import io
import logging
import os
import re
import threading
import time
import wave
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import httpx

from .. import cloud
from .cpu import performance_cores, speech_worker

logger = logging.getLogger(__name__)

DEFAULT_MODEL_DIR = "models/sherpa-onnx-pocket-tts-int8-2026-01-26"
KOKORO_DIR = Path(__file__).resolve().parents[2] / "models/kokoro"


@dataclass(frozen=True)
class KokoroProfile:
    blend: tuple[tuple[str, float], ...]
    speed: float
    lang: str = "en-us"


# Original v1.0 voice mixes. Blend the speaker embeddings before inference.
KOKORO_VOICES = {
    "strategist": KokoroProfile((("am_michael", 0.7), ("am_onyx", 0.3)), 0.94),
    "skeptic": KokoroProfile((("af_heart", 0.65), ("af_nicole", 0.35)), 1.08),
    "diplomat": KokoroProfile((("bf_emma", 0.7), ("bf_isabella", 0.3)), 0.90, "en-gb"),
    "moderator": KokoroProfile((("am_puck", 1.0),), 1.0),
}
# The sherpa-onnx Pocket TTS int8 package layout (see docs/VOICE.md for the
# download). Reference voices live beside the model: ``voices/<name>.wav``
# downloads from kyutai/tts-voices, or the package's own ``test_wavs/``.
POCKET_MODEL_FILES = (
    "lm_flow.int8.onnx",
    "lm_main.int8.onnx",
    "encoder.onnx",
    "decoder.int8.onnx",
    "text_conditioner.onnx",
    "vocab.json",
    "token_scores.json",
)


@dataclass(frozen=True)
class VoiceProfile:
    """A persona's speaking identity: a Pocket reference voice and a pace.

    ``voice`` names the reference recording (``voices/<voice>.wav``) the
    persona is cloned from; ``POCKET_VOICE_<PERSONA>`` overrides it with a
    path or another voice name.
    """

    voice: str
    speed: float
    description: str
    seed: int


# Speeds differ so the three opponents are separable even when the words are
# not visible. Default reference voices are Kyutai's preset catalogue names
# (michael/eve/mary/paul in kyutai/tts-voices).
VOICES: dict[str, VoiceProfile] = {
    "strategist": VoiceProfile("michael", 0.94, "lower, even, deliberate", 360),
    "skeptic": VoiceProfile("eve", 1.08, "brighter and quicker", 361),
    "diplomat": VoiceProfile("mary", 0.9, "unhurried and warm", 333),
    "moderator": VoiceProfile("paul", 1.0, "neutral announcer", 259),
}
# Last-resort reference recordings shipped inside the sherpa-onnx package.
_FALLBACK_REFERENCE = {
    "strategist": "test_wavs/sample_fr_hibiki_crepes.wav",
    "skeptic": "test_wavs/loona.wav",
    "diplomat": "test_wavs/bria.wav",
    "moderator": "test_wavs/loona.wav",
}

# Groq's hosted Orpheus voices. One voice per persona keeps the three opponents
# separable by timbre, not only by their words; speed is the same cue Pocket uses.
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
    render_ms: int = 0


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


def _read_reference_wav(path: Path) -> tuple[list[float], int]:
    """Decode a reference voice recording to mono float samples + sample rate."""
    try:
        import soundfile as sf

        samples, rate = sf.read(str(path), dtype="float32", always_2d=True)
        return [float(value) for value in samples[:, 0]], int(rate)
    except ImportError:
        pass
    with wave.open(str(path), "rb") as handle:
        rate = handle.getframerate()
        frames = handle.getnframes()
        width = handle.getsampwidth()
        channels = handle.getnchannels()
        raw = handle.readframes(frames)
    if width == 2:
        values = [
            int.from_bytes(raw[i : i + 2], "little", signed=True) / 32768.0
            for i in range(0, len(raw), 2)
        ]
    elif width == 4:
        values = [
            int.from_bytes(raw[i : i + 4], "little", signed=True) / 2147483648.0
            for i in range(0, len(raw), 4)
        ]
    else:
        raise ValueError(f"unsupported reference wav sample width {width}")
    if channels > 1:
        values = values[::channels]
    return values, rate


class KokoroEngine:
    """One lazy CPU session shared by openers, dialogue and announcements."""

    label = "kokoro-82m-cpu"

    def __init__(self) -> None:
        self.directory = Path(os.getenv("KOKORO_TTS_DIR", "").strip() or KOKORO_DIR)
        self.model = Path(
            os.getenv("KOKORO_MODEL", "").strip() or self.directory / "kokoro-v1.0.onnx"
        )
        self.voices = Path(
            os.getenv("KOKORO_VOICES", "").strip() or self.directory / "voices-v1.0.bin"
        )
        self.available = self.model.is_file() and self.voices.is_file()
        self.voice_descriptions = {
            key: " + ".join(name for name, _ in profile.blend) + " — " + VOICES[key].description
            for key, profile in KOKORO_VOICES.items()
        }
        self._tts = None
        self._blends = {}
        self._lock = threading.Lock()

    def _load_sync(self):
        import onnxruntime as ort
        from kokoro_onnx import Kokoro

        # Use eSpeak phonemization via kokoro-onnx. The sherpa 2.x lexicon
        # path silently drops unknown words, including common English plurals.
        options = ort.SessionOptions()
        options.intra_op_num_threads = max(1, _int_env("KOKORO_NUM_THREADS", 2))
        options.inter_op_num_threads = 1
        cores = performance_cores()
        if 1 < options.intra_op_num_threads <= len(cores):
            # ONNX Runtime takes one-based IDs for each additional worker.
            pool = ",".join(str(cpu + 1) for cpu in cores)
            options.add_session_config_entry(
                "session.intra_op_thread_affinities",
                ";".join([pool] * (options.intra_op_num_threads - 1)),
            )
        session = ort.InferenceSession(
            str(self.model), sess_options=options, providers=["CPUExecutionProvider"]
        )
        return Kokoro.from_session(session, str(self.voices))

    def warm(self) -> None:
        """Load the shared session off the request path without generating a clip."""
        with self._lock, speech_worker():
            if self.available and self._tts is None:
                self._tts = self._load_sync()

    def _render_sync(self, spoken: str, persona: str) -> AudioClip | None:
        profile = KOKORO_VOICES.get(persona, KOKORO_VOICES["skeptic"])
        # Keep ownership on the worker if the learner interrupts playback.
        with self._lock, speech_worker():
            if self._tts is None:
                self._tts = self._load_sync()
            if profile not in self._blends:
                self._blends[profile] = sum(
                    self._tts.voices[name] * weight for name, weight in profile.blend
                ).astype("float32")
            # Only time inference. Cold loading and waiting for the shared
            # session do not predict how fast the next sentence will render.
            started = time.perf_counter()
            samples, rate = self._tts.create(
                spoken, voice=self._blends[profile], speed=profile.speed, lang=profile.lang
            )
            render_ms = round((time.perf_counter() - started) * 1000)
        if not rate or not len(samples):
            return None
        return AudioClip(
            wav_bytes(samples, rate), spoken, rate, round(len(samples) * 1000 / rate), render_ms
        )

    async def synthesise(self, text: str, persona: str) -> AudioClip | None:
        spoken = " ".join(strip_markup(text).split())
        if not self.available or not spoken:
            return None
        try:
            return await asyncio.to_thread(self._render_sync, spoken, persona)
        except Exception as error:  # noqa: BLE001 - preserve browser fallback
            logger.warning("Kokoro synthesis failed (%s)", error)
            return None


class PocketEngine:
    """Lazy, single-flight Pocket TTS wrapper (sherpa-onnx). One model per process.

    Each persona is cloned from a reference recording: ``POCKET_VOICE_<PERSONA>``
    (a wav path or a voice name under ``voices/``) wins, then the persona's
    default ``voices/<name>.wav``, then the package's bundled ``test_wavs/``.
    A persona with no resolvable reference simply returns None for that clip.
    """

    batch = False

    def __init__(
        self,
        model_dir: str | None = None,
        *,
        enabled: bool = True,
    ) -> None:
        self.model_dir = (
            model_dir or os.getenv("POCKET_TTS_DIR", "").strip() or DEFAULT_MODEL_DIR
        )
        self._enabled = enabled
        self._tts = None
        self._lock = asyncio.Lock()
        self._configs = {}
        self._render_lock = threading.Lock()
        self._num_steps = _int_env("POCKET_NUM_STEPS", 5)
        self.label = "pocket-tts-cpu"
        self.available = enabled and self._files_present()
        self.voice_descriptions = {
            persona: f"{profile.voice} — {profile.description}"
            for persona, profile in VOICES.items()
        }

    def _files_present(self) -> bool:
        directory = Path(self.model_dir)
        return all((directory / name).is_file() for name in POCKET_MODEL_FILES)

    def _load_sync(self):
        import sherpa_onnx

        directory = Path(self.model_dir)
        config = sherpa_onnx.OfflineTtsConfig(
            model=sherpa_onnx.OfflineTtsModelConfig(
                pocket=sherpa_onnx.OfflineTtsPocketModelConfig(
                    lm_flow=str(directory / "lm_flow.int8.onnx"),
                    lm_main=str(directory / "lm_main.int8.onnx"),
                    encoder=str(directory / "encoder.onnx"),
                    decoder=str(directory / "decoder.int8.onnx"),
                    text_conditioner=str(directory / "text_conditioner.onnx"),
                    vocab_json=str(directory / "vocab.json"),
                    token_scores_json=str(directory / "token_scores.json"),
                ),
                debug=False,
                num_threads=_int_env("POCKET_NUM_THREADS", 2),
                provider="cpu",
            )
        )
        if not config.validate():
            raise RuntimeError(f"Pocket TTS config in {self.model_dir} did not validate")
        return sherpa_onnx.OfflineTts(config)

    async def _ensure(self):
        if self._tts is not None:
            return self._tts
        async with self._lock:
            if self._tts is None:
                self._tts = await asyncio.to_thread(self._load_sync)
                logger.info("Pocket TTS speech engine loaded from %s", self.model_dir)
        return self._tts

    def _reference_path(self, persona: str) -> Path | None:
        profile = VOICES.get(persona, VOICES["skeptic"])
        directory = Path(self.model_dir)
        override = os.getenv(f"POCKET_VOICE_{persona.upper()}", "").strip()
        candidates: list[Path] = []
        if override:
            as_path = Path(override)
            candidates.append(
                as_path if as_path.suffix == ".wav" else directory / "voices" / f"{override}.wav"
            )
        candidates.append(directory / "voices" / f"{profile.voice}.wav")
        fallback = _FALLBACK_REFERENCE.get(persona)
        if fallback:
            candidates.append(directory / fallback)
        if persona == "strategist":
            # Older installations may only have the two English samples.
            candidates.append(directory / "test_wavs/bria.wav")
        for candidate in candidates:
            if candidate.is_file():
                return candidate
        return None

    def _reference_audio(self, persona: str) -> tuple[list[float], int] | None:
        """The persona's cloned-voice reference samples, decoded once and cached."""
        path = self._reference_path(persona)
        reference = None
        if path is not None:
            try:
                reference = _read_reference_wav(path)
            except Exception as error:  # noqa: BLE001 - a bad voice file must not break a turn
                logger.warning("Pocket TTS reference voice %s unreadable (%s).", path, error)
        return reference

    def _render_sync(self, tts, spoken: str, persona: str) -> AudioClip | None:
        # One native model is shared by opener warmup and active turns. Keep
        # the lock on the worker even if a barge-in cancels the awaiting task.
        with self._render_lock:
            if persona not in self._configs:
                reference = self._reference_audio(persona)
                if reference is None:
                    logger.warning("Pocket TTS has no reference voice for %s.", persona)
                    return None
                import sherpa_onnx

                profile = VOICES.get(persona, VOICES["skeptic"])
                config = sherpa_onnx.GenerationConfig()
                config.reference_audio, config.reference_sample_rate = reference
                config.speed = profile.speed
                config.num_steps = self._num_steps
                # The same noise sequence restarts on each generate call.
                config.extra = {"seed": str(profile.seed), "temperature": "0.4"}
                self._configs[persona] = config
            audio = tts.generate(spoken, self._configs[persona])
        samples = audio.samples
        rate = int(audio.sample_rate)
        if not len(samples) or not rate:
            return None
        data = wav_bytes(samples, rate)
        return AudioClip(data, spoken, rate, round(len(samples) / rate * 1000))

    async def synthesise(self, text: str, persona: str) -> AudioClip | None:
        """Render one sentence. Returns None when speech is unavailable."""
        if not self.available:
            return None
        spoken = " ".join(strip_markup(text).split())
        if not spoken:
            return None
        try:
            tts = await self._ensure()
            return await asyncio.to_thread(self._render_sync, tts, spoken, persona)
        except Exception as error:  # noqa: BLE001 - speech must never break a turn
            # One bad sentence must not switch off speech for the whole process:
            # a later clip may still render, and the browser fallback remains.
            logger.warning("Pocket TTS synthesis failed (%s); continuing without audio.", error)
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


class DeepgramEngine:
    label = "deepgram-aura-2"
    # One request per short reply, without ten paid opener requests on connection.
    batch = True
    max_chars = 1000
    voices = {"strategist": "apollo", "skeptic": "orion", "diplomat": "thalia"}
    voice_descriptions = {k: v.title() for k, v in voices.items()}

    def __init__(self):
        self.key = os.getenv("DEEPGRAM_API_KEY", "").strip()
        self.available = bool(self.key)

    async def synthesise(self, text: str, persona: str) -> AudioClip | None:
        spoken = strip_markup(text).strip()
        if not spoken or not self.available:
            return None
        voice = self.voices.get(persona, "thalia")
        try:
            async with cloud.session() as client:
                response = await client.post(
                    "https://api.deepgram.com/v1/speak",
                    headers={"Authorization": f"Token {self.key}"},
                    params={"model": f"aura-2-{voice}-en", "encoding": "linear16",
                            "container": "wav", "sample_rate": 24000},
                    json={"text": spoken},
                    timeout=12,
                )
            response.raise_for_status()
            if response.content[:4] != b"RIFF":
                return None
            # Streamed WAVs can have placeholder frame counts. Rewrap the actual PCM.
            with wave.open(io.BytesIO(response.content), "rb") as source:
                rate = source.getframerate()
                pcm = source.readframes(len(response.content))
            if not pcm:
                return None
            output = io.BytesIO()
            with wave.open(output, "wb") as dest:
                dest.setparams((1, 2, rate, 0, "NONE", ""))
                dest.writeframes(pcm)
            return AudioClip(output.getvalue(), spoken, rate, round(len(pcm) * 500 / rate))
        except (httpx.HTTPError, wave.Error, EOFError) as error:
            logger.warning("Deepgram playback unavailable: %s", error)
            return None


def build_engine() -> SpeechEngine:
    """The engine for this process, honouring VOICE_TTS."""
    mode = os.getenv("VOICE_TTS", "auto").strip().lower()
    if mode == "deepgram":
        return DeepgramEngine()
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
    if mode in ("auto", "local", "sherpa", "kokoro"):
        kokoro = KokoroEngine()
        if kokoro.available:
            return kokoro
        if mode == "kokoro":
            logger.warning("Missing Kokoro files in %s. Using browser speech.", kokoro.directory)
            return SilentEngine()
    pocket = PocketEngine()
    if pocket.available:
        return pocket
    if mode not in ("pocket", "local", "sherpa"):
        hosted = GroqEngine()
        configured = bool(os.getenv("TTS_API_KEY", "").strip()) or (
            "groq" in os.getenv("OPENAI_BASE_URL", "").lower()
            and bool(os.getenv("OPENAI_API_KEY", "").strip())
        )
        if hosted.available and configured:
            logger.info(
                "Local TTS weights are absent; using hosted Groq Orpheus (%s).",
                hosted.model,
            )
            return hosted
    logger.info("No server speech engine is available; the browser will speak.")
    return SilentEngine()
