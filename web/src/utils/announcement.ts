import { useEffect, useRef, useState } from "react";
import type { DebateMessage } from "../services/debate-api";

/**
 * The turn a screen reader should announce, once it is finished.
 *
 * A live region over the transcript reads every streamed fragment aloud as
 * the reply is written. This returns the text of the last *committed* turn
 * instead, so the reader hears one complete reply rather than a letter at a
 * time.
 */
export function useCommittedAnnouncement(
  messages: DebateMessage[],
  busy: boolean,
): string {
  const [announcement, setAnnouncement] = useState("");
  const lastSpokenRef = useRef("");

  useEffect(() => {
    if (busy) return;
    const committed = messages.filter(
      (message) => !message.pending && message.content.trim(),
    );
    const last = committed[committed.length - 1];
    if (!last) return;
    // The same turn must not be announced twice: only a new one is spoken.
    const key = `${last.id}:${last.content.length}`;
    if (key === lastSpokenRef.current) return;
    lastSpokenRef.current = key;
    setAnnouncement(
      last.speaker === "learner"
        ? `You said: ${last.content}`
        : `Your opponent replied: ${last.content}`,
    );
  }, [messages, busy]);

  return announcement;
}
