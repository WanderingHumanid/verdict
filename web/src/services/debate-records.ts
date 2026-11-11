import type { AnalysisReport, DebateMessage, DebateOptions, JudgeVerdict } from "./debate-api";
import { deletePresentationAudio, listPresentationFeedbacksForSession } from "./presentation-records";
import { supabase } from "../features/auth/supabase";

export type DebateRecord = {
  id: string;
  topic: string;
  learner_position: DebateOptions["learner_position"];
  persona: DebateOptions["persona"];
  difficulty: DebateOptions["difficulty"];
  duration_minutes: number;
  status: "in_progress" | "completed";
  started_at: string;
  finished_at: string | null;
  created_at: string;
};

export type DebateRecordTurn = {
  id: string;
  speaker: DebateMessage["speaker"];
  content: string;
  turn_index: number;
  kind: "standard" | "challenge";
  challenge_depth: number | null;
  challenge_target: string | null;
};

/** What the arena hands to saveDebateTurn, before the database names are applied. */
export type DebateTurnInput = Pick<
  DebateMessage,
  "id" | "speaker" | "content" | "kind" | "challengeDepth" | "challengeTarget"
> & { turn_index: number };

function requireClient() {
  if (!supabase) throw new Error("Account storage is not configured.");
  return supabase;
}

export async function createDebateRecord(
  options: DebateOptions,
  durationMinutes: number,
) {
  const { data, error } = await requireClient()
    .from("debate_sessions")
    .insert({
      topic: options.topic,
      learner_position: options.learner_position,
      persona: options.persona,
      difficulty: options.difficulty,
      duration_minutes: durationMinutes,
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

export async function saveDebateTurn(sessionId: string, message: DebateTurnInput) {
  const isChallenge = message.kind === "challenge";
  const { error } = await requireClient().from("debate_turns").insert({
    id: message.id,
    session_id: sessionId,
    turn_index: message.turn_index,
    speaker: message.speaker,
    content: message.content,
    kind: isChallenge ? "challenge" : "standard",
    challenge_depth: isChallenge ? message.challengeDepth ?? 1 : null,
    challenge_target: isChallenge ? message.challengeTarget ?? null : null,
  });
  if (error && error.code !== "23505") throw error;
}

export async function finishDebateRecord(sessionId: string, finishedAt?: number) {
  // The round's own end time, so the closing take's recording time is not
  // billed to the debate it closes.
  const { error } = await requireClient()
    .from("debate_sessions")
    .update({ status: "completed", finished_at: new Date(finishedAt ?? Date.now()).toISOString() })
    .eq("id", sessionId);
  if (error) throw error;
}

export async function resumeDebateRecord(sessionId: string) {
  const { error } = await requireClient()
    .from("debate_sessions")
    .update({ status: "in_progress", finished_at: null })
    .eq("id", sessionId);
  if (error) throw error;
}

export async function listDebateRecords(limit = 30) {
  const { data, error } = await requireClient()
    .from("debate_sessions")
    .select("id, topic, learner_position, persona, difficulty, duration_minutes, status, started_at, finished_at, created_at")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as DebateRecord[];
}

export async function loadDebateRecord(sessionId: string) {
  const client = requireClient();
  const [sessionResult, turnsResult] = await Promise.all([
    client.from("debate_sessions")
      .select("id, topic, learner_position, persona, difficulty, duration_minutes, status, started_at, finished_at, created_at")
      .eq("id", sessionId)
      .single(),
    client.from("debate_turns")
      .select("id, speaker, content, turn_index, kind, challenge_depth, challenge_target")
      .eq("session_id", sessionId)
      .order("turn_index", { ascending: true }),
  ]);
  if (sessionResult.error) throw sessionResult.error;
  if (turnsResult.error) throw turnsResult.error;
  return {
    session: sessionResult.data as DebateRecord,
    turns: (turnsResult.data ?? []) as DebateRecordTurn[],
  };
}

export async function saveDebateAnalysis(sessionId: string, report: AnalysisReport) {
  // Do not write `verdict: null` here. Re-reviewing an existing round must not
  // erase a saved score; on insert the column still takes its database default.
  const { error } = await requireClient().from("debate_analyses").upsert({
    session_id: sessionId,
    report,
    // A fresh review covers the whole transcript again.
    superseded: false,
  }, { onConflict: "session_id" });
  if (error) throw error;
}

/**
 * Mark a saved review as no longer describing the round.
 *
 * The review stays readable while the learner is still in the room; it is
 * labelled as covering the earlier turns rather than deleted out from under
 * them.
 */
export async function supersedeDebateAnalysis(sessionId: string) {
  const { error } = await requireClient().from("debate_analyses")
    .update({ superseded: true })
    .eq("session_id", sessionId);
  if (error) throw error;
}

export async function saveDebateVerdict(sessionId: string, verdict: JudgeVerdict) {
  const { data, error } = await requireClient()
    .from("debate_analyses")
    .update({ verdict })
    .eq("session_id", sessionId)
    .select("session_id")
    .maybeSingle();
  if (error) throw error;
  // An update with no matching row succeeds in PostgREST while changing
  // nothing. Report that as an error instead of claiming the score was stored.
  if (!data) throw new Error("The review was not found, so the score could not be saved.");
}

export async function deleteDebateRecord(sessionId: string) {
  // Audio in the private bucket has no cascade: deleting the row would strand
  // a retained recording the learner can never open or remove.
  const feedbacks = await listPresentationFeedbacksForSession(sessionId).catch(() => []);
  for (const feedback of feedbacks) {
    if (!feedback.audio_path) continue;
    await deletePresentationAudio(feedback.audio_path).catch(() => undefined);
  }
  const { error } = await requireClient()
    .from("debate_sessions")
    .delete()
    .eq("id", sessionId);
  if (error) throw error;
}

/**
 * The review that currently describes this round.
 *
 * A superseded review is returned as nothing: it no longer covers the
 * transcript, so counting it in an average or showing it as the round's
 * score would be a claim about a round that has since changed.
 */
export async function loadDebateAnalysis(sessionId: string) {
  const { data, error } = await requireClient()
    .from("debate_analyses")
    .select("report, superseded")
    .eq("session_id", sessionId)
    .maybeSingle();
  if (error) throw error;
  if (data?.superseded === true) return null;
  return (data?.report as AnalysisReport | undefined) ?? null;
}

/**
 * A saved review and whether it still describes the round.
 *
 * A continued round keeps its earlier review, marked as covering the earlier
 * turns, until the new review lands.
 */
export async function loadDebateAnalysisEntry(sessionId: string): Promise<{
  report: AnalysisReport | null;
  superseded: boolean;
}> {
  const { data, error } = await requireClient()
    .from("debate_analyses")
    .select("report, superseded")
    .eq("session_id", sessionId)
    .maybeSingle();
  if (error) throw error;
  return {
    report: (data?.report as AnalysisReport | undefined) ?? null,
    superseded: data?.superseded === true,
  };
}

export async function loadDebateVerdict(sessionId: string) {
  const { data, error } = await requireClient()
    .from("debate_analyses")
    .select("verdict")
    .eq("session_id", sessionId)
    .maybeSingle();
  if (error) throw error;
  return (data?.verdict as JudgeVerdict | undefined) ?? null;
}

export type VerdictScore = {
  sessionId: string;
  overall: number;
  /** The dimensions this verdict scored, sorted. */
  scored: string[];
};

export type VerdictRank = {
  rank: number;
  total: number;
  scored: string[];
  missing: string[];
  full: boolean;
};

/** The five weighted dimensions, in the order the scorecard lists them. */
export const SCORE_DIMENSION_KEYS = [
  "argument",
  "evidence",
  "logical",
  "rebuttal",
  "communication",
] as const;

export function verdictMissingDimensions(scored: string[]) {
  return SCORE_DIMENSION_KEYS.filter((key) => !scored.includes(key));
}

function sameCoverage(left: string[], right: string[]) {
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

/** Every verdict saved to the signed-in learner's archive, with its coverage. */
export async function loadDebateVerdictScores(): Promise<VerdictScore[]> {
  // Row-level security on debate_analyses limits this to sessions owned by the
  // signed-in learner, so it is a personal archive, not a global one.
  const { data, error } = await requireClient()
    .from("debate_analyses")
    .select("session_id, verdict")
    .not("verdict", "is", null);
  if (error) throw error;
  return (data ?? []).flatMap((row) => {
    const verdict = row.verdict as JudgeVerdict | null;
    if (!verdict || !Number.isFinite(verdict.overall)) return [];
    return [{
      sessionId: row.session_id as string,
      overall: verdict.overall,
      scored: (verdict.dimensions ?? []).map((dimension) => dimension.key).sort(),
    }];
  });
}

/**
 * Rank this verdict against rounds that scored the same dimensions.
 *
 * A round with no delivery take and no rebuttal exchange is scored on three of
 * the five weights, rescaled to 100%. That number lives on a different scale
 * from a full round, so ranking the two together would let a partial
 * rehearsal take a "best score" it did not earn.
 */
export async function loadDebateVerdictRank(sessionId: string): Promise<VerdictRank | null> {
  const scores = await loadDebateVerdictScores();
  const current = scores.find((row) => row.sessionId === sessionId);
  if (!current) return null;
  const comparable = scores.filter((row) => sameCoverage(row.scored, current.scored));
  return {
    rank: 1 + comparable.filter((row) => row.overall > current.overall).length,
    total: comparable.length,
    scored: current.scored,
    missing: verdictMissingDimensions(current.scored),
    full: current.scored.length === SCORE_DIMENSION_KEYS.length,
  };
}
