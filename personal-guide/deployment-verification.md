# Deployment verification — arena + verdict

Verified 23 November 2026 against the built images, a real Supabase token, and a real Ollama
model. Voice is deliberately out of scope for this check.

## What was tested, and how

Two deployments were exercised end-to-end:

1. **Docker compose stack** (the local "deployed" build): nginx on `:8080`, the rebuilt
   `api` and `web` images, host Ollama via `host.docker.internal`, Supabase auth.
2. **Hosted-provider configuration** (the documented Render setup): a second API instance
   with `LLM_PROVIDER=openai`, `OPENAI_JSON_MODE=json_object`, pointed at a mock
   OpenAI-compatible server that reproduced Groq's `json_validate_failed` on the first attempt.

A disposable Supabase account was created for the run. All test rows were deleted afterward.

## Results — 10/10 API checks each deployment

| Check | Docker (Ollama) | Hosted (mock) |
| --- | --- | --- |
| Health via nginx / direct | PASS `status=ready` | PASS `provider=openai` |
| CORS preflight for the app origin | PASS | PASS |
| Foreign origin blocked | PASS (400) | PASS (400) |
| Arena without a token | PASS (401) | PASS (401) |
| **One live arena turn (SSE)** | PASS, 60 words, `verified=True` | PASS, JSON-mode retry fired |
| Socratic challenge | PASS | PASS |
| **Verdict analysis stream** | PASS, ratings + 5 counterpoints | PASS, ratings + fallacy + 5 |
| **Judge verdict** | PASS, overall 3.6, 4 dims | PASS, overall 3.0, 4 dims |
| **Judge with archived delivery (segments=[])** | PASS, communication 4.0 | PASS, communication 4.0 |
| Practice plan | PASS, grounded | PASS, deterministic fallback |

The archived-delivery row is the 23 November schema fix: an archived take has no timestamped
segments, and re-scoring it now succeeds instead of returning 422.

## Results — 9/9 persistence checks under real RLS

With the same learner token against Supabase directly:

- create a `debate_sessions` row, save ordered `debate_turns`, read them back for resume;
- save and reload a `debate_analyses` row;
- save, update, and reload `presentation_feedbacks`;
- owner reads their own session; all test rows deleted cleanly.

## Deployment guard checks

- `DEPLOYMENT_ENV=public` + `WEB_ORIGIN=https://...` + explicit `ALLOWED_HOSTS` starts.
- `DEPLOYMENT_ENV=public` with an `http://` origin refuses to start (as designed).
- The frontend production build (`npm run build`) succeeds; the SPA is served with a
  deep-link fallback on nginx.

## What deployment still requires (configuration, not code)

1. **Hosted model**: set `LLM_PROVIDER=openai`, `OPENAI_BASE_URL`, `OPENAI_API_KEY`,
   `OPENAI_MODEL`, and `OPENAI_JSON_MODE=json_object` for Groq/gpt-oss. The retry path was
   exercised against a mock; run one real turn with your own key before the talk.
2. **Public deployment**: `DEPLOYMENT_ENV=public`, the exact `https://` frontend origin in
   `WEB_ORIGIN`, and the API hostname in `ALLOWED_HOSTS` (no scheme, no loopback).
3. **Frontend build**: `VITE_API_BASE_URL` must be the API **origin only** (no path);
   `VITE_SUPABASE_URL` and the publishable key must be set at build time.
4. **Supabase**: run every migration in filename order, and add the deployed frontend URL to
   the auth redirect allowlist.
5. **Closing takes on a small host**: set `STT_PROVIDER=hosted` with
   `STT_API_BASE`/`STT_API_KEY`/`STT_API_MODEL` (or reuse the OpenAI key). Without it the API
   tries to download the 1.5 GB local model into the instance. The compose file now exposes
   these variables; the Render guide already documents them.
6. **Cold starts**: Render's free service sleeps after 15 minutes and takes about a minute to
   wake. Hit it before a demo.

## Known non-blocking gaps

- The voice socket still uses local Whisper for spoken input; that is the out-of-scope voice path.
- Deployed voice has no local Kokoro weights in the image; use browser speech or Groq Orpheus.
- A disposable test account remains in the Supabase project:
  `verdict.deploy.test.2026@gmail.com`. Its practice data was deleted; remove the user in the
  Supabase dashboard if it is not wanted.

## How to re-run

```sh
# local: make api + make web, then run the script against :8000 / :5173
# deployed: docker compose up -d --no-deps api web (with host Ollama reachable)
#   then run the same checks against :8080
```

The automated suites remain the first line: `cd ai-backend && uv run pytest` and
`cd web && npx playwright test` (both green on 23 November).