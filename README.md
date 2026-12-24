# Verdict

**Debate practice, with a point of view.**

Verdict is an AI debate coach for students and self-directed learners. Pick a motion, choose a side, and argue it live against an opponent with a distinct style. Then get a review of what you argued and how you sounded saying it.

Open [Verdict on Cloudflare Pages](https://verdict-teams.pages.dev). Practice needs a Supabase account. See the [release checklist](docs/DEPLOYMENT.md) for the hosted API, speech configuration and rollback steps.

![The Verdict landing page](docs/screenshots/landing.png)

[Watch a 49 second walkthrough of a real signed-in session](docs/demo.webm).

## What it does

- **Live debate.** Three opponents, three pressure levels, a 2 to 10 minute clock, and saved transcripts. Each reply is drafted, checked, and labelled as checked, recovered after review, or an on-motion redirect.
- **Argument review.** Five rubric ratings, fallacy flags quoted from your own words, and five counterpoint styles.
- **Weighted verdict.** Argument, evidence, logic, rebuttal, and communication combine 30/20/20/15/15. A dimension with no evidence is left out, and the remaining weights are rescaled and disclosed.
- **Delivery review.** A closing take is transcribed locally, then reviewed for pace, fillers, and pauses with timestamped drills.
- **Practice plan and progress.** Saved reviews drive focused drills, a four-week rhythm, and an analysis view with trends, strengths, and streaks.
- **Voice debate.** Speak a turn and hear the opponent answer in a persona voice, all on your machine.
- **Your data.** Supabase sign-in, owner-scoped storage, CSV export, print, and delete controls.

## A round, end to end

**Set the terms.**

![Setting up a real round](docs/screenshots/setup.png)

**Argue it live.**

![A real rehearsal in the arena, with checked replies from the Skeptic](docs/screenshots/arena.png)

**Read the verdict.**

![The saved verdict from that round](docs/screenshots/verdict.png)

**Watch the record.**

![The analysis view with real saved rounds](docs/screenshots/analysis.png)

## Run it locally

You need Node.js 20.19+ or 22.12+, Python 3.12 or 3.13, `uv`, a model source (llama.cpp locally, Ollama, or any OpenAI-compatible endpoint), and a Supabase project.

Create the Supabase project, run the SQL files in `supabase/migrations/` in filename order (or paste `supabase/apply-all-migrations.sql` into the SQL Editor), allow `http://127.0.0.1:5173` as a redirect, and set a password rule of 12 or more characters.

The fastest local setup serves the Q4_K_M weights with [llama.cpp](https://github.com/ggml-org/llama.cpp): put a CUDA build in `ai-backend/tools/llama.cpp/` and the GGUF (for example `Qwen3.5-4B-Q4_K_M.gguf` from Unsloth, or the blob Ollama stores for `qwen3.5:4b`) at `ai-backend/models/qwen3.5-4b-q4_k_m.gguf`, then in `ai-backend/.env` set `LLM_PROVIDER=openai`, `OPENAI_BASE_URL=http://127.0.0.1:8080/v1`, `OPENAI_MODEL=verdict-qwen35`, `OPENAI_JSON_MODE=json_schema` (loopback servers need no API key). On an RTX 4050 Laptop this measured ~45 tok/s decode single-stream and ~20 tok/s per branch with three concurrent calls (and no cliff at large context, unlike Ollama past 16k) — but only with explicit `-ngl all` and q8_0 KV (below): the default `-ngl auto` against a 64k f16 KV pool silently leaves part of the model on the CPU when desktop apps share the 6 GiB GPU, roughly halving decode and pushing a full verdict past 60s. Its 4 slots batch the review's three concurrent calls — far ahead of Ollama's parallel mode on the same weights. Duck-typing note: Ollama (`ollama pull qwen3.5:4b`, `LLM_PROVIDER=ollama`) still works as the fallback, at a 16k practical context ceiling.

```bash
# 1. Model (llama.cpp; see above for the one-time layout)
ai-backend/tools/llama.cpp/llama-server -m ai-backend/models/qwen3.5-4b-q4_k_m.gguf \
  -c 65536 -fa on -ctk q8_0 -ctv q8_0 -np 4 -ngl all --reasoning off \
  --spec-type ngram-mod --alias verdict-qwen35 --host 127.0.0.1 --port 8080
# (-c is the KV pool shared by slots: 65536 / 4 = 16384 tokens per request.
#  -ngl all + q8_0 KV keep the whole model GPU-resident on a 6 GiB card;
#  see the tok/s note above.)

# 2. API
cd ai-backend
cp .env.example .env        # set SUPABASE_URL and the llama.cpp settings above
uv sync
uv run uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

In a second terminal, from the repository root:

```bash
cd web
cp .env.example .env        # set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY
npm install
npm run dev
```

Open `http://127.0.0.1:5173`.

From the repository root, `make api` and `make web` start the same two services. `make test` runs the backend suite and the frontend typecheck, and `make e2e` runs the Playwright suite with a mocked API.

On Windows PowerShell (the Makefile targets use Unix syntax), the equivalent is:

```powershell
.\scripts\dev.ps1          # starts background services and waits for readiness
.\scripts\dev.ps1 -ApiOnly
.\scripts\dev.ps1 -Hosted  # DeepRelay and Deepgram
.\scripts\dev.ps1 -Local   # local llama.cpp and speech weights
.\scripts\test.ps1         # ruff + pytest + web typecheck
.\scripts\test.ps1 -LocalModel  # also run a real debate, review and speech round trip
.\scripts\test.ps1 -E2E    # also run the mocked Chromium suite
.\scripts\stop.ps1         # stop services launched by this checkout
```

Open http://127.0.0.1:5173. Logs are in `ai-backend/.dev-logs/`. For the browser suite, run `npx.cmd playwright install chromium --only-shell` once from `web`.

#### Windows presentation mode

Set `DEEPRELAY_API_KEY` and `DEEPGRAM_API_KEY` in the Windows environment or the ignored `ai-backend/.env`. Set `VERDICT_PROFILE=hosted` there to make hosted mode the default for `dev.ps1`. Keep the local settings below for fallback. Never put provider secrets in the web configuration. Clear any personal model override in browser Settings to use the server selection.

The hosted launcher uses DeepRelay's `deeprelay/deepseek-v4.1-flash-1214` for text, Deepgram Nova-3 for speech recognition and Aura-2 for playback. Debate text and coaching inputs go to DeepRelay. Audio and text for synthesis go to Deepgram. Both services require internet and usage credit. Sign-in and saved sessions still use Supabase.

Run this optional paid rehearsal from the repository root. It uses a synthetic learner in a separate test process, generates a debate response and review, then synthesizes, transcribes and coaches a sentence. The health endpoint alone checks configuration and does not confirm credits.

```powershell
Push-Location ai-backend
try { uv run --group tts python -m scripts.hosted --smoke } finally { Pop-Location }
```

To switch profiles, finish the current round, run `.\scripts\stop.ps1`, then `.\scripts\dev.ps1 -Local` or `.\scripts\dev.ps1 -Hosted` and refresh the browser. The local option still needs Supabase for sign-in.

The Windows launcher uses `ai-backend/tools/llama.cpp/llama-server.exe` (CUDA build) and `ai-backend/models/qwen3.5-4b-q4_k_m.gguf` with `LLM_PROVIDER=openai`, `OPENAI_BASE_URL=http://127.0.0.1:8080/v1` and `OPENAI_MODEL=verdict-qwen35` in `ai-backend/.env`. Start the stack before using `-LocalModel`. This test uses an in-process test identity and requires both speech models. The running API still requires sign-in. On a 6 GB GPU, check `ollama ps` if inference slows down. If a second copy is idle, `ollama stop qwen3.5:4b` frees its GPU memory.

`uv` fetches the pinned Python 3.12 for the backend, so a system Python 3.15 is not a problem; the `tts` dependency group (Kokoro-82M v1.0 voice) is included by `uv sync --group tts` if you install dependencies yourself. Speech model weights (Parakeet STT, Kokoro-82M v1.0) are downloaded once into `ai-backend/models/` per [`docs/VOICE.md`](docs/VOICE.md); they are never committed.

To run the whole stack in containers, configure Supabase in a root `.env` copied from `.env.docker.example`, then:

```bash
docker compose up --build
```

Open `http://localhost:8080`.

To use a hosted model instead of Ollama, set `OPENAI_API_KEY`, `OPENAI_BASE_URL`, and `OPENAI_MODEL` for the API. The key stays on the server. Full settings are in [`ai-backend/.env.example`](ai-backend/.env.example).

## Progress

| Milestone | State |
| --- | --- |
| 1. Setup and sessions | Complete. Learner accounts, saved and resumable rounds, and a topic bank. |
| 2. Argument and fallacy analysis | Complete. Five ratings, eight fallacy types, and five counterpoints. [December benchmark](ai-backend/evals/fallacy_results_qwen3.5-4b.md) on 50 snippets with `qwen3.5:4b` measured 89.5% precision and 85.0% recall. |
| 3. Debate simulation and coaching | Complete. Streaming opponent, follow-ups, memory, practice plan, and analysis dashboard. |
| 4. Delivery, testing, deployment | Partial. Delivery analytics, tests, and Docker exist. Nothing is deployed publicly, and there is no monitoring or native PDF and Excel export. |

## Architecture

| Layer | Built with | Role |
| --- | --- | --- |
| Web | React 19, TypeScript, Vite | Interface, session state, and saved work |
| API | Python, FastAPI, Pydantic, LangGraph | Every model call, check, and score |
| Model | Ollama, or any OpenAI-compatible API | Replies, reviews, plans, and drills |
| Speech | Parakeet-TDT-0.6B-v3, Kokoro-82M v1.0 (ONNX Runtime) | Local transcription and speech |
| Data | Supabase | Sign-in, Postgres with row level security, private audio |

The browser never calls a model. It sends the learner's words to the API, and the API builds each prompt, validates the reply, and returns text.

The full flow, data model, scoring rules, and current limits are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Voice details are in [docs/VOICE.md](docs/VOICE.md).

## Tests

`make test` covers the backend and the frontend typecheck. `make e2e` covers the browser flows against a mocked API, so it needs no model or account. The workflow in `.github/workflows/ci.yml` runs lint, tests, typecheck, and build.

## License

MIT. See [LICENSE](LICENSE).
