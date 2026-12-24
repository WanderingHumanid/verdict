# Fallacy detection benchmark

## Latest Checkpoint

The production detector now asks the model to assess the link between the learner's claim and support before choosing a label. This short assessment stays inside the fallacy branch. Only the grounded flags reach the learner. Each of the eight tests explains when a similar argument is reasonable. The instructions distinguish commonly confused labels, such as a sweeping claim from a small sample versus a prediction of escalating consequences. The fallacy branch no longer asks for a relevance score.

Each displayed quote must occur in a single learner turn or closing statement. The filter trims surrounding whitespace and can remove one pair of model-added quotation marks if the inner text matches exactly. It rejects blank quotes and combines repeated findings with the same label and quote.

### Results

| Set and raw results | Precision | Recall | F1 | TP | FP | FN | Snippet hits | Clean flagged |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [Original before](fallacy_results_qwen3.5-4b.before.json) | 91.2% | 77.5% | 83.8% | 31 | 3 | 9 | 41/50 | 0/10 |
| [Original revised](fallacy_results_qwen3.5-4b.final.json) | 89.5% | 85.0% | 87.2% | 34 | 4 | 6 | 43/50 | 1/10 |
| [Pairs before](fallacy_results_qwen3.5-4b.before-pairs.json) | 54.5% | 75.0% | 63.2% | 6 | 5 | 2 | 10/16 | 4/8 |
| [Pairs revised](fallacy_results_qwen3.5-4b.final-pairs.json) | 77.8% | 87.5% | 82.4% | 7 | 2 | 1 | 13/16 | 2/8 |

Each row represents one run. No model errors occurred and no quotes failed the verbatim check. On the original set the revised detector found three more correct labels at the cost of one extra false positive. It misclassified two red herrings as personal attacks. On the pairs it missed the circular argument and incorrectly flagged two clean examples.

Two additional three-turn checks ran through the full `debate_analysis` handler with the local model. The opponent proposed closing a library one hour earlier on Saturdays. The detector flagged “So you want to abolish all library services.” as Straw Man. It left a reply comparing overtime savings with weekend visitor numbers unflagged. Neither review reported gaps. These checks are separate from the table.

The original set has 40 positive examples and 10 clean ones. The 16 new examples in [fallacy_pairs.jsonl](fallacy_pairs.jsonl) pair one example of each error with a related clean argument. They were written during development with AI assistance. Report these checks separately because their class balances differ.

### Recall by type on the original set

| Label | Before | Revised |
| --- | ---: | ---: |
| Ad Hominem | 5/5 | 5/5 |
| Appeal to Authority | 4/5 | 5/5 |
| Circular Reasoning | 1/5 | 3/5 |
| False Dilemma | 4/5 | 4/5 |
| Hasty Generalization | 5/5 | 5/5 |
| Red Herring | 5/5 | 3/5 |
| Slippery Slope | 4/5 | 5/5 |
| Straw Man | 3/5 | 4/5 |

### How to reproduce

From `ai-backend` in PowerShell, with Ollama running and the model installed, run

```powershell
$env:LLM_PROVIDER = "ollama"
$env:OLLAMA_MODEL = "qwen3.5:4b"
uv run python evals/evaluate_fallacies.py --json
uv run python evals/evaluate_fallacies.py --json --data evals/fallacy_pairs.jsonl
```

Ollama 0.40.21 served `qwen3.5:4b` (ID `d8b0f5e9760c`, Q4_K_M) at temperature 0.2 before and 0.0 after, with thinking disabled and a 2,000-token output budget. The December comparisons use the production `detect_fallacies` function including quote filtering. The old evaluator called the underlying branch with a different token budget. The fresh baseline uses the prior detector from the working tree for the original set and the same detector from `0b7f0ff` for the pairs. The configured OpenAI-compatible endpoint was unavailable.

Each distinct predicted label per snippet counts once. A wrong label incurs a false positive and a missed expected label incurs a false negative. A snippet hit means the expected label appeared, even alongside another prediction, or a clean snippet returned no flags without an error. The JSON files include Wilson intervals and error IDs.

### Limits

We used the original set to refine the instructions. Neither set is independently adjudicated. Only five positives per type appear in the original set. Sampling can change results, and the evaluation checks label agreement and literal quote presence only. It cannot establish that the quote is the best evidence, that the advice helps, or that the detector works equally well across long debates or other models.

## Previous Checkpoint

The three earlier runs used the original 50 snippets and the then-current evaluation script. Their raw files remain unchanged. Use the December baseline above for the direct comparison.

- Model: `qwen3.5:4b`, Q4_K_M, 4.7B parameters, running under Ollama on this machine (an NVIDIA RTX 4050 Laptop GPU is present; the run was not profiled for device placement).
- Prompt: the production fallacy branch (`FALLACY_INSTRUCTIONS` / `FALLACY_TASK`), temperature 0.2.
- Data: all 50 snippets in `fallacy_snippets.jsonl`, labelled by the author of this repository.
- Command: `cd ai-backend && uv run python evals/evaluate_fallacies.py --json`
- Raw runs: `fallacy_results_qwen3.5-4b.run1.json`, `.run2.json`, `.run3.json`

The scores are flag-level: a true positive is a predicted label that matches the snippet's label. A
predicted label on a clean snippet, or a second label on a flagged one, is a false positive. The
model was not re-prompted between runs, so the spread below is sampling variance at temperature
0.2.

| Run | Precision | Recall | F1 | TP | FP | FN | Snippets detected |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 77.8% | 35.0% | 48.3% | 14 | 4 | 26 | 24/50 |
| 2 | 75.0% | 45.0% | 56.3% | 18 | 6 | 22 | 27/50 |
| 3 | 73.7% | 35.0% | 47.5% | 14 | 5 | 26 | 24/50 |

Range: precision 73.7–77.8%, recall 35.0–45.0%, F1 47.5–56.3%, per-snippet detection 24–27 of 50.

Recall per type, as a range across the three runs: Ad Hominem 4–5/5, Appeal to Authority 3/5,
False Dilemma 1–3/5, Hasty Generalization 1–3/5, Red Herring 1–3/5, Circular Reasoning 0–1/5,
Slippery Slope 0–1/5, Straw Man 0–1/5. Zero predicted quotes were dropped for failing the
verbatim check in any run.
