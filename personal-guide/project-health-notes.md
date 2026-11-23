# Project health notes — reference (not the script)

The audit behind `final-round-briefing.md`. Verified 23 November 2026 by re-running the suites
and reading the code, not copied from old docs. Read this when you want the full picture;
the briefing is what you read from your phone on the day.

## Verified working

- **Deployment verified 23 Nov** — the arena, review, judge and plan were exercised end-to-end
  through the built nginx image, with a real Supabase token and the real Ollama model (10/10
  checks), and again against a hosted OpenAI-compatible configuration in `json_object` mode
  (10/10, including the `json_validate_failed` retry). Supabase persistence was exercised
  under real RLS (9/9). Details and the remaining configuration steps:
  `deployment-verification.md`.
- 515 backend tests pass (`uv run pytest`), zero failures — including two regression tests added
  on 23 Nov. They use deterministic model fakes — no Ollama needed.
- 50 Playwright browser tests pass (`npm run test:e2e`), mocked API — full flows including a
  spoken turn and the coverage-aware rank.
- Frontend typecheck (`npx tsc -b`) clean. Ruff clean.
- All 8 Supabase tables have row-level security enabled with owner-scoped policies.
- No secrets in git: only `.env.example` files are tracked.
- Demo assets all cached locally: `qwen3.5:4b` in Ollama, `faster-whisper-base.en` +
  `distil-large-v3.5` in the HF cache, Kokoro weights in `ai-backend/models/kokoro/`,
  `espeak-ng` installed, Silero VAD assets served from `web/public/vad/` (no CDN).
- Config is demo-ready: `LLM_PROVIDER=ollama`, Supabase URL set in both `.env` files, Vite
  proxies `/api` and `/ws` to :8000.
- Frontend security review: no XSS surface (hand-rolled markdown renderer, zero `innerHTML`),
  tokens never logged or put in URLs, BYOK key scoped per-request and never stored server-side.

## Fixed on 23 Nov — five real bugs, all patched and tested

1. **Docker voice was dead** — `web/nginx.conf` proxied `/api/` but not `/ws/`, so the voice
   socket failed on `docker compose up`. Added the WebSocket proxy block. (Local Vite demo was
   never affected.)
2. **Hands-free barge-in did nothing** — the voice socket's `confirm` handler awaited the whole
   turn inside the receive loop, so an interrupt frame was never read until the reply finished.
   It now spawns the turn like the other paths (`ai-backend/app/voice/routes.py`). Regression
   test added.
3. **Re-scoring an archived round with a closing take always failed (422)** — archived takes are
   stored without timestamped segments, but the judge's request schema demanded them. The judge
   never reads segments; the schema now accepts an empty list (`ai-backend/app/schemas.py`).
   Regression test added.
4. **Opponent audio died after ~6 voice-room visits** — `useSpeechPlayer` never closed its
   AudioContext (Chrome caps them at 6 per page). It now closes on unmount. A real rehearsal
   hazard.
5. **"Start with voice" on the Against side produced two opening statements** — the typed
   opening fired even with the voice room open. The typed opening now defers to the socket, and
   the Voice button is disabled while a typed reply is streaming (which also closes the
   mid-stream race).

Plus two smaller hardening fixes: a failed turn now cancels its stream so the model slot frees
for a retry, and the closing-take recorder no longer throws when auto-stop and manual Stop
coincide.

**The core AI modules — graphs, reducers, scoring, grounding checks, fallbacks — needed no
fixes.** The five bugs were all in the transport/UI edges. Full suite green after the fixes.

## The latency story (measured, with the mechanism)

- With the model fully resident in VRAM: **~48–51 tok/s decode**, ~2,300 tok/s prefill on a
  2.9k-token prompt, identical repeat prompts hit the prompt cache (0.06 s).
- When another process holds GPU memory, Ollama **silently offloads most of the model to CPU**:
  reproduced live with an orphaned runner holding 4 GB — only 111 MB of the 3.3 GB model stayed
  on the GPU, decode collapsed to **10–13 tok/s**.
- The old 23–33 tok/s figure in the docs was almost certainly this contention (Discord alone
  holds ~350 MiB; the October eval explicitly never profiled device placement).
- The guide's old "hybrid/SWA attention defeats the prompt cache" claim does not hold on
  Ollama 0.32.15 — cache hits measured.
- Full scorecard wait: **80.2 s → 31.1 s → ~17 s** (original → plan refresh moved off the
  critical path → clean VRAM re-measurement). Deterministic judge: 6 ms.
- Raw numbers and method: `../ai-backend/evals/scorecard_measurement.md`.

## Known issues left as-is (with workarounds)

- **Voice rounds ignore the "saved practice history" toggle** (the socket never sends memory
  digests; typed rounds do). If asked: "cross-session memory is wired for typed rounds; voice
  parity is a known gap."
- **The round clock does not pause during voice turns** (it does for typed). Don't demo voice
  against a short clock.
- **Hands-free's 1.5 s edit window auto-sends** even mid-correction. Use push-to-talk for any
  live voice demo.
- **Use `http://127.0.0.1:5173`, never a LAN IP** — `crypto.randomUUID` and the mic require a
  secure context; a LAN-IP page crashes on the first turn.
- **Docker voice has no server TTS** (Kokoro weights aren't in the image) — demo locally, not
  in compose.
- Archived delivery "replay" buttons are inert (no audio element for archived takes); the
  drills and timestamps still display.
- A continued round past 200 turns would fail at scoring (client sends all turns to the judge).
  Not a demo scenario.
- Refresh mid-debate lands on the home page (no hash-addressable arena). Never refresh during
  the demo; use the resume banner if it happens.

## Known weak spots — say them yourself before a judge finds them

1. **Fallacy recall 35–45%** (precision 73.7–77.8%) on 50 author-labelled snippets, one model,
   three runs. Catches ad hominem reliably; misses most straw man / slippery slope / circular
   reasoning. Conservative by design: a missed flag beats a false accusation. Weakest measured
   part.
2. **No public deployment, no monitoring.** Docker images build; hosted-provider routing works;
   nobody has hosted it.
3. **No outcome study.** Nothing measures whether learners actually improve. Scores are
   arithmetic over model estimates.
4. **Delivery is transcript-based**: pace, fillers, pauses, repeats. No emotion, confidence,
   pitch, or prosody (`ser_lite.py` is a disabled stub — never claim emotion detection).
5. Sign-in and saved data need internet (Supabase is hosted). The model is local; the account
   system is not. Venue Wi-Fi is a demo dependency.

## GPU hygiene — the biggest performance lever

- Close **Discord** (~350 MiB VRAM), GPU-heavy browser tabs, anything else 3D.
- Before the talk: `nvidia-smi --query-gpu=memory.used --format=csv` — want well under 1.5 GB
  used before the model loads (it needs ~3.3 GB of the 6 GB).
- After the first turn: `curl -s localhost:11434/api/ps` — `size_vram` should equal `size`
  (~3.3 GB). If not, close the hog, `ollama stop qwen3.5:4b`, send one turn to reload.
- Laptop plugged in, performance mode.
- Rehearsing the same demo turn repeatedly is cheap — the prompt cache makes identical prompts
  nearly free. Paste a prepared argument; don't improvise typing.

## Two-day rehearsal plan

- **Day 1:** read the Q&A answers aloud once. Run the demo twice with a timer. Fix anything
  that stalls. Read the guide's CORE questions (the "Must know" filter in `index.html`).
- **Day 2:** full 5-minute run three times. Fire random Q&A from the guide's 57. Hand teammates
  their cards and rehearse the two nods. Pack the checklist. Sleep.