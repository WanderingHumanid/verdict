# Voice debate

Speak a turn, hear the opponent answer. This document records what is built,
which models run, what licence each one carries, and the latency actually
measured on the laptop this was developed on.

The [playback comparison](#playback-pacing) measures the effect of buffering on
three warm Kokoro turns. The [historical benchmark](#measured-latency) includes
microphone input and measures a different part of the pipeline.

## What it is

After transcription and the recognition gate, voice shares the typed debate's
`classify_turn` guard, drafting model, `inspect_reply` verifier, authentication,
rate limits and model slot. Voice uses local tactic selection, skips the extra
planning model request and asks for a short first sentence. Long sentences can
split at clause boundaries for synthesis.

```
mic -> Silero VAD in the page -> 16 kHz mono WAV -> /ws/voice
    -> Parakeet-TDT-0.6B-v3 int8 (sherpa-onnx, CPU) -> recognition gate -> guard -> planner -> draft
    -> first safe sentence to Kokoro while the verifier runs
    -> Kokoro for the remaining sentences (CPU) -> caption + WAV frames -> WebAudio playback
```

## Models and licences

Everything is free and local. No hosted speech service, no API key, and no
browser `SpeechRecognition`: Chrome's recogniser uploads audio to a cloud
service, so it is not used for input anywhere in this project.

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

The Parakeet package's own notes
apply and are honoured in `app/speech.py`: decode long recordings in
silence-delimited chunks of at most 20 s (whole-clip decoding degrades badly
past a few minutes), and gain-normalise quiet input. Parakeet reports no
per-token confidence, so the recognition gate's Whisper-confidence checks now
skip (they already tolerated `None`); the browser VAD plus the gate's
duration, word-count, and hallucination checks carry that duty.

The **Piper** fallback named in the brief is not installed and not used. Piper's
engine is GPL-3.0 as well, and each voice carries its own licence, so it would
need the same review before being added.

### Voice choices (P3)

The default uses the original full-precision `kokoro-v1.0.onnx` model with
`kokoro-onnx==0.4.9`. Each blend is computed once per speaker and reused across
openers and replies. The moderator has a dedicated voice.

| Persona | Kokoro voices | Blend | Speed | Language |
| --- | --- | --- | --- | --- |
| Strategist | `am_michael`, `am_onyx` | 70/30 | 0.94 | en-us |
| Skeptic | `af_heart`, `af_nicole` | 65/35 | 1.08 | en-us |
| Diplomat | `bf_emma`, `bf_isabella` | 70/30 | 0.90 | en-gb |
| Moderator | `am_puck` | 100 | 1.00 | en-us |

With optional `VOICE_TTS=pocket`, each persona uses a reference recording.
`POCKET_VOICE_<PERSONA>` (a wav path, or a name under `voices/`) wins, then the
persona's default `voices/<name>.wav` (Kyutai preset catalogue downloads), then
the sherpa-onnx package's bundled `test_wavs/` recordings.

| Persona | Reference voice | Speed | Character |
| --- | --- | --- | --- |
| Strategist | `michael` | 0.94 | lower, even, deliberate |
| Skeptic | `eve` | 1.08 | brighter and quicker |
| Diplomat | `mary` | 0.90 | unhurried and warm |
| Moderator | `paul` | 1.00 | neutral announcer |

On a free deployment the weights are absent, so `VOICE_TTS=groq` switches to
Groq's hosted Orpheus voices: troy, hannah, daniel, and austin at the same pace
cues. Orpheus rejects any request over 200 characters, so the pipeline splits
every reply into 200-character or smaller chunks, captioned in order. Groq's
free TTS plan is 10 requests/minute and 100/day (with a low daily token
allowance); a standard reply costs several requests, so treat spoken rounds on a
free deployment as quota-limited. Openers are not pre-rendered in this mode for
the same reason. If the quota runs out, the client falls back to the browser
voice and the room says so; the argument transcript is unaffected.

**Not done: the blind listen gate.** The brief's P3 gate is "you can tell the
three opponents apart with your eyes closed". An agent cannot listen, so this
gate is **unverified**. What is verified is that the three personas differ in
speaker identity, in speed, and in the voice chosen for every synthesis call
(a test asserts the persona reaches the engine). Whether they are *audibly
distinct enough* is for a human to judge.

## Setup

```bash
# 1. Backend dependencies (sherpa-onnx for speech; the `stt` group is a default)
cd ai-backend
uv sync --group tts

# 2. Speech model weights (not committed; extracted layout under models/)
mkdir -p models && cd models
curl -L -O https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2
mkdir -p kokoro
curl -fL -o kokoro/kokoro-v1.0.onnx https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx
curl -fL -o kokoro/voices-v1.0.bin https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin
tar xjf sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2
cd ..

# 3. Optional Pocket fallback only. Skip these three commands for Kokoro.
# curl -fL -o models/pocket.tar.bz2 https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/sherpa-onnx-pocket-tts-int8-2026-01-26.tar.bz2
# tar xjf models/pocket.tar.bz2 -C models
# Existing recordings are preserved. Restart a running backend to reload voices.
# uv run --group tts python scripts/install_pocket_voices.py

# 4. Ollama with the debate model
ollama serve
ollama pull qwen3.5:4b

# 5. Frontend: copy the VAD model/worklet and onnxruntime WASM into public/
cd web
npm install
npm run dev        # predev runs scripts/sync-vad-assets.mjs
```

The API needs the voice routes reachable from the dev server. `vite.config.ts`
already proxies `/ws` to `ws://127.0.0.1:8000`, so start the API with
`uvicorn app.main:app --port 8000`.

Two things the socket checks before it will talk:

- **Origin.** The browser sends the page's origin and the API compares it with
  `WEB_ORIGIN`. The default accepts both loopback spellings
  (`http://127.0.0.1:5173,http://localhost:5173`). **A local `.env` overrides that
  default.** If yours pins a single spelling, opening the app under the other
  name (`localhost` vs `127.0.0.1`) closes the socket with 4403. If you serve
  the app from another port or host — or from a device on the LAN — add that
  exact origin.
- **Auth.** The socket authenticates with the session token in its first JSON frame,
  because a WebSocket cannot send an `Authorization` header. A request without a
  valid token gets close code 4401, and the room reports the sign-in requirement.

`VITE_API_BASE_URL` may stay blank: the client then resolves `/ws/voice`
against the page, which is what makes the Vite proxy work. Set it only when the
API lives on another origin.

### Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `VOICE_TTS` | `auto` | `auto` tries Kokoro, Pocket, then configured Groq Orpheus. `kokoro` selects only Kokoro; `groq` = hosted Orpheus; `pocket` = local Pocket TTS only; `off` = browser `speechSynthesis` |
| `KOKORO_TTS_DIR` | `models/kokoro` | Directory containing the model and voices |
| `KOKORO_MODEL` | `models/kokoro/kokoro-v1.0.onnx` | Full-precision model path |
| `KOKORO_VOICES` | `models/kokoro/voices-v1.0.bin` | Named v1.0 voice bank |
| `KOKORO_NUM_THREADS` | `2` | CPU inference threads |
| `POCKET_TTS_DIR` | `models/sherpa-onnx-pocket-tts-int8-2026-01-26` | Optional Pocket TTS int8 package directory |
| `POCKET_NUM_THREADS`, `POCKET_NUM_STEPS` | `2`, `5` | sherpa-onnx inference threads / Pocket diffusion steps |
| `POCKET_VOICE_<PERSONA>` | catalogue defaults | per-persona reference voice: wav path or `voices/<name>.wav` name |
| `TTS_API_BASE`, `TTS_API_KEY` | Groq / `OPENAI_API_KEY` | hosted speech endpoint; falls back to the chat key |
| `TTS_MODEL` | `canopylabs/orpheus-v1-english` | hosted voice model |
| `TTS_MAX_CHARS` | `200` | Orpheus rejects any longer input; replies are split into chunks this size |
| `TTS_VOICE_*` | troy/hannah/daniel/austin | per-persona Orpheus voices |
| `STT_MODEL_DIR` | `models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` | Parakeet int8 package directory (shared by voice/presentation) |
| `STT_NUM_THREADS` | `2` | sherpa-onnx recognizer threads; CPU only |
| `VOICE_MAX_SEC` | `120` | longest accepted utterance |
| `VOICE_EDIT_WINDOW_MS` | `1500` | how long the recognised turn can be corrected |
| `VOICE_TURN_END_MS` | `1100` | VAD silence before a turn ends (client) |
| `MODEL_WARMUP` | `on` | `off` skips startup and explicit warm-ups (tests, tiny machines) |
| `WEB_ORIGIN` | `http://127.0.0.1:5173,http://localhost:5173` | comma-separated origins allowed to open the socket |

## Measured latency

A December 2026 local check with four CPU threads synthesized the same two-sentence prompt with each
restored voice at 24 kHz. Parakeet recovered all words from each clip. The
first render included model loading and took 8.16 s. Subsequent renders took
4.10 to 4.95 s for 3.29 to 3.71 s of audio. These are individual CPU renders.
They do not measure perceived sound quality or end-to-end latency.

> **Historical baseline (Whisper + Kokoro engines).** The measurements below
> predate the Parakeet/Pocket replacement and describe the old engines. A
> smoke check of the new engines on this machine decoded Parakeet's bundled
> English test clip (3.9 s) in ~4.1 s including model load, and a warm
> Pocket-generated 1.8 s clip re-decoded in ~0.35 s. No full 20-turn
> re-benchmark of the new stack has been run yet — `scripts/voice_bench.py`
> now synthesises learner turns with Pocket TTS, so re-running it refreshes
> this section.

20 spoken turns through the real `/ws/voice` socket, with the real
faster-whisper `base.en`, the real guard/planner/drafter/verifier,
`qwen3.5:4b` on Ollama, and Kokoro-82M on the CPU. The learner audio was
synthesised with Kokoro using a **different** voice (`af_bella`) and sent as a
24 kHz WAV, so the recognition path is real audio, not a text injection. One
warm-up turn is excluded. Raw per-turn data:
[`docs/voice-measurements.json`](./voice-measurements.json).

Machine: RTX 4050 Laptop (6 GB), 4B model resident on the GPU, TTS and STT on
the CPU.

| Stage | p50 | p95 |
| --- | --- | --- |
| Endpoint wait (speech end → server holds the clip) | **12 ms** | 14 ms |
| Speech recognition (`base.en`, CPU int8) | **798 ms** | 1362 ms |
| Planner (runs only when it has something to plan) | 0 ms | 1791 ms |
| Draft (`qwen3.5:4b`) | **1482 ms** | 1613 ms |
| Verify (deterministic checks; includes a repair when one is needed) | 0 ms | 953 ms |
| **First audio, opener clip** (voice-to-voice) | **814 ms** | 1382 ms |
| **First audio of the actual reply** | **4562 ms** | 6369 ms |
| TTS per sentence (CPU) | ~836 ms for ~2.5 s of audio | — |
| Whole turn until the last caption is sent | 6400 ms | 8917 ms |

### What that means, without spin

- **The measured voice-to-voice time to the opponent's first real sentence was
  4.6 s p50 before prefetch.** The brief's target was ≤ ~2 s. This baseline does
  not meet it, and the opener does not fix that: it only makes the wait feel
  shorter, because something in the persona's voice answers within 0.81 s.
- The reply now starts before the **full** verifier finishes: the first stable
  sentence is screened for labels, leaks, assistant voice and off-motion text,
  then synthesised while drafting and verification continue. The full verifier
  is still authoritative for the transcript and diagnostics, and a spoken
  prefix is preserved if a repair replaces the rest. No fresh latency run has
  been taken, so the table above remains the pre-prefetch baseline.
- Speech recognition is the second-largest cost (0.8 s typical, 1.36 s at p95)
  on a 5-8 s utterance with `base.en` on the CPU.
- The first synthesis adds ~0.8 s before the first reply sentence can play,
  because Kokoro renders the first sentence before any of it is sent. Prefetch
  overlaps that synthesis with the rest of the draft and the verifier, rather
  than making TTS itself faster.

What was tried / what remains:

1. `base.en` on the CPU is already the speed-first choice. `small.en` would
   improve accuracy and cost more time; `tiny.en` would save ~0.3-0.4 s at a
   clear accuracy cost. Neither was adopted without a listening judgement.
2. Moving the STT model load out of the event loop removed a 20 s stall on the
   first turn (it had been dropping the socket's keepalive). Turns are now
   stable from the first utterance.
3. **Implemented: first-sentence prefetch.** `respond_stream` emits the first
   stable sentence when voice prefetch is enabled. The cheap `inspect_prefix`
   check rejects empty text, labels, headings, wrapper leaks, assistant voice,
   private-context leaks and off-motion openings before anything is spoken. The
   voice pipeline synthesises and sends that sentence while the rest of the
   draft and the full `inspect_reply` verifier continue. The full reply remains
   authoritative; if a repair or fallback changes it, the spoken prefix is kept
   at the front so transcript and audio cannot disagree. The old table is still
   labelled as the pre-prefetch baseline because no fresh benchmark was run
   after this change.
4. A GPU TTS attempt was **not** made: the GPU was already at 5.1 GB of 6.1 GB
   with the 4B model resident, so the 6 GB budget has no room for a second
   resident. TTS on the CPU adds **0 MiB** of VRAM (measured below).

### VRAM

| Configuration | `nvidia-smi` memory used |
| --- | --- |
| Desktop idle, no models | 1130 MiB / 6141 MiB |
| `qwen3.5:4b` resident (warm-up complete) | 5154 MiB / 6141 MiB |
| Above + Kokoro synthesising 5 sentences on the CPU | 5080 MiB / 6141 MiB (no change) |
| Above + faster-whisper `base.en` int8 on the CPU | no measurable change |

The fluctuation between 5154 and 5080 MiB is allocator noise, not the speech
models: both speech models run on the CPU and register no CUDA memory. Keeping
TTS off the GPU is what leaves room for the 4B model to stay resident.

## Behaviour

### Taking a turn

The microphone button is a toggle, not a hold. One tap opens capture; the next
tap closes it and sends the turn. It works the same with a mouse, a finger and
the keyboard (Space or Enter on the focused button), and the button carries
`aria-pressed` so the state is announced while the microphone is live. The
button turns red and pulses for as long as the microphone is open, so a
forgotten recording is visible, not just audible.

Because a tapped turn has no natural end the way a held button had, three
guards keep it honest: the browser microphone is released the moment the turn
is sent, a turn is capped at two minutes, and a tap that captured under half a
second is treated as a click rather than a turn. Switching on hands-free while
the microphone is open closes the open capture first, because the VAD opens the
device itself and the two cannot share it; that half-finished turn is dropped
rather than sent.

### Turn end (P2)

Silence timeout defaults to **1100 ms** (`VOICE_TURN_END_MS`), because debaters
pause to think. The VAD runs in the page (Silero v5, WASM) and is handed to
`MicVAD` with `redemptionMs` set from the server's `ready` event. Clips shorter
than 400 ms are dropped on both sides: the client never sends them, and the
server gate drops them anyway because a client is not trusted.

### Recognition gate

Before the guard, an utterance is dropped when:

- it is shorter than 400 ms, or has fewer than 2 words;
- `no_speech_prob` is above 0.6;
- `avg_logprob` is below -1.0;
- it matches a known silence hallucination ("thanks for watching", a lone
  "you", "please subscribe", …).

The hallucination list lives in `tests/fixtures/silence_hallucinations.txt`, and
a test fails if the code and the fixture drift apart. A dropped turn answers
"I didn't catch that. Say it again."; it never reaches the model.

Transcripts are normalised before the guard: stutters and immediate repeats are
collapsed, a missing end mark is added (the guard's soft patterns are anchored
to sentence boundaries), and nothing else is rewritten. Fillers are stripped
only for *matching*; the learner's transcript keeps them.

### Edit window (P2, hands-free only)

In hands-free mode the recognised transcript is sent back as `pending` and shown
for **1.5 s** with an editable field. The learner can send the corrected text or
discard it. Only on `confirm` does the turn reach the guard. Push-to-talk sends
immediately, because the learner chose to send it.

The same **Your words** input is always visible under the exchange. While the
microphone is open it reads "Listening…"; the recognised turn fills it as soon
as local transcription returns, and it stays readable until the next turn. The
local Parakeet recognizer accepts a finished clip rather than a live audio stream, so the
field cannot show words before the utterance ends — no partial or cloud
recogniser is added to fake that. The field is read-only except during the
hands-free edit window, so it never implies a correction changed a turn that was
already sent.

### Streamed reply lines

The opponent's exchange line grows one sentence at a time. It is driven by
playback, not synthesis: each sentence is appended when its audio actually
starts (or when the browser's own voice starts it, when server speech is unavailable),
so the text keeps pace with what is being heard. The first prefetched sentence
can arrive before the `reply` event. Its caption waits for playback. The final
`transcript` event carries the canonical reply — or, after an interrupt, only
the sentences that played — but it is emitted when the last clip has been
*sent*, not when it has been heard. The room therefore holds that transcript
until every sentence has started playing, then swaps it in for the growing line
in one step. This is what keeps the reply from appearing in full first and then
streaming a second copy underneath it when playback lags behind the socket.
**Streaming / Full reply** switches the reveal off for the session; **Settings
→ Stream replies as they are written** is the permanent choice. Skip mode still
consumes the whole stream, so the reply and its diagnostics are committed
together when `[DONE]` / the final transcript arrives; it never changes what
the model produced.

### Playback pacing

A binary frame is bound to the caption that immediately preceded it on the
socket, so a clip is never relabelled by a sentence that arrived while it was
still decoding. Kokoro reports how long it spent rendering each clip. After
verification the server estimates how much buffered speech is needed to cover
each upcoming sentence, crediting the playback time of earlier sentences.
The estimate includes 25% headroom, 100 ms per clip and a 250 ms reserve.
The browser recalculates the shortfall as audio arrives. The server deducts
elapsed turn time from a 4.5-second budget for starting playback. When that
budget expires, the browser plays the first decoded clip as soon as possible.
Kokoro skips filler clips. Engines without measurements use a two-clip buffer
subject to the same deadline when supplied.
Web Audio schedules each clip at the previous clip's end. The hands-free
microphone stays paused through playback unless the user enables headphones.

Moderator announcements and known single-clip replies play immediately. For a
prefetched clip whose final count is unknown, the opponent transcript releases
the queue after decoding. Interrupting clears buffered and scheduled audio.

The server overlaps as well: while a sentence's audio is being sent, the next
final sentence renders in the background. Synthesis stays ordered, runs only on
the verified reply, and an interrupt cancels the pending render.

#### Warm startup check with local verdict-qwen35

The production voice connection handled an opening and three recorded
push-to-talk turns using local Parakeet, llama.cpp and the full-precision
Kokoro skeptic blend. Chromium replayed the captured audio at its original
arrival times. The opening started at 2.927 seconds and replies at 2.945,
2.888 and 2.753 seconds from replay start. Web Audio scheduled no gaps between
clips. This checks scheduling, excluding live microphone and speaker latency.
Hands-free transcript confirmation can add 1.5 seconds. Cold starts, model
repairs and heavy load can still delay the first clip or cause playback gaps.

#### Historical December 24, 2026 playback comparison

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

All six replays scheduled consecutive clips without gaps. This small comparison
excludes microphone capture, recognition, sign-in, hardware output latency
and cold model loading. Load matters. In a separate opening-turn run while
browser tests were active, the backend took 20.82 s to deliver the first
argument clip even with Kokoro preloaded. A repeat after the browser tests
took 8.72 s for the first clip and 16.86 s for the second. The player would
wait for both in this case because synthesis was slower than playback.

### Round end and the closing take

The room carries the arena's round clock in its top bar (`mm:ss`, with an urgent
style and a one-minute screen-reader announcement in the last minute), so time
never depends on seeing the arena behind the dialog. Halfway through, a quiet
six-second strip says how much time is left; the final thirty seconds keep a
visible red strip with the remaining time on screen until the round ends. When the clock reaches zero
while the voice room is open, the room stays open.
It releases the microphone, stops any reply still playing, and replaces the
exchange with the closing-take sheet: record a take, or skip it and see what
that costs. Both choices state that Delivery is 15% of the weighted score and
that the remaining dimensions are rescaled when it is missing, so the learner
decides with the consequence in view. Continuing closes the room and opens the
verdict; the take and the transcript are reviewed together there, and the
combined weighted score is written once both are ready. The take is transcribed
first, then that transcript joins the one argument analysis pass while delivery
coaching runs alongside it, so the closing words are not analyzed a second time.
Skipping reviews the transcript only. Closing the room without deciding falls
back to the same choice on the verdict page. A typed round shows the choice as
its own page before the scorecard, and that page only records the take — delivery
is never reviewed before the verdict. A take can also be added or retaken from
the verdict; that re-runs the argument review only when the new closing
transcript was not already part of the report.

The browser uses two presentation calls for this flow: `/api/presentation/transcribe`
returns the transcript and measured signals without a model call, then
`/api/presentation/coach` receives those segments and signals as JSON and writes
the delivery drills. The audio is uploaded once.

Skipping a take does not produce a smaller score on the same scale: the
remaining weights are renormalized to 100%, so a round with no delivery and no
rebuttal exchange is scored on three of the five dimensions. The scorecard says
so, and the weighted rank compares only rounds that scored the same dimensions,
so a partial rehearsal is never placed above a full one.

### Barge-in (P2)

The learner can interrupt while the opponent speaks. Interrupting stops every
scheduled WebAudio source immediately (before the server is told), sends
`interrupt` with the number of captions that actually played, and the server
cancels the rest of the draft and speech. **Only the words that were spoken are
stored**, followed by `[interrupted]`; the count comes from the client's
playback report rather than from what the server merely sent.

To stop the microphone from hearing the speakers, hands-free capture pauses
while the opponent speaks unless the **headphones** toggle is on. That is also
the only mode in which barge-in is live. The brief's P2 gate ("no self-interrupt
on laptop speakers with the toggle off") is implemented this way by construction;
it was **not verified by ear on this laptop**, because an agent cannot listen.

### Delivery cue (P3)

Every learner utterance is measured with the existing `analyze_delivery`
(word-level segments give pace, fillers and pauses). The three numbers are shown
as chips immediately. On every third learner turn, one observable detail is
passed to the planner as private context with the instruction to mention it at
most once, in one clause, never mocking. Observable pattern, not a diagnosis —
and the counter is enforced server-side, not by the prompt alone.

### Moderator and bell (P3)

The moderator is a fourth persona voice. It announces "Round one. Opening
statements." when the client asks (an explicit event, so it can never race the
first turn). The time bell is generated with WebAudio oscillators, so there is no
audio asset and no licence to track.

## Tests

The current backend suite has 425 passing tests. Voice-path coverage includes:

- `tests/test_voice_recognition.py` — every fixture hallucination, word counts,
  confidence gates, stutter collapsing, filler stripping for matching only.
- `tests/test_voice_pipeline.py` — event ordering, sentence-by-sentence
  synthesis, prefetched first-sentence audio before the reply event without
  duplication, the next sentence rendering while the previous one is sent,
  cancel mid-reply, "only spoken words stored", opener rotation,
  no TTS engine, guard redirects being spoken, per-persona voices.
- `tests/test_voice_ws.py` — auth rejection (4401), foreign-origin rejection
  (4403), the recognition gate never calling the model, transcript/chip ordering,
  typed fallback, per-turn rate limits, interrupt payload, malformed frames,
  a second utterance refused rather than queued.
- `tests/test_guard.py` — added run-on spoken turns (no punctuation, fillers):
  four reach the opponent, three unpunctuated requests still redirect. No new
  false positives.

`ruff check app tests` passes with no findings.

The Playwright suite includes a full spoken turn using Chromium's fake audio
device against the mocked API. This checks microphone capture, the voice socket
turn, and both transcript lines in the room. It also checks that the
microphone opens on the first tap and closes on the second, that holding the
pointer down no longer ends a turn, and that a tap too short to be speech
shows an inline hint instead of an error banner. It then ends a spoken round and
checks that the closing-take choice appears inside the room, that a recorded
take is handed from the room to the verdict and reviewed there automatically,
and that the score run can be stopped and resumed. It does not measure
real-device barge-in latency; that still needs a human/device measurement.

## When the room will not open

The room reports the socket's close code, so the failure is never a mystery:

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

A blank page is a bug, not a setting: the arena wraps the voice room in an
error boundary, so a failing room shows a message and leaves the typed debate
intact.

## Known limits

- **No full duplex.** The learner cannot talk over the opponent; barge-in cuts
  the reply rather than mixing two audio streams.
- **No voice cloning** and no WebRTC media server. Audio is a WAV over the same
  WebSocket that carries the events.
- **Audio is discarded.** It is transcribed in memory, never written to disk,
  and never stored in the session. There is no voice-retention setting.
- **Sentence granularity for synthesis.** A very long sentence is split at a
  comma, so captions can lag the audio by a clause. The caption is now bound to
  its own frame, so the label is right; the lag is in when the sentence starts.
- **Playback can start later.** Buffering moves some waiting time to the start
  of the answer. An unexpected slowdown after playback starts can still exhaust
  the queue. Server first-audio diagnostics measure frame delivery, so they
  understate the time until the learner hears the first word.
- **Voice needs a signed-in session** in the browser app. The backend also requires a valid Supabase token on every route.
- **Safari/Firefox are untested.** Chromium is the target; the AudioContext and
  ScriptProcessor paths are standard but not exercised elsewhere.
- **Round format (P4) is not implemented.** The clock pauses while the opponent
  works, but Opening → cross-examination → rebuttal → closing phases, and their
  moderator announcements, are not built.
- Background warmup preloads Kokoro and local Parakeet. Set
  `MODEL_WARMUP=off` to load models on demand. On supported Windows hybrid
  CPUs, Kokoro workers prefer available performance cores.
