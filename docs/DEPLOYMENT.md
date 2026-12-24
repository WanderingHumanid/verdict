# Running and deploying Verdict

For a typed round with Ollama, follow the [local setup](../README.md#run-locally). The alternatives below use the same Supabase project settings.

## Windows

After installing dependencies and configuring both environment files, run these PowerShell scripts from the repository root.

| Command | Purpose |
| --- | --- |
| `.\scripts\dev.ps1 -Local` | Start the API and web client using the configured local endpoint |
| `.\scripts\dev.ps1 -Hosted` | Use DeepRelay for text and Deepgram for speech |
| `.\scripts\stop.ps1` | Stop the services launched by this checkout |
| `.\scripts\test.ps1 -E2E` | Run lint, backend tests, type checking and browser tests |
| `.\scripts\test.ps1 -LocalModel` | Include a live local inference check with speech models installed |

Install Chromium once with `npx playwright install chromium` in `web`. Logs go to `ai-backend/.dev-logs/`. Stop services before changing profiles. A personal model selection in Settings can override the server's text model.

### llama.cpp

The Windows launcher can start a CUDA build at `ai-backend/tools/llama.cpp/llama-server.exe` with weights at `ai-backend/models/qwen3.5-4b-q4_k_m.gguf`. Set the following in `ai-backend/.env`.

```dotenv
LLM_PROVIDER=openai
OPENAI_BASE_URL=http://127.0.0.1:8080/v1
OPENAI_MODEL=verdict-qwen35
OPENAI_JSON_MODE=json_schema
```

The [launcher](../scripts/dev.ps1) allocates three slots with 16,384 tokens each. The loopback server needs no API key. Download [speech weights](VOICE.md#local-setup) separately for local voice.

### Hosted inference

Set `DEEPRELAY_API_KEY` and `DEEPGRAM_API_KEY` in the API environment. From `ai-backend`, `uv run python -m scripts.hosted` starts the hosted profile on any supported platform. On Windows, `VERDICT_PROFILE=hosted` selects this profile by default for `dev.ps1`.

The optional `uv run python -m scripts.hosted --smoke` check makes billable requests for debate, review, synthesis and transcription. The health endpoint alone cannot verify remaining credit.

## Docker Compose

Copy [the Docker template](../.env.docker.example) to `.env` in the repository root. Set `SUPABASE_URL`, `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Allow `http://localhost:8080` in Supabase. Free ports 8080, 8000 and 11434 before starting.

Run `docker compose up --build` from the root, wait for model downloads and open [localhost:8080](http://localhost:8080). Set `OLLAMA_PULL_MODELS=qwen3.5:4b` to download only the default model. Compose mounts `ai-backend/models` read-only for local speech.

## Hosted release

The [Cloudflare Pages client](https://verdict-teams.pages.dev) connects to the [Render API](https://verdict-api-m3yf.onrender.com/api/health). Replace both hostnames below when deploying a separate instance.

## Verify before publishing

From the repository root in PowerShell, with web dependencies installed, run these commands sequentially. Playwright rebuilds `web/dist` with fixture credentials, so always run the release build last.

```powershell
.\scripts\test.ps1 -E2E
Push-Location ai-backend
try { uv run --group tts python -m scripts.check_production } finally { Pop-Location }
.\scripts\release.ps1
Push-Location web
try { node scripts/check-deployment.mjs --candidate } finally { Pop-Location }
```

The production check uses temporary signing keys on loopback. The candidate check loads local files with the Pages headers in Chromium and contacts the existing Render API without account credentials. It expects HTTP 401 and WebSocket 4401 for a guest. A 1006 closure is inconclusive. Check Render logs for the handshake and repeat on the target network before relying on voice.

## Render API

Use the existing service with root directory `ai-backend`. For Docker use `Dockerfile` and its default runtime command. Remove any old start override that invokes `app.main` directly. For a native Python service use Python 3.12, build with `pip install uv && uv sync --frozen --no-default-groups` and start with `.venv/bin/python -m scripts.hosted`. Use one worker and health path `/api/health`. Render supplies `PORT`.

| Setting | Value |
| --- | --- |
| DEPLOYMENT_ENV | production |
| VERDICT_PROFILE | hosted |
| WEB_ORIGIN | https://verdict-teams.pages.dev |
| ALLOWED_HOSTS | verdict-api-m3yf.onrender.com |
| SUPABASE_URL | Same project URL as the frontend |
| DEEPRELAY_API_KEY | Render secret |
| DEEPGRAM_API_KEY | Render secret |

Remove conflicting issuer and JWKS overrides unless they point to the same Supabase project. The launcher selects DeepRelay Flash 1214, Nova-3 and Aura-2. Existing personal model overrides in browser settings can change text inference. Deployment health reports configuration only. Check provider credit and complete a signed-in practice round to verify billing and model access.

## Cloudflare Pages

Use root `web`, build command `npm run build`, output `dist`, Node 22. Set `VITE_API_BASE_URL=https://verdict-api-m3yf.onrender.com`, `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Keep provider keys and Supabase secret keys out of Pages. Leave `VITE_BROWSER_SPEECH` unset. Pages supplies `CF_PAGES=1`. The local archive is `dist/verdict-teams-pages.zip` and contains the same static build.

## Release and rollback

1. Record both current deployment IDs and the existing Render settings. Verify the pending Supabase migrations against the migration history. Allow the Pages origin and the app's sign-in and recovery callback URLs in Supabase.
2. Release the API first. Check that health shows `deeprelay/deepseek-v4.1-flash-1214` and both speech fields show `deepgram`. Release Pages and run `node scripts/check-deployment.mjs` from `web`.
3. With a test learner, sign in, send a typed argument, open voice, speak a follow-up, listen for the reply, record a closing take, generate the review and reopen it from the archive after reload. Check that the transcript and scores persisted. Sign out.
4. If a release fails, restore the prior Pages deployment and Render deployment and settings. For a local fallback, run `.\scripts\dev.ps1` locally and open http://127.0.0.1:5173. The local hosted profile still needs internet. The `-Local` option uses local inference and still needs Supabase sign-in.
