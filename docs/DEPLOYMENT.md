# Verdict release checklist

The existing frontend is [verdict-teams.pages.dev](https://verdict-teams.pages.dev). Its API is [verdict-api-m3yf.onrender.com](https://verdict-api-m3yf.onrender.com/api/health). Use the existing services. The root `render.yaml` describes an alternative static frontend.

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

The production check uses temporary signing keys on loopback. The candidate check loads local files with the Pages headers in Chromium and contacts the existing Render API without account credentials. It expects HTTP 401 and WebSocket 4401 for a guest. A 1006 closure is inconclusive. Check Render logs for the handshake and repeat on the presentation network before relying on voice.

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
| DEEPGRAM_API_KEY | New Render secret, rotated before use |

Remove conflicting issuer and JWKS overrides unless they point to the same Supabase project. The launcher selects DeepRelay Flash 1214, Nova-3 and Aura-2. Existing personal model overrides in browser settings can change text inference. Deployment health reports configuration only. Check provider credit and complete a signed-in practice round to verify billing and model access.

## Cloudflare Pages

Use root `web`, build command `npm run build`, output `dist`, Node 22. Set `VITE_API_BASE_URL=https://verdict-api-m3yf.onrender.com`, `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Keep provider keys and Supabase secret keys out of Pages. Leave `VITE_BROWSER_SPEECH` unset. Pages supplies `CF_PAGES=1`. The local archive is `dist/verdict-teams-pages.zip` and contains the same static build.

## Release and rollback

1. Record both current deployment IDs and the existing Render settings. Verify the pending Supabase migrations against the migration history. Allow the Pages origin and the app's sign-in and recovery callback URLs in Supabase.
2. After approval, release the API first. Check that health shows `deeprelay/deepseek-v4.1-flash-1214` and both speech fields show `deepgram`. Release Pages and run `node scripts/check-deployment.mjs` from `web`.
3. With a test learner, sign in, send a typed argument, open voice, speak a follow-up, listen for the reply, record a closing take, generate the review and reopen it from the archive after reload. Check that the transcript and scores persisted. Sign out.
4. If a release fails, restore the prior Pages deployment and Render deployment and settings. For a presentation fallback, run `.\scripts\dev.ps1` locally and open http://127.0.0.1:5173. The local hosted profile still needs internet. The `-Local` option uses local inference and still needs Supabase sign-in.

