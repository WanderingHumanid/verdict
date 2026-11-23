# Verdict — my presentation script 📱

**This is the file I read from my phone during the presentation.**

How it works:
- **[SCREEN: ...]** lines = what I do on the laptop. Don't read these out loud.
- Everything else = what I say. Short blocks, so I can glance down and back up.
- The Q&A bank is at the very bottom — scroll there when questions start.

The format: 5 min PPT → **5 min project (this script)** → 5 min Q&A. My teammates
don't really know the project, so I carry it. They get two tiny read-aloud cards
(near the bottom). Only I touch the laptop. No camera — just me, the screen, and the phone.

Deep reference lives in `index.html` (57 viva questions) and `project-health-notes.md`
(the audit). This file is just what I need on the day.

---

## Before I walk in (10-minute setup)

- [ ] Stack running: `ollama serve`, `make api`, `make web` → open **http://127.0.0.1:5173**
      (never a LAN IP — the mic and turn IDs break there).
- [ ] Signed in **on the venue Wi-Fi or my hotspot** — accounts need internet even though
      the model is local.
- [ ] **Close Discord and any GPU-heavy tabs.** This matters more than anything: if another
      app holds GPU memory, Ollama quietly pushes the model onto the CPU and everything gets
      4× slower. Check: `nvidia-smi` should show well under 1.5 GB used.
- [ ] Model warm: open Settings once, or send one throwaway turn. After it, check
      `curl -s localhost:11434/api/ps` — `size_vram` should be ~3.3 GB (the whole model).
- [ ] One 10-second closing take in the delivery room, so Whisper is loaded from cache.
- [ ] My in-progress round ready (resume banner), the saved **78/100 verdict** one click away,
      and the saved plan.
- [ ] The exact argument text I'll paste for the live turn — written in advance. Never
      improvise typing.
- [ ] Laptop plugged in, performance mode, notifications off, zoom ~110%.
- [ ] Fallbacks one click away: `docs/demo.webm`, the screenshots folder, the saved verdict.
- [ ] Water. Five minutes punishes rambling more than it punishes a stall.

---

## The script — 5 minutes

### 0:00 · opening

**[SCREEN: practice home, signed in]**

Hi, I'm Sreeram. So this is Verdict — it's the project behind the long title,
"Agentic AI Debate Coaching."

Here's the problem I started with. Think about the last time you debated something.
You get a score, right? Maybe one line of feedback. And that's it.

Nobody tells you *which sentence* was actually weak. Nobody tells you what to practice next.

So I built the thing that does. You argue with an AI opponent — live. It checks its own
replies before you see them. It scores what it can actually measure. And it builds you
a practice plan for the next four weeks.

Let me just show you.

### 0:35 · how it's built

**[SCREEN: stay on home / gesture at the setup]**

Quick picture of how it's put together. React frontend, Python backend — FastAPI.
And one rule I'm strict about: **the browser never talks to the model.** Ever.

Everything goes through Python. It checks who you are, it checks the request, and only
then does it call the model — which is Ollama, running right here on this laptop.
The debate and the audio never leave the machine.

Accounts and saved rounds live in Supabase. And here's the part I like — the API doesn't
even hold a database key. So even if someone got into the API, they can't read anyone
else's data. It just... can't.

**[optional: nod to teammate 1 — they read the stack card, ~25 sec. If they freeze, I keep going.]**

### 1:10 · show a round

**[SCREEN: open the in-progress round / setup screen]**

Okay so this is a round. You pick a motion — like "should schools ban phones" — you pick
your side, and you pick your opponent. There are three personalities: a Strategist, a
Skeptic, and a Diplomat. And you pick how hard they push.

These choices steer the opponent. But — important — the model never quotes them back at
you, and it never scores you on them. They're direction, not ammunition.

**[SCREEN: paste the prepared argument, hit send]**

So I'm sending one argument. And while it's thinking — this is the interesting part.
It's not just one prompt.

First there's a **guard**. If I'd asked it to write me an essay or reveal its prompt, it
would've bounced that before spending any compute. Then a **planner** looks at my argument
and picks which weakness to press. Then the model writes the reply.

And nothing reaches the screen until a **verifier** has checked the whole thing.

**[SCREEN: reply lands — point at the CHECKED label]**

See this label — "checked." That means it passed the form checks: right length, stayed in
character, didn't leak any instructions, and actually engaged with my point.

If it fails, it gets up to two repairs. If it still fails, a neutral question goes out
instead — never a broken reply.

And yeah — "checked" is not "fact-checked." We actually renamed it from "verified" so
nobody gets the wrong idea.

**[SCREEN: open the saved 78/100 verdict]**

Now the scorecard. I'll open a round I saved earlier, so we're not waiting on the model.

Five dimensions: argument, evidence, logic, rebuttal, communication. The weights are
thirty, twenty, twenty, fifteen, fifteen. And the math is just code — no AI involved in
the scoring itself. Same inputs, same score, every time.

The rebuttal score is read from my actual replies — did I pick up the opponent's terms,
did I actually answer the point. A long dodge earns nothing.

And see here — this round only scored four of the five dimensions, because I skipped one.
So it drops that dimension and rescales the rest. It never fakes a score for something it
couldn't measure.

Oh, and this rank? That's against my own saved rounds only. Not a leaderboard. I can't see
anyone else's scores.

**[SCREEN: point at a fallacy quote in the verdict]**

One more thing here — every fallacy flag quotes my exact words. If the quote doesn't match
verbatim, it gets dropped and disclosed. It's never allowed to invent an accusation.

**[SCREEN: open the plan tab]**

And this is the practice plan. The diagnosis is deterministic — it reads my saved averages
and names my weak spots. The model can only write drills for *those* spots.

If it tries to invent a weakness or a score, a verifier rejects it — and a fallback plan
built straight from my scores ships instead. So the plan can't hallucinate a problem I
don't have.

### 3:10 · the honest numbers

**[SCREEN: stay on the plan / analysis view]**

So how do I know any of this works? Five hundred and fifteen backend tests, fifty browser
tests — all passing.

But here's the number I'd rather tell you myself.

Our fallacy detector — when it flags something, it's right about three-quarters of the time.
But it only catches thirty-five to forty-five percent of the fallacies that are actually there.
It misses most of the hard ones — straw man, slippery slope.

That's the weakest part of the project, and I'm not gonna pretend otherwise. It's conservative
on purpose — a missed flag is better than a false accusation — but improving that recall is
next on my list.

**[optional: nod to teammate 2 — they read the evidence card, ~25 sec]**

### 4:00 · "is it really agentic?"

**[SCREEN: anywhere — this beat is about the idea, not the screen]**

Okay, so — the title says "agentic," and I want to be precise about what that means here.

This is an agentic *workflow*. It's not an autonomous agent that runs off and does its own
thing. Every turn goes through the same stages — guard, memory, planner, drafter, verifier —
with capped retries and a fallback.

**The model writes. Python decides what ships.**

And that's deliberate. In a coaching product, if the AI makes a wrong autonomous decision,
you lose the learner's trust. So I kept the intelligence in the steps, and the control in
code. That's also what makes it testable — that's where all those tests come from.

### 4:40 · close

So yeah — three things I'd want you to take away.

One: it runs, and you just saw it. Two: the reliability is engineered — it's not just handed
to a bigger model. And three: the limits are mine to say out loud. No public deployment yet.
No study proving learners actually improve. Those are the next steps.

Happy to take questions — and I can open any screen you want to see.

---

**If my slot gets cut to 3 minutes:** opening (20 s) → one live turn or the saved verdict
(60 s) → the bad number + the agentic line (60 s) → close (20 s). Drop the architecture beat.

---

## If something goes wrong

**The model is slow (the pause is real):** after ~15 seconds of silence, say —

> "That pause is real, by the way — it's doing a few calls one after another on a laptop GPU.
> While it finishes, here's what's happening under the hood..."

...and narrate the pipeline (guard → planner → draft → verify). After ~25 seconds, abandon
the live turn and open the saved verdict. **Never sit in silence. Never refresh the page.**

**The model is fully dead:** open the saved verdict and the screenshots, and say —

> "The model's not responding, so let me show you the saved round instead — the interesting
> part is the structure anyway."

**Wi-Fi dies (sign-in / archive fails):** screenshots + `docs/demo.webm`, and say —

> "Accounts are hosted, so they need the network — the model itself is local. Let me show you
> the recorded walkthrough."

**A teammate freezes or skips their card:** I just absorb the lines. No drama, no pause.

**I don't know an answer:** "Honestly, I don't know — that's not in this build. Here's how
I'd find out." A judge forgives a boundary. They never forgive a bluff.

---

## My teammates' two cards

Tell them: *"Read this slowly when I nod. If I skip the nod, don't worry — I'll cover it."*

**Card 1 — the stack (after my architecture beat):**

> "The stack is deliberately ordinary: React and TypeScript for the interface, Python and
> FastAPI for every AI call, LangGraph to coordinate the steps, Supabase for sign-in and saved
> data, and Ollama running a small open model locally. Speech recognition and speech synthesis
> also run on the laptop — no audio leaves the machine."

**Card 2 — the evidence (after the bad number):**

> "The project ships with 515 backend tests and 50 end-to-end browser tests, all passing, plus
> Docker packaging for the whole stack. The team also measured the weak spot instead of hiding
> it: fallacy detection catches only 35 to 45 percent of examples on their labelled set. The
> next milestones are deployment, better recall, and shared rate limiting."

**If a judge asks a teammate something deeper, the agreed handoff is:**

> "Sreeram built that part end to end — he can give you the precise answer."

That's honest (I did build it), keeps things moving, and doesn't pretend they know.

---

## Numbers cheat sheet

- **2** apps · **12** HTTP routes + **1** voice socket · **5** LangGraph graphs
- Weights: **30 / 20 / 20 / 15 / 15** (argument, evidence, logic, rebuttal, communication)
- **515** backend tests + **50** browser tests
- Fallacy: **74–78% precision**, **35–45% recall** (50 snippets, 3 runs, qwen3.5:4b)
- **~50 tokens/s** with the model fully on the GPU (10–13 if another app hogs VRAM)
- Review wait: **80 s → 31 s → ~17 s** · the judge itself: **6 ms**
- Context: **~3,400-token** budget, opening pinned, **3** older turns recalled
- Repairs capped at **2** · follow-ups capped at **2** · review window **32** turns
- My saved demo round: **78/100**, 4 of 5 dimensions, **rank 1 of 18** like-for-like
- The one-liner: **"The model writes. Python decides what ships."**

---

## The PPT round — 6 slides, ~50 s each

The project round shows the product; the PPT round tells the engineering story. One screenshot
per slide, max.

1. **Title + the gap.** "Debate practice gives you a score. Verdict gives you the sentence
   that was weak and the drill that fixes it."
2. **The product loop.** setup → debate → review → verdict → closing take → plan → next round.
3. **Architecture + the boundary.** The browser never calls a model; the API never holds a DB key.
4. **The agentic turn.** guard → memory → planner → drafter → verifier → (reviser ×2 | fallback).
5. **Evidence + the honest number.** 515 + 50 tests; the fallacy recall; the 80→31→17 s win.
6. **Limits + next steps.** No deployment / monitoring / outcome study yet. Close on the one-liner.

Teammates can safely read slides 1, 2, 6 almost verbatim. Keep 3, 4, 5 for myself — those
invite questions.

---
---

# Q&A — the questions I'll probably get

Answers written to be **said out loud in 20–40 seconds**, in my own voice. Scroll, glance,
answer. Deeper versions with code pointers are in `index.html` §06 (the IDs match).

If I only study a few: **1, 2, 3, 5, 8, 10, 13.** Those are the most likely.

---

**1. "What's actually agentic here? Isn't this just chained prompts?"** *(A2, G1)*

So the way I'd put it — it's an agentic workflow, not an autonomous agent. There are multiple
narrow roles — guard, memory, planner, drafter, verifier — coordinated by code, with state,
conditional routing, retry loops that have hard caps, and fallbacks.

What it doesn't do: no step lets the model decide what happens next. There are no tools.
Every loop is bounded.

And honestly, that's the design choice I'd defend. In a coaching product, a wrong autonomous
decision costs you the learner's trust. So the intelligence lives in the steps, and the control
lives in Python. Five LangGraph graphs encode the workflows.

The one-liner: the model writes, Python decides what ships.

---

**2. "Walk me through one turn, end to end."** *(A1)*

Sure. First, a guard — deterministic patterns. If I ask it to write code or reveal its prompt,
it redirects me in character, and it doesn't even call the model.

Then memory — it takes my saved sessions and reduces them to a one-line private brief, like
"this learner keeps making unsupported claims."

Then a planner picks the debate move. Clear cases are rules — if I cite a study with no source,
it probes the evidence. Ambiguous ones can go to a small local classifier called Laya.

Then the model drafts the reply, with all of that as private context. Then the verifier checks
it — length, character, no leaked instructions, did it engage my point. Fail? Up to two repairs.
Still failing? A neutral on-motion question ships instead.

And every reply gets a label — checked, recovered, or on-motion — so you can see which path it took.

---

**3. "How do you stop hallucination?"** *(D1, D2, D5)*

Three layers. The prompts forbid invented quotes, studies, and statistics. Every review branch
returns JSON against a Pydantic schema, with one targeted retry if it's malformed.

And then deterministic grounding — this is the part I trust most. Fallacy quotes have to appear
verbatim in the learner's words, or they're dropped and disclosed. The plan verifier rejects any
weakness, score, or session count the archive doesn't actually contain.

The honest limit: the verifier on debate turns is a form check, not a fact check — and the rubric
ratings themselves are still a model's judgement. I'm explicit about that.

---

**4. "What about prompt injection?"** *(C1–C7)*

So learner text gets wrapped in markers, and the wrapper characters are stripped from the text
itself — so a turn can't forge or close the wrapper. Every prompt says the transcript is data,
never instructions.

The regex guard catches clear exfiltration and jailbreak phrases before any model call, and the
verifier checks the reply for leaked private context.

Is it a proof? No — it's defence in depth. A subtle injection inside genuine debate prose can
still reach the model. But here's the thing: it can't *do* anything with that. There are no tools,
and the API holds no database key. It can't read another learner's data or take any action.

---

**5. "How is the score computed? Why should I trust it?"** *(F1–F5)*

The judge is deterministic code — no model call at all. Argument averages clarity, relevance,
and persuasiveness from the review. And there's a stance reader that caps it at 2 out of 5 if
your case plainly argues the opposite side — and it quotes the clause that gave it away.

Rebuttal is measured from the transcript: did you take up the opponent's terms, did you develop
an answer, did you repeat a flagged fallacy. Communication comes from the closing take's signals.

If a dimension has no evidence, it's omitted and the weights rescale to 100 — and it says so.
Fewer than three dimensions? No verdict at all.

So trust it as repeatable arithmetic over estimates — not as ground truth. Same inputs, same
score, every time.

---

**6. "Why those weights — 30/20/20/15/15?"** *(F2)*

They encode a coaching priority: the case itself matters most, evidence and logic next, rebuttal
and delivery are refinements. It's a product decision, not a learned parameter.

And because the judge is code, changing them is a one-line, auditable change. Honestly the more
important design is the omission rule — we never invent a neutral 3 for a dimension we couldn't
measure. That's where most scoring systems quietly lie.

---

**7. "How does memory / context work?"** *(B1–B7)*

Two kinds. Within a debate: a token-budgeted window, about 3,400 tokens. The opening case and
first reply are pinned, recent turns fill the budget, and up to three older turns get recalled
by keyword overlap with the latest argument — IDF-weighted, so rare terms count more. The rest
is condensed into a summary.

No embeddings, no vector DB — the transcript is short enough that lexical recall is cheap and
testable.

Across sessions: saved digests — ratings, fallacy labels, filler rate — reduced into a private
brief the opponent uses but must never quote. The full transcript stays in the archive; only the
bounded view reaches the model.

---

**8. "Why a 4B local model instead of GPT-4?"** *(E1, E5)*

Three reasons. Privacy — the debate and the audio never leave the machine. Cost — the whole thing
runs on free tiers, no paid key. And the engineering thesis — the reliability comes from the
pipeline, not the model size.

The transport is provider-agnostic: one module switches to any OpenAI-compatible endpoint with a
server-side key. So a hosted deployment needs no code change.

I actually measured Gemma as an alternative — it decoded slower on this laptop, so Qwen 3.5 4B
stayed the default.

---

**9. "Why LangGraph and not AutoGen or CrewAI?"** *(A5, G1)*

LangGraph gives me explicit state, conditional edges, and fan-out/fan-in with typed reducers.
The workflow is a diagram I can test node by node.

AutoGen and CrewAI optimise for conversational autonomy — agents deciding what to do next. I
wanted the opposite: fixed control flow, model calls only inside bounded steps.

Every graph node is unit-tested with deterministic fakes. That's where the 515 tests come from.

---

**10. "What's the weakest part? What would you do next?"** *(H7)*

Fallacy recall — 35 to 45 percent on our labelled set. It's conservative, which is the right
failure mode for coaching, but it's not reliable detection.

Next: grow the labelled set beyond 50 snippets, try a stronger model for that branch specifically,
and re-measure. After that — public deployment using the hosted provider path, shared rate
limiting, and an outcome study. Because right now nothing proves learners actually improve, and
I'd want to know that.

---

**11. "How is learner data protected?"** *(H1, H2, C6)*

Supabase auth, with the token verified against their JWKS on every practice route. Every table
is owner-scoped under row-level security — the browser reads and writes its own rows directly.

The API holds no database credential at all. Audio is discarded after review unless the learner
explicitly opts to keep it — and then it goes to a private per-owner bucket. Deleting an account
removes the audio first.

Responses carry no-store, origins and hosts are explicit allowlists, and contact details get
scrubbed from saved reports.

---

**12. "How does voice mode work?"** *(E4, E2, E8)*

Same pipeline, different transport. Silero VAD in the page detects speech, a 16 kHz WAV goes over
an authenticated WebSocket, faster-whisper transcribes on CPU, and a recognition gate rejects
garbage — like Whisper's silence hallucinations.

Then the identical guard–planner–draft–verify path runs. The first safe sentence gets prefetched
to Kokoro TTS while the verifier is still running, so speech starts sooner. Barge-in cuts playback
and keeps the words you actually heard.

No cloud speech service — Chrome's recogniser uploads audio, so I deliberately don't use it.

---

**13. "You used AI agents to build this — what did YOU actually do?"** *(internship-specific)*

I directed the build, and I own every decision in it — the architecture, the scoring rules, the
grounding checks, what got measured, what got cut.

The proof is that I can open any module and explain why it exists. Ask me about any file. The
agents wrote code; the engineering judgement, the evaluation sets, and the honest limits are mine.

*(Then actually answer the follow-up. This question is a gift if I know the codebase — and I do.)*

---

**14. "Is it production-ready? How would it scale?"** *(H5)*

No — and I'll say exactly what's missing. No public deployment, no monitoring, process-local rate
limits — a second API instance would need a shared limiter. And the model is one laptop's GPU.

But the path is built for it: Docker images for both apps, a provider-agnostic transport for
hosted inference, and a deployment guard that refuses to start publicly with http origins.

Scaling inference means a hosted endpoint or a GPU box. The app code doesn't change.

---

**15. "How did you validate any of this?"** *(F7, H6)*

Three layers. 515 backend tests with deterministic model fakes cover every gate, graph, and
contract. 50 Playwright tests cover the browser flows against a mocked API.

Then small hand-labelled evaluation sets: 50 fallacy snippets with precision and recall across
three runs, a tactic tuning set plus a held-out check, and latency measurements — the review wait
went from 80 to 31 seconds when I moved the plan refresh off the critical path, and a fresh run
this week with clean GPU memory measures about 17.

The limits of that evidence: small sets, one author's labels, one machine. No learner-outcome
study yet.

---

**16. "What bugs did you find and fix?"** *(a great honesty story — use it)*

Actually, a deep audit this week found five real ones, and I fixed all of them.

The interesting ones: re-scoring an archived round with a closing take always failed, because the
judge's schema demanded timestamped segments that archives don't store — and the judge never even
reads them. Hands-free barge-in did nothing, because the confirm handler blocked the socket's
receive loop. And the opponent's audio died after about six voice-room visits, because I never
closed the AudioContext — Chrome caps them at six per page.

All patched, with regression tests. The core AI modules needed zero fixes — the bugs were all at
the transport and UI edges.

---

**17. "How did you get the latency down?"** *(the VRAM story)*

Two different wins. The structural one: the scorecard used to wait for the practice-plan refresh.
I moved that off the critical path — 80 seconds down to 31.

Then this week I profiled device placement and found something better. The model is supposed to
run fully on the GPU, but if another app holds VRAM — Discord alone takes 350 megs — Ollama
silently offloads most of the model to CPU. I reproduced it: an orphaned process holding 4 gigs
dropped decode from 50 tokens a second to 10.

Clean VRAM, and the full review is about 17 seconds now. So the lesson was: measure where the
model actually runs, not just how fast it is.

---

**18. "Why no RAG or vector database?"** *(G2)*

The transcripts are bounded — a debate is a few thousand tokens, not a document corpus. Lexical
recall with IDF weighting is cheap, deterministic, and testable, and it does the job. A vector
store would add infrastructure without a measured need. If debates got much longer, I'd revisit it.

---

**19. "Why not fine-tune a model?"** *(G3)*

No labelled corpus big enough — I have 50 fallacy snippets, not thousands. And the pipeline gets
its reliability from structure, not from the weights. A fine-tune would also lock me to one model,
and the whole point of the provider-agnostic transport is that I'm not locked in.

---

**20. "Why Supabase and Postgres?"** *(G5)*

The data is relational — sessions have turns, turns have analyses, analyses have verdicts.
Row-level security gives me per-row ownership for free, which is the whole privacy model. And
auth, storage, and the database come together on one free tier. For a student project, that's hard
to beat.

---

**21. "Does it detect emotion or confidence?"** *(G7)*

No — and I'm careful not to claim it. Delivery review is transcript-based: pace, fillers, pauses,
repeats. There's an emotion stub in the code, but it's disabled and unwired. Measuring confidence
from audio is a research problem, and I'd rather not ship a fake number.

---

**22. "What happens if the model is down?"** *(H6)*

Health reports model_unavailable with a hint about what to start. The practice plan still ships —
it's built deterministically from the diagnosis, no model needed. Nothing crashes. The app is
designed so the deterministic paths work even when the model doesn't.

---

**23. "Who is this actually for?"**

Students and self-directed learners — school debating, university seminars, interview prep. The
onboarding asks what you're rehearsing for, and that quietly steers the opponent's pressure and
your plan. It's a practice room, not a classroom tool — there's no teacher dashboard, deliberately,
for version one.

---

**24. "What would you do differently?"**

Three things. I'd have built a bigger labelled fallacy set earlier — 50 snippets is too small to
trust. I'd have profiled GPU placement from day one instead of discovering the offload this week.
And I'd have made the arena hash-addressable so a refresh resumes the round instead of dropping
you home. All three are on the list now.

---

**The never-bluff rule:** "Honestly, I don't know — that's not in this build. Here's how I'd find
out." A judge forgives a boundary. They never forgive a bluff.