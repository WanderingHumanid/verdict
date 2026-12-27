import asyncio
import json

import pytest
from fakes import digest, make_chat, plan_json

from app.agents import investigation, plan_graph
from app.schemas import PlanRequest


def choose(action):
    return json.dumps({"call": action})


def run_plan(monkeypatch, choices, *, records=None, draft=None, **options):
    reader = make_chat(choices)
    writer = make_chat([draft or plan_json()])
    monkeypatch.setattr(investigation, "chat", reader)
    monkeypatch.setattr(plan_graph, "chat", writer)
    request = PlanRequest(
        adaptive=True,
        digests=records if records is not None else [digest(clarity=4), digest(clarity=2)],
        **options,
    )
    plan, _ = asyncio.run(plan_graph.coach_plan(request))
    return plan, reader.calls, writer.calls


def payload(messages):
    return json.loads(messages[1]["content"])


def test_notes_are_observed_before_commit_and_never_in_receipt(monkeypatch):
    plan, decisions, drafts = run_plan(
        monkeypatch,
        [choose("review_notes(evidence_strength)"), choose("select_focus(evidence_strength)")],
    )
    assert "asserted, not shown" not in str(decisions[0])
    assert "asserted, not shown" in str(decisions[1])
    assert "asserted, not shown" in str(drafts[0])
    assert "asserted, not shown" not in str(plan)
    assert [a["tool"] for a in plan["actions"]] == ["review_notes", "select_focus"]
    assert not plan["gaps"]


def test_redirect_focus_after_comparison_and_enforce_in_verifier(monkeypatch):
    plan, decisions, drafts = run_plan(
        monkeypatch,
        [
            choose("review_notes(evidence_strength)"),
            choose("compare_records(clarity)"),
            choose("select_focus(clarity)"),
        ],
    )
    last = payload(decisions[-1])
    assert last["observations"][-1]["result"] == {"ratings": [4, 2]}
    assert set(last["menu"]) == {"select_focus(clarity)", "select_focus(evidence_strength)"}
    assert payload(drafts[0])["weak_spots"][0]["key"] == "clarity"
    # Both scripted drafts ignore the selection. The fallback must still honor it.
    assert len(drafts) == 2
    assert plan["gaps"]
    assert plan["drills"][0]["weak_spot"] == "clarity"


@pytest.mark.parametrize(
    "bad",
    [
        "invalid",
        choose("select_focus(clarity)"),
        choose("review_notes(delivery)"),
        choose("run_shell()"),
        '{"call":"review_notes(clarity)","user_id":"someone"}',
        TimeoutError(),
        RuntimeError("provider error"),
    ],
)
def test_illegal_or_failed_call_keeps_baseline(monkeypatch, bad):
    plan, decisions, _ = run_plan(monkeypatch, [bad])
    assert len(decisions) == 1
    assert plan["actions"] == []
    assert plan["weak_spots"][0]["key"] == "evidence_strength"
    assert "incomplete" in plan["gaps"][0]


def test_repeated_call_does_not_loop_or_leak_partial_notes(monkeypatch):
    plan, decisions, drafts = run_plan(monkeypatch, [choose("review_notes(clarity)")])
    assert len(decisions) == 2
    assert len(plan["actions"]) == 1
    assert "review_data" not in payload(drafts[0])
    assert plan["gaps"]


def test_preferences_limit_eligible_calls(monkeypatch):
    plan, decisions, _ = run_plan(
        monkeypatch, [choose("compare_records(clarity)")], preferences={"goal": "evidence"}
    )
    assert payload(decisions[0])["candidates"] == ["evidence_strength"]
    assert not plan["actions"]


def test_mixed_delivery_records_ignore_missing_measurements(monkeypatch):
    plan, decisions, _ = run_plan(
        monkeypatch,
        [choose("compare_records(delivery)"), choose("select_focus(delivery)")],
        records=[{"filler_rate_per_100w": 0}, digest(), {"filler_rate_per_100w": 6}],
        preferences={"goal": "nerves"},
    )
    assert payload(decisions[1])["observations"][0]["result"] == {"fillers_per_100_words": [0, 6]}
    assert plan["weak_spots"][0]["key"] == "delivery"


def test_no_archive_skips_both_models(monkeypatch):
    plan, decisions, drafts = run_plan(monkeypatch, [], records=[])
    assert not decisions and not drafts and not plan["actions"]


def test_cancellation_propagates(monkeypatch):
    async def run():
        started = asyncio.Event()

        async def wait_for_provider(*args, **kwargs):
            started.set()
            await asyncio.Future()

        monkeypatch.setattr(investigation, "chat", wait_for_provider)
        request = PlanRequest(adaptive=True, digests=[digest()])
        task = asyncio.create_task(plan_graph.coach_plan(request))
        try:
            await asyncio.wait_for(started.wait(), timeout=5)
        finally:
            task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(run())
