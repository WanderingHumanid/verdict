# Verdict

**Debate practice, with a point of view.**

Verdict is an AI debate coach for students and self-directed learners. Pick a motion, choose a side, and argue it live against an opponent with a distinct style. Then get a review of what you argued and how you sounded saying it.

The app runs locally. Practice needs a Supabase account, and model calls go to Ollama on your machine or to any OpenAI-compatible endpoint you configure. There is no public demo URL yet.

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

You need Node.js 20.19+ or 22.12+, Python 3.12 or 3.13, `uv`, a model source (Ollama locally or an OpenAI-compatible endpoint), and a Supabase project.

Create the Supabase project, run the SQL files in `supabase/migrations/` in filename order, allow `http://127.0.0.1:5173` as a redirect, and set a password rule of 12 or more characters.

```bash
# 1. Model
ollama pull qwen3.5:4b

# 2. API
cd ai-backend
cp .env.example .env        # set SUPABASE_URL, keep the Ollama defaults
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
| 2. Argument and fallacy analysis | Complete. Five ratings, eight fallacy types, and five counterpoints. Fallacy recall is weak: 35 to 45% on a 50 snippet check. |
| 3. Debate simulation and coaching | Complete. Streaming opponent, follow-ups, memory, practice plan, and analysis dashboard. |
| 4. Delivery, testing, deployment | Partial. Delivery analytics, tests, and Docker exist. Nothing is deployed publicly, and there is no monitoring or native PDF and Excel export. |

## Architecture

| Layer | Built with | Role |
| --- | --- | --- |
| Web | React 19, TypeScript, Vite | Interface, session state, and saved work |
| API | Python, FastAPI, Pydantic, LangGraph | Every model call, check, and score |
| Model | Ollama, or any OpenAI-compatible API | Replies, reviews, plans, and drills |
| Speech | faster-whisper, Kokoro | Local transcription and speech |
| Data | Supabase | Sign-in, Postgres with row level security, private audio |

The browser never calls a model. It sends the learner's words to the API, and the API builds each prompt, validates the reply, and returns text.

The full flow, data model, scoring rules, and current limits are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Voice details are in [docs/VOICE.md](docs/VOICE.md).

## Tests

`make test` covers the backend and the frontend typecheck. `make e2e` covers the browser flows against a mocked API, so it needs no model or account. The workflow in `.github/workflows/ci.yml` runs lint, tests, typecheck, and build.

## License

MIT. See [LICENSE](LICENSE).
