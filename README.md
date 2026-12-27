# Verdict

Verdict is a debate and presentation coach built during the **Infosys Springboard AI Internship**. Students can rehearse a motion against an AI opponent, review the reasoning in their own words and practise delivering a closing statement.

[Open Verdict](https://verdict-teams.pages.dev) · [Watch the recorded walkthrough](docs/demo.webm) · [Run locally](#run-locally) · [Explore the architecture](docs/ARCHITECTURE.md)

The app requires sign-in. The recording, screenshots and evaluation results are available without an account.

**Skill evidence** is under Analysis. Check a completed debate against five reasoning skills, inspect the quoted passages and follow prerequisite links. The [Phase 2 guide](docs/ADAPTIVE-COACH.md#implementation-and-limits) covers assistance, delivery events, retesting and database activation.

**Experimental adaptive planning** is available under Account → Practice plan. Enable Adaptive review before building or rebuilding a plan. The coach can inspect recent review notes and trends, then choose a supported focus. Expand the action history on the saved plan to see what ran. See the [implementation roadmap](docs/ADAPTIVE-COACH.md) for the design, limits and later phases.

![A debate in progress against the Skeptic](docs/screenshots/arena.png)

## A practice round

1. **Choose a motion.** Pick a side, an opponent and a pressure level. Set the clock for 2–10 minutes.
2. **Make a case.** Type or speak. The opponent can question an assumption, ask for evidence or challenge a consequence. A verifier checks the draft before the reply is saved.
3. **Review the argument.** The report rates five criteria, quotes possible fallacies and suggests counterarguments. Each flagged quote must appear in a learner turn or the closing statement.
4. **Review delivery.** Record or upload a closing statement of up to three minutes. The coach uses timestamps to point out pauses, fillers and changes in pace. The delivery room also supports standalone practice.
5. **Practise again.** Reopen previous rounds, compare scores and work through drills based on saved reviews.

| [Round setup](docs/screenshots/setup.png) | [Verdict](docs/screenshots/verdict.png) | [Progress](docs/screenshots/analysis.png) |
| --- | --- | --- |
| ![Motion and opponent selection](docs/screenshots/setup.png) | ![Score breakdown](docs/screenshots/verdict.png) | ![Analysis across saved rounds](docs/screenshots/analysis.png) |

## How the score works

LangGraph runs the rubric, fallacy check and counterarguments in parallel. A separate scoring function weights argument (30%), evidence (20%), logic (20%), rebuttal (15%) and communication (15%). If a learner skips the closing statement, the scorecard explains the missing communication score and rescales the remaining weights. At least three dimensions are required.

The [scoring rules](docs/ARCHITECTURE.md#the-weighted-verdict) explain how the transcript affects the result. The scores are for practice. The system does not verify factual claims.

## Evaluation

On 50 author-labelled snippets, the revised fallacy detector found 34 of 40 expected labels and produced four false positives. With local `qwen3.5:4b`, precision fell from 91.2% to 89.5% while recall rose from 77.5% to 85.0%. On a separate set of eight matched pairs, it flagged two of the eight sound arguments.

These small development sets measure label agreement. Performance on full debates may differ. The [benchmark report](ai-backend/evals/fallacy_results_qwen3.5-4b.md) includes raw results, errors by category and reproduction commands.

## Run locally

For a typed round, install Node.js 22.12+, [uv](https://docs.astral.sh/uv/) and [Ollama](https://ollama.com/). The backend pins Python 3.12. Speech model downloads are optional.

1. Create a Supabase project. Run [the combined SQL script](supabase/apply-all-migrations.sql) once in a new project's SQL editor. For an existing database, apply only missing [migrations](supabase/migrations) in filename order.
2. Allow `http://127.0.0.1:5173` in the Supabase redirect settings. Set the minimum password length to 12 characters.
3. Start Ollama and run `ollama pull qwen3.5:4b`. If using `ollama serve`, leave it running in its own terminal.
4. Copy [ai-backend/.env.example](ai-backend/.env.example) to `ai-backend/.env` and [web/.env.example](web/.env.example) to `web/.env`. Fill in the following values.

| File | Settings |
| --- | --- |
| `ai-backend/.env` | Set `SUPABASE_URL` to the project URL and `LLM_PROVIDER=ollama`. |
| `web/.env` | Set `VITE_SUPABASE_URL` to the same URL and `VITE_SUPABASE_PUBLISHABLE_KEY` to the publishable key. Leave `VITE_API_BASE_URL` empty for the local proxy. |

Start the API from the repository root.

```sh
cd ai-backend
uv sync --frozen
uv run python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

Start the web app in a second terminal from the repository root.

```sh
cd web
npm ci
npm run dev
```

Open [the local app](http://127.0.0.1:5173), sign in and start a round. If the opponent is unavailable, check [API health](http://127.0.0.1:8000/api/health) and confirm that `ollama list` includes the selected model.

See [voice setup](docs/VOICE.md), [Windows, Docker and hosted options](docs/DEPLOYMENT.md) and [data handling](SECURITY.md). The hosted app sends debate content to DeepRelay and uses Deepgram for speech. Local inference still uses Supabase for accounts and saved work.

## Tests

The automated suites use test identities and simulated providers. They run without a Supabase project, downloaded models or paid credentials.

```sh
cd ai-backend
uv sync --frozen
uv run ruff check .
uv run python -m pytest
uv run python -m scripts.check_production
cd ../web
npm ci
npx playwright install chromium
npm run test:e2e
```

Playwright builds the React app with fixture settings and runs Chromium against mocked services. The [CI workflow](.github/workflows/ci.yml) also checks the Pages build and validates both fallacy datasets.

For additional settings checks, run `npm run preview -- --port 4173` in `web` after Playwright finishes. In another terminal in `web`, run `node scripts/settings-check.mjs` and `node scripts/account-settings-check.mjs`. These scripts expect the Playwright fixture build.

## Repository guide

| Directory | Contents |
| --- | --- |
| [web](web) | React, TypeScript and Vite client, with Playwright tests |
| [ai-backend](ai-backend) | FastAPI routes, LangGraph agents, scoring, speech and evaluations |
| [supabase](supabase) | Database migrations, access policy tests and account deletion function |
| [scripts](scripts) | PowerShell commands for development, testing and releases |
| [docs](docs) | Architecture, voice setup, deployment and the recorded demo |

Released under the [MIT License](LICENSE).
