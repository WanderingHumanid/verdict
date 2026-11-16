"""A deterministic reading of which side a learner's case actually argues.

The judge must not be blind to the motion or to the side the learner chose: the
same words cannot earn the same argument score while arguing opposite sides of
the same motion. This module reads the learner's own case against the motion.

It is deliberately conservative. It reports a direction only when the text
plainly affirms or denies the motion's own claim: a first-person declaration, a
negated or asserted predicate, the opposite side of an evaluative pair, or a
clear judgement of a policy action. A vague or mixed case returns ``unclear``
so the review's rubric ratings stand instead of being overridden by a guess.
"""

import re
from dataclasses import dataclass
from typing import Literal

Direction = Literal["affirm", "deny"]

WORD_RE = re.compile(r"[a-z0-9']+")
SENTENCE_RE = re.compile(r"(?<=[.!?])\s+|\n+")
CLAUSE_RE = re.compile(r"[;:]|,\s*")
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
GENERIC_REFERENCES = frozenset(
    """
    motion proposal proposition resolution statement policy plan idea argument case position
    side stance topic
    """.split()
)
NEGATION_RE = re.compile(r"\b(?:not|never|no|none|neither|nor|without|hardly|barely)\b")
FAILURE_RE = re.compile(
    r"\b(?:fail(?:s|ed)?\s+to|refus(?:e|es|ed)\s+to|declin(?:e|es|ed)\s+to|"
    r"lack(?:s|ed)?\s+of)\b"
)
ATTRIBUTION_RE = re.compile(
    r"\b(?:the\s+other\s+side|critics?|opponents?|supporters?|advocates?|"
    r"proponents?|naysayers?|detractors?|sceptics?|skeptics?|some|many|people|"
    r"others|observers?|commentators?)\s+(?:say|says|said|argue|argues|argued|"
    r"claim|claims|claimed|believe|believes|suggest|suggests|contend|contends)\b",
    re.IGNORECASE,
)
CONCESSION_RE = re.compile(
    r"^(?:although|though|while|even if|despite|in spite of|admittedly|granted|"
    r"it is true that)\b",
    re.IGNORECASE,
)
PRESCRIPTIVE_RE = re.compile(
    r"\b(?:should|must|ought|need(?:s|ed)?\s+to|let'?s|propose|recommend|"
    r"i\s+(?:support|oppose|want|urge|back|favour|favor))\b"
)
SUPPORT_RE = re.compile(
    r"\b(?:i|we)\s+(?:(?:do|does|did)\s+)?(?:not\s+|never\s+)?"
    r"(?:strongly\s+|fully\s+|firmly\s+|wholeheartedly\s+)?"
    r"(support|back|endorse|favour|favor|agree\s+with|concur\s+with)\b"
)
OPPOSE_RE = re.compile(
    r"\b(?:i|we)\s+(?:(?:do|does|did)\s+)?(?:not\s+|never\s+)?"
    r"(?:strongly\s+|firmly\s+)?"
    r"(oppose|reject|resist|disagree\s+with|dissent\s+from)\b"
)
FOR_RE = re.compile(
    r"\b(?:i|we)\s+(?:am|are)\s+(?:not\s+)?(?:in\s+)?(?:favour|favor)\s+of\b|"
    r"\b(?:i|we)\s+(?:am|are)\s+(?:not\s+)?for\b"
)
AGAINST_RE = re.compile(r"\b(?:i|we)\s+(?:am|are)\s+(?:not\s+)?against\b")
POSITION_RE = re.compile(
    r"\bmy\s+(?:position|side|stance)\s+is\s+(?:that\s+)?(?:i\s+)?(?:am\s+)?(?:for|against)\b"
)
NON_ATTRIBUTED_OBJECT_RE = re.compile(
    r"^\s*(?:those|people|critics|opponents|supporters|anyone|someone|claims?\s+that)\b"
)
CONNECTOR_RE = re.compile(r"\b(?:because|and|so|but|which|that|if|when|while|although)\b")

POSITIVE_EVAL = frozenset(
    """
    good better best beneficial benefit benefits positive advantage advantages valuable
    worth worthwhile safe safer safest fair fairer fairest just equitable effective
    efficient helpful help helps helped important reasonable proportionate proper
    wise justified necessary needed sensible practical workable success right
    win solution fix answer
    """.split()
)
NEGATIVE_EVAL = frozenset(
    """
    bad worse worst harmful harm harms negative drawback drawbacks damaging damage
    dangerous danger risky risk unsafe unfair unjust inequitable ineffective
    inefficient useless failure hurt costly expensive wasteful waste biased corrupt
    disproportionate improper unreasonable unnecessary unwise unjustified foolish misguided
    blunt broad difficult unworkable impractical overreach overbroad draconian mistake
    problem disaster burden threat mess loss
    """.split()
)
POSITIVE_VERB = frozenset(
    """
    help helps helped protect protects protected improve improves improved strengthen
    strengthens work works worked succeed succeeds benefit benefits fund funds funded
    finance finances financed
    """.split()
)
NEGATIVE_VERB = frozenset(
    """
    harm harms harmed hurt hurts damage damages cost costs fail fails failed weaken
    weakens worsen worsens threaten threatens undermine undermines
    """.split()
)
ACTION_TERMS = frozenset(
    """
    ban bans banned banning prohibit prohibits prohibited bar bars barred block blocks
    blocked restrict restricts restricted forbid forbids allow allows allowed permit
    permits permitted tax taxes taxed taxing subsidize subsidise subsidizes subsidises
    fund funds funded funding finance finances financed cap caps capped limit limits
    limited lower lowers lowered lowering raise raises raised raising reduce reduces
    reduced reducing verify verifies verified verifying require requires required
    mandate mandates mandated return returns returned returning repatriate repatriates
    repatriated keep keeps kept retain retains retained replace replaces replaced
    abolish abolishes abolished legalize legalise legalizes legalises legalized legalised
    decriminalize decriminalise criminalize criminalise liable exempt exempts exempted
    waive waives waived regulate regulates regulated deregulate deregulates censor censors
    censored license licenses licensed consent consents consented grade grades graded
    hire hires hired compete competes competed teach teaches taught start starts started
    """.split()
)


@dataclass(frozen=True)
class Axis:
    """One pair of opposite claims, such as ban/allow or good/bad."""

    kind: Literal["action", "evaluative"]
    claim: frozenset[str]
    opposite: frozenset[str]


@dataclass(frozen=True)
class OrientedAxis:
    """An axis turned so ``claim`` is the side the motion itself claims."""

    kind: Literal["action", "evaluative"]
    claim: frozenset[str]
    opposite: frozenset[str]


def _group(*words: str) -> frozenset[str]:
    return frozenset(words)


AXES: tuple[Axis, ...] = (
    Axis(
        "action",
        _group("ban", "bans", "banned", "banning", "prohibit", "prohibits", "prohibited",
               "bar", "bars", "barred", "block", "blocks", "blocked", "forbid", "forbids",
               "restrict", "restricts", "restricted", "censor", "censors", "censored"),
        _group("allow", "allows", "allowed", "permit", "permits", "permitted", "let", "lets"),
    ),
    Axis(
        "action",
        _group("tax", "taxes", "taxed", "taxing"),
        _group("subsidize", "subsidise", "subsidizes", "subsidises", "subsidized",
               "subsidised", "exempt", "exempts", "exempted"),
    ),
    Axis(
        "action",
        _group("regulate", "regulates", "regulated", "regulation", "regulations"),
        _group("deregulate", "deregulates", "deregulated", "deregulation", "exempt",
               "exempts", "exempted"),
    ),
    Axis(
        "action",
        _group("fund", "funds", "funded", "funding", "finance", "finances", "financed"),
        _group("cut", "cuts", "defund", "defunds", "charge", "charges", "charged"),
    ),
    Axis(
        "action",
        _group("cap", "caps", "capped", "limit", "limits", "limited"),
        _group("lift", "lifts", "lifted", "remove", "removes", "removed", "uncap", "uncaps"),
    ),
    Axis(
        "action",
        _group("lower", "lowers", "lowered", "lowering", "reduce", "reduces", "reduced",
               "reducing", "decrease", "decreases", "decreased"),
        _group("raise", "raises", "raised", "raising", "increase", "increases", "increased",
               "increasing", "higher"),
    ),
    Axis(
        "action",
        _group("verify", "verifies", "verified", "verifying", "require", "requires",
               "required", "mandate", "mandates", "mandated", "consent", "consents",
               "consented", "compel", "compels", "compelled"),
        _group("exempt", "exempts", "exempted", "waive", "waives", "waived", "excuse",
               "excuses", "excused"),
    ),
    Axis(
        "action",
        _group("return", "returns", "returned", "returning", "repatriate", "repatriates",
               "repatriated"),
        _group("keep", "keeps", "kept", "retain", "retains", "retained"),
    ),
    Axis(
        "action",
        _group("replace", "replaces", "replaced", "replacing", "abolish", "abolishes",
               "abolished", "abolishing"),
        _group("keep", "keeps", "kept", "retain", "retains", "retained"),
    ),
    Axis(
        "action",
        _group("liable", "liability", "responsible", "accountable"),
        _group("exempt", "exempts", "exempted", "immune", "protected"),
    ),
    Axis(
        "action",
        _group("legalize", "legalise", "legalizes", "legalises", "legalized", "legalised",
               "legal", "decriminalize", "decriminalise", "decriminalizes", "decriminalises"),
        _group("criminalize", "criminalise", "criminalizes", "criminalises", "illegal",
               "ban", "bans", "banned"),
    ),
    Axis(
        "evaluative",
        _group("free", "freely"),
        _group("costly", "expensive", "cost", "costs", "charge", "charges", "charged",
               "pay", "pays", "paid"),
    ),
    Axis(
        "evaluative",
        _group("compulsory", "mandatory", "required", "requirement"),
        _group("optional", "voluntary", "choice", "choose", "opt-out", "optout"),
    ),
    Axis(
        "evaluative",
        _group("worth", "worthwhile", "valuable", "merit"),
        _group("waste", "wasteful", "pointless"),
    ),
    Axis(
        "evaluative",
        _group("necessary", "needed", "essential", "important", "critical"),
        _group("unnecessary", "needless", "optional", "irrelevant", "pointless"),
    ),
    Axis(
        "evaluative",
        _group("good", "better", "best", "beneficial", "benefit", "benefits", "benefited",
               "positive", "advantage", "advantages", "safe", "safer", "safest", "fair",
               "fairer", "fairest", "just", "equitable", "effective", "efficient", "help",
               "helps", "helped", "helpful", "improve", "improves", "improved",
               "improvement", "strengthen", "strengthens", "works", "working"),
        _group("bad", "worse", "worst", "harmful", "harm", "harms", "harmed", "negative",
               "drawback", "drawbacks", "damaging", "damage", "damages", "dangerous",
               "danger", "risky", "risk", "unsafe", "unfair", "unjust", "inequitable",
               "ineffective", "inefficient", "useless", "fails", "failing", "failure",
               "hurt", "hurts", "worsen", "worsens", "weaken", "weakens"),
    ),
    Axis(
        "evaluative",
        _group("later", "after"),
        _group("earlier", "before"),
    ),
)


def normalize(text: str) -> str:
    """Lowercase text and expand contractions so negation reads one way."""
    text = text.replace("\u2019", "'").replace("\u2018", "'")
    text = text.lower()
    contractions = {
        "don't": "do not",
        "doesn't": "does not",
        "didn't": "did not",
        "isn't": "is not",
        "aren't": "are not",
        "wasn't": "was not",
        "weren't": "were not",
        "can't": "can not",
        "cannot": "can not",
        "won't": "will not",
        "wouldn't": "would not",
        "shouldn't": "should not",
        "couldn't": "could not",
        "mustn't": "must not",
        "hasn't": "has not",
        "haven't": "have not",
        "hadn't": "had not",
        "i'm": "i am",
        "i've": "i have",
        "i'd": "i would",
        "i'll": "i will",
        "we're": "we are",
        "we've": "we have",
        "they're": "they are",
        "they've": "they have",
        "it's": "it is",
        "that's": "that is",
        "there's": "there is",
    }
    for contraction, expansion in contractions.items():
        text = re.sub(rf"\b{re.escape(contraction)}\b", expansion, text)
    # "not only" is a coordinating phrase, not a negation of the claim beside it.
    return re.sub(r"\bnot\s+only\b", "also", text)


def content_words(text: str) -> set[str]:
    return {
        word.strip("'")
        for word in WORD_RE.findall(normalize(text))
        if len(word) > 2 and word not in STOPWORDS
    }


def _stem(word: str) -> str:
    if word.endswith("ies") and len(word) > 4:
        word = word[:-3] + "y"
    elif word.endswith(("ses", "ches", "shes", "xes", "zes")):
        word = word[:-2]
    elif word.endswith("s") and not word.endswith("ss"):
        word = word[:-1]
    for suffix in ("ments", "ment", "ingly", "ing", "edly", "ed", "ly"):
        if len(word) > len(suffix) + 2 and word.endswith(suffix):
            word = word[: -len(suffix)]
            if len(word) > 2 and word[-1] == word[-2]:
                word = word[:-1]
            break
    return word


def same_word(left: str, right: str) -> bool:
    """Match a word to a lexicon entry across simple inflections."""
    if left == right:
        return True
    if len(left) < 3 or len(right) < 3:
        return False
    return _stem(left) == _stem(right)


def _matches_any(word: str, group: frozenset[str]) -> bool:
    return any(same_word(word, entry) for entry in group)


def _tokens(text: str) -> list[str]:
    return WORD_RE.findall(normalize(text))


def _sentences(text: str) -> list[str]:
    return [part.strip() for part in SENTENCE_RE.split(text) if part.strip()]


def _clauses(sentence: str) -> list[str]:
    return [part.strip() for part in CLAUSE_RE.split(sentence) if part.strip()]


def _negated_near(tokens: list[str], index: int, window: int = 3) -> bool:
    start = max(0, index - window)
    end = min(len(tokens), index + window + 1)
    nearby = " ".join(tokens[start:end])
    return bool(NEGATION_RE.search(nearby) or FAILURE_RE.search(nearby))


def _prescriptive_near(tokens: list[str], index: int, window: int = 4) -> bool:
    start = max(0, index - window)
    end = min(len(tokens), index + 2)
    return bool(PRESCRIPTIVE_RE.search(" ".join(tokens[start:end])))


def _flip(direction: Direction) -> Direction:
    return "deny" if direction == "affirm" else "affirm"


def _oriented_axis(axis: Axis, motion_tokens: list[str]) -> OrientedAxis | None:
    """Turn an axis so its claim side is the side the motion itself claims."""
    has_claim = any(_matches_any(token, axis.claim) for token in motion_tokens)
    has_opposite = any(_matches_any(token, axis.opposite) for token in motion_tokens)
    if not has_claim and not has_opposite:
        return None
    if has_claim and has_opposite:
        # The first side the motion names decides its claim. "more harm than
        # good" therefore treats harm, not good, as the motion's claim.
        for token in motion_tokens:
            if _matches_any(token, axis.claim):
                return OrientedAxis(axis.kind, axis.claim, axis.opposite)
            if _matches_any(token, axis.opposite):
                return OrientedAxis(axis.kind, axis.opposite, axis.claim)
    if has_claim:
        return OrientedAxis(axis.kind, axis.claim, axis.opposite)
    return OrientedAxis(axis.kind, axis.opposite, axis.claim)


def _claim_axes(motion: str) -> tuple[OrientedAxis, ...]:
    """Every axis the motion mentions, oriented to the motion's own claim."""
    motion_tokens = _tokens(motion)
    seen: set[int] = set()
    ordered: list[OrientedAxis] = []
    for token in motion_tokens:
        if token in STOPWORDS:
            continue
        for index, axis in enumerate(AXES):
            if index in seen:
                continue
            if _matches_any(token, axis.claim) or _matches_any(token, axis.opposite):
                oriented = _oriented_axis(axis, motion_tokens)
                if oriented is not None:
                    seen.add(index)
                    ordered.append(oriented)
                break
    return tuple(ordered)


def _motion_negated(motion: str) -> bool:
    return bool(NEGATION_RE.search(normalize(motion)))


def _object_stance(
    tokens: list[str], axes: tuple[OrientedAxis, ...], motion_negated: bool
) -> Direction | None:
    """Read the stance of the thing a first-person verb points at."""
    if not axes:
        return None
    directions: list[Direction] = []
    for index, axis in enumerate(axes):
        directions.extend(_axis_directions(tokens, axis, motion_negated, primary=index == 0))
    unique = set(directions)
    return unique.pop() if len(unique) == 1 else None


def _explicit_direction(
    clause: str,
    motion_words: set[str],
    axes: tuple[OrientedAxis, ...],
    motion_negated: bool,
) -> Direction | None:
    """Read a first-person side declaration, when it names the motion or a stand-in."""
    lower = normalize(clause)
    candidates: list[tuple[Direction, re.Match[str]]] = []
    for regex, direction in (
        (SUPPORT_RE, "affirm"),
        (OPPOSE_RE, "deny"),
        (FOR_RE, "affirm"),
        (AGAINST_RE, "deny"),
    ):
        match = regex.search(lower)
        if not match:
            continue
        # "I do not support X" and "I am not for X" reverse the verb's direction.
        if re.search(r"\bnot\b|\bnever\b", match.group(0)):
            direction = _flip(direction)  # type: ignore[assignment]
        candidates.append((direction, match))
    position = POSITION_RE.search(lower)
    if position:
        direction = "affirm" if re.search(r"\bfor\b", position.group(0)) else "deny"
        candidates.append((direction, position))
    if not candidates:
        return None
    directions = {direction for direction, _ in candidates}
    if len(directions) != 1:
        return None
    direction, match = candidates[0]
    after_tokens = _tokens(lower[match.end():])[:12]
    if not after_tokens:
        return None
    if NON_ATTRIBUTED_OBJECT_RE.search(" ".join(after_tokens)):
        return None
    if not (
        any(
            _matches_any(token, frozenset(motion_words))
            for token in after_tokens
            if token not in STOPWORDS
        )
        or any(token in GENERIC_REFERENCES for token in after_tokens)
        or after_tokens[0] in {"it", "this", "that", "them", "these", "those"}
    ):
        return None
    # "I support banning AI" may support the opposite of an "allow AI" motion.
    # Read the object's own stance rather than trusting the verb alone. If the
    # object names the topic but sits off the motion's axis ("I support keeping
    # phones"), the verb alone is not enough to place the learner.
    object_side = _object_stance(after_tokens, axes, motion_negated)
    names_motion = any(
        _matches_any(token, frozenset(motion_words))
        for token in after_tokens
        if token not in STOPWORDS
    )
    if object_side is None and names_motion:
        return None
    if object_side == "deny":
        direction = _flip(direction)
    return direction  # type: ignore[return-value]


def _action_evaluation(tokens: list[str], index: int) -> int | None:
    """+1 for a positive judgement of the action, -1 for a negative one."""
    following = tokens[index + 1 : index + 7]
    if not following:
        return None
    # "ban harms students": a finite verb directly after the action.
    if following[0] in NEGATIVE_VERB:
        return -1
    if following[0] in POSITIVE_VERB:
        return 1
    # "a ban on phones is harmful": the action is the subject of a judgement.
    for offset, token in enumerate(following[:4]):
        if token not in {"is", "are", "was", "were", "would", "could", "will", "might"}:
            continue
        if CONNECTOR_RE.search(" ".join(following[:offset])):
            return None
        rest = following[offset + 1 :]
        negated = False
        while rest and rest[0] in {
            "not", "never", "be", "a", "an", "the", "so", "very", "too", "really",
            "clearly", "obviously", "often", "also", "overly", "extremely",
        }:
            if rest[0] in {"not", "never"}:
                negated = True
            rest = rest[1:]
        if not rest:
            return None
        word = rest[0]
        if word in POSITIVE_EVAL or word in POSITIVE_VERB:
            return -1 if negated else 1
        if word in NEGATIVE_EVAL or word in NEGATIVE_VERB:
            return 1 if negated else -1
        return None
    return None


def _comparative_favours(tokens: list[str], axis: OrientedAxis) -> Direction | None:
    """Read 'more X than Y' / 'less X than Y' against the motion's claim."""
    text = " ".join(tokens)
    more = re.search(r"\bmore\s+([a-z']+)\s+than\s+([a-z']+)", text)
    less = re.search(r"\bless\s+([a-z']+)\s+than\s+([a-z']+)", text)
    if more:
        favoured, disfavoured = more.group(1), more.group(2)
    elif less:
        favoured, disfavoured = less.group(2), less.group(1)
    else:
        return None
    if _matches_any(favoured, axis.claim) and _matches_any(disfavoured, axis.opposite):
        return "affirm"
    if _matches_any(favoured, axis.opposite) and _matches_any(disfavoured, axis.claim):
        return "deny"
    return None


def _axis_directions(
    tokens: list[str],
    axis: OrientedAxis,
    motion_negated: bool,
    primary: bool,
) -> list[Direction]:
    """All stance signals a clause gives on one oriented axis."""
    claim_hits = [
        i
        for i, token in enumerate(tokens)
        if token not in STOPWORDS and _matches_any(token, axis.claim)
    ]
    opposite_hits = [
        i
        for i, token in enumerate(tokens)
        if token not in STOPWORDS and _matches_any(token, axis.opposite)
    ]
    if not claim_hits and not opposite_hits:
        return []

    def reading(index: int, term_is_claim: bool) -> Direction:
        evaluation = _action_evaluation(tokens, index) if axis.kind == "action" else None
        if evaluation is not None:
            direction: Direction = (
                "affirm" if (evaluation > 0) == term_is_claim else "deny"
            )
        else:
            negated = _negated_near(tokens, index)
            base: Direction = "affirm" if term_is_claim else "deny"
            direction = _flip(base) if negated else base
        return _flip(direction) if motion_negated else direction

    directions: list[Direction] = []
    for hits, term_is_claim in ((claim_hits, True), (opposite_hits, False)):
        for index in hits:
            # A secondary claim mentioned in passing is not a statement of side.
            # It counts only when the learner puts it in a prescriptive claim.
            if not primary and term_is_claim and not _prescriptive_near(tokens, index):
                continue
            directions.append(reading(index, term_is_claim))
    if claim_hits and opposite_hits:
        # A comparison can name both sides. Read it explicitly first; when both
        # sides still point different ways, the clause is not a clear side.
        comparative = _comparative_favours(tokens, axis)
        if comparative is not None:
            return [_flip(comparative) if motion_negated else comparative]
        if len(set(directions)) != 1:
            return []
    return directions


def _unclear(detail: str) -> dict:
    return {
        "status": "unclear",
        "direction": None,
        "quote": "",
        "detail": detail,
    }


def read_side(motion: str, position: str, text: str) -> dict:
    """Read whether the learner's case argues the side they selected.

    ``status`` is ``aligned``, ``opposed``, or ``unclear``. Only ``opposed`` is
    strong enough to cap a score; ``unclear`` leaves the rubric ratings alone.
    """
    text = text.strip()
    if not motion.strip() or not text or position not in ("for", "against"):
        return _unclear("there is no motion, side, or learner case to compare")
    motion_words = content_words(motion)
    if not motion_words:
        return _unclear("the motion has no words to compare against")
    axes = _claim_axes(motion)
    motion_negated = _motion_negated(motion)

    explicit: list[tuple[Direction, str]] = []
    inferred: list[tuple[Direction, str]] = []
    for sentence in _sentences(text):
        for clause in _clauses(sentence):
            explicit_direction = _explicit_direction(
                clause, motion_words, axes, motion_negated
            )
            if explicit_direction is not None:
                explicit.append((explicit_direction, clause))
                continue
            if ATTRIBUTION_RE.search(clause) or CONCESSION_RE.search(clause):
                continue
            tokens = _tokens(clause)
            if not tokens:
                continue
            directions: list[Direction] = []
            if axes:
                for index, axis in enumerate(axes):
                    directions.extend(
                        _axis_directions(tokens, axis, motion_negated, primary=index == 0)
                    )
            else:
                matched = [
                    token
                    for token in tokens
                    if token not in STOPWORDS
                    and any(same_word(token, word) for word in motion_words)
                ]
                if len(set(matched)) < 2 and not any(
                    token in ACTION_TERMS for token in matched
                ):
                    continue
                positions = [
                    i
                    for i, token in enumerate(tokens)
                    if token not in STOPWORDS
                    and any(same_word(token, word) for word in motion_words)
                ]
                negated = any(_negated_near(tokens, i) for i in positions)
                direction: Direction = "deny" if negated else "affirm"
                if motion_negated:
                    direction = _flip(direction)
                directions = [direction]
            for direction in dict.fromkeys(directions):
                inferred.append((direction, clause))

    for signals, label in ((explicit, "declares"), (inferred, "argues")):
        if not signals:
            continue
        directions = {direction for direction, _ in signals}
        if len(directions) > 1:
            return _unclear(
                "the case signals both sides of the motion, so it does not "
                "plainly argue one side"
            )
        direction = signals[0][0]
        quote = signals[0][1]
        aligned = (position == "for" and direction == "affirm") or (
            position == "against" and direction == "deny"
        )
        argued = "for" if direction == "affirm" else "against"
        return {
            "status": "aligned" if aligned else "opposed",
            "direction": direction,
            "quote": quote,
            "detail": f"the case {label} the {argued} side of the motion",
        }
    return _unclear("the case does not plainly state which side of the motion it argues")
