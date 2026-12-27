import asyncio
import json
from datetime import UTC, datetime, timedelta

from fakes import make_chat

from app.agents import skills
from app.schemas import Evidence


def row(hour=0, topic="Solar", **changes):
    fields = {
        "skill_id": "claim_scope",
        "source_id": str(hour),
        "observed_at": datetime(2026, 1, 1, tzinfo=UTC) + timedelta(hours=hour),
        "topic": topic,
        "assistance": "independent",
        "outcome": "success",
    }
    return Evidence.model_validate(fields | changes)


def test_delayed_transfer_requires_distinct_unassisted_evidence():
    assert skills.skill_state([]) == "unassessed"
    for other in [
        row(24, " SOLAR "),
        row(23, "Buses"),
        row(24, "Buses", assistance="unknown"),
        row(24, "Buses", assistance="assisted"),
        row(24, "Buses", source_id="0"),
    ]:
        assert skills.skill_state([row(), other]) == "retest"
    pair = [row(24, "Buses"), row()]
    assert skills.skill_state(pair) == "demonstrated"
    assert skills.skill_state(pair + [row(25, outcome="difficulty")]) == "practising"
    assert skills.skill_state(pair + [row(12, outcome="difficulty")]) == "retest"
    assert skills.skill_state([row(skill_id="delivery", outcome="signal")]) == "observed"


def test_ancestry_and_actions_are_bounded():
    from app.agents.investigation import available_calls

    evidence = [row(skill_id="rebuttal")]
    menu = available_calls(["relevance"], [], evidence)
    assert "get_skill_history(relevance)" in menu
    assert "get_prerequisites(relevance)" in menu
    result = skills.get_prerequisites(evidence, "relevance")
    assert result["rebuttal"] == {"premise_identification": "unassessed"}
    assert "Solar" not in str(skills.get_skill_history(evidence))


def test_extract_only_exact_learner_evidence(monkeypatch):
    request = skills.SkillCheck(
        topic="Transit",
        turns=[
            {"speaker": "learner", "turn_index": 1, "content": "Only during rush hour."},
            {"speaker": "opponent", "turn_index": 2, "content": "What about costs?"},
        ],
    )
    item = {
        "skill_id": "claim_scope",
        "turn_index": 1,
        "quote": "Only during rush hour",
        "outcome": "success",
        "note": "Limits the claim to peak hours.",
    }
    items = [
        item,
        item,
        item | {"skill_id": "rebuttal", "turn_index": 2, "quote": "What about costs?"},
        item | {"skill_id": "causal_reasoning", "quote": "Never said that"},
    ]
    monkeypatch.setattr(skills, "chat", make_chat([json.dumps({"items": items})]))
    assert asyncio.run(skills.assess_skills(request)).model_dump() == {"items": [item]}
