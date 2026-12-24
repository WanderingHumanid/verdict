"""Pre-rendered "hold on" clips that cover the model's thinking time.

The opponent drafts and verifies a whole reply before anything is sent, so the
first sentence of an answer is seconds away. A short clip in the persona's voice
fills that gap: it carries no argument, answers nothing, and is rendered once per
selected persona so it costs nothing per turn.

Rules enforced by tests: no question marks (it must not look like a debate
question), at most six words, and the same line never plays twice in a row.
"""

import asyncio
import logging

from .tts import AudioClip, SpeechEngine

logger = logging.getLogger(__name__)

OPENER_LINES: dict[str, tuple[str, ...]] = {
    "strategist": ("Hm. Hold on.", "Let me think about that.", "Give me a moment."),
    "skeptic": ("Interesting. But hold on.", "Hm. Wait a moment.", "Hold on a second."),
    "diplomat": ("Let me consider that.", "One moment, if I may.", "I take your point."),
    "moderator": ("The floor is yours.",),
}


class OpenerCache:
    """Rendered opener clips, per persona, chosen round-robin without repeats."""

    def __init__(self, engine: SpeechEngine) -> None:
        self._engine = engine
        self._clips: dict[str, list[AudioClip]] = {}
        self._next: dict[str, int] = {}
        self._warmed: set[str] = set()
        self._lock = asyncio.Lock()

    async def warm(self, persona: str | None = None) -> None:
        """Prepare only the selected speaker. Benchmarks can warm all speakers."""
        if not self._engine.available or getattr(self._engine, "batch", False):
            return
        async with self._lock:
            for speaker, lines in OPENER_LINES.items():
                if speaker in self._warmed or (persona is not None and persona != speaker):
                    continue
                clips = self._clips.setdefault(speaker, [])
                for line in lines:
                    if any(clip.text == line for clip in clips):
                        continue
                    clip = await self._engine.synthesise(line, speaker)
                    if clip is not None:
                        # The first line can play while the others render.
                        clips.append(clip)
                self._warmed.add(speaker)
                logger.info("Prepared %d voice openers for %s.", len(clips), speaker)

    async def take(self, persona: str) -> AudioClip | None:
        if getattr(self._engine, "batch", False):
            return None
        clips = self._clips.get(persona) or []
        if not clips:
            return None
        index = self._next.get(persona, 0) % len(clips)
        # A single-line persona would repeat itself every turn; prefer silence.
        if len(clips) == 1 and self._next.get(persona, 0) > 0:
            return None
        self._next[persona] = index + 1
        return clips[index]

    def reset(self) -> None:
        self._clips = {}
        self._next = {}
        self._warmed.clear()
