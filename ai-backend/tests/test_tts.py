"""Speech synthesis must survive one bad sentence without disabling itself."""

import asyncio
import io
import wave

import httpx

from app.voice import tts


class _Kokoro:
    def __init__(self) -> None:
        self.voices: dict = {}
        self.calls = 0

    def create(self, text, **_kwargs):
        self.calls += 1
        if self.calls == 1:
            raise RuntimeError("one bad sentence")
        return [0.0] * 2400, 24000


def _engine(tmp_path):
    model = tmp_path / "kokoro.onnx"
    voices = tmp_path / "voices.bin"
    model.write_bytes(b"model")
    voices.write_bytes(b"voices")
    return tts.KokoroEngine(str(model), str(voices))


def _wav(duration_ms: int = 250, rate: int = 24000) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(b"\x00\x00" * int(rate * duration_ms / 1000))
    return buffer.getvalue()


def _hosted(monkeypatch, **overrides) -> tts.GroqEngine:
    monkeypatch.setenv("TTS_API_BASE", "https://api.groq.com/openai/v1")
    monkeypatch.setenv("TTS_API_KEY", "test-key")
    monkeypatch.delenv("TTS_MODEL", raising=False)
    monkeypatch.delenv("TTS_MAX_CHARS", raising=False)
    for name, value in overrides.items():
        monkeypatch.setenv(name, value)
    return tts.GroqEngine()


def test_a_failed_clip_does_not_disable_later_synthesis(tmp_path):
    engine = _engine(tmp_path)
    fake = _Kokoro()

    async def use_fake():
        return fake

    engine._ensure = use_fake
    engine._voice = lambda _persona: "voice"

    first = asyncio.run(engine.synthesise("A sentence that fails.", "skeptic"))
    second = asyncio.run(engine.synthesise("A sentence that works.", "skeptic"))

    assert first is None
    assert second is not None
    assert second.text == "A sentence that works."
    assert engine.available is True


def test_british_profiles_use_british_english():
    assert tts.VOICES["diplomat"].lang == "en-gb"
    assert tts.VOICES["strategist"].lang == "en-us"
    assert tts.VOICES["skeptic"].lang == "en-us"


def test_hosted_engine_uses_the_persona_voice_and_returns_a_clip(monkeypatch):
    engine = _hosted(monkeypatch)
    seen: dict[str, object] = {}

    async def fake_post(url, headers, payload):
        seen["url"] = url
        seen["headers"] = headers
        seen["payload"] = payload
        return httpx.Response(
            200, content=_wav(250), headers={"content-type": "audio/wav"}
        )

    monkeypatch.setattr(tts, "_post_speech", fake_post)

    clip = asyncio.run(engine.synthesise("Hello **there**.", "skeptic"))

    assert clip is not None
    assert clip.text == "Hello there."
    assert clip.sample_rate == 24000
    assert 240 <= clip.duration_ms <= 260
    assert seen["url"] == "https://api.groq.com/openai/v1/audio/speech"
    assert seen["headers"]["Authorization"] == "Bearer test-key"
    assert seen["payload"]["model"] == "canopylabs/orpheus-v1-english"
    assert seen["payload"]["input"] == "Hello there."
    assert seen["payload"]["voice"] == "hannah"
    assert seen["payload"]["response_format"] == "wav"
    assert seen["payload"]["speed"] == 1.06


def test_hosted_engine_reuses_a_cached_clip(monkeypatch):
    engine = _hosted(monkeypatch)
    calls = 0

    async def fake_post(*_args, **_kwargs):
        nonlocal calls
        calls += 1
        return httpx.Response(200, content=_wav(100), headers={"content-type": "audio/wav"})

    monkeypatch.setattr(tts, "_post_speech", fake_post)

    first = asyncio.run(engine.synthesise("A repeatable line.", "diplomat"))
    second = asyncio.run(engine.synthesise("A repeatable line.", "diplomat"))

    assert first is not None and second is not None
    assert calls == 1


def test_hosted_engine_retries_a_rate_limit_once(monkeypatch):
    engine = _hosted(monkeypatch)
    calls = 0
    monkeypatch.setattr(tts, "_retry_after", lambda _response: 0.0)

    async def fake_post(*_args, **_kwargs):
        nonlocal calls
        calls += 1
        if calls == 1:
            return httpx.Response(429, headers={"retry-after": "0"})
        return httpx.Response(200, content=_wav(100), headers={"content-type": "audio/wav"})

    monkeypatch.setattr(tts, "_post_speech", fake_post)

    assert asyncio.run(engine.synthesise("Try twice.", "strategist")) is not None
    assert calls == 2


def test_orpheus_enforces_the_200_character_cap(monkeypatch):
    assert _hosted(monkeypatch).max_chars == 200
    assert _hosted(monkeypatch, TTS_MAX_CHARS="5000").max_chars == 200
    # An explicit smaller limit is respected, not expanded.
    assert _hosted(monkeypatch, TTS_MAX_CHARS="120").max_chars == 120


def test_a_long_reply_is_sent_in_200_character_chunks(monkeypatch):
    engine = _hosted(monkeypatch)
    seen: list[str] = []

    async def fake_post(url, headers, payload):
        seen.append(payload["input"])
        return httpx.Response(200, content=_wav(100), headers={"content-type": "audio/wav"})

    monkeypatch.setattr(tts, "_post_speech", fake_post)

    text = " ".join(["argument"] * 120)
    clip = asyncio.run(engine.synthesise(text, "strategist"))

    assert clip is not None
    assert seen
    assert all(len(chunk) <= 200 for chunk in seen)
    assert " ".join(seen) == text
    assert clip.sample_rate == 24000


def test_a_missing_hosted_key_uses_the_browser(monkeypatch):
    monkeypatch.setenv("VOICE_TTS", "groq")
    monkeypatch.delenv("TTS_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)

    assert isinstance(tts.build_engine(), tts.SilentEngine)


def test_groq_is_the_automatic_fallback_when_kokoro_files_are_absent(monkeypatch, tmp_path):
    monkeypatch.setenv("VOICE_TTS", "auto")
    monkeypatch.setenv("TTS_API_KEY", "test-key")
    monkeypatch.setenv("KOKORO_MODEL", str(tmp_path / "missing.onnx"))
    monkeypatch.setenv("KOKORO_VOICES", str(tmp_path / "missing.bin"))

    engine = tts.build_engine()

    assert isinstance(engine, tts.GroqEngine)
    assert engine.batch is True
    assert tts.persona_voice_descriptions(engine)["strategist"].startswith("troy")


def test_sentences_are_grouped_without_cutting_one(monkeypatch):
    sentences = [
        "This is the first short sentence.",
        "This second sentence adds a little more detail to the reply.",
        "And this is the third.",
    ]

    groups = tts.group_sentences(sentences, 70)

    assert " ".join(groups) == " ".join(sentences)
    assert all(len(group) <= 70 for group in groups)
    assert len(groups) >= 2


def test_a_long_sentence_is_split_on_words():
    groups = tts.group_sentences(["one two three four five six seven eight nine ten"], 20)

    assert all(len(group) <= 20 for group in groups)
    assert " ".join(groups) == "one two three four five six seven eight nine ten"

