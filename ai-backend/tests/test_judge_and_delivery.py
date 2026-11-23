import asyncio

from app.agents.judge import WEIGHTS, judge_with_graph
from app.delivery import analyze_delivery

FALLACY_KINDS = ("Ad Hominem", "Straw Man", "False Dilemma", "Slippery Slope")


def _report(fallacies: list[dict] | None = None, **overrides) -> dict:
    report = {
        "ratings": {
            "clarity": {"score": 4, "note": "clear"},
            "relevance": {"score": 3, "note": "mostly on point"},
            "evidence_strength": {"score": 2, "note": "thin"},
            "logical_consistency": {"score": 4, "note": "sound"},
            "persuasiveness": {"score": 3, "note": "flat start"},
        },
        "fallacies": fallacies
        if fallacies is not None
        else [
            {
                "label": "Straw Man",
                "quote": "they want chaos",
                "explanation": "misstates",
                "revision": "say what they want",
            }
        ],
        "strengths": ["clear structure"],
        "next_steps": ["source the attention claim"],
        "counterarguments": [
            {"kind": kind, "response": f"{kind} challenge", "question": "how so?"}
            for kind in ("Logical", "Evidence-based", "Ethical", "Practical", "Policy")
        ],
    }
    report.update(overrides)
    return report


def _fallacy(label: str, quote: str) -> dict:
    return {"label": label, "quote": quote, "explanation": "flagged", "revision": "revise it"}


LEARNER_CASE = (
    "A city levy is the fairest way to fund the library, because every household "
    "pays a share and every household can borrow."
)
CHALLENGE = "You claim the levy is fair, but who audits the spending? Detail the oversight."
DIRECT_REBUTTAL = (
    "The levy is fair because an independent board audits the spending every year "
    "and publishes the accounts for residents."
)
DEFLECTING_REBUTTAL = "Cities simply need more parks and better buses for everyone."
OPENING_POINT = "Libraries are funded by the city."
AFFORD_POINT = "Who can afford a levy on loans?"
PROGRESSIVE_POINT = "Then explain why the levy is progressive."
PROGRESSIVE_REPLY = (
    "Progressive, yes, because every household borrows the same amount from the library, "
    "so no household is priced out of reading."
)
FAIR_LOANS_REPLY = (
    "A levy on loans is progressive when every household borrows the same amount from the library."
)
LONG_DODGE = (
    "That is a good question and there are many interesting angles worth discussing in depth."
)


def _turns(rebuttal: str) -> list[dict]:
    return [
        {"speaker": "opponent", "content": "Open: defend your funding model.", "kind": "standard"},
        {"speaker": "learner", "content": LEARNER_CASE, "kind": "standard"},
        {"speaker": "opponent", "content": CHALLENGE, "kind": "challenge"},
        {"speaker": "learner", "content": rebuttal, "kind": "standard"},
    ]


DELIVERY = {
    "report": {
        "communication_score": 5,
        "content_reviewable": True,
        "drills": [{"pattern": "rushed", "start": 12.0, "what_happened": "clipped"}],
    }
}

INVALID_DELIVERY = {
    "report": {
        "communication_score": 1,
        "content_reviewable": False,
        "content_note": (
            "This take repeated the on-screen closing instructions instead of making a "
            "closing argument, so delivery is scored 1/5; pace alone cannot earn credit."
        ),
        "drills": [{"pattern": "rushed", "start": 0.0, "what_happened": "spoke quickly"}],
    }
}


TOPIC = "Should the city fund the library with a levy?"
POSITION = "for"


def _run(
    report: dict,
    delivery: dict | None = None,
    turns: list[dict] | None = None,
    *,
    topic: str = TOPIC,
    position: str = POSITION,
):
    return asyncio.run(
        judge_with_graph(
            report,
            delivery,
            turns,
            topic=topic,
            learner_position=position,
        )
    )


def _dim(verdict: dict, key: str) -> dict:
    return next(d for d in verdict["dimensions"] if d["key"] == key)


def test_weights_sum_to_a_hundred():
    assert sum(WEIGHTS.values()) == 100


def test_the_argument_note_names_two_different_criteria():
    report = _report()
    report["ratings"]["clarity"] = {"score": 4, "note": "clear"}
    report["ratings"]["relevance"] = {"score": 4, "note": "mostly on point"}
    report["ratings"]["persuasiveness"] = {"score": 2, "note": "flat start"}
    verdict, _gaps = _run(report, DELIVERY, _turns(DIRECT_REBUTTAL))
    note = _dim(verdict, "argument")["note"]
    strongest = note.split(".")[0]
    weakest = note.split("Work on: ")[1].split(" —")[0]
    assert strongest != f"Work on: {weakest}"


def test_an_even_argument_score_is_not_reported_as_a_contradiction():
    report = _report()
    for key in ("clarity", "relevance", "persuasiveness"):
        report["ratings"][key] = {"score": 3, "note": "even"}
    verdict, _gaps = _run(report, DELIVERY, _turns(DIRECT_REBUTTAL))
    note = _dim(verdict, "argument")["note"]
    assert note.startswith("All three read 3/5")
    assert "Strongest" not in note
    assert "Work on" not in note


def test_verdict_is_the_weighted_mean_of_the_dimensions():
    verdict, gaps = _run(_report(), DELIVERY, _turns(DIRECT_REBUTTAL))
    assert verdict is not None
    assert [d["key"] for d in verdict["dimensions"]] == [
        "argument",
        "evidence",
        "logical",
        "rebuttal",
        "communication",
    ]
    assert sum(d["weight_pct"] for d in verdict["dimensions"]) == 100
    assert {d["weight_pct"] for d in verdict["dimensions"]} == {30, 20, 15}
    total = sum(d["score"] * d["weight_pct"] for d in verdict["dimensions"])
    assert verdict["overall"] == round(total / 100, 1)
    assert gaps == []


def test_a_missing_delivery_review_is_renormalized_not_scored_neutral():
    verdict, gaps = _run(_report(), {}, _turns(DIRECT_REBUTTAL))
    assert [d["key"] for d in verdict["dimensions"]] == [
        "argument",
        "evidence",
        "logical",
        "rebuttal",
    ]
    # 30/20/20/15 rescaled to 100 rather than a placeholder counted at 15%.
    assert sum(d["weight_pct"] for d in verdict["dimensions"]) == 100
    assert all(d["weight_pct"] != 15 for d in verdict["dimensions"])
    assert any("communication" in gap for gap in gaps)
    total = sum(d["score"] * d["weight_pct"] for d in verdict["dimensions"])
    assert verdict["overall"] == round(total / 100, 1)


def test_a_delivery_review_moves_the_communication_score():
    verdict, _gaps = _run(_report(), DELIVERY, _turns(DIRECT_REBUTTAL))
    communication = _dim(verdict, "communication")
    assert communication["score"] == 5.0
    assert communication["citations"]


def test_invalid_content_explains_the_delivery_score_instead_of_citing_pace():
    verdict, _gaps = _run(_report(), INVALID_DELIVERY, _turns(DIRECT_REBUTTAL))
    communication = _dim(verdict, "communication")
    assert communication["score"] == 1.0
    assert "on-screen closing instructions" in communication["note"]
    assert communication["citations"] == [f"Content: {INVALID_DELIVERY['report']['content_note']}"]


def test_a_delivery_without_a_content_verdict_is_not_scored_as_passing():
    delivery = {
        "report": {
            "communication_score": 5,
            "drills": [{"pattern": "rushed", "start": 0.0, "what_happened": "quick"}],
        }
    }
    verdict, _gaps = _run(_report(), delivery, _turns(DIRECT_REBUTTAL))
    communication = _dim(verdict, "communication")
    assert communication["score"] == 1.0
    assert "no reviewable content verdict" in communication["note"]
    assert communication["citations"] == []


def test_an_archived_delivery_without_segments_still_validates_and_scores():
    """Archived takes are stored without their timestamped segments.

    The judge reads the transcript and the report, never the segments, so a
    re-score loaded from the archive must pass request validation instead of
    failing with a 422 and leaving the round permanently unscored.
    """
    from app.schemas import JudgeRequest

    transcript = "A city levy is the fairest way to fund the library."
    signals = analyze_delivery([{"text": transcript, "start": 0.0, "end": 4.0}])
    delivery = {
        "transcript": transcript,
        "segments": [],
        "signals": signals,
        "report": {
            "transcript": transcript,
            "communication_score": 4,
            "strengths": ["steady pace"],
            "drills": [
                {
                    "pattern": "rushed",
                    "start": 1.0,
                    "end": 3.0,
                    "what_happened": "clipped the ending",
                    "try_this": "slow the final sentence",
                    "example": "Say the last line at half pace.",
                }
            ],
            "next_line": "Open with the claim, then the reason.",
            "content_reviewable": True,
        },
        "retained": False,
    }
    request = JudgeRequest.model_validate(
        {
            "topic": TOPIC,
            "learner_position": POSITION,
            "report": _report(),
            "delivery": delivery,
            "turns": _turns(DIRECT_REBUTTAL),
        }
    )
    verdict, _gaps = _run(
        request.report.model_dump(),
        request.delivery.model_dump(),
        [turn.model_dump() for turn in request.turns],
    )
    assert verdict is not None
    assert _dim(verdict, "communication")["score"] == 4.0


def test_fallacy_quotes_are_cited_in_the_logic_dimension():
    verdict, _gaps = _run(_report())
    logical = _dim(verdict, "logical")
    assert any("Straw Man" in citation for citation in logical["citations"])


def test_the_number_of_fallacies_does_not_set_the_rebuttal_score():
    """The old bug: rebuttal was 5 - len(fallacies), whatever the learner said."""
    fallacies = [_fallacy(label, f"quote {index}") for index, label in enumerate(FALLACY_KINDS)]
    clean, _ = _run(_report(fallacies=[]), {}, _turns(DIRECT_REBUTTAL))
    noisy, _ = _run(_report(fallacies=fallacies), {}, _turns(DIRECT_REBUTTAL))
    assert _dim(clean, "rebuttal")["score"] == _dim(noisy, "rebuttal")["score"] == 5.0


def test_the_rebuttal_score_follows_the_learner_replies():
    answered, _ = _run(_report(), {}, _turns(DIRECT_REBUTTAL))
    deflected, _ = _run(_report(), {}, _turns(DEFLECTING_REBUTTAL))
    assert _dim(answered, "rebuttal")["score"] == 5.0
    assert _dim(deflected, "rebuttal")["score"] < 3.0
    assert "follow-up" in _dim(deflected, "rebuttal")["note"]


def test_a_fallacy_inside_the_rebuttal_lowers_that_score():
    quote = "anyone who objects wants children to go untaught"
    reply = f"{DIRECT_REBUTTAL} {quote}."
    without, _ = _run(_report(fallacies=[]), {}, _turns(reply))
    with_flag, _ = _run(_report(fallacies=[_fallacy("Straw Man", quote)]), {}, _turns(reply))
    assert _dim(with_flag, "rebuttal")["score"] < _dim(without, "rebuttal")["score"]


def test_a_fallacy_elsewhere_in_the_transcript_is_not_charged_to_the_rebuttal():
    quote = "every household"
    with_flag, _ = _run(
        _report(fallacies=[_fallacy("Hasty Generalization", quote)]),
        {},
        _turns(DIRECT_REBUTTAL),
    )
    assert _dim(with_flag, "rebuttal")["score"] == 5.0


def test_rebuttal_is_disclosed_when_there_are_no_replies_to_score():
    verdict, gaps = _run(_report(), {}, [])
    assert "rebuttal" not in {d["key"] for d in verdict["dimensions"]}
    assert any("rebuttal" in gap for gap in gaps)


def test_an_opening_case_is_not_scored_as_a_rebuttal():
    """The first learner turn answers the opponent's opening, but it is a case."""
    verdict, gaps = _run(
        _report(),
        {},
        [
            {"speaker": "opponent", "content": CHALLENGE, "kind": "standard"},
            {"speaker": "learner", "content": DIRECT_REBUTTAL},
        ],
    )
    assert "rebuttal" not in {d["key"] for d in verdict["dimensions"]}
    assert any("rebuttal" in gap for gap in gaps)


def test_a_later_reply_is_scored_against_the_point_it_answers():
    turns = [
        {"speaker": "opponent", "content": "Open: defend your funding model.", "kind": "standard"},
        {"speaker": "learner", "content": LEARNER_CASE},
        {"speaker": "opponent", "content": CHALLENGE, "kind": "standard"},
        {"speaker": "learner", "content": DIRECT_REBUTTAL},
    ]
    verdict, _gaps = _run(_report(), {}, turns)
    rebuttal = _dim(verdict, "rebuttal")
    assert rebuttal["score"] == 5.0
    assert "1 of 1" in rebuttal["note"]


def test_every_reply_after_the_opening_is_counted_not_only_the_challenge():
    """Each reply answers a point, so a normal point counts as much as a challenge."""
    turns = [
        {"speaker": "opponent", "content": OPENING_POINT, "kind": "standard"},
        {"speaker": "learner", "content": LEARNER_CASE},
        {"speaker": "opponent", "content": AFFORD_POINT, "kind": "standard"},
        {"speaker": "learner", "content": FAIR_LOANS_REPLY},
        {"speaker": "opponent", "content": CHALLENGE, "kind": "challenge"},
        {"speaker": "learner", "content": DIRECT_REBUTTAL},
    ]
    verdict, _gaps = _run(_report(), {}, turns)
    note = _dim(verdict, "rebuttal")["note"]
    assert "2 of 2" in note
    assert "each developed into an answer" in note


def test_a_reply_that_reuses_one_distinctive_term_takes_the_point_up():
    """A paraphrase that reuses the opponent's own term is an uptake, not a dodge."""
    turns = [
        {"speaker": "opponent", "content": OPENING_POINT, "kind": "standard"},
        {"speaker": "learner", "content": LEARNER_CASE},
        {"speaker": "opponent", "content": PROGRESSIVE_POINT, "kind": "standard"},
        {"speaker": "learner", "content": PROGRESSIVE_REPLY},
    ]
    verdict, _gaps = _run(_report(), {}, turns)
    rebuttal = _dim(verdict, "rebuttal")
    # One reused term only: the old two-word rule would have scored this 2.5.
    assert rebuttal["score"] == 5.0
    assert "1 of 1" in rebuttal["note"]


def test_a_long_dodge_is_not_a_developed_answer():
    """Length alone is not development: the reply has to take the point up."""
    turns = [
        {"speaker": "opponent", "content": "Open: defend your funding model.", "kind": "standard"},
        {"speaker": "learner", "content": LEARNER_CASE},
        {"speaker": "opponent", "content": CHALLENGE, "kind": "challenge"},
        {"speaker": "learner", "content": LONG_DODGE},
    ]
    verdict, _gaps = _run(_report(), {}, turns)
    rebuttal = _dim(verdict, "rebuttal")
    assert rebuttal["score"] < 2.0
    assert "none developed into an answer" in rebuttal["note"]


def test_the_rebuttal_note_reports_the_measured_rates():
    turns = [
        {"speaker": "opponent", "content": OPENING_POINT, "kind": "standard"},
        {"speaker": "learner", "content": LEARNER_CASE},
        {"speaker": "opponent", "content": AFFORD_POINT, "kind": "standard"},
        {"speaker": "learner", "content": FAIR_LOANS_REPLY},
        {"speaker": "opponent", "content": CHALLENGE, "kind": "challenge"},
        {"speaker": "learner", "content": "Parks."},
    ]
    verdict, _gaps = _run(_report(), {}, turns)
    note = _dim(verdict, "rebuttal")["note"]
    assert "1 of 2" in note
    assert "1 developed into an answer" in note
    assert "each developed into an answer" not in note


def test_a_missing_rating_is_not_scored_as_a_neutral_three():
    report = _report()
    del report["ratings"]["evidence_strength"]
    verdict, gaps = _run(report, DELIVERY, _turns(DIRECT_REBUTTAL))
    assert "evidence" not in {d["key"] for d in verdict["dimensions"]}
    assert any("evidence" in gap for gap in gaps)
    assert all(d["score"] != 3.0 for d in verdict["dimensions"] if d["key"] == "logical")


def test_too_few_scored_dimensions_produce_no_verdict():
    report = _report()
    report["ratings"] = {"clarity": {"score": 4, "note": "clear"}}
    verdict, gaps = _run(report, {}, [])
    assert verdict is None
    assert gaps


ANTI_CASE = (
    "A city levy is unfair to renters, so the city should not fund the library with it."
)


def _case_turns(case: str) -> list[dict]:
    return [
        {"speaker": "opponent", "content": "Open: defend your funding model.", "kind": "standard"},
        {"speaker": "learner", "content": case, "kind": "standard"},
        {"speaker": "opponent", "content": CHALLENGE, "kind": "challenge"},
        {"speaker": "learner", "content": DIRECT_REBUTTAL, "kind": "standard"},
    ]


def test_the_same_case_scores_lower_on_the_wrong_side():
    """Identical words, opposite selections: the verdict cannot be side-blind."""
    aligned, _ = _run(_report(), DELIVERY, _turns(DIRECT_REBUTTAL), position="for")
    opposed, _ = _run(_report(), DELIVERY, _turns(DIRECT_REBUTTAL), position="against")
    assert _dim(aligned, "argument")["score"] > _dim(opposed, "argument")["score"]
    assert _dim(opposed, "argument")["score"] == 2.0
    assert opposed["overall"] < aligned["overall"]


def test_the_capped_argument_explains_which_side_the_case_actually_argues():
    verdict, _gaps = _run(
        _report(), DELIVERY, _turns(DIRECT_REBUTTAL), position="against"
    )
    argument = _dim(verdict, "argument")
    assert "argues for the motion" in argument["note"]
    assert "chose Against" in argument["note"]
    assert "capped at 2/5" in argument["note"]
    assert any("argues for the motion" in citation for citation in argument["citations"])


def test_a_case_that_opposes_the_motion_is_not_capped_when_against_was_chosen():
    aligned, _ = _run(_report(), {}, _case_turns(ANTI_CASE), position="against")
    opposed, _ = _run(_report(), {}, _case_turns(ANTI_CASE), position="for")
    assert _dim(aligned, "argument")["score"] > _dim(opposed, "argument")["score"]
    assert _dim(opposed, "argument")["score"] == 2.0
    assert "argues against the motion" in _dim(opposed, "argument")["note"]


def test_a_case_without_a_clear_side_is_not_capped_from_a_guess():
    unclear = "The library matters to this city."
    verdict, _gaps = _run(_report(), {}, _case_turns(unclear), position="against")
    argument = _dim(verdict, "argument")
    assert argument["score"] > 2.0
    assert "capped" not in argument["note"]
    assert argument["citations"] == []


def test_a_missing_motion_or_side_is_left_alone_instead_of_guessed():
    verdict, _gaps = _run(
        _report(), {}, _turns(DIRECT_REBUTTAL), topic="", position=""
    )
    argument = _dim(verdict, "argument")
    assert argument["score"] > 2.0
    assert "capped" not in argument["note"]


def test_delivery_signals_count_words_pauses_and_fillers():
    segments = [
        {"text": "So um the plan is simple.", "start": 0.0, "end": 2.0},
        {"text": "It is um fast and cheap.", "start": 4.5, "end": 6.5},
    ]
    signals = analyze_delivery(segments)
    assert signals["words"] == 12
    assert signals["filler_count"] == 2
    assert signals["filler_rate_per_100w"] == round(signals["filler_count"] / 12 * 100, 1)
    assert signals["pause_count"] == 1
    assert signals["longest_pause_sec"] == 2.5
    assert {event["kind"] for event in signals["events"]} == {"rushed", "paused"}


def test_delivery_labels_name_pace_and_pauses_not_emotion():
    segments = [
        {"text": "The plan is simple and fair.", "start": 0.0, "end": 3.0},
        {"text": "It gives every family a clear choice.", "start": 4.5, "end": 8.5},
        {"text": "That is why I support it today.", "start": 10.0, "end": 14.0},
    ]
    events = analyze_delivery(segments)["events"]
    labels = {event["label"] for event in events}
    assert {"Long pause", "Steady pace"} <= labels
    assert not any(
        word in label.lower()
        for label in labels
        for word in ("tense", "flat", "nervous", "anxious", "calm")
    )


def test_ordinary_words_are_not_counted_as_fillers():
    segments = [
        {
            "text": "I like this policy because it actually works, basically.",
            "start": 0.0,
            "end": 4.0,
        }
    ]
    signals = analyze_delivery(segments)
    assert signals["filler_count"] == 0
    assert signals["filler_rate_per_100w"] == 0.0


def test_a_multi_word_filler_is_counted_once_per_occurrence():
    segments = [
        {"text": "So you know the plan, you know, is simple.", "start": 0.0, "end": 4.0}
    ]
    assert analyze_delivery(segments)["filler_count"] == 2


def test_delivery_signals_stay_sane_with_no_segments():
    signals = analyze_delivery([])
    assert signals["words"] == 0
    assert signals["wpm"] >= 0
