"""Run from ai-backend with uv run --group tts python -m scripts.local_smoke."""

import json
from time import monotonic

from fastapi.testclient import TestClient

from app.main import app, authenticate_request
from app.providers import hosted_is_local
from app.voice.tts import DeepgramEngine, PocketEngine


def main(hosted=False):
    if not hosted and not hosted_is_local():
        raise RuntimeError("This check requires a local OpenAI-compatible model.")
    # Only this in-process test client gets a synthetic identity.
    app.dependency_overrides[authenticate_request] = lambda: "local-smoke"
    with TestClient(app, base_url="http://127.0.0.1") as client:

        def post(path, **kwargs):
            start = monotonic()
            response = client.post("/api/" + path, **kwargs)
            print(path, response.status_code, round(monotonic() - start, 2), response.text[:300])
            response.raise_for_status()
            return response

        motion = dict(topic="Should cities make public transit free?", learner_position="for")
        claim = "Free buses reduce commuting costs for families and help workers reach more jobs."
        stream = post(
            "debate/stream",
            json=dict(
                **motion,
                persona="skeptic",
                difficulty="challenge",
                learner_argument=claim,
            ),
        )
        frames = [
            json.loads(line[6:]) for line in stream.text.splitlines() if line.startswith("data: {")
        ]
        reply = "".join(frame.get("final_delta", "") for frame in frames)
        assert reply and "[DONE]" in stream.text and not any("error" in f for f in frames)
        post(
            "debate/analyze",
            json=dict(
                **motion,
                turns=[
                    dict(speaker="learner", content=claim),
                    dict(speaker="opponent", content=reply),
                ],
            ),
        )
        start = monotonic()
        engine = DeepgramEngine() if hosted else PocketEngine()
        audio = client.portal.call(engine.synthesise, claim, "skeptic")
        assert audio, "TTS did not generate audio"
        print(engine.label, "seconds", round(monotonic() - start, 2))
        take = post(
            "presentation/transcribe",
            files={"audio": ("spoken.wav", audio.data, "audio/wav")},
        ).json()
        assert len(take["transcript"].split()) >= 5, take["transcript"]
        post("presentation/coach", json=dict(segments=take["segments"], signals=take["signals"]))


if __name__ == "__main__":
    main()
