import { apiUrl } from "../config";
import { supabase } from "../features/auth/supabase";
import type { LocalModel } from "./app-settings";
import { withByok } from "./byok";
import { loadDebateRecord } from "./debate-records";

export type Assistance = "unknown" | "assisted" | "independent";
export type Check = {
  skill_id: string;
  outcome: "success" | "difficulty";
  quote: string;
  note: string;
  turn_index: number;
};
export type Evidence = {
  id: string; source_type: "debate" | "delivery"; source_id: string; skill_id: string;
  observed_at: string; assistance: Assistance; outcome: "success" | "difficulty" | "signal";
  quote: string | null; note: string; topic: string; span_start: number; span_end: number;
  rubric_version: number;
};
export type Skill = { id: string; label: string };
export type Edge = { prerequisite: string; dependent: string };
export type State = "unassessed" | "observed" | "practising" | "retest" | "demonstrated";
export type Profile = {
  preview?: boolean;
  skills: Skill[]; edges: Edge[]; rows: Evidence[];
  states: Record<string, {state: State}>;
};

function client() {
  if (!supabase) throw new Error("Account storage is unavailable.");
  return supabase;
}

async function post<T>(path: string, data: unknown, useModel = false): Promise<T> {
  const { data: { session } } = await client().auth.getSession();
  if (!session) throw new Error("Sign in again to review your skills.");
  const headers = { "Content-Type": "application/json", Authorization: "Bearer " + session.access_token };
  const response = await fetch(apiUrl("/api/coach/" + path), {
    method: "POST", credentials: "omit", headers: useModel ? withByok(headers) : headers,
    body: JSON.stringify(data),
  });
  if (!response.ok) throw new Error("The coach could not complete this check. Please retry.");
  return response.json();
}

export async function loadEvidence() {
  const {data, error} = await client().from("observations")
    .select("id,source_type,source_id,skill_id,topic,rubric_version,observed_at,assistance,outcome,span_start,span_end,quote,note")
    .eq("rubric_version", 1).order("observed_at", {ascending:false}).order("id").limit(500);
  if (error) throw error;
  return data as Evidence[];
}

// Quotes and notes stay out of the state calculator and planning requests.
export function summarizeEvidence(rows: Evidence[]) {
  return rows.map(({skill_id, source_id, topic, observed_at, assistance, outcome, rubric_version}) =>
    ({skill_id, source_id, topic, observed_at, assistance, outcome, rubric_version}));
}

export async function loadProfile(): Promise<Profile> {
  // During a rolling migration old deployments can still preview a check.
  // Never treat temporarily unavailable evidence as an empty learner history.
  const catalog = await client().from("skills").select("id,label").order("label");
  if (catalog.error?.code === "PGRST205" || catalog.error?.code === "42P01") {
    return {preview:true, skills:[], edges:[], rows:[], states:{}};
  }
  if (catalog.error) throw new Error("Skill map unavailable. Please try again.");
  const [edges, rows] = await Promise.all([
    client().from("skill_edges").select("prerequisite,dependent"),
    loadEvidence(),
  ]);
  if (edges.error) throw new Error("Skill map unavailable.");
  const states = await post<Profile["states"]>("skills", {evidence: summarizeEvidence(rows)});
  return {skills: catalog.data, edges: edges.data, rows, states};
}

export async function checkDebate(id: string, model: LocalModel, preview = false) {
  const {data, error} = await client().from("debate_analyses").select(preview ? "session_id" : "evidence_revision")
    .eq("session_id", id).eq("superseded", false).single();
  if (error) throw new Error("This review has changed. Reopen Analysis and try again.");
  const {session, turns} = await loadDebateRecord(id);
  if (session.status !== "completed" || !turns.some(t => t.speaker === "learner"))
    throw new Error("Choose a completed debate with saved learner turns.");
  const result = await post<{items: Check[]}>("assess", {
    topic: session.topic, model,
    turns: turns.slice(-200).map(({turn_index, speaker, content}) => ({turn_index, speaker, content})),
  }, true);
  return {id, revision: "evidence_revision" in data ? data.evidence_revision as string : null, items: result.items};
}

export async function saveChecks(check: Awaited<ReturnType<typeof checkDebate>>, assistance: Assistance) {
  if (!check.revision) throw new Error("Run the check again before saving.");
  const {data,error} = await client().rpc("record_skill_evidence", {
    p_session: check.id, p_revision: check.revision, p_assistance: assistance, p_items: check.items,
  });
  if (error) throw new Error("Could not verify this review. Refresh and check the debate again.");
  return data as number;
}

export async function saveDelivery(id: string) {
  const {data, error} = await client().rpc("record_delivery_evidence", {p_feedback:id});
  if (error) throw new Error("Could not read that delivery take.");
  return data as number;
}

export async function forgetEvidence(id: string) {
  const {error} = await client().from("observations").delete().eq("id",id);
  if (error) throw new Error("Could not remove that observation.");
}

export async function deliverySource(id: string) {
  const {data,error} = await client().from("presentation_feedbacks")
    .select("transcript").eq("id",id).single();
  if (error) throw new Error("The original take is no longer available.");
  return data.transcript as string;
}
