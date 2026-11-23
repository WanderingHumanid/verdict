# Project guide

A local, dependency-free walkthrough of Verdict for the final presentation. It explains the stack, the core modules, the end-to-end flows, the honest limits, and the backend/agentic-AI questions most likely to come up — without walking through every file.

## Open it

From this folder:

```sh
python3 -m http.server 4177
```

Then open <http://127.0.0.1:4177>. Stop the server with `Ctrl+C`.

**To view it on your phone over the same Wi-Fi**, bind to all interfaces instead:

```sh
python3 -m http.server 4177 --bind 0.0.0.0
```

Find the laptop's LAN address with `hostname -I` (the `wlp8s0` entry here is the Wi‑Fi one), then open `http://<that-IP>:4177` on the phone. The phone must be on the same network — not cellular or a guest Wi‑Fi with client isolation — and the server must keep running. If it will not connect, allow TCP port 4177 in the laptop's firewall.

You can also open `index.html` directly in a browser; there is no build step, no package install, and no outbound request.

## What is inside

| Section | What it answers |
| --- | --- |
| 00 · The one-minute version | The product, the two applications, the five sentences to remember, and four real screenshots. |
| 01 · The stack | Every technology, where it is used, and what it does. |
| 02 · System map | The four stations a request passes through and the three boundary rules. |
| 03 · Core modules | 21 modules, each with what it is, where it lives, how it works, what uses it, and what to watch. |
| 04 · Follow the flows | Five journeys: a debate turn, review and verdict, the closing take and its delivery review, practice plan, and identity. |
| 05 · Reality check | What is solid, what is partial, and what is not there. |
| 06 · Viva question bank | 57 detailed backend and agentic-AI questions grouped by topic, with direct answers, one-line summaries, caveats, and code pointers. |
| 07 · The language | A plain-word glossary for the jargon. |
| 08 · The final presentation | A run sheet for the showcase: the thesis, three talk lengths, a nine-beat run of show, nine slides, the demo script, exact lines, a failure playbook, likely questions, and checklists. |

**Two standalone files sit next to this guide:**
- `final-round-briefing.md` — **the phone script for the actual 5+5+5 day.** Natural spoken
  lines with on-screen cues, the setup checklist, teammate cards, and a 24-question Q&A bank at
  the bottom. This is what you read on the day; section 08 above is the older 12-minute plan.
- `project-health-notes.md` — the verified audit: what works, the five bugs fixed on 23 Nov,
  the latency/VRAM story, known issues, and the two-day rehearsal plan. Reference, not script.
- `deployment-verification.md` — what was actually tested against the deployed build (arena,
  verdict, RLS persistence, hosted-provider retry) and the exact deployment configuration still
  required. Read this before promising a public demo.

## How to use it

**On presentation day, read `final-round-briefing.md` from your phone** — it is written to be
glanced at while you drive the screen. Use this guide (`index.html`) to *study* beforehand:
start with the eight-point spine at the top of 06, then 00 and 02. Follow the debate-turn flow in 04. Use 03 as the reference you open when someone asks where a feature lives. Read 05 before the questions start; naming a limit yourself is stronger than being caught by it. In 06, use **Must know** first, then search for the topic you expect.

The same questions across every module are deliberate: **what → where → how → used by → what to watch**. That is the level of detail the guide is designed for, not a line-by-line code review.

## Notes

- **23 November re-measurement:** with the model fully resident in VRAM, `qwen3.5:4b` decodes at ~48–51 tokens/s (not the earlier 23–33, which was VRAM contention offloading the model to CPU — reproduced at 10–13 tokens/s with an orphaned runner holding 4 GB). The prompt cache works on Ollama 0.32.15; the old "SWA defeats the cache" note is outdated. A fresh scorecard run measures the full review at ~17 s (was 31 s). Close Discord and other GPU apps before demoing; details in `project-health-notes.md` and `../ai-backend/evals/scorecard_measurement.md`.

- The search box and layer filters narrow the 21 module cards; the expand-all control opens the visible set.
- The question bank has its own search, topic filters, a **Must know** filter, and an expand-all control. Its 57 questions cover architecture, memory and context, injection, hallucination and reliability, models and voice, scoring, trade-offs, and backend/operations.
- Module status is stated in words (Works, Partial, Watch), not colour alone.
- The walkthrough was refreshed against the working tree on 22 November 2026. Test counts (513 backend, 50 Playwright) were re-collected; the fallacy baseline is still the last measured snapshot (29 October 2026), not a fresh run.
- Section 00 now carries four real screenshots from the signed-in reference session: setup, a live round, the saved verdict, and the analysis view. They are the same captures used in the repository README, copied into `screenshots/` so the guide stays self-contained.
- The repository README is now a concise overview; the deeper architecture, scoring, data, and limits detail lives in `../docs/ARCHITECTURE.md`. The guide footer names both companion docs.
- Since the 10 November refresh: the voice path in the guide now describes the tap-to-toggle microphone (tap once to open, tap again to send, inline hint for too-short taps); Settings → Local model can switch every model-backed call to `gemma4:e4b` in one setting; and the Gemma measurement is recorded — on this laptop it decoded even slower than `qwen3.5:4b` (23–33 tokens/s, with llama.cpp's prompt cache defeated by Qwen's hybrid/SWA attention, so every call re-prefills from token 0), which is why Qwen remains the default.
- The closing flow now matches the code: Act V only records or uploads the take, the verdict transcribes it first so its words join the single argument analysis, delivery coaching runs in parallel, and skipping leaves Delivery out with the remaining weights rescaled. A take can be added or retaken from the verdict later.
- The delivery API is split in two: `POST /api/presentation/transcribe` returns the transcript and measured signals with no model call, and `POST /api/presentation/coach` turns those signals into drills. Standalone delivery practice uses the same two steps; there is no separate one-call analyze route.
- Delivery review now requires a model content verdict. `content_reviewable` is mandatory, a missing verdict fails validation instead of passing, and a take the model marks as a non-answer is capped at 1/5 with a plain reason. The coach receives the recent debate context, and the UI hides pace drills when the take is not reviewable.
- Settings now recovers from a profile read that times out: the profile fields stay locked behind a Retry action, and coach/model/appearance settings can still save without overwriting a profile that was never loaded.
- The verdict's **Weighted rank** is personal: it compares the weighted overall score with the completed verdicts saved in the learner's own archive under row-level security, not with a global leaderboard. Ties share a rank. It also compares like with like: a round that skipped delivery and never rebuts is scored on three of the five weights, rescaled to 100%, so it is ranked only against rounds that scored the same dimensions. The scorecard states how many dimensions were scored.
- The scoring path was audited end to end. The rebuttal dimension now reads every reply after the learner's opening case, counts a reply as taken up when it reuses the opponent's terms (two of them, or one term the opponent used only once), and counts it as developed only when it also answers the point — so a long dodge no longer earns credit. A rubric rating the review never produced leaves its dimension out rather than being scored as a neutral 3, and a verdict with fewer than three scored dimensions is refused rather than dressed up as a score.
- The context-window and verdict-latency notes reflect the 7 November change: pinned opening turns, a token-sized window, lexical recall of older turns, a review truncation notice, and a scorecard that no longer waits for the plan refresh. Measured on `qwen3.5:4b`: the cached-prompt sample showed 222 ms → 239 ms for the larger window, but that is not a clean fresh-turn figure; the modeled scorecard wait fell 80.2 s → 31.1 s after the plan refresh moved off the critical path. The closing-take change removes a second full analysis and overlaps coaching and archiving, but no fresh end-to-end closing benchmark has been taken, so 31.1 s remains the last measured scorecard figure.
- Section 08 assumes the live stack is available for the demo (Ollama warm, API on :8000, web on :5173, signed-in account). When it is not, it points to the saved round in the account archive and the real screenshots in §00; the old fixture recording is no longer used. It still recommends warming `/api/model/warm` and the first transcription before the talk.
- The code is the source of truth. This guide is a map, not an API reference.
