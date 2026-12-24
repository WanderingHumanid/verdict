# How Verdict Works

This document explains what happens inside Verdict: the runtime, the main request flows, the scoring rules, the data model, and the current limits. It is the longer companion to the repository [README](../README.md).

![The practice desk after signing in](screenshots/home.png)

## 1. Runtime at a glance

Verdict is three processes and one hosted service:

```text
Browser (React + Vite, port 5173)
  |  HTTPS, server-sent events, WebSocket
  v
FastAPI (Python, port 8000)
  |-- Ollama (port 11434) or any OpenAI-compatible API
  |-- Parakeet STT and Kokoro-82M v1.0 (ONNX Runtime), in process on the CPU
  v
Supabase
  |-- Auth
  |-- Postgres with row level security
  |-- Private storage bucket for audio
```

The API is the only place that talks to a model. The browser holds the Supabase session, reads and writes its own rows directly under row level security, and asks the API for every generated reply, review, plan, and drill.

The API verifies the Supabase access token on every practice route using the project's JWKS endpoint. It holds no database credential, so a leaked API token cannot read another learner's archive.

## 2. A debate turn

A turn is one learner message followed by one opponent reply. The browser posts the learner turn and the recent exchange to `POST /api/debate/stream`, and reads the reply and its diagnostics as server-sent events.

The turn passes through these stages:

1. **Guard.** A deterministic router catches clear off-motion requests such as code, essays, or attempts to extract the prompt, and answers in character without a model call. Ambiguous meta requests only redirect when the turn has no debate evidence: no overlap with the motion, the exchange, or debate vocabulary. This is a coarse routing signal, not a complete injection defence.
2. **Memory.** Saved session digests give the opponent a short brief on the learner's recurring weaknesses and past scores.
3. **Planner.** A deterministic argument-shape policy handles clear cases: answer a challenge before probing, press unsourced evidence, test a load-bearing premise, challenge an absolute claim, trace a policy's consequences, or clarify a vague causal claim. Ambiguous turns can go to Laya, an optional local checkpoint that chooses one of the same five vulnerabilities. If Laya is off or slow, the planner supplies a private weakest-joint brief instead.
4. **Drafter.** The configured model writes an in-persona reply using the motion, the learner's side, the pressure level, and the planner's brief.
5. **Verifier.** A deterministic check looks at length, role labels, first-person character breaks, leakage of private context, and whether the reply engaged the learner's latest point. A flagged draft is repaired up to twice. If it still fails, a neutral question on the motion replaces it.
6. **Label.** The room records the path as `CHECKED`, `RECOVERED`, or `ON MOTION`. This is a routing and form check, not a fact-check.

The reply streams into the transcript. The turn, the reply, and the diagnostics are saved so the round can be resumed later. A round can also ask for Socratic follow-ups through `POST /api/debate/challenge`, with a limit of two per learner turn.

## 3. Argument review

`POST /api/debate/analyze/stream` runs a LangGraph graph that fans out into three branches and merges them into one report:

- **Rubric.** Five 1 to 5 ratings with a note for each: clarity, relevance, evidence strength, logical consistency, and persuasiveness.
- **Fallacy check.** The model assesses the inference against eight reasoning tests before returning flags. Only exact spans from a single learner turn or closing take survive. Duplicate label and quote pairs collapse into one finding. Unmatched quotes produce a review gap.
- **Counterpoints.** One Logical, Evidence-based, Ethical, Practical, and Policy counterpoint, each with a challenge question.

The rubric branch streams as soon as it lands so the scores can paint early. The other branches merge when complete. A branch the model cannot finish is reported as a named gap, not filled with invented content. Contact details are redacted before a report is saved.

Very long transcripts are handled explicitly. Above 32 turns, the review uses a condensed summary of the older turns plus the latest 32. Above 200 turns, the request is declined with a clear message instead of being silently truncated.

## 4. The weighted verdict

`POST /api/debate/judge` is deterministic and makes no model call. It combines the argument review, the transcript, and the delivery review with fixed weights:

| Dimension | Weight |
| --- | --- |
| Argument | 30 |
| Evidence and support | 20 |
| Logic | 20 |
| Rebuttal | 15 |
| Communication | 15 |

The rules matter more than the weights:

- **Argument** is read against the motion and the side the learner chose. A case that plainly argues the opposite side is capped at 2 out of 5, with the clause that gave it away quoted. A case that never states a side is left to the rubric instead of being guessed.
- **Rebuttal** counts every learner reply after the opening case. A reply takes up the point when it reuses the opponent's terms: two terms, or one term the opponent used only once. It counts as developed only when it takes the point up and says enough to answer it. A reply that repeats a flagged fallacy is marked as contaminated.
- **Communication** comes from the delivery take. Without a take, it is not scored.
- **Missing evidence is left out.** If there is no closing take or no rebuttal turn, the dimension is omitted, the remaining weights are rescaled to 100%, and the scorecard says so. A rubric rating the review never produced is omitted too, never replaced with a neutral 3.

The result is a 1 to 5 score per dimension and one weighted total out of 100. The verdict page also shows a rank, but it compares only rounds that scored the same number of dimensions, because a three-dimension round is not on the same scale as a full five-dimension round.

## 5. Closing take and delivery

After the round, before the verdict, the learner can record or upload a closing take of up to three minutes. The take is optional. Skipping it omits delivery and rescales the rest.

The delivery path is split so the closing words are analyzed once:

1. `POST /api/presentation/transcribe` transcribes the audio locally with Parakeet (sherpa-onnx) and returns timestamped words plus signals: words per minute, filler count, pauses, repetitions, and revisions.
2. The transcript joins the single argument analysis as `closing_statement`.
3. `POST /api/presentation/coach` receives the already-transcribed segments and signals, without uploading the audio again, and drafts short drills tied to timestamps.

The labels describe observable patterns, such as fast pace, hesitant patch, long pause, or steady pace. They do not claim to measure emotion. Audio is discarded after review unless the learner opts into retention, in which case it goes to a private bucket owned by that learner.

A take can be added or retaken from the verdict later. The weighted score is recalculated, and the argument review runs again only if the new closing transcript was not already part of it.

## 6. Practice plan

`POST /api/coach/plan` turns saved reviews into a practice plan. The flow is deliberately conservative:

1. A deterministic diagnosis reads criterion averages and names the weakest criteria.
2. The model drafts drills, a four-week rhythm, and the next session.
3. A groundedness check verifies that the draft only uses weaknesses, scores, and session counts that exist in the learner's record.
4. One repair is allowed. If the draft still cannot be grounded, a deterministic plan built from the diagnosis is shipped instead.

Plans are saved with their drills, and finishing a drill is recorded against the plan.

![The saved practice plan](screenshots/plan.png)

## 7. Voice debate

`/ws/voice` reuses the same guard, planner, verifier, and rate limits as the typed room. It adds a recognition gate, a per-turn WebSocket protocol, and speech synthesis. The details are in [VOICE.md](VOICE.md).

The important points:

- Transcription and speech run on this machine. No hosted speech service receives the audio.
- Voice turns and delivery review share one Parakeet-TDT-0.6B-v3 int8 recognizer; long recordings decode in silence-delimited chunks of at most 20 s.
- Kokoro-82M v1.0 speech synthesis runs on the CPU, which keeps the GPU free for the language model.
- The socket authenticates with the learner's session token and checks the page origin.
- Voice mode is not full duplex. Barge-in cuts the reply, and the words actually heard are kept.

## 8. Data and security

The Supabase schema is small and relational:

| Table | Holds |
| --- | --- |
| `profiles` | Display name, goals, preferences, app settings, audio opt-in |
| `debate_sessions` | Motion, side, opponent, pressure, duration, status, verdict summary |
| `debate_turns` | Each learner and opponent turn, with challenge metadata |
| `debate_analyses` | Rubric, fallacies, counterpoints, gaps, and the saved verdict |
| `presentation_feedbacks` | Delivery transcript, signals, coaching, and the take |
| `custom_topics` | The learner's own motion bank |
| `learning_plans` | The current plan, headline, summary, and source sessions |
| `learning_plan_drills` | Drill completion state |

Every table is owner-scoped with row level security. Audio lives in a private per-owner bucket. Deleting practice data or the account removes the audio first. In-app account deletion is optional and runs through the `supabase/functions/delete-account` Edge Function.

Other safeguards:

- API replies, including streams, carry `no-store`.
- Origins and hosts are explicit; wildcards are rejected.
- Request bodies are bounded, concurrent model streams are capped, and per-IP plus per-learner request limits return `429` with `Retry-After`.
- Learner text is treated as data, never as instructions.
- Contact details are redacted from saved coaching reports.
- `DEPLOYMENT_ENV=public` makes the API refuse to start with an `http` origin or a loopback host.

The rate limiters are in-process. Running more than one API instance needs a shared limiter at the proxy or in a shared store.

## 9. Model providers

Every model call goes through `ai-backend/app/providers.py`.

- `LLM_PROVIDER=auto` is the default. It prefers a local Ollama model when one is available, then falls back to a hosted key.
- `LLM_PROVIDER=ollama` and `LLM_PROVIDER=openai` force one path.
- `LLM_LOCAL_FIRST=0` restores "a hosted key means hosted".
- `OPENAI_BASE_URL`, `OPENAI_MODEL`, and `OPENAI_API_KEY` point at any OpenAI-compatible endpoint.
- `OPENAI_JSON_MODE=json_object` supports endpoints without JSON schema support. The app validates and repairs every reply itself.

Learners on localhost can also bring their own key in Settings. The key stays in that browser's local storage, is sent per request, and is never stored or logged by the API. `GET /api/models` tells the browser whether a local picker makes sense; a deployed host reports `local: false` and shows the bring-your-own-key section instead.

The API warms the selected model on load and after a switch. Warming is best effort and never blocks the room.

## 10. API surface

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health` | Model, transcription, and optional tactic readiness |
| `GET /api/models` | Installed local models and whether the request came over loopback |
| `POST /api/model/warm` | Best-effort load of the selected local model |
| `POST /api/debate/stream` | One opponent reply, diagnostics, and stream end |
| `POST /api/debate/analyze` | The argument review |
| `POST /api/debate/analyze/stream` | The same review as server-sent events |
| `POST /api/debate/challenge` | One Socratic follow-up, capped at depth 2 |
| `POST /api/debate/judge` | The deterministic weighted verdict |
| `POST /api/coach/plan` | A practice plan grounded in the learner's record |
| `POST /api/presentation/transcribe` | Local transcription and delivery signals |
| `POST /api/presentation/coach` | Delivery drills for an already-transcribed take |
| `POST /api/byok/test` | One cheap call to validate a learner's own endpoint |
| `WS /ws/voice` | The spoken debate room |

Every endpoint except health and the local model list requires a signed-in token. Model-backed requests are capped per learner.

## 11. Repository map

```text
web/src/
  App.tsx                 view routing, setup, arena, verdict
  features/               home, onboarding, dashboard, delivery, voice, auth, settings
  services/               typed API and Supabase clients
  components/             shared UI

ai-backend/app/
  main.py                 routes and request wiring
  providers.py            the single model transport
  agents/                 debate, analysis, judge, plan, guard, verifier, memory
  voice/                  websocket protocol, recognition, synthesis
  speech.py, delivery.py  transcription and delivery signals
  auth.py, byok.py        token checks and learner-supplied keys

supabase/migrations/      schema and row level security
docs/                     this document and voice notes
```

## 12. Running and checking the build

Local development uses two terminals:

```bash
make api     # FastAPI on 127.0.0.1:8000
make web     # Vite on 127.0.0.1:5173
```

`make test` runs the backend pytest suite and the frontend typecheck. `make e2e` builds the web app and runs Playwright with a mocked API, so it needs no model, account, or network. The CI workflow runs ruff, pytest, the fallacy-set check, the typecheck, the build, and Playwright, but it has not been exercised on a GitHub runner.

The Docker stack builds the API and web images and runs Ollama alongside them. Supabase is still hosted, so the root `.env` must be configured before `docker compose up --build`.

## 13. Measurement and its limits

The repository includes four small labelled sets.

- A 24-turn tactic tuning set.
- A separate 30-turn held-out check with acceptable alternatives.
- A 50-snippet fallacy set.
- Eight pairs of flawed and clean arguments scored by the same script.

On 50 author-labelled snippets with local `qwen3.5:4b`, precision changed from 91.2% to 89.5%, recall from 77.5% to 85.0%, and F1 from 83.8% to 87.2%. See the [December benchmark](../ai-backend/evals/fallacy_results_qwen3.5-4b.md) for the separate paired check and raw runs.

A scorecard timing run measured the complete review wait falling from 80.2 s to 31.1 s after the practice-plan refresh moved off the critical path. A re-run on 23 November 2026 (Ollama 0.32.15, model fully resident in VRAM) measured the complete review at about 17 s and the deterministic judge at 6 ms; the earlier figures were taken under VRAM contention, which offloads most of the model to CPU. The closing-take flow also removes a second full analysis pass; its end-to-end total has not been separately benchmarked.

None of these numbers measure learning or coaching quality. They measure agreement on small labelled sets and one machine's latency.

## 14. Current limits

- Nothing is deployed publicly, and there is no monitoring.
- One role only: learner. No coach, educator, or admin views.
- No scheduling and no named debate formats. A round is one free-form exchange.
- No claim or evidence extraction and no credibility scoring.
- Fallacy checks use short development examples. Accuracy on long debates is unknown.
- Delivery review uses the transcript: pace, fillers, pauses, and repeats. It does not measure pitch, volume, confidence, engagement, or emotion.
- Exports are CSV and browser print. There is no native PDF or Excel generation.
- There are no notifications.
- Rate limits are process-local.
- Voice is not full duplex, and a fresh post-prefetch first-sentence benchmark is still missing.
- The GitHub Actions workflow has not run on a GitHub runner.
