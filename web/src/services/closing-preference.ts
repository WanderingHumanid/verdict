/**
 * The closing take's skip choice, remembered for the session.
 *
 * The gate is honest, and being honest twice is friction: once a learner has
 * chosen to skip, the next round in the same session skips in one click. The
 * choice is session-scoped on purpose — a new session may be a new mind, and
 * the explanation should be shown again.
 */

const KEY = "verdict-closing-skip-v1";

function storage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** True once the learner has skipped a closing take in this session. */
export function closingSkipRemembered(): boolean {
  try {
    return storage()?.getItem(KEY) === "skipped";
  } catch {
    return false;
  }
}

/** Record that the learner chose to skip a closing take in this session. */
export function rememberClosingSkip() {
  try {
    storage()?.setItem(KEY, "skipped");
  } catch {
    /* A private window keeps the choice for this page only. */
  }
}
