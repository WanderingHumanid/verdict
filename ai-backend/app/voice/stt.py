"""Transcription for voice turns, on top of the shared Parakeet recognizer.

The voice path and the presentation-upload path decode with the same model
(`app.speech.decode_local_audio`): one sherpa-onnx recognizer per process
instead of a second checkpoint. What the voice path adds is the shape the
pipeline needs:

* word-level timestamps, so the delivery signals can measure pauses between
  words rather than between segments;
* `duration`, the last word's end, for the recognition gate's length checks.

Parakeet reports no per-token confidence, so `no_speech_prob`/`avg_logprob`
are always None here. The recognition gate treats None as "no signal" and
leans on its remaining checks — the browser's Silero VAD already dropped
non-speech, and the gate still enforces minimum duration/word count and the
silence-hallucination list (`voice/recognition.py`).
"""

import asyncio
import logging
import os

from .. import speech as _speech
from ..speech import (
    PARAKEET_MODEL_ID,
    AudioValidationError,
    TranscriptionTimeoutError,
    probe_duration,
    validate_audio,
)

logger = logging.getLogger(__name__)

# A voice turn is conversational but can still run long. The cap is generous
# enough for a thoughtful opening case, and the shared audio error type lets
# the socket report a recoverable validation failure rather than an outage.
MAX_UTTERANCE_SEC = max(5, int(os.getenv("VOICE_MAX_SEC", "120")))
MAX_VOICE_TRANSCRIBE_SEC = max(5, int(os.getenv("VOICE_TRANSCRIBE_SEC", "30")))


def voice_model_name() -> str:
    if _speech.STT_PROVIDER == "deepgram":
        return "nova-3"
    return PARAKEET_MODEL_ID


def _pack(segments: list[dict]) -> dict:
    text = " ".join(
        str(segment["text"]) for segment in segments if str(segment.get("text") or "").strip()
    ).strip()
    words: list[dict] = []
    for segment in segments:
        segment_words = segment.get("words") or []
        if segment_words:
            words.extend(segment_words)
        elif str(segment.get("text") or "").strip():
            # Word spans can be absent on a very short clip; one span still
            # lets the delivery signals measure pace.
            words.append(
                {
                    "text": str(segment["text"]),
                    "start": float(segment["start"]),
                    "end": float(segment["end"]),
                }
            )
    duration = max((float(word["end"]) for word in words), default=0.0)
    return {
        "text": text,
        "words": words,
        # Parakeet has no Whisper-style confidence; None skips those gate
        # checks instead of inventing values (see module docstring).
        "no_speech_prob": None,
        "avg_logprob": None,
        "duration": duration,
    }


async def transcribe_utterance(
    data: bytes,
    *,
    filename: str = "utterance.wav",
    content_type: str = "audio/wav",
) -> dict:
    """Transcribe one learner utterance, keeping its word spans."""
    validate_audio(filename, content_type, data)
    known = probe_duration(data)
    if known is not None and known > MAX_UTTERANCE_SEC:
        raise AudioValidationError(
            f"That turn is {known:.0f}s long. Keep spoken turns under {MAX_UTTERANCE_SEC}s."
        )
    # In a thread: the first load initialises the recognizer, and a blocked
    # event loop drops the learner's socket mid-turn.
    try:
        segments = await asyncio.wait_for(
            _speech.deepgram_segments(data, content_type)
            if _speech.STT_PROVIDER == "deepgram"
            else asyncio.to_thread(_speech.decode_local_audio, data),
            timeout=MAX_VOICE_TRANSCRIBE_SEC,
        )
    except TimeoutError as error:
        raise TranscriptionTimeoutError(
            f"Speech recognition took longer than {MAX_VOICE_TRANSCRIBE_SEC}s."
        ) from error
    return _pack(segments)


# The browser resamples to this rate before sending; pinned here for the client.
EXPECTED_SAMPLE_RATE = 16000
