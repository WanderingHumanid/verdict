# Voice debate

Verdict sends spoken turns over `/ws/voice`. The [voice room](../web/src/features/voice) captures speech and displays the transcript. The [API](../ai-backend/app/voice) recognises the words, runs the debate turn and returns captions and audio.

| Profile | Recognition | Playback | Where speech goes |
| --- | --- | --- | --- |
| Local setup below | Parakeet | Kokoro | API host |
| Hosted launcher | Deepgram Nova-3 | Deepgram Aura-2 | Deepgram via the API |

The hosted launcher also sends debate text to DeepRelay. See [deployment](DEPLOYMENT.md) for setup and [security](../SECURITY.md) for data handling.

## Local setup

Complete the [typed setup](../README.md#run-locally) first. From the repository root, use a Bash shell to download the speech models. The Python dependencies are part of the default `uv sync`.

```bash
cd ai-backend
mkdir -p models && cd models
curl -fL -O https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2
mkdir -p kokoro
curl -fL -o kokoro/kokoro-v1.0.onnx https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx
curl -fL -o kokoro/voices-v1.0.bin https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin
tar xjf sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2
cd ..
```

Set `STT_PROVIDER=local` and `VOICE_TTS=kokoro` in `ai-backend/.env` to select these engines explicitly. Restart the API. The web build copies the voice activity detector and its runtime into `web/public/vad/` automatically.

For an optional Pocket TTS installation, run these commands from `ai-backend` and set `VOICE_TTS=pocket`.

```bash
curl -fL -o models/pocket.tar.bz2 https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/sherpa-onnx-pocket-tts-int8-2026-01-26.tar.bz2
tar xjf models/pocket.tar.bz2 -C models
uv run --group tts python scripts/install_pocket_voices.py
```

## How a turn works

1. The learner taps the microphone to start and stop, or uses hands-free mode. Hands-free capture uses Silero VAD in the browser. The default silence interval is 1.1 seconds.
2. The [recognition filter](../ai-backend/app/voice/recognition.py) rejects clips shorter than 400 ms, transcripts under two words and common false detections such as “thanks for watching”. Confidence checks apply when the recogniser supplies those values.
3. In hands-free mode the learner can correct or discard a pending transcript before confirmation. The debate guard and verifier also handle typed turns.
4. The [pipeline](../ai-backend/app/voice/pipeline.py) can prepare the first sentence while the verifier checks the draft. The player buffers clips to reduce gaps. Interrupting a reply stops playback. The two speakers do not talk simultaneously.
5. After the round the learner can submit a separate closing recording for delivery feedback. See [closing takes](ARCHITECTURE.md#closing-take-and-delivery).

## Configuration

The [API environment template](../ai-backend/.env.example) lists the model directories and thread settings. `VOICE_TTS=auto` tries Kokoro, Pocket and then configured Groq speech. With `VOICE_TTS=off`, playback uses browser speech synthesis. `MODEL_WARMUP=off` defers local model loading.

For local development, leave `VITE_API_BASE_URL` empty to use the Vite proxy. The page origin must match `WEB_ORIGIN` exactly. The socket authenticates the Supabase token in the first message.

## When the room will not open

| What you see | What it means |
| --- | --- |
| "Voice needs a signed-in account" (4401) | the socket had no valid session token; sign in. The API and the browser both require a signed-in learner. |
| "The API refused this page's origin" (4403) | add the page's exact origin to `WEB_ORIGIN` and restart the API |
| "Account token verification is temporarily unavailable" (4503) | the API could not reach its configured Supabase key service; restore that connection and reconnect |
| "The voice service failed while opening the room" (1011) | inspect the API log for the startup or turn error, then reconnect |
| "Too many voice turns in a row" (4429) | the per-subject rate limit; wait for the retry window |
| "The voice room could not start on this device" | the room component threw while mounting; the arena stays usable. The browser console has the error |
| Room opens, `Speech: none` | `VOICE_TTS=off` or no speech engine is available; the browser reads replies instead |
| "Hands-free listening needs the local VAD model" | `web/public/vad/` is missing; re-run `npm run dev` (it copies the assets) |

## Local models and licences

| Component | What it does | Licence | Source |
| --- | --- | --- | --- |
| Kokoro-82M v1.0 (full precision) | local synthesis with blended voices | Apache-2.0 weights | thewh1teagle/kokoro-onnx model-files-v1.0 |
| Pocket TTS int8 (`sherpa-onnx-pocket-tts-int8-2026-01-26`) | speech synthesis (voice cloning from a reference recording) | CC-BY-4.0 (weights, inherited from kyutai/pocket-tts); Apache-2.0 (sherpa-onnx code) | sherpa-onnx release |
| Parakeet-TDT-0.6B-v3 int8 (`sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`) | speech recognition, voice turns and presentation uploads | CC-BY-4.0 (NVIDIA weights); Apache-2.0 (sherpa-onnx export) | NVIDIA via sherpa-onnx release |
| `sherpa-onnx` | Parakeet and optional Pocket runtime | Apache-2.0 | PyPI |
| Silero VAD v5 (via `@ricky0123/vad-web`) | turn detection in the page | MIT (model), ISC (JS package) | npm |
| `onnxruntime-web` | VAD inference in the page | MIT | npm |
| `soundfile` | reference-voice WAV decoding | BSD-3-Clause | PyPI |
| qwen3.5:4b | the debate opponent | Apache-2.0 (reported by `ollama show`) | Ollama |

Kokoro runs through `kokoro-onnx` and CPU ONNX Runtime. Its bundled eSpeak NG
phonemizer handles words outside a fixed pronunciation dictionary. Check the
phonemizer and eSpeak NG licences before redistributing the runtime.

### Kokoro voices

| Persona | Kokoro voices | Blend | Speed | Language |
| --- | --- | --- | --- | --- |
| Strategist | `am_michael`, `am_onyx` | 70/30 | 0.94 | en-us |
| Skeptic | `af_heart`, `af_nicole` | 65/35 | 1.08 | en-us |
| Diplomat | `bf_emma`, `bf_isabella` | 70/30 | 0.90 | en-gb |
| Moderator | `am_puck` | 100 | 1.00 | en-us |

## Playback measurements

Three warm turns used the production debate pipeline with local Ollama
`qwen3.5:4b` and the existing full-precision Kokoro skeptic blend. Chromium
replayed the captured WAVs and events at their recorded offsets twice per
turn, with and without the timing hints. Times below are seconds from replay
start to scheduled playback. First audio includes the short opener.

| Topic | First audio before | First audio after | Argument before | Argument after |
| --- | ---: | ---: | ---: | ---: |
| Bus lanes | 5.49 | 2.23 | 7.09 | 3.83 |
| Student fares | 5.14 | 2.34 | 6.76 | 3.96 |
| School week | 6.74 | 2.44 | 7.93 | 3.63 |
| Median | 5.49 | 2.34 | 7.09 | 3.83 |

All six replays scheduled consecutive clips without gaps. The comparison excludes microphone capture, recognition, sign-in, hardware output latency and cold model loading.

The [earlier voice benchmark](voice-measurements.json) used a different speech configuration. For browser coverage, the [rehearsal tests](../web/tests/e2e/rehearsal.spec.ts) simulate microphone input, delayed clips, closing takes and review recovery in Chromium. Real-device latency varies.
