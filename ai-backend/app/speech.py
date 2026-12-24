import asyncio
import importlib.util
import io
import logging
import math
import os
from pathlib import Path
from threading import Lock
from typing import Any

import httpx

from . import cloud

logger = logging.getLogger(__name__)


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except ValueError:
        return default


# Local transcription is Parakeet-TDT-0.6B-v3 (int8 ONNX) through sherpa-onnx.
# One shared recognizer serves both the voice-turn path and the presentation
# upload path; the model files are downloaded once (see docs/VOICE.md) and are
# never committed. STT_LANGUAGE only steers the *hosted* route below now:
# Parakeet detects the language itself across its 25 supported languages.
PARAKEET_MODEL_ID = "parakeet-tdt-0.6b-v3-int8"
STT_MODEL_DIR = (
    os.getenv("STT_MODEL_DIR", "").strip()
    or "models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8"
)
STT_NUM_THREADS = max(1, _env_int("STT_NUM_THREADS", 2))
STT_LANGUAGE = os.getenv("STT_LANGUAGE", "en").strip() or "en"
PARAKEET_FILES = (
    "encoder.int8.onnx",
    "decoder.int8.onnx",
    "joiner.int8.onnx",
    "tokens.txt",
)
# Long clips must be decoded in silence-delimited chunks: Parakeet's accuracy
# and memory both degrade badly when a whole multi-minute recording is decoded
# as one stream (see the sherpa-onnx export notes in docs/VOICE.md).
MAX_CHUNK_SEC = 20.0
MIN_SILENCE_SEC = 0.7
# Words farther apart than this start a new presentation segment, which is
# what the delivery signals measure pauses between.
SEGMENT_GAP_SEC = 0.8
# Frame RMS below this counts as silence for chunk splitting. Audio is
# gain-normalised before this runs, so an absolute floor is safe.
SILENCE_RMS = 0.012
# Hosted OpenAI-compatible transcription (Groq, OpenAI). Free deployments use
# this so a closing take never downloads a 1.5 GB model into a small instance.
STT_PROVIDER = os.getenv("STT_PROVIDER", "local").strip().lower() or "local"
STT_API_BASE = os.getenv("STT_API_BASE", "").strip().rstrip("/")
STT_API_KEY = os.getenv("STT_API_KEY", "").strip()
STT_API_MODEL = (
    os.getenv("STT_API_MODEL", "whisper-large-v3-turbo").strip()
    or "whisper-large-v3-turbo"
)
STT_API_TIMEOUT = max(30, int(os.getenv("STT_API_TIMEOUT", "180")))
MAX_AUDIO_MB = max(1, int(os.getenv("MAX_AUDIO_MB", "10")))
MAX_AUDIO_SEC = max(30, int(os.getenv("MAX_AUDIO_SEC", "180")))
MAX_TRANSCRIBE_SEC = max(30, int(os.getenv("MAX_TRANSCRIBE_SEC", "240")))
ENABLE_SER = os.getenv("ENABLE_SER", "false").strip().lower() == "true"
ALLOWED_AUDIO_TYPES = {
    "audio/webm",
    "audio/wav",
    "audio/x-wav",
    "audio/mp3",
    "audio/mpeg",
    # Safari and older iOS record MP4 audio, which reaches us as m4a.
    "audio/mp4",
    "audio/m4a",
    "audio/x-m4a",
}
_recognizer = None
_transcribe_lock = Lock()
_load_lock = Lock()


class AudioValidationError(ValueError):
    """Raised when uploaded audio fails size or type checks."""


class TranscriptionUnavailableError(RuntimeError):
    """Raised when no transcription path is configured."""


class TranscriptionTimeoutError(TranscriptionUnavailableError):
    """Raised when decoding exceeds the configured processing budget."""


def _sniff_kind(data: bytes) -> str | None:
    if data[:4] == b"\x1a\x45\xdf\xa3":
        return "webm"
    if data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        return "wav"
    if data[:3] == b"ID3" or data[:2] in (b"\xff\xfb", b"\xff\xf3", b"\xff\xf2"):
        return "mp3"
    # The ISO base media file type box starts at byte 4, after its 32-bit size.
    if data[4:8] == b"ftyp":
        return "mp4"
    return None


def validate_audio(filename: str, content_type: str, data: bytes) -> None:
    if not data:
        raise AudioValidationError("No audio was received.")
    if content_type not in ALLOWED_AUDIO_TYPES:
        raise AudioValidationError("Use webm, wav, mp3, or m4a audio.")
    if _sniff_kind(data) not in ("webm", "wav", "mp3", "mp4"):
        raise AudioValidationError(
            "That file does not look like audio. Upload webm, wav, mp3, or m4a."
        )
    limit = MAX_AUDIO_MB * 1024 * 1024
    if len(data) > limit:
        raise AudioValidationError(f"Audio is over {MAX_AUDIO_MB}MB. Trim under 3 minutes.")
    if not filename.strip():
        raise AudioValidationError("Audio needs a filename.")


def check_duration(seconds: float) -> None:
    if seconds > MAX_AUDIO_SEC:
        raise AudioValidationError(f"Audio is over {MAX_AUDIO_SEC}s. Trim and retry.")


def probe_duration(data: bytes) -> float | None:
    """Read the container duration without decoding audio; None when it is unknown."""
    try:
        import av
    except ImportError:
        return None
    try:
        with av.open(io.BytesIO(data)) as container:
            if container.duration:
                return float(container.duration) / 1_000_000
            durations = [
                float(stream.duration * stream.time_base)
                for stream in container.streams
                if stream.duration and stream.time_base
            ]
            return max(durations) if durations else None
    except (av.FFmpegError, ValueError, OSError, AttributeError):
        return None


def _hosted_base() -> str:
    return STT_API_BASE or os.getenv("OPENAI_BASE_URL", "").strip().rstrip("/")


def _hosted_key() -> str:
    return STT_API_KEY or os.getenv("OPENAI_API_KEY", "").strip()


def _hosted_configured() -> bool:
    """True when an OpenAI-compatible audio endpoint is fully configured."""
    return (
        STT_PROVIDER in {"hosted", "openai", "groq"}
        and bool(_hosted_base())
        and bool(_hosted_key())
    )


async def _post_transcription(
    url: str,
    headers: dict[str, str],
    form: dict[str, str],
    files: dict[str, tuple[str, bytes, str]],
) -> httpx.Response:
    """Single seam for the hosted upload, so tests never touch the network."""
    async with httpx.AsyncClient(timeout=STT_API_TIMEOUT) as client:
        return await client.post(url, headers=headers, data=form, files=files)


def _seconds(value: object, fallback: float = 0.0) -> float:
    try:
        return max(0.0, float(value))
    except (TypeError, ValueError):
        return fallback


async def _transcribe_hosted(
    data: bytes, filename: str, content_type: str
) -> list[dict[str, float | str]]:
    """Transcribe through an OpenAI-compatible /audio/transcriptions route."""
    form = {
        "model": STT_API_MODEL,
        "response_format": "verbose_json",
        "temperature": "0",
    }
    language = _language()
    if language:
        form["language"] = language
    files = {"file": (filename or "take.webm", data, content_type or "audio/webm")}
    try:
        response = await _post_transcription(
            f"{_hosted_base()}/audio/transcriptions",
            {"Authorization": f"Bearer {_hosted_key()}"},
            form,
            files,
        )
    except httpx.TimeoutException as error:
        raise TranscriptionTimeoutError(
            "Hosted transcription took too long. Trim the recording and try again."
        ) from error
    except httpx.HTTPError as error:
        raise TranscriptionUnavailableError(
            f"Hosted transcription is unreachable: {error}"
        ) from error

    if response.status_code in (401, 403):
        raise TranscriptionUnavailableError(
            "Hosted transcription rejected the API key. Check STT_API_KEY."
        )
    if response.status_code == 429:
        raise TranscriptionUnavailableError(
            "Hosted transcription is rate-limited right now. Wait a minute and retry."
        )
    if response.status_code >= 400:
        detail = ""
        try:
            body = response.json()
            detail = str((body.get("error") or {}).get("message") or "")[:160]
        except (ValueError, AttributeError):
            pass
        suffix = f": {detail}" if detail else ""
        raise TranscriptionUnavailableError(
            f"Hosted transcription failed ({response.status_code}){suffix}."
        )

    try:
        payload = response.json()
    except ValueError as error:
        raise TranscriptionUnavailableError(
            "Hosted transcription returned an unreadable response."
        ) from error

    segments = payload.get("segments") if isinstance(payload, dict) else None
    found: list[dict[str, float | str]] = []
    if isinstance(segments, list):
        for segment in segments:
            if not isinstance(segment, dict):
                continue
            text = str(segment.get("text") or "").strip()
            if not text:
                continue
            start = _seconds(segment.get("start"))
            end = _seconds(segment.get("end"), start)
            found.append({"text": text, "start": start, "end": end})
    if not found and isinstance(payload, dict):
        text = str(payload.get("text") or "").strip()
        if text:
            found = [
                {
                    "text": text,
                    "start": 0.0,
                    "end": _seconds(payload.get("duration")),
                }
            ]
    return found


def parakeet_files_present(model_dir: str | None = None) -> bool:
    """True when every Parakeet ONNX file is in the model directory."""
    directory = Path(model_dir or STT_MODEL_DIR)
    return all((directory / name).is_file() for name in PARAKEET_FILES)


def transcription_available() -> bool:
    """True when a hosted route or the local Parakeet engine is ready."""
    if STT_PROVIDER == "deepgram":
        return bool(os.getenv("DEEPGRAM_API_KEY", "").strip())
    if _hosted_configured():
        return True
    try:
        if importlib.util.find_spec("sherpa_onnx") is None:
            return False
    except (ImportError, ValueError):
        return False
    return parakeet_files_present()


def _language() -> str | None:
    """None lets the hosted model detect the language, as STT_LANGUAGE=auto."""
    return None if STT_LANGUAGE.lower() in ("", "auto") else STT_LANGUAGE


def load_recognizer():
    """The process-wide Parakeet recognizer, loaded lazily on first use."""
    with _load_lock:
        return _load_recognizer()


def _load_recognizer():
    global _recognizer
    if _recognizer is not None:
        return _recognizer
    try:
        import sherpa_onnx
    except ImportError as error:
        raise TranscriptionUnavailableError(
            "Transcription is unavailable. Run `uv sync --group stt` in ai-backend "
            "to install the speech packages, or rebuild the API image."
        ) from error
    if not parakeet_files_present():
        raise TranscriptionUnavailableError(
            f"Parakeet model files ({PARAKEET_MODEL_ID}) were not found in "
            f"{STT_MODEL_DIR}. Download them once (see docs/VOICE.md) or set "
            "STT_MODEL_DIR / STT_PROVIDER=hosted."
        )
    directory = Path(STT_MODEL_DIR)
    try:
        _recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
            encoder=str(directory / "encoder.int8.onnx"),
            decoder=str(directory / "decoder.int8.onnx"),
            joiner=str(directory / "joiner.int8.onnx"),
            tokens=str(directory / "tokens.txt"),
            num_threads=STT_NUM_THREADS,
            sample_rate=16000,
            decoding_method="greedy_search",
            provider="cpu",
            model_type="nemo_transducer",
            debug=False,
        )
    except (ValueError, RuntimeError, OSError) as error:
        raise TranscriptionUnavailableError(
            f"STT model '{PARAKEET_MODEL_ID}' could not be loaded: {error}"
        ) from error
    logger.info(
        "Parakeet transcription loaded from %s on CPU (%d threads).",
        STT_MODEL_DIR,
        STT_NUM_THREADS,
    )
    return _recognizer


def _decode_audio(data: bytes) -> Any:
    """Decode any accepted container (webm/wav/mp3/m4a) to 16 kHz mono float32.

    PyAV does the container work sherpa-onnx cannot: browsers record webm/m4a,
    and the recognizer only accepts raw 16 kHz samples. Quiet recordings are
    gain-normalised because Parakeet's frontend mishandles very low levels.
    """
    try:
        import av
    except ImportError as error:
        raise TranscriptionUnavailableError(
            "Audio decoding is unavailable. Run `uv sync --group stt` in "
            "ai-backend to install the speech packages, or rebuild the API image."
        ) from error
    import numpy as np

    try:
        with av.open(io.BytesIO(data)) as container:
            resampler = av.AudioResampler(format="fltp", layout="mono", rate=16000)
            chunks = []
            for frame in container.decode(audio=0):
                for resampled in resampler.resample(frame):
                    chunks.append(np.asarray(resampled.to_ndarray()).reshape(-1))
            for resampled in resampler.resample(None):
                chunks.append(np.asarray(resampled.to_ndarray()).reshape(-1))
    except (av.FFmpegError, ValueError, OSError, AttributeError) as error:
        raise TranscriptionUnavailableError(
            f"Could not decode that audio: {error}"
        ) from error
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    samples = np.concatenate(chunks).astype(np.float32)
    peak = float(np.max(np.abs(samples))) if samples.size else 0.0
    if 0.0 < peak < 0.25:
        samples = samples * min(0.9 / peak, 8.0)
    return samples


def _split_at_silences(
    samples: Any, sample_rate: int = 16000
) -> list[tuple[int, int]]:
    """Contiguous (start, end) sample ranges, cut at silences, each ≤ MAX_CHUNK_SEC.

    Cuts land in the middle of the quiet stretch so no chunk boundary clips a
    word. A range with no usable silence is hard-cut at the cap — rare, and
    still better than decoding minutes as one stream. Pure stdlib on purpose:
    the module stays importable and testable without numpy installed.
    """
    total = len(samples)
    if total == 0:
        return []
    max_samples = int(MAX_CHUNK_SEC * sample_rate)
    if total <= max_samples:
        return [(0, total)]
    frame = max(1, int(sample_rate * 0.03))
    frames = total // frame
    silent = []
    for index in range(frames):
        chunk = samples[index * frame : (index + 1) * frame]
        rms = math.sqrt(sum(float(value) * float(value) for value in chunk) / frame)
        silent.append(rms < SILENCE_RMS)
    min_silence_frames = max(1, int(MIN_SILENCE_SEC * sample_rate / frame))
    cuts: list[int] = []
    run_start: int | None = None
    for index, is_silent in enumerate(silent):
        if is_silent and run_start is None:
            run_start = index
        elif not is_silent and run_start is not None:
            if index - run_start >= min_silence_frames:
                cuts.append(((run_start + index) // 2) * frame)
            run_start = None
    ranges: list[tuple[int, int]] = []
    start = 0
    while start < total:
        limit = min(start + max_samples, total)
        if limit >= total:
            ranges.append((start, total))
            break
        usable = [cut for cut in cuts if start < cut <= limit]
        end = usable[-1] if usable else limit
        ranges.append((start, end))
        start = end
    return ranges


def _words_from_tokens(
    tokens: list[str],
    timestamps: list[float],
    durations: list[float],
    *,
    offset_sec: float,
    chunk_end_sec: float,
) -> list[dict]:
    """Group Parakeet tokens into words at the word-boundary marker.

    Parakeet tokens carry a leading space on word-initial pieces (" wor",
    "ld", ","); sentencepiece exports use "▁" instead. Either marker starts
    a word; unmarked punctuation stays attached to the word it follows. Word
    ends come from the TDT durations when sherpa reports them, else the next
    word's start.
    """
    words: list[dict] = []
    current: dict | None = None
    for index, token in enumerate(tokens):
        piece = token.lstrip(" ▁")
        if not piece or (piece.startswith("<") and piece.endswith(">")):
            continue
        start_at = timestamps[index] if index < len(timestamps) else None
        if token[:1] in (" ", "▁") or current is None:
            if current is not None:
                words.append(current)
            current = {
                "text": piece,
                "start": offset_sec + (start_at or 0.0),
                "_last_ts": index,
            }
        elif current is not None:
            current["text"] += piece
            current["_last_ts"] = index
    if current is not None:
        words.append(current)
    for index, word in enumerate(words):
        last = int(word.pop("_last_ts"))
        if index + 1 < len(words):
            end = words[index + 1]["start"]
        elif last < len(durations):
            end = offset_sec + timestamps[last] + durations[last]
        else:
            end = chunk_end_sec
        word["end"] = max(float(word["start"]) + 0.05, min(float(end), chunk_end_sec))
        word["start"] = float(word["start"])
    return [word for word in words if word["text"].strip()]


def _evenly_spaced_words(text: str, offset_sec: float, chunk_end_sec: float) -> list[dict]:
    """Fallback word timings when the recognizer reports no token timestamps."""
    pieces = text.split()
    if not pieces:
        return []
    span = max(chunk_end_sec - offset_sec, 0.0)
    step = span / len(pieces) if pieces else 0.0
    return [
        {
            "text": piece,
            "start": offset_sec + index * step,
            "end": offset_sec + (index + 1) * step,
        }
        for index, piece in enumerate(pieces)
    ]


def _segments_from_words(words: list[dict]) -> list[dict]:
    """Group words into segments, splitting at pauses longer than SEGMENT_GAP_SEC."""
    segments: list[dict] = []
    current: list[dict] = []
    for word in words:
        if current and word["start"] - current[-1]["end"] >= SEGMENT_GAP_SEC:
            segments.append(
                {
                    "text": " ".join(item["text"] for item in current),
                    "start": current[0]["start"],
                    "end": current[-1]["end"],
                    "words": current,
                }
            )
            current = []
        current.append(word)
    if current:
        segments.append(
            {
                "text": " ".join(item["text"] for item in current),
                "start": current[0]["start"],
                "end": current[-1]["end"],
                "words": current,
            }
        )
    return segments


def _decode(recognizer: Any, samples: Any, sample_rate: int = 16000) -> list[dict]:
    """Decode PCM samples into timed segments with word spans. Runs in a thread."""
    segments: list[dict] = []
    with _transcribe_lock:
        for start_sample, end_sample in _split_at_silences(samples, sample_rate):
            offset_sec = start_sample / sample_rate
            chunk_end_sec = end_sample / sample_rate
            stream = recognizer.create_stream()
            stream.accept_waveform(sample_rate, samples[start_sample:end_sample])
            recognizer.decode_stream(stream)
            result = stream.result
            text = str(getattr(result, "text", "") or "").strip()
            if not text:
                continue
            tokens = [str(token) for token in (getattr(result, "tokens", None) or [])]
            timestamps = [float(ts) for ts in (getattr(result, "timestamps", None) or [])]
            durations = [float(d) for d in (getattr(result, "durations", None) or [])]
            if tokens and len(timestamps) == len(tokens):
                words = _words_from_tokens(
                    tokens,
                    timestamps,
                    durations,
                    offset_sec=offset_sec,
                    chunk_end_sec=chunk_end_sec,
                )
            else:
                words = _evenly_spaced_words(text, offset_sec, chunk_end_sec)
            if not words:
                words = _evenly_spaced_words(text, offset_sec, chunk_end_sec)
            segments.extend(_segments_from_words(words))
    return segments


def decode_local_audio(data: bytes) -> list[dict]:
    """Decode a recorded clip with the shared Parakeet recognizer.

    Returns segments with word spans and absolute times. Raises
    TranscriptionUnavailableError when the engine or model files are missing.
    """
    recognizer = load_recognizer()
    samples = _decode_audio(data)
    return _decode(recognizer, samples)


async def deepgram_segments(data: bytes, content_type: str) -> list[dict]:
    key = os.getenv("DEEPGRAM_API_KEY", "").strip()
    if not key:
        raise TranscriptionUnavailableError("Missing DEEPGRAM_API_KEY.")
    try:
        async with cloud.session() as client:
            response = await client.post(
                "https://api.deepgram.com/v1/listen",
                headers={"Authorization": f"Token {key}", "Content-Type": content_type},
                params={"model": "nova-3", "punctuate": "true", "filler_words": "true"},
                content=data,
            )
        response.raise_for_status()
        alt = response.json()["results"]["channels"][0]["alternatives"][0]
        segments: list[dict] = []
        for item in alt["words"]:
            word = {
                "text": item.get("punctuated_word") or item["word"],
                "start": float(item["start"]),
                "end": float(item["end"]),
            }
            if not segments or (
                len(segments) < 60 and (
                    word["start"] - segments[-1]["end"] >= 0.5
                    or len(segments[-1]["words"]) >= 24
                )
            ):
                segments.append({"start": word["start"], "text": "", "words": []})
            current = segments[-1]
            current["words"].append(word)
            current["text"] = (current["text"] + " " + word["text"]).strip()
            current["end"] = word["end"]
        return segments
    except httpx.HTTPStatusError as error:
        raise TranscriptionUnavailableError(
            f"Deepgram transcription failed ({error.response.status_code})."
        ) from error
    except (httpx.HTTPError, KeyError, IndexError, TypeError, ValueError) as error:
        raise TranscriptionUnavailableError("Deepgram transcription unavailable.") from error


async def transcribe_audio(
    data: bytes,
    filename: str,
    content_type: str,
    provider_key: str | None = None,
) -> list[dict[str, float | str]]:
    validate_audio(filename, content_type, data)
    if provider_key:
        raise TranscriptionUnavailableError(
            "Hosted provider transcription is not enabled yet."
        )
    # Reject a long recording before loading the model or decoding a single frame.
    known_duration = probe_duration(data)
    if known_duration is not None:
        check_duration(known_duration)
    if STT_PROVIDER == "deepgram":
        segments = await deepgram_segments(data, content_type)
        if segments:
            check_duration(segments[-1]["end"])
        return [{k: s[k] for k in ("start", "end", "text")} for s in segments]
    if _hosted_configured():
        # A small free instance must not hold a speech model in memory.
        return await _transcribe_hosted(data, filename, content_type)
    # Loading the recognizer must not block the event loop: a voice socket
    # would miss its keepalive and drop mid-turn.
    try:
        decoded = await asyncio.wait_for(
            asyncio.to_thread(decode_local_audio, data),
            timeout=MAX_TRANSCRIBE_SEC,
        )
    except TimeoutError as error:
        raise TranscriptionTimeoutError(
            f"Transcription took longer than {MAX_TRANSCRIBE_SEC}s. "
            "Trim the recording and try again."
        ) from error
    total = max((float(segment["end"]) for segment in decoded), default=0.0)
    check_duration(total)
    return [
        {
            "text": str(segment["text"]),
            "start": float(segment["start"]),
            "end": float(segment["end"]),
        }
        for segment in decoded
        if str(segment.get("text") or "").strip()
    ]
