# Final round briefing — the actual 5 + 5 + 5 format

**Written 23 November 2026, against the working tree.** This supersedes the timing assumptions in
`presentation-script.md` (that script was written for a 12-minute slot where teammates own 3–4 minute
sections). The real format is:

| Round | Time | Reality |
| --- | --- | --- |
| PPT presentation | 5 min | Slides. You drive. |
| Project presentation | 5 min | You + 2 teammates who don't know the project and won't learn it. **You carry it.** |
| Q&A | 5 min | ~4–6 questions. **You answer essentially all of them.** |

Companions: `index.html` (the full guide — 21 module cards, 57 viva questions with deep answers),
`../docs/ARCHITECTURE.md` (the technical source of truth), `../MILESTONE_AUDIT.md` (the honest audit).
This file is the run sheet for the actual day; the guide is the reference you study from.

---

## 1. State of the project (verified 23 Nov, not assumed)

Everything below was re-run or re-read today, not copied from old docs.

**Verified working:**
- 515 backend tests pass (`uv run pytest`), zero failures — including two new regression tests added today. They use deterministic model fakes — no Ollama needed.
- 50 Playwright browser tests pass (`npm run test:e2e`), mocked API — full flows including a spoken turn and the coverage-aware rank.
- Frontend typecheck (`npx tsc -b`) clean. Ruff clean.
- All 8 Supabase tables have row-level security enabled with owner-scoped policies.
- No secrets in git: only `.env.example` files are tracked.
- Demo assets all cached locally: `qwen3.5:4b` in Ollama, `faster-whisper-base.en` + `distil-large-v3.5` in the HF cache, Kokoro weights in `ai-backend/models/kokoro/`, `espeak-ng` installed, Silero VAD assets served from `web/public/vad/` (no CDN).
- Config is demo-ready: `LLM_PROVIDER=ollama`, Supabase URL set in both `.env` files, Vite proxies `/api` and `/ws` to :8000.
- Frontend security review: no XSS surface (hand-rolled markdown renderer, zero `innerHTML`), tokens never logged or put in URLs, BYOK key scoped per-request and never stored server-side.

**Fixed today (23 Nov) — a deep audit found five real bugs; all are now patched and tested:**
1. **Docker voice was dead** — `web/nginx.conf` proxied `/api/` but not `/ws/`, so the voice socket failed on `docker compose up`. Added the WebSocket proxy block. (Local Vite demo was never affected.)
2. **Hands-free barge-in did nothing** — the voice socket's `confirm` handler awaited the whole turn inside the receive loop, so an interrupt frame was never read until the reply finished. It now spawns the turn like the other paths (`ai-backend/app/voice/routes.py`). Regression test added.
3. **Re-scoring an archived round with a closing take always failed (422)** — archived takes are stored without timestamped segments, but the judge's request schema demanded them. The judge never reads segments; the schema now accepts an empty list (`ai-backend/app/schemas.py`). Regression test added.
4. **Opponent audio died after ~6 voice-room visits** — `useSpeechPlayer` never closed its AudioContext (Chrome caps them at 6 per page). It now closes on unmount. This was a real rehearsal hazard.
5. **"Start with voice" on the Against side produced two opening statements** — the typed opening fired even with the voice room open. The typed opening now defers to the socket, and the Voice button is disabled while a typed reply is streaming (which also closes the mid-stream race).
   Plus two smaller hardening fixes: a failed turn now cancels its stream so the model slot frees for a retry, and the closing-take recorder no longer throws when auto-stop and manual Stop coincide.

**Not running right now (action, not defect):** Ollama daemon, API, and web are all stopped. Start them before any rehearsal (§6).

**Known issues left as-is (documented, with demo workarounds — do not let these surprise you):**
- **Voice rounds ignore the "saved practice history" toggle** (the socket never sends memory digests; typed rounds do). If asked: "cross-session memory is wired for typed rounds; voice parity is a known gap."
- **The round clock does not pause during voice turns** (it does for typed). Don't demo voice against a short clock.
- **Hands-free's 1.5 s edit window auto-sends** even if you're mid-correction. Use push-to-talk for any live voice demo.
- **Use `http://127.0.0.1:5173`, never a LAN IP** — `crypto.randomUUID` and the mic require a secure context; a LAN-IP page crashes on the first turn.
- **Docker voice has no server TTS** (Kokoro weights aren't in the image) — another reason to demo locally, not in compose.
- Archived delivery "replay" buttons are inert (no audio element for archived takes); the drills and timestamps still display.
- A continued round past 200 turns would fail at scoring (client sends all turns to the judge). Not a demo scenario.

**Known weak spots — say them yourself before a judge finds them:**
1. **Fallacy recall 35–45%** (precision 73.7–77.8%) on 50 author-labelled snippets, one model, three runs. It catches ad hominem reliably and misses most straw man / slippery slope / circular reasoning. Conservative by design: a missed flag beats a false accusation. This is the weakest measured part.
2. **No public deployment, no monitoring.** Docker images build; hosted-provider routing works; nobody has hosted it.
3. **Latency is real but was overstated.** Re-measured 23 Nov with the model fully in VRAM:
   **~48–51 tok/s decode**, ~2,300 tok/s prefill on a 2.9k-token prompt (the old 23–33 figure was
   VRAM contention; see §6). Full scorecard wait re-measured today: **~17 s** (was 31.1 s in
   November, 80.2 s originally); the deterministic judge itself takes 6 ms.
   "Streaming" in the typed room is verify-then-replay, not token streaming.
4. **No outcome study.** Nothing measures whether learners actually improve. The scores are arithmetic over model estimates.
5. Delivery review is transcript-based: pace, fillers, pauses, repeats. **No emotion, confidence, pitch, or prosody** (`ser_lite.py` is a disabled stub — never claim emotion detection).
6. Refresh mid-debate lands on the home page (no hash-addressable arena). **Never refresh during the demo.** Use the resume banner if it happens.
7. Sign-in and saved data need internet (Supabase is hosted). The model is local; the account system is not. Venue Wi-Fi is a demo dependency (§6).

**The core AI modules — graphs, reducers, scoring, grounding checks, fallbacks — needed no fixes;
they are correct and tested.** The five bugs above were in the transport/UI edges (nginx, voice
socket loop, archive contract, audio cleanup, opening race), and all are now patched with the full
suite green. The two days before the presentation are for rehearsal and demo hardening, not surgery.

---

## 2. The 5-minute project presentation — solo-carry run of show

Teammates get **optional 20–30 second read-aloud cards** (§3). If they freeze or skip, you absorb the
lines without changing anything else. Only you touch the laptop.

| Time | Beat | What you do / say |
| --- | --- | --- |
| 0:00–0:35 | **Hook + problem** | "I'm Sreeram — I built Verdict, the project behind the title 'Agentic AI Debate Coaching'. Here's the gap: you finish a debate, you get a number, maybe one line of feedback. Nobody shows you *which sentence* was weak or *what to practise next*. Verdict does: it argues with you live, checks its own replies, scores what it can measure, and plans your next four weeks." |
| 0:35–1:10 | **Architecture in three sentences** | "Two apps: React in the browser, FastAPI in Python. One rule matters: **the browser never calls a model** — Python verifies who you are, bounds the request, and only then calls Ollama, which runs on this laptop. Supabase holds accounts and saved work under row-level security; the API has no database key, so it can spend compute but can't read anyone else's archive." *(optional teammate card 1 here)* |
| 1:10–3:10 | **Live loop (2 min, rehearsed)** | See §4. One live turn → the checked label → saved verdict → plan tab. Keep talking while the model works. |
| 3:10–4:00 | **Evidence + the bad number** | "515 backend tests, 50 browser tests, all passing. And the number I'd rather say myself: our fallacy detector is precise — 74 to 78 percent — but it only catches 35 to 45 percent of the fallacies that are there. It misses most of the hard ones. That's the weakest measured part, and improving recall without losing precision is next on the list." *(optional teammate card 2 here)* |
| 4:00–4:40 | **The agentic claim, calibrated** | "The title says agentic, so let me be precise: this is an agentic *workflow*, not an autonomous agent. Every turn runs guard → memory → planner → drafter → verifier → reviser, with bounded retries and a deterministic fallback. The model writes; Python decides what ships. Review, judging, planning and delivery are LangGraph graphs. No agent chooses its own control flow — that's deliberate: it's what makes the system testable and the scores repeatable." |
| 4:40–5:00 | **Close** | "It runs, the intelligence is engineered rather than handed to a bigger model, and the limits are ours to say out loud. No public deployment yet, no outcome study — those are the next steps. Happy to take questions; I can open any screen." |

**If the slot gets cut to 3 minutes:** hook (20 s) → one live turn or saved verdict (60 s) → bad number + agentic claim (60 s) → close (20 s). Drop the architecture beat; it lives in the PPT round anyway.

---

## 3. Teammate micro-cards (print these, hand them over)

They don't need to understand the project to read these. Tell them: "Read this slowly at my nod.
If I skip the nod, don't worry — I'll cover it."

**Card 1 — the stack (after your architecture beat, ~25 s):**
> "The stack is deliberately ordinary: React and TypeScript for the interface, Python and FastAPI
> for every AI call, LangGraph to coordinate the steps, Supabase for sign-in and saved data, and
> Ollama running a small open model locally. Speech recognition and speech synthesis also run on
> the laptop — no audio leaves the machine."

**Card 2 — the evidence (~25 s):**
> "The project ships with 515 backend tests and 50 end-to-end browser tests, all passing, plus
> Docker packaging for the whole stack. The team also measured the weak spot instead of hiding it:
> fallacy detection catches only 35 to 45 percent of examples on their labelled set. The next
> milestones are deployment, better recall, and shared rate limiting."

If a judge asks a teammate something deeper, the agreed handoff line is:
> "Sreeram built that part end to end — he can give you the precise answer."

That is honest (you did build it), keeps the room moving, and doesn't pretend they know.

---

## 4. The 2-minute live demo (the only risky part — rehearse it with a timer)

**Before the talk (§6 checklist):** stack up, model warm, signed in, a round already in progress
(resume banner visible), and the saved 78/100 verdict + saved plan one click away.

1. **Setup screen, 15 s.** "Motion, side, opponent persona, pressure, clock. These steer the
   opponent and the plan — the model never quotes them and never scores you on them."
2. **One live turn, ~40–60 s.** Send a prepared argument (write it in advance, paste it — don't
   improvise typing). While it generates: "Right now it's running the guard, a planner that picks
   which weakness to press, then the drafter — and nothing reaches the screen until the verifier
   has checked the whole reply." Point at the **CHECKED** label when it lands. "That label means
   the form checks passed — length, character, no leaked instructions, actually engaged my point.
   It's not a fact-check, and we renamed it from 'Verified' so nobody thinks it is."
3. **Saved verdict, ~40 s.** Open the saved round (78/100, 4 of 5 dimensions). "Five weights:
   argument 30, evidence 20, logic 20, rebuttal 15, communication 15. The arithmetic is
   deterministic code — no model call. Rebuttal is read from my own replies: did I take up the
   opponent's terms, did I develop an answer. This round skipped one dimension, so it's dropped
   and the rest rescaled — and the rank compares only rounds with the same coverage, against my
   own archive, not a leaderboard." Point at a fallacy quote: "Every flag quotes my exact words —
   a quote that doesn't match verbatim is dropped and disclosed, never invented."
4. **Plan tab, ~20 s.** "The diagnosis is deterministic — it reads my saved averages and names the
   weak spots. The model may only write drills inside those spots; a verifier rejects invented
   weaknesses or scores, and a deterministic fallback ships if the draft can't be grounded."

**Do NOT attempt live in a 5-minute slot:** a fresh full review (~17 s wait), recording a closing
take, or voice mode. Show the saved delivery section inside the verdict instead, and offer voice
as a Q&A demo if there's time and the room is quiet.

**Stall protocol:** after ~15 s of silence, say "That pause is real — several serial calls on a
laptop GPU. While it finishes, here's what it's doing…" and narrate the pipeline. After ~25 s,
abandon the live turn and open the saved verdict. Never sit in silence. Never refresh the page.

---

## 5. Q&A — the 15 questions most likely in a 5-minute round

Answers are written to be **spoken in 20–40 seconds**. Deeper versions (with code pointers and
caveats) are in the guide's §06 question bank — the IDs below match it. Study the CORE ones first.

**Q1. "What's actually agentic here? Isn't this just chained prompts?" (A2, G1)**
> "It's an agentic workflow in the strict sense: multiple narrow roles — guard, memory, planner,
> drafter, verifier, reviser — coordinated by code, with state, conditional routing, bounded
> retry loops and fallbacks. What it is *not* is an autonomous agent: no step lets the model
> choose the control flow, there are no tools, and every loop has a hard cap. That's a design
> choice — for a coaching product, a wrong autonomous decision costs a learner's trust, so we
> kept the intelligence in the steps and the control in Python. Five LangGraph graphs encode the
> workflows; the live turn runs the same stages as a hand-written pipeline so it can verify
> before streaming."

**Q2. "Walk me through one turn." (A1)**
> "Guard first — deterministic patterns catch 'write me an essay' or 'reveal your prompt' and
> redirect in character with zero model calls. Then memory reduces my saved session digests into
> a private brief. Then a planner picks the debate move — rules handle clear cases like unsourced
> evidence or absolute claims; an optional local classifier called Laya handles ambiguous ones.
> The drafter writes the reply with all of that as private context. The verifier checks length,
> role labels, character breaks, private-context leakage, and whether it engaged my latest point.
> Fail → up to two repairs → still failing, a neutral on-motion question ships instead. Every
> reply is labelled CHECKED, RECOVERED, or ON MOTION so the path is visible."

**Q3. "How do you stop hallucination?" (D1, D2, D5)**
> "Three layers. Prompts forbid invented quotes, studies and statistics. Structured outputs —
> every review branch returns JSON against a Pydantic schema, with one targeted retry. And
> deterministic grounding: fallacy quotes must appear verbatim in the learner's words or they're
> dropped and disclosed; the plan verifier rejects any weakness, score or session count the
> archive doesn't contain. The verifier on debate turns is a form check, not a fact check — we're
> explicit about that. The honest limit: the rubric ratings themselves are still a model's
> judgement."

**Q4. "Prompt injection?" (C1–C7)**
> "Learner text is wrapped in markers and defanged — the wrapper characters are stripped so a
> turn can't forge or close it — and every prompt says the transcript is data, never instructions.
> The regex guard catches clear exfiltration and jailbreak phrases before any model call, and the
> verifier checks the reply for leaked private context. It's defence in depth, not a proof: the
> guard is a coarse routing signal, and a subtle injection inside genuine debate prose can still
> reach the model. What it can't do is read another learner's data or take any action — there are
> no tools, and the API holds no database key."

**Q5. "How is the score computed? Why trust it?" (F1–F5)**
> "The judge is deterministic code, no model call. Argument averages clarity, relevance and
> persuasiveness from the review — and a stance reader caps it at 2/5 if the case plainly argues
> the opposite side, quoting the clause. Evidence and logic come from the rubric. Rebuttal is
> measured from the transcript: term uptake, development, fallacy contamination. Communication
> comes from the closing take's measured signals. Missing evidence → dimension omitted, weights
> rescaled to 100 and disclosed; fewer than three dimensions → no verdict at all. Trust it as
> repeatable arithmetic over estimates — not as ground truth. Same inputs, same score, every time."

**Q6. "Why those weights — 30/20/20/15/15?" (F2)**
> "They encode a coaching priority: the case itself matters most, evidence and logic next,
> rebuttal and delivery are refinements. They're a product decision, not a learned parameter —
> and because the judge is code, changing them is a one-line, auditable change. The more important
> design is the omission rule: we never invent a neutral 3 for a dimension we couldn't measure."

**Q7. "How does context/memory work?" (B1–B7)**
> "Two kinds. Within a debate: a token-budgeted window, about 3,400 tokens — the opening case and
> first reply are pinned, recent turns fill the budget, and up to three older turns are recalled
> by IDF-weighted keyword overlap with the latest argument; the rest is condensed into a summary.
> No embeddings, no vector DB — the transcript is short enough that lexical recall is cheap and
> testable. Across sessions: saved digests — ratings, fallacy labels, filler rate — reduced
> deterministically into a private brief the opponent uses but must never quote. The full
> transcript stays in the learner's archive; only the bounded view reaches the model."

**Q8. "Why a 4B local model instead of GPT-4?" (E1, E5)**
> "Three reasons: privacy — debate transcripts and audio never leave the machine; cost — the
> project runs on free tiers with no paid key; and the engineering thesis — the reliability comes
> from the pipeline, not the model size. The transport is provider-agnostic: one module switches
> to any OpenAI-compatible endpoint with a server-side key, so a hosted deployment needs no code
> change. We measured Gemma as an alternative — it decoded slower on this laptop, so Qwen 3.5 4B
> stayed the default."

**Q9. "Why LangGraph and not AutoGen/CrewAI?" (A5, G1)**
> "LangGraph gives explicit state, conditional edges and fan-out/fan-in with typed reducers —
> the workflow is a diagram you can test node by node. AutoGen and CrewAI optimise for
> conversational autonomy: agents deciding what to do next. We wanted the opposite — fixed
> control flow, model calls only inside bounded steps. Every graph node is unit-tested with
> deterministic fakes; that's where the 515 tests come from."

**Q10. "What's the weakest part? What next?" (H7)**
> "Fallacy recall — 35 to 45 percent on our labelled set. It's conservative, which is the right
> failure mode for coaching, but it's not reliable detection. Next: grow the labelled set beyond
> 50 snippets, try a stronger model for that branch specifically, and re-measure. After that:
> public deployment with the hosted provider path, shared rate limiting, and an outcome study —
> because right now nothing proves learners actually improve."

**Q11. "How is learner data protected?" (H1, H2, C6)**
> "Supabase auth with JWKS token verification on every practice route. Every table is
> owner-scoped under row-level security; the browser reads and writes its own rows directly. The
> API holds no database credential at all. Audio is discarded after review unless the learner
> explicitly opts into retention, and then it goes to a private per-owner bucket. Account
> deletion removes audio first. Responses carry no-store; origins and hosts are explicit
> allowlists; contact details are scrubbed from saved reports."

**Q12. "How does voice mode work?" (E4, E2, E8)**
> "Same pipeline, different transport. Silero VAD in the page detects speech, 16 kHz WAV goes
> over an authenticated WebSocket, faster-whisper base.en transcribes on CPU, a recognition gate
> rejects garbage, then the identical guard–planner–draft–verify path runs. The first safe
> sentence is prefetched to Kokoro-82M TTS while the verifier still runs, so speech starts
> sooner; barge-in cuts playback and keeps the words actually heard. No cloud speech service —
> Chrome's recogniser uploads audio, so we deliberately don't use it."

**Q13. "What did you build yourself, given AI agents helped?" — internship-specific**
> "I directed the build and I own every decision in it: the architecture, the scoring rules, the
> grounding checks, what got measured and what got cut. The proof is that I can open any module
> and explain why it exists — ask me about any file. The agents wrote code; the engineering
> judgement, the evaluation sets, and the honest limits are mine." *(Then actually answer the
> follow-up. This question is a gift if you know the codebase — and you do.)*

**Q14. "Is it production-ready? How would it scale?" (H5)**
> "No, and I'll say exactly what's missing: no public deployment, no monitoring, process-local
> rate limits — a second API instance would need a shared limiter — and the model is a single
> laptop's GPU. The path is built for it: Docker images for both apps, a provider-agnostic
> transport for hosted inference, and a deployment guard that refuses to start publicly with
> http origins. Scaling inference means a hosted endpoint or a GPU box; the app code doesn't change."

**Q15. "How did you validate any of this?" (F7, H6)**
> "Three layers. 515 backend tests with deterministic model fakes cover every gate, graph and
> contract; 50 Playwright tests cover the browser flows against a mocked API. Then small
> hand-labelled evaluation sets: 50 fallacy snippets with precision/recall across three runs, a
> tactic tuning set plus a held-out check, and latency measurements — the scorecard wait fell
> from 80 to 31 seconds after we moved the plan refresh off the critical path — and a fresh run
> this week with clean GPU memory measures the full review at about 17 seconds. The limits of that
> evidence: small sets, one author's labels, one machine. No learner-outcome study yet."

**Wildcards worth one breath each:**
- *"Why no RAG/vector DB?"* → Transcripts are bounded and lexical recall is testable; a vector store adds infrastructure without a measured need. (G2)
- *"Why not fine-tune?"* → No labelled corpus big enough; the pipeline gets reliability from structure, and a fine-tune would lock us to one model. (G3)
- *"Why Supabase/Postgres?"* → Relational fits sessions→turns→analyses; RLS gives per-row ownership for free; auth + storage + realtime in one free tier. (G5)
- *"Emotion detection?"* → Not claimed. Transcript signals only; the emotion stub is disabled and unwired. (G7)
- *"What if the model is down?"* → Health says model_unavailable with a hint; the plan still ships deterministically from the diagnosis; nothing crashes. (H6)

**The never-bluff rule:** "I don't know — it's not in this build. Here's how I'd find out."
A judge forgives a boundary; they never forgive a bluff.

---

## 6. Demo-day checklist (do this the morning of, and once the night before)

**GPU hygiene — the single biggest performance lever (measured 23 Nov):**
Your 4B model decodes at **~48–51 tok/s when fully resident in VRAM**, but Ollama silently
offloads to CPU when another process holds GPU memory — decode then collapses to **10–13 tok/s**
(reproduced live: an orphaned runner holding 4 GB caused exactly this). The old 23–33 tok/s figure
in the docs was a VRAM-contention measurement, not the model's real speed.
- Close **Discord** (it holds ~350 MiB of VRAM), GPU-heavy browser tabs, and anything else 3D.
- Check before the talk: `nvidia-smi --query-gpu=memory.used --format=csv` — you want well under
  1.5 GB used before the model loads (the model needs ~3.3 GB of the 6 GB).
- After the first turn, verify full placement: `curl -s localhost:11434/api/ps` — `size_vram`
  should equal `size` (~3.3 GB). If it doesn't, something is eating VRAM; close it and
  `ollama stop qwen3.5:4b`, then send one turn to reload.
- Laptop **plugged in**, performance/power mode (not battery saver).
- The prompt cache **does work** on Ollama 0.32.15 (the guide's old "SWA defeats the cache" note
  is outdated): an identical repeat prompt prefills in 0.06 s. Rehearsing the same demo turn
  repeatedly is therefore cheap — another reason to paste a prepared argument.

```bash
# 1. Start the stack (three terminals, or use make)
ollama serve                      # if not already a service
make api                          # FastAPI on 127.0.0.1:8000
make web                          # Vite on 127.0.0.1:5173

# 2. Verify
curl -s http://127.0.0.1:8000/api/health   # want: "status": "ready"
```

- [ ] Sign in at 127.0.0.1:5173 **on venue Wi-Fi** (or your hotspot) — Supabase must be reachable.
- [ ] Warm the model: open Settings once (the app calls `/api/model/warm`), or send one throwaway turn.
- [ ] Warm transcription: run one 10-second closing take in the delivery room so Whisper loads from cache.
- [ ] Have the in-progress round ready (resume banner) + the saved 78/100 verdict + the saved plan.
- [ ] Prepare the exact argument text you'll paste for the live turn. Rehearse it twice with a timer.
- [ ] Laptop: plugged in, performance mode, notifications off, browser zoom ~110%, no other tabs.
- [ ] Fallbacks within one click: `docs/demo.webm` (real walkthrough), `personal-guide/screenshots/`,
      the saved verdict. If Wi-Fi dies: screenshots + video, and say "accounts are hosted; the model is local."
- [ ] Water. The 5-minute slot punishes rambling more than it punishes a stall.

**Rehearsal plan for the two days:**
- **Day 1 (today):** read §5 answers aloud once. Run the §4 demo twice with a timer. Fix anything
      that stalls. Read the guide's CORE questions (the "Must know" filter).
- **Day 2:** full 5-minute run three times (hook → architecture → demo → evidence → agentic → close).
      Fire random Q&A from the guide's 57. Hand teammates their cards and rehearse the two nods.
      Pack the checklist. Sleep.

---

## 7. Numbers to know cold (corrected 23 Nov)

**2** apps · **12** HTTP routes + **1** voice socket · **5** LangGraph graphs · **5** rubric criteria ·
**8** fallacy types · **5** counterpoint styles · **3** personas · **3** pressure levels ·
weights **30/20/20/15/15** · **515** backend + **50** browser tests ·
fallacy **73.7–77.8% precision / 35–45% recall** (50 snippets, 3 runs, qwen3.5:4b) ·
**~48–51 tokens/s** (full VRAM, re-measured 23 Nov) · scorecard wait **80.2 s → 31.1 s → ~17 s** ·
context budget **~3,400 tokens**, opening pinned, **3** recalled turns · review window **32** turns,
decline above **200** · repairs capped at **2**, follow-ups at **2** ·
rate limits **60 req/min per IP, 12 model calls/min per learner** ·
saved demo round: **78/100 on 4 of 5 dimensions, rank 1 of 18 like-for-like**.

One-line thesis: **"The model writes; Python decides what ships."**

---

## 8. Bonus — the 5-minute PPT round (6 slides, ~50 s each)

The project round shows the product; the PPT round should tell the *engineering story*. Don't
duplicate the demo — one screenshot per slide max.

1. **Title + the gap.** Project title, your name, one line: "Debate practice gives you a score.
   Verdict gives you the sentence that was weak and the drill that fixes it."
2. **The product loop.** One diagram: setup → live debate → review → weighted verdict → closing
   take → practice plan → (next round, with memory). Screenshot: the arena.
3. **Architecture + the boundary.** Browser / FastAPI / Ollama / Supabase boxes. Bold the rule:
   *the browser never calls a model; the API never holds a database key.* Screenshot: none needed.
4. **The agentic turn.** The pipeline diagram: guard → memory → planner → drafter → verifier →
   (reviser ×2 | fallback). One line: "The model writes; Python decides what ships." Call out
   that control flow is code, not model choice.
5. **Evidence + the honest number.** 515 + 50 tests; the fallacy precision/recall table; the
   80→31→17 s latency win. Owning the weak number on a slide is a strength signal, not a weakness.
6. **Limits + next steps.** No deployment/monitoring/outcome study; next: hosted provider path,
   recall work, shared rate limits. Close with the thesis line.

If the PPT round is judged separately and teammates present it: slides 1, 2 and 6 are safe for
them to read almost verbatim; keep 3, 4, 5 for yourself — those are the ones that invite questions.