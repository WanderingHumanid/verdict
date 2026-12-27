import { apiUrl } from "../config";
import { withByok } from "./byok";
import { loadEvidence, summarizeEvidence } from "./skill-evidence";
import type { LocalModel } from "./app-settings";
import type { AnalysisReport, PracticePreferences } from "./debate-api";

export type CriterionKey =
  | "clarity"
  | "relevance"
  | "evidence_strength"
  | "logical_consistency"
  | "persuasiveness";

export type WeakSpotKey =
  | CriterionKey
  | "delivery"
  | "fallacy_control"
  | "practice_volume";

/** What one finished rehearsal left behind. The browser reduces the archive to this. */
export type SessionDigest = {
  ratings: AnalysisReport["ratings"];
  fallacy_labels: string[];
  filler_rate_per_100w: number | null;
};

export type PlanWeakSpot = {
  key: WeakSpotKey;
  label: string;
  evidence: string;
  first_step: string;
};

export type PlanDrill = {
  weak_spot: WeakSpotKey;
  title: string;
  minutes: number;
  steps: string[];
  success_check: string;
};

export type PlanMilestone = {
  week: number;
  focus: WeakSpotKey[];
  practice: string;
  win_condition: string;
};

export type LearningPlan = {
  actions?: {
    tool: "review_notes" | "compare_records" | "get_skill_history" | "get_prerequisites" | "select_focus";
    skill: WeakSpotKey;
  }[];
  headline: string;
  summary: string;
  weak_spots: PlanWeakSpot[];
  drills: PlanDrill[];
  milestones: PlanMilestone[];
  next_session: string;
  generated_for: number;
  gaps: string[];
};

export async function requestPlan(
  input: {
    adaptive?: boolean;
    goals: string | null;
    experience: string | null;
    digests: SessionDigest[];
    preferences?: PracticePreferences | null;
    model?: LocalModel;
  },
  accessToken?: string,
) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const evidence = input.adaptive ? await loadEvidence().then(summarizeEvidence).catch(() => null) : [];
  const response = await fetch(apiUrl("/api/coach/plan"), {
    method: "POST",
    headers: withByok(headers),
    credentials: "omit",
    body: JSON.stringify({
      adaptive: input.adaptive,
      evidence: evidence ?? [],
      goals: input.goals,
      experience: input.experience,
      digests: input.digests.slice(-12),
      preferences: input.preferences ?? undefined,
      model: input.model,
    }),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.detail ?? "The coach could not build your plan.");
  }
  const result = (await response.json()) as { plan: LearningPlan; gaps: string[] };
  if (evidence === null) result.plan.gaps.push("Skill history was unavailable. This plan uses session reviews alone.");
  return result;
}
