import { useReducedMotion } from "framer-motion";

/**
 * Motion that respects the learner's system setting.
 *
 * The stylesheets already honour `prefers-reduced-motion`, but Framer's
 * animations run in JavaScript and ignore CSS entirely. A learner who asked
 * the operating system for less motion still got every slide and fade, so the
 * animations are gated here instead.
 *
 * The app is also wrapped in a `MotionConfig reducedMotion="user"`, which
 * covers every other component. This hook is for the app shell's own
 * transitions, because Framer still renders the initial offset for a single
 * frame before it drops the animation.
 */
export function useCalmMotion() {
  const reduced = useReducedMotion();
  if (reduced) {
    return {
      initial: { opacity: 1 },
      animate: { opacity: 1 },
      exit: { opacity: 1 },
      transition: { duration: 0 },
    };
  }
  return {
    initial: { opacity: 0, y: 12 },
    animate: { opacity: 1, y: 0 },
    exit: { opacity: 0, y: -8 },
    transition: { duration: 0.32 },
  };
}

/** The same gate for a single message arriving in the transcript. */
export function useCalmMessageMotion() {
  const reduced = useReducedMotion();
  if (reduced) {
    return {
      initial: { opacity: 1, y: 0 },
      animate: { opacity: 1, y: 0 },
      transition: { duration: 0 },
    };
  }
  return {
    initial: { opacity: 0, y: 10 },
    animate: { opacity: 1, y: 0 },
    transition: { duration: 0.28 },
  };
}
