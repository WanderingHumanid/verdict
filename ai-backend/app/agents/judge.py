import logging
import re
from collections import Counter

from langgraph.graph import END, StateGraph

from ..schemas import JudgeDimension, JudgeVerdict
from .stance import read_side
from .state import JudgeState

logger = logging.getLogger(__name__)
WEIGHTS = {"argument": 30, "evidence": 20, "logical": 20, "rebuttal": 15, "communication": 15}
# A case that argues the other side is still a clear case, but it answers the
# wrong question. Argument quality cannot read above developing on the task.
SIDE_MISMATCH_CAP = 2.0
STOPWORDS = frozenset(
    """
    about above after again against all also am an and any are as at be because been before
    being below between both but by can cannot could did do does doing down during each few
    for from further had has have having he her here hers herself him himself his how i if in
    into is it its itself just me more most my myself no nor not now of off on once only or
    other our ours ourselves out over own same she should so some such than that the their
    theirs them themselves then there these they this those through to too under until up very
    was we were what when where which while who whom why will with would you your yours
    yourself yourselves
    """.split()
)
WORD_RE = re.compile(r"[A-Za-z']+")


def _ratings(state: JudgeState) -> dict:
    return (state.get("report") or {}).get("ratings", {})


def _score(ratings: dict, key: str) -> tuple[int, str] | None:
    """Read one rubric rating, or None when the review did not produce it.

    A missing rating is never replaced with a neutral 3: that would invent a
    score the model never gave. A dimension without a rating is left out of the
    verdict and disclosed as a gap instead.
    """
    entry = ratings.get(key)
    if not isinstance(entry, dict):
        return None
    score = entry.get("score")
    if isinstance(score, bool) or not isinstance(score, (int, float)):
        return None
    return int(round(score)), str(entry.get("note", ""))


def _content_words(text: str) -> set[str]:
    return {
        word.lower().strip("'")
        for word in WORD_RE.findall(text)
        if len(word) > 2 and word.lower() not in STOPWORDS
    }


def _clip(text: str, limit: int = 70) -> str:
    clean = " ".join(str(text).split())
    return clean if len(clean) <= limit else clean[: limit - 1].rstrip() + "…"


def _exchanges(turns: list[dict]) -> list[tuple[dict, dict, int]]:
    """Each learner turn paired with the opponent turn it answers, and its turn number.

    The number is 1-based across the learner's own turns, so the opening case can
    be told apart from a later reply. A learner turn with no preceding opponent
    turn has nothing to answer and is not a pair at all.
    """
    pairs: list[tuple[dict, dict, int]] = []
    prompt: dict | None = None
    learner_turns = 0
    for turn in turns:
        if turn.get("speaker") == "opponent":
            prompt = turn
        elif turn.get("speaker") == "learner":
            learner_turns += 1
            if prompt is not None:
                pairs.append((prompt, turn, learner_turns))
                prompt = None
    return pairs


def _opponent_frequency(turns: list[dict]) -> Counter:
    """How many of the opponent's turns use each content word.

    A term the opponent used in only one of their own turns is distinctive to
    that point, so the learner reusing it shows they answered that point, even
    when the reply paraphrases it instead of repeating two of their words.
    """
    frequency: Counter = Counter()
    for turn in turns:
        if turn.get("speaker") == "opponent":
            frequency.update(_content_words(turn.get("content", "")))
    return frequency


def _rebuttal_reading(turns: list[dict], fallacies: list[dict]) -> dict | None:
    """Deterministic read of how the learner answered the opponent.

    Rebuttal quality is judged from what the learner actually said back:
    whether each reply takes up the opponent's own terms, whether it is
    developed enough to be an answer, and whether the reply itself contains a
    flagged fallacy. Nothing here depends on the AI-written counterpoints.

    Every reply after the learner's opening case counts, because each one
    answers a point the opponent made. The opening case is a case, not a
    rebuttal, and a reply to a challenge is one of these replies.
    """
    pairs = [pair for pair in _exchanges(turns) if pair[2] > 1]
    if not pairs:
        return None
    frequency = _opponent_frequency(turns)
    answered = 0
    developed = 0
    contaminated = 0
    questions = 0
    direct_citations: list[str] = []
    deflected_citations: list[str] = []
    for prompt, reply, _turn_number in pairs:
        prompt_words = _content_words(prompt.get("content", ""))
        reply_text = reply.get("content", "")
        reply_words = _content_words(reply_text)
        shared = prompt_words & reply_words
        # Reusing two of the opponent's terms is a clear uptake. Reusing one
        # term the opponent used in only one of their turns is the same signal
        # for a reply that paraphrases the point instead of repeating two words.
        distinctive = any(frequency[word] == 1 for word in shared)
        direct = len(shared) >= 2 or distinctive
        if prompt.get("kind") == "challenge":
            questions += 1
        if direct:
            answered += 1
        # A developed answer both takes the point up and says enough to answer
        # it. Length on its own is not development.
        if direct and len(reply_text.split()) >= 15:
            developed += 1
        lowered = reply_text.lower()
        quoted = [
            f
            for f in fallacies
            if str(f.get("quote", "")).strip() and str(f.get("quote", "")).lower() in lowered
        ]
        if quoted:
            contaminated += 1
        if direct:
            direct_citations.append(f"{_clip(reply_text)} — takes up the opponent's own terms")
        elif prompt.get("kind") == "challenge":
            deflected_citations.append(f"{_clip(reply_text)} — moves away from the follow-up")
    citations = (direct_citations + deflected_citations)[:2]
    total = len(pairs)
    answer_rate = answered / total
    development_rate = developed / total
    contamination_rate = contaminated / total
    score = round(
        min(5.0, 1 + 2.5 * answer_rate + development_rate + 0.5 * (1 - contamination_rate)),
        1,
    )
    if questions == total:
        subject = "follow-up" if total == 1 else "follow-ups"
    else:
        subject = "opponent point" if total == 1 else "opponent points"
    if developed == total:
        developed_text = "each developed into an answer"
    elif developed:
        developed_text = f"{developed} developed into an answer"
    else:
        developed_text = "none developed into an answer"
    clean_text = (
        "no flagged fallacy repeated"
        if not contaminated
        else f"{contaminated} repeated a flagged fallacy"
    )
    measured = f"{answered} of {total} {subject} answered on their own terms"
    if score >= 4:
        note = (
            f"{measured} — {developed_text}, {clean_text}. "
            "Push the weakest of them with a cited example."
        )
    elif score >= 2.5:
        note = (
            f"{measured} — {developed_text}, {clean_text}. "
            "Restate the objection, then answer it before adding a new claim."
        )
    else:
        note = (
            f"{measured} — {developed_text}, {clean_text}. "
            "Restate the objection, then reply to it before making a new point."
        )
    return {
        "score": score,
        "note": note,
        "citations": citations,
        "answered": answered,
        "developed": developed,
        "total": total,
    }


def _learner_case(state: JudgeState) -> str:
    """The learner's set-piece case: their opening turn and closing take."""
    turns = state.get("turns") or []
    opening = next(
        (
            str(turn.get("content") or "")
            for turn in turns
            if turn.get("speaker") == "learner"
        ),
        "",
    )
    closing = str((state.get("delivery") or {}).get("transcript") or "")
    return "\n".join(part for part in (opening, closing) if part.strip())


def _side_note(
    reading: dict, position: str, base: float, parts: list[tuple[str, int, str]]
) -> str:
    selected = "For" if position == "for" else "Against"
    argued = "for" if reading["direction"] == "affirm" else "against"
    scores = ", ".join(f"{key} {score}/5" for key, score, _ in parts)
    if base > SIDE_MISMATCH_CAP:
        movement = f"capped at {SIDE_MISMATCH_CAP:g}/5, down from {base}/5"
    else:
        movement = f"kept at {base}/5, under a {SIDE_MISMATCH_CAP:g}/5 ceiling"
    return (
        f"Your case argues {argued} the motion, but you chose {selected}. "
        f"Argument is {movement} ({scores}): a clear case for the other side "
        "still answers the wrong question."
    )


def _side_citation(reading: dict, position: str) -> str:
    argued = "for" if reading["direction"] == "affirm" else "against"
    selected = "For" if position == "for" else "Against"
    return (
        f"{_clip(reading.get('quote', ''), 110)} \u2014 argues "
        f"{argued} the motion; you chose {selected}"
    )


def argument_node(state: JudgeState) -> JudgeState:
    ratings = _ratings(state)
    parts: list[tuple[str, int, str]] = []
    for key in ("clarity", "relevance", "persuasiveness"):
        scored = _score(ratings, key)
        if scored is None:
            # The review did not rate this criterion. Leaving the dimension out
            # is honest; a made-up 3 would not be.
            return {}
        parts.append((key, scored[0], scored[1]))
    score = round(sum(p[1] for p in parts) / len(parts), 1)
    top = max(p[1] for p in parts)
    bottom = min(p[1] for p in parts)
    strongest = next(p for p in parts if p[1] == top)
    if top == bottom:
        # Every criterion read the same, so naming one as both the strongest and
        # the thing to work on would tell the learner nothing.
        note = (
            f"All three read {top}/5. "
            f"{strongest[2] or 'Tighten the wording to lift any one of them.'}"
        )
    else:
        weakest = next(p for p in parts if p[1] == bottom and p[0] != strongest[0])
        note = (
            f"Strongest: {strongest[0]}. "
            f"Work on: {weakest[0]} — {weakest[2] or 'tighten the wording.'}"
        )
    base = score
    position = str(state.get("learner_position") or "")
    reading = read_side(str(state.get("topic") or ""), position, _learner_case(state))
    citations: list[str] = []
    if reading["status"] == "opposed":
        score = min(base, SIDE_MISMATCH_CAP)
        note = _side_note(reading, position, base, parts)
        citations = [_side_citation(reading, position)]
    return {"dimensions": [{
        "key": "argument",
        "weight_pct": WEIGHTS["argument"],
        "score": score,
        "note": note,
        "citations": citations,
    }]}


def evidence_logic_node(state: JudgeState) -> JudgeState:
    ratings = _ratings(state)
    evidence = _score(ratings, "evidence_strength")
    logic = _score(ratings, "logical_consistency")
    fallacies = (state.get("report") or {}).get("fallacies", [])
    cites = [
        f"\u201c{f.get('quote', '')}\u201d flagged as {f.get('label', 'a fallacy')}"
        for f in fallacies[:2]
    ]
    dims: list[dict] = []
    if evidence is not None:
        dims.append({
            "key": "evidence",
            "weight_pct": WEIGHTS["evidence"],
            "score": float(evidence[0]),
            "note": evidence[1] or "Cite one source per claim.",
            "citations": [],
        })
    if logic is not None:
        dims.append({
            "key": "logical",
            "weight_pct": WEIGHTS["logical"],
            "score": float(logic[0]),
            "note": logic[1] or "Check each claim against its evidence.",
            "citations": cites,
        })
    return {"dimensions": dims}


def rebuttal_comm_node(state: JudgeState) -> JudgeState:
    report = state.get("report") or {}
    dims: list[dict] = []
    reading = _rebuttal_reading(state.get("turns") or [], report.get("fallacies", []))
    if reading:
        dims.append({
            "key": "rebuttal",
            "weight_pct": WEIGHTS["rebuttal"],
            "score": reading["score"],
            "note": reading["note"],
            "citations": reading["citations"],
        })
    delivery = state.get("delivery") or {}
    delivery_report = delivery.get("report") or {}
    comm = delivery_report.get("communication_score")
    if isinstance(comm, (int, float)):
        reviewable = delivery_report.get("content_reviewable") is True
        content_note = delivery_report.get("content_note")
        note = (
            content_note
            if not reviewable and content_note
            else (
                "Delivery estimate from your closing take: its pace, filler, and pause signals."
                if reviewable
                else (
                    "Delivery was not scored on pace because the take had no "
                    "reviewable content verdict."
                )
            )
        )
        if reviewable:
            citations = [
                f"{d.get('pattern', '?')} at {d.get('start', 0):.0f}s: "
                f"{d.get('what_happened', '')}"
                for d in delivery_report.get("drills", [])[:2]
            ]
        else:
            citations = [f"Content: {content_note}"] if content_note else []
        dims.append({
            "key": "communication",
            "weight_pct": WEIGHTS["communication"],
            "score": float(comm) if reviewable else 1.0,
            "note": note,
            "citations": citations,
        })
    return {"dimensions": dims}


def _renormalize(dims: list[dict]) -> list[dict]:
    """Rescale the weights of the scored dimensions so they add up to 100.

    Largest-remainder rounding keeps integer percentages that sum exactly to 100
    and stays deterministic when a dimension is missing.
    """
    total = sum(d["weight_pct"] for d in dims)
    if total <= 0 or total == 100:
        return dims
    exact = [d["weight_pct"] * 100 / total for d in dims]
    floors = [int(value) for value in exact]
    remainder = 100 - sum(floors)
    order = sorted(range(len(dims)), key=lambda i: (-(exact[i] - floors[i]), i))
    for index in order[:remainder]:
        floors[index] += 1
    for dim, weight in zip(dims, floors, strict=True):
        dim["weight_pct"] = weight
    return dims


def _clip_note(note: str, limit: int = 280) -> str:
    note = " ".join(str(note).split())
    return note if len(note) <= limit else note[: limit - 1].rstrip() + "…"


def merge_node(state: JudgeState) -> JudgeState:
    dims = sorted(state.get("dimensions", []), key=lambda d: list(WEIGHTS).index(d["key"]))
    gaps = list(state.get("gaps", []))
    # A verdict needs three scored dimensions to mean anything. Fewer than that
    # is reported as a failure rather than dressed up as a score.
    if len(dims) < 3:
        return {
            "verdict": None,
            "gaps": gaps or ["not enough scored dimensions for a verdict"],
        }
    for d in dims:
        # Rating notes arrive verbatim from the analysis model and can exceed
        # the display cap, so clip before schema validation.
        d["note"] = _clip_note(d.get("note") or "Scored from this rehearsal.")
    missing = [key for key in WEIGHTS if key not in {d["key"] for d in dims}]
    if missing:
        gaps.insert(
            0,
            f"{' and '.join(missing)} not scored — the remaining weights were "
            "renormalized to 100%.",
        )
    dims = _renormalize(dims)
    validated = [JudgeDimension.model_validate(d).model_dump() for d in dims]
    overall = round(sum(d["score"] * d["weight_pct"] for d in validated) / 100, 1)
    verdict = JudgeVerdict(overall=overall, dimensions=validated, gaps=gaps[:3])
    return {"verdict": verdict.model_dump(), "gaps": verdict.gaps}


def build_judge_graph():
    graph = StateGraph(JudgeState)
    graph.add_node("scatter", lambda s: {})
    graph.add_node("argument", argument_node)
    graph.add_node("evidence_logic", evidence_logic_node)
    graph.add_node("rebuttal_comm", rebuttal_comm_node)
    graph.add_node("merge", merge_node)
    graph.set_entry_point("scatter")
    for branch in ("argument", "evidence_logic", "rebuttal_comm"):
        graph.add_edge("scatter", branch)
        graph.add_edge(branch, "merge")
    graph.add_edge("merge", END)
    return graph.compile()


judge_graph = build_judge_graph()


async def judge_with_graph(
    report: dict,
    delivery: dict | None = None,
    turns: list[dict] | None = None,
    *,
    topic: str = "",
    learner_position: str = "",
) -> tuple[dict | None, list[str]]:
    out = await judge_graph.ainvoke(
        {
            "report": report,
            "delivery": delivery or {},
            "turns": turns or [],
            "topic": topic,
            "learner_position": learner_position,
        }
    )
    verdict = out.get("verdict")
    if verdict:
        return verdict, out.get("gaps", [])
    return None, out.get("gaps", ["no scored dimensions"])
