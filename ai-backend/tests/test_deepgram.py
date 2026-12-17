import asyncio
import io
import wave

import httpx
import pytest

from app import cloud, speech
from app.voice import stt, tts


def fixture_wav():
    audio = io.BytesIO()
    with wave.open(audio, "wb") as output:
        output.setparams((1, 2, 24000, 0, "NONE", ""))
        output.writeframes(bytes(48000))
    return audio.getvalue()


@pytest.fixture
def deepgram(monkeypatch):
    monkeypatch.setenv("DEEPGRAM_API_KEY", "fake-key")
    monkeypatch.setenv("VOICE_TTS", "deepgram")
    monkeypatch.setattr(speech, "STT_PROVIDER", "deepgram")


def test_deepgram_voice_and_presentation(deepgram, monkeypatch):
    def respond(request):
        assert request.url.host == "api.deepgram.com"
        assert request.headers["Authorization"] == "Token fake-key"
        if request.url.path == "/v1/speak":
            assert request.url.params["model"] == "aura-2-orion-en"
            return httpx.Response(200, content=fixture_wav())
        assert request.url.path == "/v1/listen"
        assert request.url.params["filler_words"] == "true"
        assert request.content == fixture_wav()
        words = [
            dict(word="um", start=0, end=0.1),
            dict(word="yes", punctuated_word="yes.", start=0.8, end=1),
        ]
        return httpx.Response(200, json={
            "results": {"channels": [{"alternatives": [{"words": words}]}]}
        })

    async def check():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            monkeypatch.setattr(cloud, "_pool", client)
            assert stt.voice_model_name() == "nova-3"
            clip = await tts.build_engine().synthesise("Um yes.", "skeptic")
            assert clip.duration_ms == 1000
            turn = await stt.transcribe_utterance(clip.data)
            assert turn["text"] == "um yes."
            assert turn["words"][1]["start"] == 0.8
            segments = await speech.transcribe_audio(clip.data, "demo.wav", "audio/wav")
            assert segments[1] == {"text": "yes.", "start": 0.8, "end": 1}

    asyncio.run(check())


def test_deepgram_missing_key_does_not_load_local_models(deepgram, monkeypatch):
    monkeypatch.delenv("DEEPGRAM_API_KEY")
    assert not speech.transcription_available()
    assert not tts.build_engine().available
    with pytest.raises(speech.TranscriptionUnavailableError):
        asyncio.run(stt.transcribe_utterance(fixture_wav()))

