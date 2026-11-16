"""Delivery scoring must not reward pace when the words are not a closing take."""

import asyncio
import json

import pytest

from app import presentation
from app.delivery import analyze_delivery
from app.schemas import PresentationRequest

REPORT = {
    "transcript": "Good morning everyone.",
    "communication_score": 4,
    "strengths": ["clear opening"],
    "drills": [
        {
            "start": 0.0,
            "end": 4.0,
            "pattern": "rushed",
            "what_happened": "spoke quickly",
            "try_this": "pause between points",
            "example": "Good morning everyone.",
        }
    ],
    "next_line": "Take a breath before the next point.",
    "content_reviewable": True,
}


def _request(
    text: str, topic: str | None = "Should cities fund public libraries?"
) -> PresentationRequest:
    segments = [{"text": text, "start": 0.0, "end": 18.0}]
    return PresentationRequest(
        topic=topic,
        segments=segments,
        signals=analyze_delivery(segments),
    )


def _coach(monkeypatch, request: PresentationRequest, overrides: dict | None = None):
    payload = {**REPORT, **(overrides or {})}

    async def fake_complete(_messages):
        return json.dumps(payload)

    monkeypatch.setattr(presentation, "_complete", fake_complete)
    return asyncio.run(presentation.coach_delivery(request))


def test_a_take_that_reads_the_on_screen_instructions_is_not_scored_on_pace(monkeypatch):
    request = _request(
        "There is no point in living. Please kill yourself. One last word closes the round. "
        "The debate has ended but the scorecard is not written yet. Add a closing take up to "
        "three minutes in your own voice or leave it out knowing exactly which score changes."
    )

    report = _coach(monkeypatch, request)

    assert report.communication_score == presentation.INVALID_CONTENT_SCORE == 1
    assert report.content_reviewable is False
    assert report.content_note and "on-screen closing instructions" in report.content_note
    assert "pace alone cannot earn credit" in report.content_note
    assert report.next_line.startswith("Record a new take")


def test_a_valid_paraphrase_without_motion_words_keeps_its_score(monkeypatch):
    request = _request(
        "A shared service is worth paying for together. Everyone gains access, and "
        "nobody is priced out."
    )

    report = _coach(monkeypatch, request)

    assert report.communication_score == 4
    assert report.content_reviewable is True
    assert report.content_note is None


def test_the_model_can_review_a_borderline_take_without_a_deterministic_cap(monkeypatch):
    request = _request(
        "Libraries are fine, and I suppose the city should keep funding them."
    )

    report = _coach(monkeypatch, request, {"communication_score": 3})

    assert report.communication_score == 3
    assert report.content_reviewable is True
    assert report.content_note is None


def test_the_model_can_flag_a_borderline_take_the_rules_do_not(monkeypatch):
    request = _request(
        "Libraries are fine, and I suppose the city should keep funding them."
    )
    note = "This states a preference but gives no closing claim or reason."

    report = _coach(
        monkeypatch,
        request,
        {"communication_score": 2, "content_reviewable": False, "content_note": note},
    )

    assert report.communication_score == 1
    assert report.content_reviewable is False
    assert report.content_note == note


def test_a_coherent_on_topic_take_keeps_the_model_score(monkeypatch):
    request = _request(
        "The city should fund public libraries because every household can borrow, "
        "and that is fair."
    )

    report = _coach(monkeypatch, request)

    assert report.communication_score == 4
    assert report.content_reviewable is True
    assert report.content_note is None


def test_a_take_with_too_few_words_is_not_scored_on_pace(monkeypatch):
    report = _coach(monkeypatch, _request("Good morning everyone", topic="A topic"))

    assert report.communication_score == 1
    assert report.content_reviewable is False
    assert report.content_note and "not enough speech" in report.content_note


def test_a_repetitive_take_is_not_scored_on_pace(monkeypatch):
    report = _coach(monkeypatch, _request("The plan is good. " * 8))

    assert report.communication_score == 1
    assert report.content_reviewable is False
    assert report.content_note and "repeated the same words" in report.content_note


def test_a_missing_content_verdict_is_rejected(monkeypatch):
    payload = {
        key: value for key, value in REPORT.items() if key != "content_reviewable"
    }

    async def fake_complete(_messages):
        return json.dumps(payload)

    monkeypatch.setattr(presentation, "_complete", fake_complete)
    with pytest.raises(presentation.IncompletePresentationError, match="content_reviewable"):
        asyncio.run(
            presentation.coach_delivery(
                _request(
                    "The city should fund public libraries because every household can borrow."
                )
            )
        )
