# Verdict adaptive coaching roadmap

The first product test is simple. A learner struggles to challenge premises, gets help, then comes back and independently identifies a faulty premise on an unfamiliar motion. Can Verdict show the original mistake, the intervention, the later answer and the evidence behind its assessment?

Keep the live opponent fast. Put deliberation between rounds and at learner-controlled pauses. Keep the current plan and debate paths available as comparison baselines. Build the first three phases before committing to research or interviews.

## LearnHarness implementation study

Reference checkout at commit `66e45f15`. Paths in this table are relative to LearnHarness. These are design observations for an independent implementation. Do not import its runtime, assets or prompts.

| Source | Mechanism | Decision for Verdict |
| --- | --- | --- |
| `src/server/chat-handler.ts`, `src/agent/teacher-agent.ts` | The server assembles a prober, teacher or practice agent per turn. The selected role determines instructions, tools and stopping rules. | Use specialist modes with separate capabilities. Never expose the coach's private assessment to a live opponent. Start with one planner. |
| `src/agent/tools/probe.ts`, `src/core/native-messages.ts` | Handoff depends on recorded completion and pending work. | Ask a diagnostic question when evidence is missing. A failed assessment cannot advance a learner. |
| `src/agent/tools/plan.ts` | Parses the plan, validates endpoints and cycles, returns actionable errors, and separates compact model results from UI detail. | Use typed skill IDs and curated prerequisites. Validate each focus and exercise against available evidence. Render diagrams from validated data. |
| `src/agent/tools/practice.ts`, `src/core/native-messages.ts` | Only acknowledged poses and conclusions change the active problem. A gate initialized from history also tracks changes inside a turn before persistence. | Allow one active exercise. Update in-flight state on successful calls, enforce persisted uniqueness, deduplicate submissions and resume after refresh. |
| `src/agent/prompts/practice/10-doctrine.md`, `src/core/practice-problems.ts` | The exercise has an advance commitment. The tutor identifies the first reasoning failure and adjusts hints. | Commit a private rubric before showing the prompt. Accept multiple defensible arguments. Distinguish a hint request from an answer and let learners skip or end. |
| `src/agent/tool-execute.ts`, `src/agent/teacher-agent.ts` | Execution handles invalid inputs, cancellation, deadlines and explicit end-of-turn results. | Validate tool arguments in Python even with constrained decoding. Bound calls, time and retries. A question returns control immediately. |
| `src/server/turn-service.ts`, `src/server/chat-handler.ts` | Persists new messages with IDs, excludes protocol placeholders, records usage separately and triggers extraction using coverage. | Store submitted evidence first. Derive observations idempotently from committed attempts. Track uncovered items so failed extraction is retryable. |

LearnHarness stores propositions and reasoning chains. Verdict needs evidence of performance under different conditions. A graph of skills is a curriculum, while an observation is a claim about one attempt. Keep the two separate.

## Current seams and constraints

- `web/src/services/plan-records.ts` combines rated debates and delivery-only reviews, oldest first. The last 12 digests lack stable source IDs. Treat them as untrusted planning context. Never use them alone to certify mastery.
- `ai-backend/app/agents/memory.py` supplies eligible focus areas. `plan_graph.py` drafts, checks, repairs once and falls back. `verifier.py` checks structural constraints and some numeric claims. It cannot establish pedagogical correctness.
- Reuse `/api/coach/plan`, authentication, BYOK, rate limits and concurrency slots. Keep the existing provider gateway. A model request can incur cost even if validation fails.
- Supabase stores plan JSON and manual drill completion separately. A completion tick is user activity, never proof of skill. Existing saved plans must still open.

## Phase 1 · Evidence-seeking planner

1. Add opt-in adaptive planning in Account → Practice plan. Keep the default API behavior and automatic plan generation unchanged. Show the extra inference cost before activation.
2. Insert a bounded investigation between diagnosis and drafting. Supply goal, preferences and eligible keys. Let the model inspect recent rubric notes, compare chronological signals or select a previously inspected focus. Recompute available actions after every observation. Forbid duplicate reads and invented keys. Restrict explicit preferences to matched candidates when possible.
3. Dispatch schema-constrained actions in the application using the common chat gateway. This supports providers without native function calling. Feed real results back into the next decision and the draft. Never let model text select a Python function outside the registry.
4. Allow two reads and one final selection, with a shared investigation deadline. On failure keep original priority and disclose the fallback. Skip investigation for offline and empty archives. Verify a drill targets the chosen skill. Keep a compact receipt of accepted actions with no notes, prompts or hidden reasoning.
5. Keep scripted branch fixtures for CI. Run application tests against [deployed Verdict](https://verdict-teams.pages.dev) and its Render API. Compare adaptive and classic plans on identical synthetic history using a signed-in test learner. A successful smoke test establishes execution only.

**Exit** — Two different legal paths work, rejected calls cannot mutate focus, the final plan reflects the selected target, and old plans and offline behavior still work. Keep experimental until the phase 6 comparison.

## Phase 2 · Evidence and learner state

**First release — read-only skill history.** Analysis reuses the latest 12 debate records already requested for progress. It shows each available rubric score and note for completed, current reviews and links to the original transcript by session ID. The browser derives this list on refresh without saving another copy of the notes. The planner currently samples the latest 12 records across debate and delivery, so its sample may differ. These historical ratings do not establish independent mastery. The following work adds finer-grained evidence and durable observations.

1. Add migrations under `supabase/migrations` and refresh the combined installer. Seed versioned `skills(id, label, rubric_version)` and `skill_edges(prerequisite, dependent)`. Start with claim scope → premise identification → rebuttal and evidence relevance → causal reasoning. Validate acyclicity in tests.
2. Add owner-scoped `observations(id, user_id, skill_id, source_type, source_id, span, outcome, assistance, context, rubric_version, observed_at)`. Resolve source ownership server-side, enforce exact quote offsets against learner turns and use timestamps for audio. Exclude superseded reviews. Use a unique source/skill/span/version key for replay. Delete derived evidence when sources disappear.
3. Give authenticated users read/delete access only to their own evidence. Keep writes behind validated server operations. Test two identities, forged source IDs, duplicate events, stale reports and deletion. Do not put service credentials in the browser.
4. Add `get_skill_history` and `get_prerequisites`. Show a timeline with source links, assistance and contradictory evidence. Start unassessed. Treat two independent successes on distinct topics including a delayed attempt as a provisional demonstration rule. Calibrate against human review. Never infer missing ratings.

**Exit** — Reopening a session retrieves the same evidence. Reprocessing creates no duplicates. Deleting a source recomputes the display. No user can inspect another user's record.

### Implementation and limits

Open Analysis → Skill evidence → Open skill map. Choose a completed debate, declare any help used and run Check reasoning. The model inspects the latest whole turns that fit within 16,000 characters. Verdict accepts one exact learner quote per skill, lets you review the batch and saves only on confirmation. The database derives the topic, date and zero-based character offsets from the source. A changed review revision requires another check. The first identical phrase in the referenced turn determines the span.

For delivery, the source menu includes recent takes. Save timed events copies up to 30 measured intervals within the recording duration. Their offsets are seconds. These events never establish reasoning ability. Opening a source retrieves the original transcript. Forget observation removes that observation while retaining the original source.

The skill map uses the latest 500 observations across skills. A successful independent attempt makes a skill ready for retesting. Two independent successes on distinct source records and topics separated by at least 24 hours give a provisional demonstration. A later difficulty restarts the sequence. Assistance is self-reported, with unknown as the default. Topic comparison ignores case and repeated whitespace but cannot recognize paraphrases. The estimate has not been calibrated against human judgements.

The authenticated skills endpoint computes a projection of the supplied history. It grants no access to other records. Adaptive planning sends observation metadata to the API. Its two additional tool choices use short outcome histories and prerequisite states without including raw evidence quotes. They share the existing two-read budget. Database functions verify ownership and quote provenance, while the interpretation and assistance declaration remain practice data. Neither is an independent certification.

### Production activation

For an existing project apply only [the skill evidence migration](../supabase/migrations/20261228010000_skill_evidence.sql) once. The combined installer is for new projects. Until the migration is visible to Supabase, the reasoning check can run in preview mode. Saving and delivery import require the migration. Reload Analysis after activation.

The CI database job builds the combined installer on PostgreSQL 16 with stand-ins for Supabase auth and storage. It exercises two identities, foreign source rejection, replay, stale revisions, Unicode offsets, delivery intervals and cascade deletion inside a rollback transaction. The browser fixture covers previewing a batch before saving, reopening and forgetting. On the live site, check a debate, compare quotes with its transcript, save with unknown assistance, reload and check an adaptive plan receipt. Avoid testing destructive source deletion with a learner's actual archive.

## Phase 3 · Interactive practice

1. Add `practice_sessions`, `exercises` and `attempts` with owner, stable IDs, revision and timestamps. Keep rubric commitments in a server-only table. Enforce one open exercise per session with a partial unique index. Commit each transition transactionally using expected revision and an idempotency key.
2. Expose authenticated start, submit, hint, skip and resume operations. A start returns a public prompt, target and exercise ID. A submission includes exercise ID, revision, answer and request ID. A stale revision returns a conflict and the latest public state. A replay returns its original outcome.
3. Route diagnose → pose → wait → assess → hint/retry, conclude or skip. The model can call `pose_exercise`, `give_hint`, `request_retry`, `conclude` and `schedule_reassessment` only in valid states. End inference on learner input boundaries. Offer explanation or skip after two unsuccessful hints. Distinguish assisted practice from an unassisted test.
4. Launch from an existing drill. Show the question, optional reasoning field, answer, hint and skip controls. Save draft progress locally per account and clear on sign-out. Show a later transfer task on a different motion, then compare the two answers with cited evidence. Use in-app due dates first.

**Exit** — Script wrong answer → hint → correct retry → refresh → delayed independent challenge. Verify duplicate tabs, abandonment, provider failure, alternative valid answers and no private rubric in network responses.

## Phase 4 · Argument maps and research

Extract speaker-attributed claim, premise, objection and concession nodes from committed turns. Validate IDs, spans and support/challenge edges. Track unresolved objections and contradictions for the opponent. Render an accessible list alongside the map. Start with provided source passages. Add optional bounded search behind a separate permission, source and time budget. Treat fetched content as data, restrict destinations, retain URL, excerpt and retrieval time, and verify each citation. Label supported, disputed or insufficient evidence separately from logical quality. Test conflicting sources, irrelevant matches, injection and unavailable search. Keep retrieval off the voice response path.

**Exit** — A learner can trace an objection to their words, inspect a source, challenge the assessment and practise a revision. Unsupported claims remain unresolved.

## Phase 5 · Interview mode

Reuse the same exercise protocol with an interview rubric for ownership, trade-offs and clear explanations. Begin with pasted project descriptions, then add opt-in résumé and README ingestion with size limits, redaction, retention controls and deletion. Ground follow-ups in a passage or an earlier answer. Separate interviewer context from rubric and coaching notes. Offer a timed mock interview with feedback only at the end. Never infer employability or personality from speech.

**Exit** — A synthetic project interview probes a real design decision, follows a contradiction across turns and assesses an unseen follow-up without leaking private notes.

## Phase 6 · Evaluation and release

Start collecting fixtures in phase 1. Freeze a held-out set before tuning. Run prompt-only, current workflow and adaptive variants on the same cases, model, provider settings and budgets. Include sparse records, mixed modalities, contradictory trends, unsupported goals, malformed outputs, provider outage and adversarial notes. Store anonymized case IDs, version, actions, failures, calls, tokens when available, elapsed time and fallback reason. Report missing usage as unknown.

| Question | Measure |
| --- | --- |
| Does the controller work? | Legal actions, successful termination, repeated calls, recovery rate, p50/p95 latency and cost per successful session |
| Does the advice fit? | Blind human review of target choice, evidence accuracy and actionable drills, with disagreements reported |
| Does learning transfer? | Consenting participants, matched unfamiliar pre/post tasks, randomized condition order where appropriate, delayed independent retest, hint dependence and attrition |

Require zero unauthorized reads, leaked rubrics and invalid state transitions in regression tests. Keep the simpler route if adaptive planning adds cost without better reviewed advice. Publish sample sizes, limitations, failure examples and reproduction commands. Keep the original fallacy benchmark separate. Record a 90-second walkthrough of diagnosis, practice, changed strategy, resumption and transfer. Attribute internship and subsequent independent work separately.

## Rollout and recovery

Ship behind per-feature switches. Disable the investigation by omitting the adaptive flag. Add tables before switching reads, avoid destructive backfills, and keep historical plans readable. Pause new writes on integrity failures and reconcile from source attempts. Prioritize phases 1–3 and evaluation if time is short. The planning estimate is one iteration per phase, with additional calendar time for delayed learner testing.
