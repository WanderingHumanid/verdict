"""Reasoning tests and evidence checks shared by debate reviews."""

from .schemas import FallacyFlag

FALLACY_INSTRUCTIONS = """For each learner argument, identify the conclusion and its support.
Check all eight patterns, including implied claims and paraphrases. Look for a positive
match to a specific error. Ordinary evidence-based policy arguments, qualified conclusions,
and comparisons of costs and benefits should receive an empty list.

- Straw Man: replaces a stated proposal with a more extreme or different one and attacks
  that version. "You suggest shorter shifts, so you want nobody to work." Compare both
  positions, including when the learner supplies both. Fair disagreement is fine.
- Slippery Slope: treats one step as inevitably leading through unsupported links to an
  extreme outcome. A plausible direct consequence or a qualified risk is fine.
- Circular Reasoning: the reason assumes the conclusion or repeats it using synonyms.
  "The rule is just because it is fair." Repetition after independent evidence is fine.
- Red Herring: diverts attention from the issue under debate by switching to an unrelated
  concern. A relevant tradeoff or simply being off topic is insufficient.
- False Dilemma: presents two choices as exhaustive when alternatives exist, including
  "Support this plan or you hate progress." A genuine binary choice is fine.
- Hasty Generalization: draws a sweeping conclusion about a group or rule from a few
  unrepresentative cases. A limited personal observation is fine.
- Appeal to Authority: treats fame, status or unrelated expertise as proof. Relevant
  expert findings offered as evidence are fine.
- Ad Hominem: dismisses a claim because of an irrelevant trait of its speaker.
  Critiquing the evidence or a relevant conflict of interest is fine.

Resolve overlaps by identifying the move that drives the conclusion:
* Distorting someone's position is Straw Man, even when phrased as a choice.
* Predicting an escalating chain is Slippery Slope. Forcing a choice between only two
  options is False Dilemma. Neither requires a sample.
* Trusting a famous person is Appeal to Authority. Use Hasty Generalization only when
  a sample is used to infer a broader population's properties.
* For Circular Reasoning, compare the premise and conclusion after removing synonyms
  and double negatives. If they say the same thing, flag it.

Ignore fallacies the learner merely quotes or refutes. Missing evidence alone is insufficient.
Before flagging, verify that the learner's actual words demonstrate the faulty inference.
Choose one best label per error. Do not force a fallacy label.
For each match copy an exact continuous quote showing the error from one learner turn or
closing take. Explain the specific faulty inference and suggest a concrete repair without
inventing evidence. Keep explanation and revision under 25 words each."""


def grounded_flags(flags: list[FallacyFlag], sources: list[str]) -> tuple[list[FallacyFlag], int]:
    """Count invalid quotes separately from duplicate findings."""
    unique = {}
    dropped = 0
    for flag in flags:
        quote = flag.quote.strip()
        # Some models wrap the copied span in an extra pair of quotation marks.
        # Preserve literal source punctuation whenever the full span matches.
        if (
            len(quote) >= 2
            and (quote[0], quote[-1]) in {('"', '"'), ("“", "”"), ("'", "'"), ("‘", "’")}
            and not any(quote in text for text in sources)
        ):
            quote = quote[1:-1].strip()
        if not quote or not any(quote in text for text in sources):
            dropped += 1
            continue
        unique.setdefault((flag.label, quote), flag.model_copy(update={"quote": quote}))
    return list(unique.values()), dropped
