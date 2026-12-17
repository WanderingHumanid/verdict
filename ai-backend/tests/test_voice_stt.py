"""Voice-turn limits and the error type the socket can report safely."""

import asyncio

import pytest

from app import speech
from app.voice import stt

WAV = b"RIFF\x00\x00\x00\x00WAVEfmt " + b"\x00" * 64


def test_the_default_spoken_turn_limit_exceeds_the_old_45_second_cap():
    assert stt.MAX_UTTERANCE_SEC > 45


def test_an_over_length_utterance_is_a_validation_error_not_an_outage(monkeypatch):
    monkeypatch.setattr(stt, "probe_duration", lambda _data: stt.MAX_UTTERANCE_SEC + 1)

    def must_not_load():
        raise AssertionError("the model must not load for a clip that is too long")

    monkeypatch.setattr(speech, "decode_local_audio", must_not_load)

    with pytest.raises(speech.AudioValidationError, match="Keep spoken turns under"):
        asyncio.run(stt.transcribe_utterance(WAV))


def test_an_utterance_packs_words_with_no_whisper_confidence(monkeypatch):
    monkeypatch.setattr(stt, "probe_duration", lambda _data: 2.0)
    monkeypatch.setattr(
        speech,
        "decode_local_audio",
        lambda _data: [
            {
                "text": "Hello brave world.",
                "start": 0.0,
                "end": 1.5,
                "words": [
                    {"text": "Hello", "start": 0.0, "end": 0.5},
                    {"text": "brave", "start": 0.5, "end": 0.9},
                    {"text": "world.", "start": 0.9, "end": 1.5},
                ],
            }
        ],
    )

    decoded = asyncio.run(stt.transcribe_utterance(WAV))

    assert decoded["text"] == "Hello brave world."
    assert [word["text"] for word in decoded["words"]] == ["Hello", "brave", "world."]
    assert decoded["duration"] == 1.5
    # Parakeet reports no confidence: the gate checks are skipped, not invented.
    assert decoded["no_speech_prob"] is None
    assert decoded["avg_logprob"] is None
    assert stt.voice_model_name() == speech.PARAKEET_MODEL_ID
