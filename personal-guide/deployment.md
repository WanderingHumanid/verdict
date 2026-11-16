# Deploying Verdict for free

Goal: teammates can open a normal URL and use the app without Ollama or a powerful laptop.
Everything below is **$0** — no card, no paid tier. Verified 16 Nov 2026.

---

## 1. Verified Token Harbor free tier

Sources: official rate-limit docs (`tokenharbor.ai/docs/api/rate-limits`), pricing page, and a third-party probe re-verified 16 Nov 2026.

| Item | Free tier |
| --- | --- |
| Base URL | `https://tokenharbor.ai/v1` (OpenAI-compatible) |
| Free model id | `deepseek-v4.1-flash:free` (also `mimo-v2.6-flash:free`, `th-rudder`) |
| Account rate limit | **60 requests/min, 1,800 requests/hour** — shared across all keys and models |
| IP rate limit | **100 requests/min, 3,000 requests/hour** |
| Per-model limit on `:free` routes | **none** — only the account/IP caps above |
| Concurrency | **no limit**, on any plan |
| Request size | **4 MB max** on free accounts (413 `request_too_large` above that) |
| Allowance | value-based, rolling **7-day** period; exact size **not published** — dashboard shows a percentage |
| At the limit | free routes **stop**, they do not bill your wallet |
| Over rate limit | HTTP 429 with `Retry-After` |
| Activation | you must **enable the `:free` routes in the dashboard** before calling them |
| Data policy | free routes may retain prompts/responses for diagnostics and improvement; staff may read them; upstream providers may train on them under their own terms |

**Important privacy note:** the free route is not private. Learner debate text goes to a third party and may be retained. That is acceptable for practice content, but don't put personal data in a round.

**Name check:** your key was described as "DeepSeek V4.1 Flash 1071". The verified *free* id is `deepseek-v4.1-flash:free`. The `1017` / `1017 Fast` variants on the pricing page are **paid Pass** models. Confirm the exact callable id in your dashboard (or with `curl https://tokenharbor.ai/v1/models -H "Authorization: Bearer $KEY"`) before wiring it in.

**Capacity sanity check:** one debate turn is roughly 3–6 model calls (planner on alternate turns, draft, verifier/repair). A verdict review is ~3 parallel branches. A dozen people doing a few rounds each will stay far below 1,800 calls/hour. The 4 MB request cap is generous for debate transcripts (the app already caps history and analysis turns).

---

## 2. Recommended free architecture

```
Browser (Render static site or Cloudflare Pages — both free)
   │  HTTPS + JSON / SSE
   ▼
FastAPI (Render free web service: 0.1 CPU / 512 MB)
   │  OpenAI-compatible HTTPS — no local model, no GPU, no disk
   ▼
Token Harbor  →  deepseek-v4.1-flash:free

Supabase (free) sits beside the flow: browser signs in and writes its own data under RLS.
```

**You do not need Hugging Face Spaces for this.** Once the model is hosted, the backend is a small stateless web service: Python 3.12 + FastAPI, one worker, no Ollama, no model files, no persistent data. `transcription_available()` only checks whether a package is installed — it never loads Whisper. With voice output set to the browser and typed input, the speech packages are present but idle, so 512 MB is enough.

Why these choices:
- **Render** — free static site **and** free web service in one dashboard; the repo already ships `render.yaml` for the frontend. A free web service sleeps after **15 minutes** idle and takes about **a minute** to wake. 750 free instance-hours/month.
- **Cloudflare Pages** — an equally free, faster alternative for the frontend if you prefer it.
- **Supabase free** — 500 MB DB, 1 GB storage, 50k MAU, unlimited API requests. Pauses after 1 week of inactivity (fine here).

**Hugging Face Spaces is only worth it for one thing:** keeping the full local voice stack (Whisper + Kokoro) on the server. That needs its free CPU-basic hardware (**2 vCPU / 16 GB RAM / 50 GB disk**), sleeps after ~48 h instead of 15 min, and accepts Docker/FastAPI. If voice stays on your laptop for the showcase, skip it.

---

## 3. Step 1 — Supabase (free)

1. Create a free project at supabase.com. Note the **Project URL** and **publishable (anon) key**.
2. Run every file in `supabase/migrations/` in filename order in the SQL editor.
3. In Authentication → URL Configuration, add your frontend URL (e.g. `https://verdict.pages.dev`) to the redirect allowlist.
4. Keep email confirmation on, password ≥ 12 chars with upper/lower/number.
5. Create one test account for the team (or let each teammate sign up).

The API verifies the JWT against Supabase and holds **no database key** — that boundary stays intact.

---

## 4. Step 2 — Backend on Render free web service

1. Push the repo to GitHub and in Render click **New → Web Service** → that repo.
2. Settings:
   - **Runtime:** Docker
   - **Dockerfile path:** `ai-backend/Dockerfile`
   - **Docker build context:** `ai-backend`
   - **Docker build args:** `EXTRAS` = *(empty)* — no Laya, no extras
   - **Plan:** Free (0.1 CPU / 512 MB)
3. Add these **Environment variables** (secret ones marked `●`). Never commit them to git:

| Variable | Value |
| --- | --- |
| `SUPABASE_URL` ● | your Supabase project URL |
| `OPENAI_API_KEY` ● | your Groq key |
| `OPENAI_BASE_URL` | `https://api.groq.com/openai/v1` |
| `OPENAI_MODEL` | `openai/gpt-oss-20b` |
| `WEB_ORIGIN` | `https://your-frontend.pages.dev` (exact origin, comma-separated if several) |
| `ALLOWED_HOSTS` | `your-api.onrender.com` (the API host, no `https://`) |
| `LLM_PROVIDER` | `openai` |
| `OPENAI_JSON_MODE` | `json_object` |
| `STT_PROVIDER` | `hosted` — sends closing takes to Groq Whisper instead of downloading a model |
| `STT_API_MODEL` | `whisper-large-v3-turbo` |
| `DEPLOYMENT_ENV` | `public` — enforces https origins and explicit hosts |
| `MODEL_WARMUP` | `off` — there is no Ollama to warm |
| `VOICE_TTS` | `off` — browser speech output (see §6) |
| `RATE_LIMIT_PER_MINUTE` | `60` |
| `MODEL_RATE_LIMIT_PER_MINUTE` | `12` — leave room for several users |
| `MAX_ACTIVE_STREAMS` | `2` |

`STT_API_BASE` and `STT_API_KEY` can be left empty: hosted transcription falls back to `OPENAI_BASE_URL` / `OPENAI_API_KEY`. Set them only when speech lives on a different provider than chat.

4. After deploy, check `https://your-api.onrender.com/api/health`. Expect:
   - `"provider": "OpenAI-compatible endpoint"`
   - `"model": "openai/gpt-oss-20b"`
   - `"transcription": "ready"`
   - `"status": "ready"` once the first request succeeds.

**Note:** `Settings → Local model` has no effect on the hosted path — `use_model()` only applies to local Ollama models. The API uses `OPENAI_MODEL` for every call. Remove or ignore that control in the deployed build if it confuses teammates.

### Optional: Hugging Face Spaces (only for full server voice)

If you later want Whisper + Kokoro actually running in the deployment, use a free **Docker Space** (CPU-basic: 2 vCPU / 16 GB RAM / 50 GB disk) instead of Render. Secrets/variables are the same as above, except `ALLOWED_HOSTS` becomes `your-space.hf.space`. Add Space front matter:

```yaml
---
title: Verdict API
emoji: ⚖️
colorFrom: indigo
colorTo: gray
sdk: docker
app_port: 8000
---
```

Build from `ai-backend/Dockerfile` with `EXTRAS` empty, keep `VOICE_TTS=auto`, and allow time for the ~338 MB Kokoro and ~150 MB `base.en` Whisper downloads. The Space's 50 GB disk is ephemeral, so those weights re-download after a restart. This is the only reason to prefer Spaces here.

---

## 5. Step 3 — Frontend on Cloudflare Pages (free)

1. Push `web/` to a GitHub repo and connect **Cloudflare Pages** → **Create a project** → that repo.
2. Build settings:
   - Framework preset: **Vite**
   - Build command: `npm run build`
   - Build output directory: `web/dist`
3. Environment variables (in Pages → Settings → Environment variables):
   - `VITE_API_BASE_URL` = `https://your-api.onrender.com` (origin only — no trailing `/api`, no path)
   - `VITE_SUPABASE_URL` = your Supabase URL
   - `VITE_SUPABASE_PUBLISHABLE_KEY` = your publishable key
4. Deploy. Open the `*.pages.dev` URL, sign in, and run one typed turn.

Keep the CSP from `render.yaml` in mind: `connect-src` must allow the API origin and your Supabase project (the current broad `https:` works; narrow it only after everything loads).

---

## 6. Voice in a deployment — the honest options

The local voice pipeline (faster-whisper for input, Kokoro for output) is designed for your laptop. On a free host you have three choices:

### Easiest (recommended for the team build)
- **Output:** `VOICE_TTS=off`. The app already falls back to the browser's `speechSynthesis`; replies are read aloud at no cost and with no model files. Chrome/Edge work best.
- **Input:** use **typed turns**, or the browser-speech test flag below.
- **Delivery takes:** work. `STT_PROVIDER=hosted` sends the closing audio to Groq's Whisper endpoint, which returns the segment timestamps the delivery scorer needs. No Whisper model is downloaded, so a 512 MB instance stays alive.
- Result: typed or browser-spoken debate + spoken opponent + a complete closing take and weighted verdict. Fully free, no model downloads, no audio storage.

### Full voice on a free Hugging Face Space (optional)
Only worth it if you want voice inside the deployed app rather than on your laptop.
HF Spaces has enough RAM for local Whisper + Kokoro. You would:
- keep `VOICE_TTS=auto`, install the `tts` dependency group, and download Kokoro's ~338 MB weights plus espeak-ng;
- let `base.en` Whisper download on first voice turn;
- accept that Space restarts wipe the disk (50 GB is **ephemeral**), so weights must re-download after a restart;
- account for the **GPL-3.0 espeak-ng** licence if the Space is redistributed.
`/ws/voice` checks `WEB_ORIGIN`, so the Pages URL must be listed exactly or the socket closes with 4403.

### Browser speech input — now available for teammate testing
Implemented as an **opt-in test flag**: set `VITE_BROWSER_SPEECH=1` on the frontend build. The voice room then uses `SpeechRecognition` (Chrome/Edge) and sends the recognised text through the socket's existing `text` turn — no server STT, no Whisper download. The normal path (local WAV → server transcription) is untouched when the flag is off. A visible note in the room warns that audio goes to the browser's speech provider.

**Do not enable this for real users.** Audio leaves the browser and goes to the browser vendor's speech service, which contradicts the project's local-first privacy claim. Keep it for the team's test build only. In the socket, browser STT uses the `text` message path, so the server never receives the audio and never stores it.

**My advice for the presentation:** keep full voice on **your** laptop for the live showcase (that is the impressive bit), and give teammates the deployed browser-speech test build. That matches your hardware reality and keeps the story honest.

---

## 6b. Free speech APIs instead of local Whisper + Kokoro

Token Harbor is **text-only** (DeepSeek V4.1 Flash, MiMo V2.6 Flash, TH-Rudder) — it has no speech models. For voice you need a different provider. Verified 16 Nov 2026:

| Provider | What | Free allowance | Card? |
| --- | --- | --- | --- |
| Browser `speechSynthesis` | TTS | unlimited; built into Chrome/Edge, already wired via `VOICE_TTS=off` | none |
| Browser `SpeechRecognition` | STT | free, but Chrome uploads audio to Google — used only behind `VITE_BROWSER_SPEECH=1` for the team test build | none |
| **Groq free** | STT: `whisper-large-v3`, `whisper-large-v3-turbo` | **20 req/min, 2,000 req/day, 7,200 audio-sec/hour, 28,800 audio-sec/day (~8 h/day)**, 100 MB files | no |
| Groq | TTS: `canopylabs/orpheus-v1-english` | docs list 10 req/min, 100 req/day on Free, but the models page marks Orpheus *preview* and priced — verify in your dashboard | no |
| **Cloudflare Workers AI** | STT + TTS: `@cf/openai/whisper-large-v3-turbo` + `@cf/myshell-ai/melotts` | **10,000 Neurons/day total**; Whisper-turbo 46.63 neurons/audio-min (~214 min/day), MeloTTS 18.63 neurons/audio-min (~536 min/day) | no |
| AssemblyAI | STT | one-time $50 trial credit, not a standing free tier | no |

**Best API combo if you want deployed voice:** Groq Whisper-turbo for input + browser `speechSynthesis` for output. Largest free audio allowance, OpenAI-compatible endpoint, and `verbose_json` returns the segment timestamps the delivery scorer needs. This is now wired for **closing takes** (`STT_PROVIDER=hosted`). Spoken debate turns still use the browser-speech test flag or the local engine; moving `/ws/voice` onto hosted Whisper is a possible next step. Cloudflare Workers AI is the all-in-one alternative but shares one 10k-neuron/day budget between STT and TTS.

**Reality check:** the closing-take path in `ai-backend/app/speech.py` now speaks both languages: local faster-whisper (`STT_PROVIDER=local`) or any OpenAI-compatible `/audio/transcriptions` route (`STT_PROVIDER=hosted`). The live voice room still uses `voice/stt.py` (local faster-whisper) for its audio turns, and Kokoro remains local-only.

---

## 7. Verification checklist

```bash
# Groq key works and the model id is callable
curl https://api.groq.com/openai/v1/chat/completions \
  -H "Authorization: Bearer $GROQ_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"openai/gpt-oss-20b","messages":[{"role":"user","content":"Say OK"}]}'

# Closing-take transcription works (after signing in and recording one)
# API health should show "transcription": "ready".

# API health
curl https://your-api.onrender.com/api/health
```

Then in the browser: sign in → one typed turn → check `drafting → checked` → verdict → save → plan tab. If the plan tab is empty, the `learning_plans` migration was not applied.

---

## 8. Gotchas

- **Cold starts:** Render free takes ~1 minute to wake after 15 minutes idle; an HF free Space sleeps after ~48 hours. Hit the URL a couple of minutes before a demo.
- **Groq free limits:** `openai/gpt-oss-20b` allows 30 requests/min and 1,000/day at 8K tokens/min. A verdict fans out several calls, so a full review of a long round can approach the minute limit. If reviews start returning 429, wait a minute or shorten the round.
- **Groq Whisper limits:** 20 requests/min, 2,000/day, and 7,200 audio-seconds/hour (~2 hours) for `whisper-large-v3-turbo`. Each closing take is one request, so a demo will not come close.
- **Don't paste the API key into the browser or git.** It belongs in the host's environment only; `VITE_` variables are public.
- **Supabase free pauses after 1 week of inactivity**; visiting the project resumes it.
- **Groq's free tier may retain prompts.** Don't put personal data into practice rounds.
