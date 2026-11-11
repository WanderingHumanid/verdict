/**
 * Formatting the practice record uses in more than one screen.
 *
 * Both scales exist on purpose and are never mixed:
 * - a rubric average is out of 5 (the review's own scale);
 * - a weighted verdict is out of 100 (the scorecard headline's scale).
 * Anything that claims to be comparable must say which one it is.
 */

export const WEIGHTED_MAX = 100;

/** A weighted verdict, converted from the stored 1–5 to the headline's 0–100. */
export function weightedScore(value: number) {
  return `${Math.round(value * 20)} / ${WEIGHTED_MAX}`;
}

/** One decimal, for compact stat tiles that carry their own unit. */
export function oneDecimal(value: number) {
  return Math.round(value * 10) / 10;
}

/**
 * An ordinal with its suffix: 1st, 2nd, 3rd, 4th, 11th, 21st.
 *
 * The teens are the exception every implementation forgets: 11th, 12th and
 * 13th take "th" even though they end in 1, 2 and 3.
 */
export function formatOrdinal(value: number) {
  const tail = value % 100;
  const suffix = tail >= 11 && tail <= 13
    ? "th"
    : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[value % 10] ?? "th";
  return `${value}${suffix}`;
}

/** A local calendar day key. UTC would shift a late-evening round to yesterday. */
export function localDayKey(value: string | Date) {
  const date = value instanceof Date ? value : new Date(value);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * Consecutive days ending today, or yesterday when today has no practice yet.
 *
 * A streak is counted in the learner's own timezone: two people on the same
 * round should not get different streaks because one is east of UTC.
 */
export function currentStreak(days: Set<string>, now = new Date()) {
  let streak = 0;
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!days.has(localDayKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  while (days.has(localDayKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}
