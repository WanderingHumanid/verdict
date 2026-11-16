from app.agents.analysis_graph import _base_system, _payload
from app.agents.stance import read_side
from app.schemas import AnalysisRequest


def _status(motion: str, position: str, text: str) -> str:
    return read_side(motion, position, text)["status"]


def test_the_same_case_is_opposed_when_the_other_side_was_chosen():
    case = "Schools should ban phones because attention improves without them."
    assert _status("Should schools ban phones?", "for", case) == "aligned"
    assert _status("Should schools ban phones?", "against", case) == "opposed"


def test_a_negated_predicate_aligns_with_the_opposite_side():
    case = "Phones are essential for safety, so schools should not ban them."
    assert _status("Should schools ban phones?", "against", case) == "aligned"
    assert _status("Should schools ban phones?", "for", case) == "opposed"


def test_a_first_person_declaration_names_the_side():
    case = "I support the motion: phones distract students, so a ban is necessary."
    assert _status("Should schools ban phones?", "for", case) == "aligned"
    assert _status("Should schools ban phones?", "against", case) == "opposed"


def test_opposing_the_motion_aligns_with_the_against_side():
    case = "I oppose the motion: phones distract students, so a ban is necessary."
    assert _status("Should schools ban phones?", "against", case) == "aligned"


def test_a_negated_first_person_verb_is_read_as_opposition():
    case = "I do not support the ban on phones."
    assert _status("Should schools ban phones?", "against", case) == "aligned"
    assert _status("Should schools ban phones?", "for", case) == "opposed"


def test_a_declaration_about_the_opposite_policy_is_read_against_the_motion():
    """Supporting a ban is not support for a motion that would allow the thing."""
    case = "I support banning AI from grading student essays."
    assert _status("Should AI be allowed to grade student essays?", "against", case) == "aligned"
    assert _status("Should AI be allowed to grade student essays?", "for", case) == "opposed"


def test_a_statement_motion_is_read_in_its_own_direction():
    """"More harm than good" claims the harm side, not the good side."""
    case = "Social media is harmful to teenagers."
    assert _status("Social media does more harm than good.", "for", case) == "aligned"
    assert _status("Social media does more harm than good.", "against", case) == "opposed"


def test_the_opposite_evaluative_term_is_read_against_the_motion():
    case = "Social media benefits teenagers and builds communities."
    assert _status("Social media does more harm than good.", "against", case) == "aligned"
    assert _status("Social media does more harm than good.", "for", case) == "opposed"


def test_a_question_motion_reads_yes_as_for():
    case = "A four-day week is better for everyone because rest raises output."
    assert _status("Is a four-day work week better for everyone?", "for", case) == "aligned"
    assert _status("Is a four-day work week better for everyone?", "against", case) == "opposed"


def test_a_question_motion_reads_no_as_against():
    case = "Grades do not measure what matters; they reward memory."
    assert _status("Do grades measure what matters?", "against", case) == "aligned"
    assert _status("Do grades measure what matters?", "for", case) == "opposed"


def test_a_judgement_of_a_policy_action_sets_the_side():
    case = "A ban would harm students because phones are a lifeline."
    assert _status("Should schools ban phones?", "against", case) == "aligned"
    assert _status("Should schools ban phones?", "for", case) == "opposed"


def test_a_secondary_claim_counts_when_it_is_the_main_prescription():
    case = "Bus travel should be free because students cannot afford fares."
    motion = "Should the city fund free bus travel for students?"
    assert _status(motion, "for", case) == "aligned"
    assert _status(motion, "against", case) == "opposed"


def test_a_concession_does_not_set_the_side():
    case = "Although the ban is unfair, phones harm learning and should be banned."
    assert _status("Should schools ban phones?", "for", case) == "aligned"


def test_an_attributed_objection_does_not_set_the_side():
    case = "Critics say a ban is unfair. Phones harm learning, so schools should ban them."
    assert _status("Should schools ban phones?", "for", case) == "aligned"


def test_an_explicit_verb_with_an_off_axis_object_is_not_guessed():
    """"I support keeping phones" is not read as support for banning them."""
    assert _status(
        "Should schools ban phones?", "against", "I support keeping phones in schools."
    ) == "unclear"


def test_a_case_with_no_clear_side_is_not_guessed():
    assert _status("Should schools ban phones?", "against", "Phones are everywhere.") == "unclear"


def test_a_both_sides_survey_is_not_guessed():
    case = "Some say the ban is fair, others say it is unfair, and both have a point."
    assert _status("Should schools ban phones?", "for", case) == "unclear"


def test_a_missing_motion_or_side_is_unclear():
    assert _status("", "for", "Schools should ban phones.") == "unclear"
    assert _status("Should schools ban phones?", "", "Schools should ban phones.") == "unclear"
    assert _status("Should schools ban phones?", "for", "") == "unclear"


def test_action_judgements_are_found_after_a_short_noun_phrase():
    case = "The ban on phones is unnecessary because students need them."
    assert _status("Should schools ban phones?", "against", case) == "aligned"


def test_the_reading_cites_the_clause_it_used():
    reading = read_side(
        "Should schools ban phones?",
        "against",
        "Schools should ban phones because attention improves.",
    )
    assert reading["status"] == "opposed"
    assert reading["direction"] == "affirm"
    assert "Schools should ban phones" in reading["quote"]


def test_the_review_prompt_and_payload_name_the_selected_side():
    """The model that writes the rubric is told which side the learner chose."""
    system = _base_system()
    assert "opposite side" in system
    assert "rate relevance" in system
    request = AnalysisRequest(
        topic="Should schools ban phones?",
        learner_position="against",
        turns=[{"speaker": "learner", "content": "Phones should not be banned."}],
    )
    payload = _payload(request, "task")
    assert payload["learner_side"] == "against the motion"
    assert payload["opponent_side"] == "for the motion"
