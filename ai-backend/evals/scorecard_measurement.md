# Scorecard load measurement

Fixture: a 16-turn phone-ban debate with 8 learner turns and a closing take.
Environment: `qwen3.5:4b` Q4_K_M through Ollama 0.32.15 on an NVIDIA RTX 4050
Laptop GPU (5.7 GiB), 7 November 2026.

Method: direct calls into the same graphs the API uses. The model was warmed
first. Each review condition was run three times and the medians are shown.
"Old caps" forces the pre-change 1,400-token cap on every review branch;
"new caps" used the 700/500/600 limits in that build. The judge is deterministic.
The plan refresh is the real model-written plan graph and verifier. Supabase
writes and browser paint time are excluded.

Command:

```sh
cd ai-backend
uv run python evals/measure_scorecard.py --runs 3
```

| Stage | Median |
| --- | ---: |
| Review, old caps | 30,595 ms |
| Review, new caps | 31,126 ms |
| Deterministic judge | 3 ms |
| Plan refresh | 49,578 ms |

Modeled scorecard wait for a signed-in learner with a saved review:

| Sequence | Wait |
| --- | ---: |
| Old: review + plan refresh + judge | 80,176 ms |
| New: review + judge, plan in background | 31,129 ms |
| Removed from the full-review path | 49,047 ms |

The API now streams the rubric as soon as that branch lands, so the
scorecard can paint before fallacy detection and counterpoints finish. This
table still measures the complete review; it does not measure the earlier
first paint.

Reading:

- The gain comes from **not waiting for the practice-plan refresh**. The 4B
  model finished below both review caps, so tightening the caps did not
  measurably speed up the review; it only bounds worst-case output.
- The remaining full-review wait is about **31 s** on this hardware. The
  rubric is now streamed as soon as that branch lands, so the scorecard paints
  while the other review branches finish. The next useful optimization would
  be to reduce the number of review branches or shorten their outputs.
- Scope: a signed-in learner with a saved review. Guests never ran the plan
  refresh, so their scorecard path was already review + judge.
- One machine, one quantization, three runs. Re-run before quoting elsewhere.

## Re-measurement, 23 November 2026 — clean VRAM

Same fixture, same Ollama 0.32.15, same command with `--runs 2`. The difference
is device placement: before this run, an orphaned `llama-server` held ~4 GB of
VRAM, and `/api/ps` showed only 111 MB of the 3.3 GB model resident on the GPU —
decode measured **10–13 tok/s**. After killing the orphan and reloading, the
model was **100% VRAM-resident** and decode measured **48–51 tok/s** (prefill
~2,300 tok/s on a 2.9k-token prompt; an identical repeat prompt hit the prompt
cache at 0.06 s, so the older "SWA defeats the cache" reading does not hold on
this stack). The 7 November figures above were almost certainly taken under
similar VRAM contention; they were never profiled for device placement.

| Stage | Run 1 | Run 2 |
| --- | ---: | ---: |
| Review, old caps | 18,096 ms | 19,923 ms |
| Review, new caps | 17,579 ms | 16,746 ms |
| Deterministic judge | 6 ms | — |
| Plan refresh (background) | 25,478 ms | — |

Modeled scorecard wait: **~17.2 s** (review + judge), versus 31.1 s on
7 November and 80.2 s before the plan refresh moved off the critical path.

Notes:

- The plan refresh fell back to the deterministic plan in this run (the
  groundedness verifier rejected the draft) — the fallback path working as
  designed, off the scorecard's critical path.
- Practical rule for demos: keep other GPU apps closed (Discord alone holds
  ~350 MiB), verify `size_vram == size` in `/api/ps` after the first turn, and
  keep the laptop plugged in. VRAM contention is a silent 4× slowdown.
- Two runs, one machine, one quantization. Re-run before quoting elsewhere.

## Re-measurement, 11 December 2026 — llama.cpp flags were the Windows slowdown

The Windows stack (`scripts/dev.ps1`) serves the same Q4_K_M weights with
llama.cpp (b13171) instead of Ollama. A verdict that took <30 s on the Linux
setup took >60 s here. A/B/A on raw decode (500-token essays, ~700-token
prompts, RTX 4050 Laptop) isolated the launch flags:

| llama-server flags | Single | 3 concurrent (each) |
| --- | ---: | ---: |
| `-c 65536 -fa on -ctk f16 -ctv f16 -np 4` (`-ngl` default `auto`) | 25.0–25.5 tok/s | 9.8 tok/s |
| `-c 65536 -fa on -ctk q8_0 -ctv q8_0 -np 4 -ngl all` | 44.8–45.0 tok/s | 19.5–20.7 tok/s |

With a 64k f16 KV pool reserved, `-ngl auto`'s VRAM fitting leaves part of
the model/KV on the CPU whenever desktop apps share the 6 GiB GPU — the same
silent partial-residency failure as the November Ollama note above, this time
caused by the flags rather than an orphan process. Explicit `-ngl all` with
q8_0 KV keeps the model fully resident deterministically.

End-to-end on a realistic 24-turn fixture (~3.1k-token branch prompts,
delivery coach concurrent, judge included):

| Configuration | Analysis | Total to final score |
| --- | ---: | ---: |
| Old flags, old prompts | 40.8 s | 45.7 s |
| Fixed flags, old prompts | 16.4 s | 17.6 s |
| Fixed flags + brevity trims + score-ready streaming | 5.3–8.4 s | 12.5 s warm / 15.0 s cold-ish first run |

The trims: rubric notes ≤18 words (output ~500→~240 tokens), counterpoints
≤35 words per response (~700→~330), delivery ≤2 drills. The streaming change
synthesizes the score-ready review from the rubric+fallacy updates instead
of waiting for the graph merge superstep (which sits behind the slowest
branch); counterpoints fold in afterwards and the judge never reads them.
`measure_scorecard.py --runs 1` on this stack: new-caps review 4.7 s, judge
7 ms. Repeats reuse the prompt cache, so the cold-ish first-run figures
above are the ones to quote for a one-shot verdict.
