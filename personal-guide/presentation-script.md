# Verdict — final presentation script (3-person project team)

**For:** the final showcase against an external judge.
**Ground rules:** a 12-minute project slot; the PPT team handles the generic intro/outro; the live showcase runs on **A's device**. Everyone must be able to cover the whole project alone if needed.

**How to say it:** say these out loud, don't read them. Contractions are fine. If a line doesn't sound like you, change the words but keep the number and the point.

---

## 0. Who's doing what

| Person | Owns | Time | Why |
| --- | --- | --- | --- |
| **A — you (lead + demo)** | Opening, live demo, close, Q&A moderation | ~5 min | You built it, and only your laptop can run the model. You also keep the room on time. |
| **B — member 2 (architecture)** | Problem, stack, boundary, the agentic turn, graphs, judge | ~3.25 min | The "why is this more than a prompt?" part — what a judge will probe. |
| **C — member 3 (evidence + limits)** | Scorecard, test numbers, the weak spot, data/privacy, plan, next steps | ~4 min | The credibility part. Owning the weak spot ourselves is stronger than being caught by it. |

B and C can swap if they'd rather. **Only A touches the laptop.** When A is demoing, B and C just let A talk.

---

## 1. The shape of the 12 minutes

| Time | Who | What |
| --- | --- | --- |
| 0:00–0:45 | A | The hook |
| 0:45–1:30 | B | The problem and the product |
| 1:30–2:30 | B | Stack and the boundary |
| 2:30–4:00 | B | The turn, the graphs, the score |
| 4:00–7:00 | A | One live round |
| 7:00–8:30 | C | The evidence — and the bad number |
| 8:30–10:00 | C | Data, privacy, honest limits |
| 10:00–11:00 | C | The plan and what's next |
| 11:00–12:00 | A | Close, then questions |
| 12:00+ | All | Q&A (A moderates) |

**Handoffs — keep these short and natural:**
- A → B: *"Alright, [B] — take it away."*
- B → A: *"That's the machinery. [A], show us a round."*
- A → C: *"[C], over to you — evidence and the not-so-good bits."*
- C → A: *"That's everything from me. [A]?"*

---

## 2. A — you

### Opening (0:00–0:45)

> "Hey, I'm [name] — I built Verdict, a debate coach that runs on a laptop.
>
> Here's the problem: you finish a debate, you get a number, maybe a one-line comment. Nobody actually shows you *which* sentence was weak, or what to practise next. So we built the thing that does. It argues with you, checks its own draft, scores what it can, and plans your next four weeks.
>
> [B] will show you how it's built, I'll run a round live on this machine, and [C] will cover the evidence — including the parts that aren't flattering. It's all local. No cloud, no public demo."

### The live round (4:00–7:00)

Start with: *"I'll show the loop once, then we can open whatever you want."*

**Setup.** "This is the setup — motion, side, opponent, how hard they push, and the clock. Honestly, these answers just steer the opponent and the plan. The model never quotes them and never scores you on them. They're direction, not ammunition."

**One turn** — send it, point at *drafting*, then *checked*. "Watch the label — drafting, then checked. Here's the thing: the whole reply is written and verified before a single word hits the screen. What looks like streaming is us replaying it. And yeah, the clock pauses while that happens. We figured waiting a few seconds was better than showing you a draft nobody had checked."

**Verdict.** "Okay, the scorecard. One rubric rating, one fallacy — and that quote had to match your words exactly, we don't let it invent quotes — one counterpoint, and the weights. The maths is boring and repeatable; the review underneath is still a model's judgement, so I won't pretend otherwise. See this number here? That's how many dimensions we actually scored. Skip the closing take and we don't fake a Delivery score — we drop it and rescale the rest."

**The take.** "I can record a short closing take… or skip it. Both are fine. If I record, it's transcribed once and folded into the same review — we don't analyse your closing twice."

**Archive and rank.** "And this last bit is the rank. It's *my* rank, against *my* own saved rounds, and only the ones that scored the same dimensions. So it's not a leaderboard. I can't see anyone else's scores, and a short round doesn't get compared with a full one."

**If it runs slow:** "That pause is real — it's doing several serial calls on CPU. Not a hang. If it takes too long, I'll open the saved verdict and we'll keep talking about what's happening." After about 20 seconds, open the saved round in the archive, or the real screenshots in the guide's §00 gallery. Never sit in silence.

### Close (11:00–12:00)

> "So — three things I'd want you to take away. It runs. The intelligence is engineered, not just handed to a bigger model. And the limits are ours to say out loud, not yours to dig out of us.
>
> That's Verdict: it argues with you, checks itself, scores what it can measure, and tells you what to practise next. Happy to take questions — [B]'s got architecture, [C]'s got the evidence, and I can show you any screen."

---

## 3. B — architecture

### Problem and product (0:45–1:30)

> "Thanks [A]. So, the problem we started with — think about your last debate. You got a score. Maybe a sentence of feedback. But nobody told you what to do differently next time. That's the gap we went after.
>
> Verdict is a practice room. You pick a motion, a side, an opponent and a clock. You argue turn by turn. At the end you get a review, a weighted verdict, an optional spoken closing, and a four-week plan."

### Stack and boundary (1:30–2:30)

> "Two apps. React in the browser, FastAPI and Python on the server. Supabase for accounts and saved work, Ollama for the model.
>
> The bit I actually care about is the boundary: **the browser never talks to the model.** It sends a bounded request to Python. Python checks who you are, validates the payload, applies limits, and only then calls the model. Supabase sits off to the side — the browser writes its own data under row-level security, and Python never even has a database password. That's deliberate."

### The turn, the graphs, the score (2:30–4:00)

> "A turn isn't one prompt. It's five steps. First a **guard** — ask it to write an essay or dump a prompt and it gets bounced before we spend any compute. Then **memory**, which turns your saved scores into a private brief the opponent can use but never quote. Then a **planner** that pokes at the weakest bit of your case every other turn. Then the **drafter**. Then a **verifier** that checks the form — length, speaker labels, leakage, whether it actually engaged with what you said. If the draft fails, it gets up to two repairs; if it still fails, a neutral on-motion question goes out instead. So the model writes — but Python decides what ships.
>
> Review, judge, plan and delivery are graphs. Review fans out into three branches — rubric, fallacy, counterpoint — each with a schema and a couple of retries. If one branch fails, we keep the rest and tell you what's missing. We don't quietly drop it.
>
> The judge is just arithmetic: 30/20/20/15/15. Some of it comes from model ratings, the rebuttal bit is read straight off your own replies, and delivery only counts if you actually gave a take. If a dimension's missing, we drop it and rescale. Simple, boring, repeatable — that's the point."

---

## 4. C — evidence and limits

### The evidence — and the bad number (7:00–8:30)

> "Thanks [A]. So how do we know any of this works? 515 backend tests, 50 browser tests, both Docker images build. Good.
>
> But the number I want you to remember is a bad one. Our fallacy detector — the thing that spots straw men and slippery slopes — is right 73 to 78 percent of the time on our labelled set, but it only catches 35 to 45 percent of the fallacies that are actually there. It misses most of the hard ones. That's a real weakness, and I'd rather tell you than have you find it.
>
> Latency's honest too — and we re-measured it this week. With the GPU's memory kept clear, the model does about 50 tokens a second; the older 23-to-33 figure was other apps sharing the GPU, which quietly pushes the model onto the CPU. So: close Discord before a demo. We moved the plan refresh off the scorecard path and got the modeled wait from around 80 seconds down to 31 — and this week's re-measurement with clean GPU memory puts the full review at about 17 seconds."

### Data, privacy, honest limits (8:30–10:00)

> "One thing on data. Supabase row-level security means every row belongs to the signed-in learner. The API verifies your token but has no database key. So it can spend compute, but it literally can't read someone else's archive. Audio gets thrown away unless you explicitly keep it.
>
> And the limits, plainly: no public deployment, no monitoring, no study showing learners actually got better. The score is arithmetic over estimates. Streaming is replay. There's no leaderboard. This is a working local product with a measured weak spot — not a production service."

### The plan, and what's next (10:00–11:00)

> "Last thing — the plan. The diagnosis is deterministic: a low score, a fallacy that keeps showing up, too many fillers, or not enough practice. The model only gets to write drills inside those diagnosed spots. We check it didn't invent a weakness or a number, and there's a deterministic fallback if it does. Next up for us: deployment, shared rate limiting, and better fallacy recall."

---

## 5. Solo mode — in case someone can't make it

Two minutes, your own voice, covers the whole project. Expand your part, skim the rest.

**A:** "I built Verdict, a debate coach that runs locally. Here's why: you finish a debate, you get a number, nobody tells you what to fix. So we built a practice room — it argues with you, checks its own draft, scores what it can and plans what to drill. React in the browser, Python and FastAPI on the server, Supabase for data, Ollama for the model. A turn goes guard, memory, planner, draft, verify — the model writes, Python decides if it ships. The judge is 30/20/20/15/15 in code. [Show a round, or the saved verdict.] 515 backend tests, 50 browser tests — but fallacy recall's only 35 to 45 percent, and there's no deployment or outcome study. It runs, it's engineered, and the limits are ours to name."

**B:** "Verdict's a local debate coach, but the interesting bit isn't which model it uses — it's where the control lives. The browser never calls the model. Python checks who you are, validates, rate-limits, then calls Ollama. A turn is five stages: guard, memory, planner, draft, verifier, with two repairs and a neutral fallback. Review fans into rubric, fallacy and counterpoint branches with schema retries and disclosed gaps. The judge is deterministic — 30/20/20/15/15, rescaled when a dimension's missing. Data sits in Supabase under row-level security; Python has no database key. That's a bounded workflow, not an autonomous agent."

**C:** "Verdict's a local debate coach — live opponent, review, weighted verdict, spoken closing, four-week plan. What I'd leave you with is the honesty. 515 backend tests, 50 browser tests, both images build. Our fallacy detector is right 73 to 78 percent of the time but catches only 35 to 45 percent of what's there — that's our weak spot. Latency's real too: about 50 tokens a second with the model fully on the GPU — the older 23-to-33 figure was VRAM contention — and several calls per turn; moving the plan refresh off the scorecard path cut the modeled wait from about 80 to 31 seconds, and a fresh run this week measures about 17. No deployment, no monitoring, no outcome study. Next: deployment, shared rate limiting, better recall."

---

## 6. Q&A — who answers what

A moderates: repeat the question, name the person, keep it under 45 seconds.

| Topic | Who | Say something like… |
| --- | --- | --- |
| Architecture, "agentic", graphs | B | "Bounded workflow. Narrow roles, deterministic control — no agents running off doing their own thing." |
| Model, local, streaming, voice | B / A | "Qwen 3.5 4B by default. We tried Gemma — slower here. And no, the chunks aren't real streaming: the draft's checked first, then replayed." |
| Scoring, weights, rank | B / C | "30/20/20/15/15, done in code. The rank's against my own past rounds, not other people's." |
| Tests, recall, latency | C | "515 backend, 50 browser. Fallacy recall 35 to 45 percent — that's the weak spot." |
| Data, privacy, RLS, audio | C | "RLS scopes every row to the learner; Python has no DB key. Audio's deleted unless you keep it." |
| What's missing, production | C | "No deployment, no monitoring, no outcome study — those are the next steps." |
| "Walk me through a turn", any screen | A | "I've got this." |
| You don't know | Anyone | "Honestly, I don't know — it's not in this build. Here's how I'd find out." Never bluff. |

---

## 7. Numbers to know cold

**2** apps · **12** HTTP routes + 1 voice socket · **5** graphs · **5** review criteria · **qwen3.5:4b** default · **30/20/20/15/15** · **515** backend + **50** browser tests · fallacy **73.7–77.8% precision / 35–45% recall** · **~50 tokens/s** (full VRAM, re-measured 23 Nov; 10–13 under VRAM contention), ~80 s → 31 s → **~17 s** review wait (re-measured 23 Nov) · rank is **personal, like-for-like, under RLS**.

**Saved round if the live demo stalls:** the school phone ban against the Skeptic, **78/100 on 4 of 5 dimensions**, **1st of 18** like-for-like rounds. Reopen it from Recent work or the archive, and use the real captures in `personal-guide/screenshots/` as the last resort.

## 8. If things go sideways

- **Model's slow or dead:** A opens the saved round in the archive, or the real screenshots in the guide's §00 gallery, and keeps talking through what's happening. B and C stay in their lanes.
- **Someone's missing:** the other two use their solo spines and split the missing minutes.
- **Slot cut to 6 minutes:** A 30 s → B 90 s → A demo 2 min → C 90 s → A close 30 s.
- **Hostile question:** repeat it, answer directly, name the file or number, state the limit. Don't defend past the evidence.

## 9. Rehearse tonight (30–40 min)

5 min read this once → 10 min each person says their own part **out loud, twice, from the headings** → 5 min the four handoffs → 10 min A runs the demo while B and C listen → 5 min A fires cheat-sheet questions at random.

**If you run out of time:** your demo beats, the handoffs, and C's limits paragraph carry the whole thing.
