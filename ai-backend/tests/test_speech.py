"""Transcription settings are pinned here, without sherpa-onnx or Parakeet installed."""

import asyncio
import sys
import tempfile
import time
import types
from pathlib import Path

import httpx
import pytest

from app import speech

WEBM = b"\x1a\x45\xdf\xa3" + b"\x00" * 32


class _Result:
    def __init__(self, text, tokens, timestamps, durations):
        self.text = text
        self.tokens = tokens
        self.timestamps = timestamps
        self.durations = durations


class _Stream:
    def __init__(self, result):
        self.result = result
        self.accepted = []

    def accept_waveform(self, sample_rate, samples):
        self.accepted.append((sample_rate, len(samples)))


def _install_fake(
    monkeypatch,
    *,
    load_failure=None,
    result=None,
    model_dir=None,
    write_files=True,
):
    """Install a fake sherpa_onnx recognizer and a fake PCM decode seam."""
    calls = {"init": [], "decode_audio": []}
    found = result or _Result(" hello ", ["▁hello"], [0.0], [1.2])

    class FakeRecognizer:
        @classmethod
        def from_transducer(cls, **kwargs):
            calls["init"].append(kwargs)
            if load_failure is not None:
                raise load_failure
            return cls()

        def create_stream(self):
            return _Stream(found)

        def decode_stream(self, stream):
            stream.result = found

    module = types.ModuleType("sherpa_onnx")
    module.OfflineRecognizer = FakeRecognizer
    monkeypatch.setitem(sys.modules, "sherpa_onnx", module)
    monkeypatch.setattr(speech, "_recognizer", None)

    directory = Path(model_dir) if model_dir else Path(tempfile.mkdtemp())
    if write_files:
        directory.mkdir(parents=True, exist_ok=True)
        for name in speech.PARAKEET_FILES:
            (directory / name).write_bytes(b"model")
    monkeypatch.setattr(speech, "STT_MODEL_DIR", str(directory))

    def fake_decode_audio(data):
        calls["decode_audio"].append(data)
        return [0.0] * (16000 * 2)

    monkeypatch.setattr(speech, "_decode_audio", fake_decode_audio)
    return calls


def _configure(monkeypatch, **overrides):
    settings = {
        "STT_LANGUAGE": "en",
        "STT_NUM_THREADS": 2,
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


def test_hosted_auto_language_omits_the_language_field(monkeypatch):
    _configure_hosted(monkeypatch, STT_LANGUAGE="auto")
    _install_fake(monkeypatch)
    seen: dict[str, object] = {}

    async def fake_post(_url, _headers, form, _files):
        seen["form"] = form
        return httpx.Response(200, json={"text": "hello", "duration": 1.0})

    monkeypatch.setattr(speech, "_post_transcription", fake_post)
    asyncio.run(speech.transcribe_audio(WEBM, "closing.webm", "audio/webm"))

    assert "language" not in seen["form"]


def test_a_hosted_endpoint_makes_transcription_available_without_the_extra(monkeypatch):
    _configure_hosted(monkeypatch)
    monkeypatch.setattr(speech.importlib.util, "find_spec", lambda name: None)

    assert speech.transcription_available() is True


def test_a_hosted_endpoint_needs_a_key(monkeypatch):
    _configure_hosted(monkeypatch, STT_API_KEY="")
    monkeypatch.setenv("OPENAI_API_KEY", "")
    monkeypatch.setattr(speech.importlib.util, "find_spec", lambda name: None)

    assert speech.transcription_available() is False


def test_local_transcription_loads_parakeet_int8_and_keeps_word_times(monkeypatch):
    _configure(monkeypatch)
    calls = _install_fake(
        monkeypatch,
        result=_Result(
            "Hello brave world.",
            [" Hello", " brave", " world", "."],
            [0.0, 0.5, 0.9, 1.3],
            [0.4, 0.3, 0.3, 0.2],
        ),
    )

    segments = asyncio.run(speech.transcribe_audio(WEBM, "talk.webm", "audio/webm"))

    assert len(calls["init"]) == 1
    kwargs = calls["init"][0]
    assert kwargs["encoder"].endswith("encoder.int8.onnx")
    assert kwargs["decoder"].endswith("decoder.int8.onnx")
    assert kwargs["joiner"].endswith("joiner.int8.onnx")
    assert kwargs["tokens"].endswith("tokens.txt")
    assert kwargs["model_type"] == "nemo_transducer"
    assert kwargs["provider"] == "cpu"
    assert kwargs["num_threads"] == 2
    assert calls["decode_audio"] == [WEBM]
    assert segments == [{"text": "Hello brave world.", "start": 0.0, "end": 1.5}]


def test_local_transcription_without_timestamps_spreads_words_evenly(monkeypatch):
    _configure(monkeypatch)
    _install_fake(
        monkeypatch,
        result=_Result("one two", [" one", " two"], [], []),
    )

    segments = asyncio.run(speech.transcribe_audio(WEBM, "talk.webm", "audio/webm"))

    assert segments == [{"text": "one two", "start": 0.0, "end": 2.0}]


def test_missing_model_files_surface_a_readable_error(monkeypatch):
    _configure(monkeypatch)
    empty = Path(tempfile.mkdtemp())
    _install_fake(monkeypatch, model_dir=empty, write_files=False)

    with pytest.raises(speech.TranscriptionUnavailableError, match="Parakeet model files"):
        asyncio.run(speech.transcribe_audio(WEBM, "talk.webm", "audio/webm"))


def test_a_recognizer_load_failure_surfaces_a_readable_error(monkeypatch):
    _configure(monkeypatch)
    _install_fake(monkeypatch, load_failure=RuntimeError("bad onnx graph"))

    with pytest.raises(speech.TranscriptionUnavailableError, match="could not be loaded"):
        asyncio.run(speech.transcribe_audio(WEBM, "talk.webm", "audio/webm"))


def test_a_missing_sherpa_onnx_points_at_the_stt_group(monkeypatch):
    _configure(monkeypatch)
    monkeypatch.setattr(speech, "_recognizer", None)
    monkeypatch.setitem(sys.modules, "sherpa_onnx", None)

    with pytest.raises(speech.TranscriptionUnavailableError, match=r"uv sync --group stt"):
        asyncio.run(speech.transcribe_audio(WEBM, "talk.webm", "audio/webm"))


def test_transcription_availability_needs_the_package_and_the_files(monkeypatch):
    _configure(monkeypatch)
    monkeypatch.setattr(speech, "parakeet_files_present", lambda _dir=None: True)
    monkeypatch.setattr(speech.importlib.util, "find_spec", lambda name: object())
    assert speech.transcription_available() is True

    monkeypatch.setattr(speech, "parakeet_files_present", lambda _dir=None: False)
    assert speech.transcription_available() is False

    monkeypatch.setattr(speech.importlib.util, "find_spec", lambda name: None)
    assert speech.transcription_available() is False


def test_transcription_availability_is_false_when_the_import_fails(monkeypatch):
    _configure(monkeypatch)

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
    assert calls["decode_audio"] == []


def test_a_known_duration_is_probed_without_decoding(monkeypatch):
    _configure(monkeypatch)
    calls = _install_fake(monkeypatch)
    seen: list[bytes] = []
    monkeypatch.setattr(speech, "probe_duration", lambda data: seen.append(data) or 42.0)

    asyncio.run(speech.transcribe_audio(WEBM, "talk.webm", "audio/webm"))

    assert seen == [WEBM]
    assert len(calls["init"]) == 1


def test_duration_probing_returns_none_for_unknown_data():
    assert speech.probe_duration(b"not audio at all") is None


def test_decoding_that_runs_over_budget_is_stopped(monkeypatch):
    _configure(monkeypatch)
    _install_fake(monkeypatch)
    monkeypatch.setattr(speech, "MAX_TRANSCRIBE_SEC", 0.05)

    def slow_decode(*_args, **_kwargs):
        time.sleep(0.3)
        return []

    monkeypatch.setattr(speech, "decode_local_audio", slow_decode)

    with pytest.raises(speech.TranscriptionTimeoutError, match="longer than"):
        asyncio.run(speech.transcribe_audio(WEBM, "talk.webm", "audio/webm"))


def test_words_group_sentencepiece_tokens_and_attach_punctuation():
    words = speech._words_from_tokens(
        [" Hello", " brave", " world", "."],
        [0.0, 0.5, 0.9, 1.3],
        [0.4, 0.3, 0.3, 0.2],
        offset_sec=0.0,
        chunk_end_sec=2.0,
    )

    assert words == [
        {"text": "Hello", "start": 0.0, "end": 0.5},
        {"text": "brave", "start": 0.5, "end": 0.9},
        {"text": "world.", "start": 0.9, "end": 1.5},
    ]


def test_silence_splitting_cuts_at_silence_and_caps_length():
    rate = 16000
    loud = [0.5] * (rate * 12)
    quiet = [0.0] * (rate * 2)
    samples = loud + quiet + loud + quiet + loud  # 38 s, silences at 12s and 26s

    ranges = speech._split_at_silences(samples, rate)

    assert ranges[0][0] == 0
    assert ranges[-1][1] == len(samples)
    assert all(end - start <= int(speech.MAX_CHUNK_SEC * rate) for start, end in ranges)
    # Every cut lands inside a quiet stretch, never through loud audio.
    for _start, end in ranges[:-1]:
        assert samples[end - 1] == 0.0 and samples[end] == 0.0


def test_silence_splitting_hard_cuts_speech_with_no_silence():
    rate = 16000
    samples = [0.5] * (rate * 45)

    ranges = speech._split_at_silences(samples, rate)

    assert ranges[0] == (0, int(speech.MAX_CHUNK_SEC * rate))
    assert ranges[-1][1] == len(samples)
    assert all(end - start <= int(speech.MAX_CHUNK_SEC * rate) for start, end in ranges)


def test_silence_splitting_keeps_short_clips_whole():
    samples = [0.5] * 16000
    assert speech._split_at_silences(samples) == [(0, 16000)]
    assert speech._split_at_silences([]) == []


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
