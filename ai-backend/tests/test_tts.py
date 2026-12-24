"""Speech synthesis must survive one bad sentence without disabling itself."""

import asyncio
import io
import sys
import types
import wave
from types import SimpleNamespace

import httpx

from app.voice import tts


class _Pocket:
    def __init__(self, *, fail_first=False) -> None:
        self.fail_first = fail_first
        self.seen: list[dict] = []

    def generate(self, text, config):
        self.seen.append(vars(config))
        if self.fail_first and len(self.seen) == 1:
            raise RuntimeError("one bad sentence")
        return SimpleNamespace(samples=[0.0] * 2400, sample_rate=24000)


def _write_wav(path, value=16384):
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(16000)
        handle.writeframes(int(value).to_bytes(2, "little", signed=True) * 1600)


def _model_dir(tmp_path):
    for name in tts.POCKET_MODEL_FILES:
        (tmp_path / name).write_bytes(b"model")
    return tmp_path


def _engine(tmp_path):
    return tts.PocketEngine(str(_model_dir(tmp_path)))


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


def test_a_failed_clip_does_not_disable_later_synthesis(tmp_path, monkeypatch):
    monkeypatch.setitem(
        sys.modules, "sherpa_onnx", SimpleNamespace(GenerationConfig=SimpleNamespace)
    )
    engine = _engine(tmp_path)
    fake = _Pocket(fail_first=True)

    async def use_fake():
        return fake

    engine._ensure = use_fake
    engine._reference_audio = lambda _persona: ([0.0] * 1600, 16000)

    first = asyncio.run(engine.synthesise("A sentence that fails.", "skeptic"))
    second = asyncio.run(engine.synthesise("A sentence that works.", "skeptic"))

    assert first is None
    assert second is not None
    assert second.text == "A sentence that works."
    assert second.sample_rate == 24000
    assert engine.available is True
    assert fake.seen[1]["speed"] == tts.VOICES["skeptic"].speed


def test_pocket_keeps_each_speaker_across_sentences_and_turns(tmp_path, monkeypatch):
    monkeypatch.setitem(
        sys.modules, "sherpa_onnx", SimpleNamespace(GenerationConfig=SimpleNamespace)
    )
    engine = _engine(tmp_path)
    fake = _Pocket()
    engine._tts = fake
    personas = ("strategist", "skeptic", "diplomat")
    for index, persona in enumerate(personas, 1):
        monkeypatch.delenv(f"POCKET_VOICE_{persona.upper()}", raising=False)
        _write_wav(tmp_path / "voices" / f"{tts.VOICES[persona].voice}.wav", value=index * 4096)

    async def speak():
        for line in ("What is the evidence?", "Consider the cost as well."):
            for persona in personas:
                assert await engine.synthesise(line, persona) is not None

    asyncio.run(speak())
    assert fake.seen[:3] == fake.seen[3:]
    assert all(fake.seen[i] is fake.seen[i + 3] for i in range(3))
    assert len({cfg["reference_audio"][0] for cfg in fake.seen}) == 3
    assert len({cfg["extra"]["seed"] for cfg in fake.seen}) == 3


def test_persona_reference_voices_resolve_in_order(tmp_path, monkeypatch):
    _model_dir(tmp_path)
    _write_wav(tmp_path / "voices" / "eve.wav")
    _write_wav(tmp_path / "test_wavs" / "bria.wav")
    override = tmp_path / "custom.wav"
    _write_wav(override)
    engine = tts.PocketEngine(str(tmp_path))

    # Default catalogue voice under voices/.
    assert engine._reference_path("skeptic") == tmp_path / "voices" / "eve.wav"
    # Env override (a wav path) wins over the default.
    monkeypatch.setenv("POCKET_VOICE_SKEPTIC", str(override))
    assert engine._reference_path("skeptic") == override
    # Env override by bare voice name resolves under voices/.
    monkeypatch.setenv("POCKET_VOICE_SKEPTIC", "vera")
    _write_wav(tmp_path / "voices" / "vera.wav")
    assert engine._reference_path("skeptic") == tmp_path / "voices" / "vera.wav"
    monkeypatch.delenv("POCKET_VOICE_SKEPTIC")
    # No catalogue file for the diplomat: the bundled test wav is the fallback.
    assert engine._reference_path("diplomat") == tmp_path / "test_wavs" / "bria.wav"


def test_reference_wav_decodes_to_float_samples(tmp_path):
    path = tmp_path / "voice.wav"
    _write_wav(path, value=16384)

    samples, rate = tts._read_reference_wav(path)

    assert rate == 16000
    assert len(samples) == 1600
    assert abs(samples[0] - 0.5) < 0.01


def test_pocket_config_points_at_the_int8_package_files(tmp_path, monkeypatch):
    _model_dir(tmp_path)
    monkeypatch.setenv("POCKET_NUM_THREADS", "3")
    seen: dict[str, object] = {}

    class FakePocketConfig:
        def __init__(self, **kwargs):
            seen["pocket"] = kwargs

    class FakeModelConfig:
        def __init__(self, **kwargs):
            seen["model"] = kwargs

    class FakeConfig:
        def __init__(self, **kwargs):
            seen["config"] = kwargs

        def validate(self):
            return True

    class FakeTts:
        def __init__(self, config):
            seen["tts_config"] = config

    module = types.ModuleType("sherpa_onnx")
    module.OfflineTtsConfig = FakeConfig
    module.OfflineTtsModelConfig = FakeModelConfig
    module.OfflineTtsPocketModelConfig = FakePocketConfig
    module.OfflineTts = FakeTts
    monkeypatch.setitem(sys.modules, "sherpa_onnx", module)

    engine = tts.PocketEngine(str(tmp_path))
    loaded = asyncio.run(engine._ensure())

    assert isinstance(loaded, FakeTts)
    pocket = seen["pocket"]
    assert pocket["lm_flow"].endswith("lm_flow.int8.onnx")
    assert pocket["lm_main"].endswith("lm_main.int8.onnx")
    assert pocket["decoder"].endswith("decoder.int8.onnx")
    assert pocket["text_conditioner"].endswith("text_conditioner.onnx")
    assert seen["model"]["provider"] == "cpu"
    assert seen["model"]["num_threads"] == 3


def test_persona_profiles_have_distinct_voices_and_paces():
    voices = {profile.voice for profile in tts.VOICES.values()}
    speeds = {profile.speed for profile in tts.VOICES.values()}

    assert voices == {"michael", "eve", "mary", "paul"}
    assert speeds == {0.94, 1.08, 0.9, 1.0}
    assert tts.VOICES["diplomat"].speed == 0.9


def test_hosted_engine_uses_the_persona_voice_and_returns_a_clip(monkeypatch):
    engine = _hosted(monkeypatch)
    seen: dict[str, object] = {}

    async def fake_post(url, headers, payload):
        seen["url"] = url
        seen["headers"] = headers
        seen["payload"] = payload
        return httpx.Response(200, content=_wav(250), headers={"content-type": "audio/wav"})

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


def test_explicit_pocket_mode_never_falls_back_to_hosted(monkeypatch, tmp_path):
    monkeypatch.setenv("VOICE_TTS", "pocket")
    monkeypatch.setenv("TTS_API_KEY", "test-key")
    monkeypatch.setenv("POCKET_TTS_DIR", str(tmp_path / "missing"))

    assert isinstance(tts.build_engine(), tts.SilentEngine)


def test_kokoro_is_preferred_and_keeps_the_same_voice_across_turns(monkeypatch, tmp_path):
    import numpy as np

    monkeypatch.delenv("KOKORO_MODEL", raising=False)
    monkeypatch.setenv("VOICE_TTS", "auto")
    monkeypatch.setenv("KOKORO_TTS_DIR", str(tmp_path))
    monkeypatch.setenv("KOKORO_VOICES", str(tmp_path / "voices-v1.0.bin"))
    monkeypatch.setenv("POCKET_TTS_DIR", str(_model_dir(tmp_path)))
    (tmp_path / "kokoro-v1.0.onnx").touch()
    (tmp_path / "voices-v1.0.bin").touch()
    engine = tts.build_engine()
    assert isinstance(engine, tts.KokoroEngine)
    calls = []

    def create(text, **options):
        calls.append((text, options))
        return [0.1] * 2400, 24000

    names = ("am_michael", "am_onyx", "af_heart", "af_nicole", "bf_emma", "bf_isabella", "am_puck")
    loads = []

    def load():
        loads.append(True)
        return SimpleNamespace(create=create, voices=dict(zip(names, np.eye(7), strict=True)))

    monkeypatch.setattr(engine, "_load_sync", load)
    engine.warm()
    engine.warm()
    assert len(loads) == 1 and not calls
    for persona in ("strategist", "skeptic", "diplomat", "moderator", "strategist"):
        clip = asyncio.run(engine.synthesise("**Your point?**", persona))
        assert clip.text == "Your point?"
        assert tts.wav_meta(clip.data) == (24000, 100)
    assert calls[0][1]["voice"] is calls[-1][1]["voice"]
    assert len(loads) == 1
    np.testing.assert_allclose(
        [options["voice"] for _, options in calls[:4]],
        [
            [0.7, 0.3, 0, 0, 0, 0, 0],
            [0, 0, 0.65, 0.35, 0, 0, 0],
            [0, 0, 0, 0, 0.7, 0.3, 0],
            [0, 0, 0, 0, 0, 0, 1],
        ],
    )
    assert [(o["lang"], o["speed"]) for _, o in calls[:4]] == [
        ("en-us", 0.94), ("en-us", 1.08), ("en-gb", 0.90), ("en-us", 1.0)
    ]


def test_kokoro_only_never_falls_back_to_hosted(monkeypatch, tmp_path):
    monkeypatch.setenv("VOICE_TTS", "kokoro")
    monkeypatch.setenv("TTS_API_KEY", "test-key")
    monkeypatch.setenv("KOKORO_TTS_DIR", str(tmp_path))
    assert isinstance(tts.build_engine(), tts.SilentEngine)


def test_groq_is_the_automatic_fallback_when_local_files_are_absent(monkeypatch, tmp_path):
    monkeypatch.setenv("KOKORO_TTS_DIR", str(tmp_path / "missing"))
    monkeypatch.setenv("VOICE_TTS", "auto")
    monkeypatch.setenv("TTS_API_KEY", "test-key")
    monkeypatch.setenv("POCKET_TTS_DIR", str(tmp_path / "missing"))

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
