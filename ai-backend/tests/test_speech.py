"""Transcription settings are pinned here, without faster-whisper installed."""

import asyncio
import sys
import time
import types

import httpx
import pytest

from app import speech

WEBM = b"\x1a\x45\xdf\xa3" + b"\x00" * 32


class _Segment:
    def __init__(self, text: str, start: float, end: float) -> None:
        self.text = text
        self.start = start
        self.end = end


def _install_fake(monkeypatch, *, failures=None, transcribe_failures=None, segments=None):
    calls = {"init": [], "transcribe": []}
    errors = failures or {}
    decode_errors = transcribe_failures or {}

    class FakeWhisperModel:
        def __init__(self, model, device, compute_type):
            calls["init"].append((model, device, compute_type))
            self.device = device
            error = errors.get(device)
            if error is not None:
                raise error

        def transcribe(self, _stream, **kwargs):
            calls["transcribe"].append(kwargs)
            error = decode_errors.get(self.device)
            if error is not None:
                raise error
            found = segments or [(" hello ", 0.0, 1.2)]
            return (_Segment(*item) for item in found), object()

    module = types.ModuleType("faster_whisper")
    module.WhisperModel = FakeWhisperModel
    monkeypatch.setitem(sys.modules, "faster_whisper", module)
    monkeypatch.setattr(speech, "_model", None)
    return calls


def _configure(monkeypatch, **overrides):
    settings = {
        "STT_MODEL": "distil-large-v3.5",
        "STT_DEVICE": "cpu",
        "STT_COMPUTE_TYPE": "",
        "STT_LANGUAGE": "en",
        "STT_BEAM_SIZE": 5,
        "STT_VAD": False,
        "STT_PROVIDER": "local",
        "STT_API_BASE": "",
        "STT_API_KEY": "",
        "STT_API_MODEL": "whisper-large-v3-turbo",
    }
    settings.update(overrides)
    for name, value in settings.items():
        monkeypatch.setattr(speech, name, value)


def _configure_hosted(monkeypatch, **overrides):
    settings = {
        "STT_PROVIDER": "hosted",
        "STT_API_BASE": "https://api.groq.com/openai/v1",
        "STT_API_KEY": "test-key",
    }
    settings.update(overrides)
    _configure(monkeypatch, **settings)


def test_hosted_transcription_uploads_audio_and_keeps_segment_times(monkeypatch):
    _configure_hosted(monkeypatch)
    calls = _install_fake(monkeypatch)
    seen: dict[str, object] = {}

    async def fake_post(url, headers, form, files):
        seen["url"] = url
        seen["headers"] = headers
        seen["form"] = form
        seen["files"] = files
        return httpx.Response(
            200,
            json={
                "text": "hello there",
                "segments": [
                    {"start": 0.2, "end": 1.4, "text": " hello "},
                    {"start": 1.4, "end": 2.9, "text": "there"},
                ],
            },
        )

    monkeypatch.setattr(speech, "_post_transcription", fake_post)

    segments = asyncio.run(speech.transcribe_audio(WEBM, "closing.webm", "audio/webm"))

    assert seen["url"] == "https://api.groq.com/openai/v1/audio/transcriptions"
    assert seen["headers"] == {"Authorization": "Bearer test-key"}
    assert seen["form"]["model"] == "whisper-large-v3-turbo"
    assert seen["form"]["response_format"] == "verbose_json"
    assert seen["form"]["language"] == "en"
    assert seen["files"]["file"][0] == "closing.webm"
    assert segments == [
        {"text": "hello", "start": 0.2, "end": 1.4},
        {"text": "there", "start": 1.4, "end": 2.9},
    ]
    # The local model must not load on a hosted deployment.
    assert calls["init"] == []


def test_hosted_transcription_reports_rate_limits_and_bad_keys(monkeypatch):
    _configure_hosted(monkeypatch)

    async def limited(*_args, **_kwargs):
        return httpx.Response(429, json={"error": {"message": "rate limit"}})

    monkeypatch.setattr(speech, "_post_transcription", limited)
    with pytest.raises(speech.TranscriptionUnavailableError, match="rate-limited"):
        asyncio.run(speech.transcribe_audio(WEBM, "closing.webm", "audio/webm"))

    async def rejected(*_args, **_kwargs):
        return httpx.Response(401, json={"error": {"message": "bad key"}})

    monkeypatch.setattr(speech, "_post_transcription", rejected)
    with pytest.raises(speech.TranscriptionUnavailableError, match="STT_API_KEY"):
        asyncio.run(speech.transcribe_audio(WEBM, "closing.webm", "audio/webm"))


def test_hosted_transcription_falls_back_to_plain_text(monkeypatch):
    _configure_hosted(monkeypatch)

    async def fake_post(*_args, **_kwargs):
        return httpx.Response(200, json={"text": " a closing thought ", "duration": 12.5})

    monkeypatch.setattr(speech, "_post_transcription", fake_post)

    segments = asyncio.run(speech.transcribe_audio(WEBM, "closing.webm", "audio/webm"))

    assert segments == [{"text": "a closing thought", "start": 0.0, "end": 12.5}]


def test_a_hosted_endpoint_makes_transcription_available_without_the_extra(monkeypatch):
    _configure_hosted(monkeypatch)
    monkeypatch.setattr(speech.importlib.util, "find_spec", lambda name: None)

    assert speech.transcription_available() is True


def test_a_hosted_endpoint_needs_a_key(monkeypatch):
    _configure_hosted(monkeypatch, STT_API_KEY="")
    monkeypatch.setenv("OPENAI_API_KEY", "")
    monkeypatch.setattr(speech.importlib.util, "find_spec", lambda name: None)

    assert speech.transcription_available() is False


def test_transcription_uses_the_configured_model_and_decoding_options(monkeypatch):
    _configure(monkeypatch)
    calls = _install_fake(monkeypatch)

    segments = asyncio.run(speech.transcribe_audio(WEBM, "talk.webm", "audio/webm"))

    assert calls["init"] == [("distil-large-v3.5", "cpu", "int8")]
    options = calls["transcribe"][0]
    assert options["beam_size"] == 5
    assert options["language"] == "en"
    assert options["condition_on_previous_text"] is False
    assert options["vad_filter"] is False
    assert segments == [{"text": "hello", "start": 0.0, "end": 1.2}]


def test_auto_language_lets_whisper_detect(monkeypatch):
    _configure(monkeypatch, STT_LANGUAGE="auto")
    calls = _install_fake(monkeypatch)

    asyncio.run(speech.transcribe_audio(WEBM, "talk.webm", "audio/webm"))

    assert calls["transcribe"][0]["language"] is None


def test_cuda_uses_float16_and_falls_back_to_cpu(monkeypatch):
    _configure(monkeypatch, STT_DEVICE="cuda")
    calls = _install_fake(monkeypatch, failures={"cuda": RuntimeError("missing cuBLAS")})

    asyncio.run(speech.transcribe_audio(WEBM, "talk.webm", "audio/webm"))

    assert calls["init"] == [
        ("distil-large-v3.5", "cuda", "float16"),
        ("distil-large-v3.5", "cpu", "int8"),
    ]


def test_an_explicit_compute_type_overrides_the_device_default(monkeypatch):
    _configure(monkeypatch, STT_DEVICE="cuda", STT_COMPUTE_TYPE="int8_float16")
    calls = _install_fake(monkeypatch)

    asyncio.run(speech.transcribe_audio(WEBM, "talk.webm", "audio/webm"))

    assert calls["init"] == [("distil-large-v3.5", "cuda", "int8_float16")]


def test_an_unknown_model_surfaces_a_readable_error(monkeypatch):
    _configure(monkeypatch, STT_MODEL="not-a-model")
    _install_fake(monkeypatch, failures={"cpu": ValueError("Invalid model size")})

    with pytest.raises(speech.TranscriptionUnavailableError, match="not-a-model"):
        asyncio.run(speech.transcribe_audio(WEBM, "talk.webm", "audio/webm"))


def test_a_missing_cuda_library_retries_on_cpu(monkeypatch):
    _configure(monkeypatch, STT_DEVICE="cuda")
    calls = _install_fake(
        monkeypatch,
        transcribe_failures={"cuda": RuntimeError("Library libcublas.so.12 is not found")},
    )

    segments = asyncio.run(speech.transcribe_audio(WEBM, "talk.webm", "audio/webm"))

    assert calls["init"] == [
        ("distil-large-v3.5", "cuda", "float16"),
        ("distil-large-v3.5", "cpu", "int8"),
    ]
    assert segments == [{"text": "hello", "start": 0.0, "end": 1.2}]


def test_a_missing_faster_whisper_points_at_the_speech_extra(monkeypatch):
    _configure(monkeypatch)
    monkeypatch.setattr(speech, "_model", None)
    monkeypatch.setitem(sys.modules, "faster_whisper", None)

    with pytest.raises(speech.TranscriptionUnavailableError, match=r"uv sync --group stt"):
        asyncio.run(speech.transcribe_audio(WEBM, "talk.webm", "audio/webm"))


def test_transcription_availability_follows_the_installed_extra(monkeypatch):
    monkeypatch.setattr(speech.importlib.util, "find_spec", lambda name: object())
    assert speech.transcription_available() is True

    monkeypatch.setattr(speech.importlib.util, "find_spec", lambda name: None)
    assert speech.transcription_available() is False


def test_transcription_availability_is_false_when_the_import_fails(monkeypatch):
    def missing(name):
        raise ModuleNotFoundError(name)

    monkeypatch.setattr(speech.importlib.util, "find_spec", missing)
    assert speech.transcription_available() is False


def test_a_long_recording_is_rejected_before_the_model_loads(monkeypatch):
    _configure(monkeypatch)
    calls = _install_fake(monkeypatch)
    monkeypatch.setattr(speech, "probe_duration", lambda _data: 240.0)

    with pytest.raises(speech.AudioValidationError, match="over 180s"):
        asyncio.run(speech.transcribe_audio(WEBM, "talk.webm", "audio/webm"))

    assert calls["init"] == []
    assert calls["transcribe"] == []


def test_a_known_duration_is_probed_without_decoding(monkeypatch):
    _configure(monkeypatch)
    calls = _install_fake(monkeypatch)
    seen: list[bytes] = []
    monkeypatch.setattr(speech, "probe_duration", lambda data: seen.append(data) or 42.0)

    asyncio.run(speech.transcribe_audio(WEBM, "talk.webm", "audio/webm"))

    assert seen == [WEBM]
    assert len(calls["transcribe"]) == 1


def test_duration_probing_returns_none_for_unknown_data():
    assert speech.probe_duration(b"not audio at all") is None


def test_decoding_that_runs_over_budget_is_stopped(monkeypatch):
    _configure(monkeypatch)
    _install_fake(monkeypatch)
    monkeypatch.setattr(speech, "MAX_TRANSCRIBE_SEC", 0.05)

    def slow_decode(*_args, **_kwargs):
        time.sleep(0.3)
        return []

    monkeypatch.setattr(speech, "_decode", slow_decode)

    with pytest.raises(speech.TranscriptionTimeoutError, match="longer than"):
        asyncio.run(speech.transcribe_audio(WEBM, "talk.webm", "audio/webm"))


MP4 = b"\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00" + b"\x00" * 24
RANDOM_BYTES = b"not audio at all, just text" + b"\x00" * 16


def test_safari_mp4_audio_is_accepted():
    """The ftyp box starts at byte 4; checking bytes 0-3 rejected every m4a."""
    speech.validate_audio("closing.m4a", "audio/mp4", MP4)
    assert speech._sniff_kind(MP4) == "mp4"


def test_mp4_with_a_declared_webm_type_is_still_accepted_by_sniffing():
    speech.validate_audio("closing.webm", "audio/webm", MP4)


def test_random_bytes_are_rejected_with_the_updated_hint():
    with pytest.raises(speech.AudioValidationError, match="m4a"):
        speech.validate_audio("closing.m4a", "audio/mp4", RANDOM_BYTES)
