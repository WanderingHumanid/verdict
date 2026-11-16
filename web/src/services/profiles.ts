import { supabase } from "../features/auth/supabase";
import { normalizeApplicationSettings, type ApplicationSettings } from "./app-settings";

export type LearnerProfile = {
  display_name: string | null;
  experience: "new" | "developing" | "confident" | null;
  goals: string | null;
  retain_audio: boolean;
  purpose: string | null;
  practice_goal: string | null;
  focus_areas: string[];
  preferences_updated_at: string | null;
  // True once the learner has finished or skipped the one-time setup sheet.
  // It lives on the account so the sheet does not reappear on a new device.
  onboarding_done: boolean;
  // Null means the database has no saved settings yet. Callers must not turn
  // that into "theme: new" and overwrite a learner's existing choice.
  app_settings: ApplicationSettings | null;
};

const COLUMNS = "display_name, experience, goals, retain_audio, purpose, practice_goal, focus_areas, preferences_updated_at, onboarding_done, app_settings";

function requireClient() {
  if (!supabase) throw new Error("Account storage is not configured.");
  return supabase;
}

export function emptyProfile(): LearnerProfile {
  return {
    display_name: null,
    experience: null,
    goals: null,
    retain_audio: false,
    purpose: null,
    practice_goal: null,
    focus_areas: [],
    preferences_updated_at: null,
    onboarding_done: false,
    app_settings: normalizeApplicationSettings(null),
  };
}

export async function loadProfile(userId: string): Promise<LearnerProfile | null> {
  const { data, error } = await requireClient().from("profiles")
    .select(COLUMNS)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const row = data as Omit<LearnerProfile, "focus_areas" | "app_settings" | "onboarding_done"> & {
    focus_areas: string[] | null;
    onboarding_done?: boolean | null;
    app_settings: unknown;
  };
  return {
    ...row,
    focus_areas: row.focus_areas ?? [],
    onboarding_done: row.onboarding_done === true,
    app_settings: row.app_settings == null ? null : normalizeApplicationSettings(row.app_settings),
  };
}

export async function saveProfile(userId: string, profile: LearnerProfile) {
  const { error } = await requireClient().from("profiles").upsert({
    user_id: userId,
    display_name: profile.display_name,
    experience: profile.experience,
    goals: profile.goals,
    retain_audio: profile.retain_audio,
    purpose: profile.purpose,
    practice_goal: profile.practice_goal,
    focus_areas: profile.focus_areas,
    preferences_updated_at: profile.preferences_updated_at,
    onboarding_done: profile.onboarding_done,
    app_settings: profile.app_settings,
  }, { onConflict: "user_id" });
  if (error) throw error;
}

/**
 * Save only the coach, model and appearance settings.
 *
 * This is the safe write when the profile read failed. It deliberately does
 * not include profile columns, so a blank form cannot overwrite the answers
 * that failed to load. The upsert updates just app_settings on an existing
 * row (or creates a new row with defaults if the account has no profile yet).
 */
export async function saveProfileAppSettings(userId: string, appSettings: ApplicationSettings) {
  const { error } = await requireClient().from("profiles").upsert({
    user_id: userId,
    app_settings: appSettings,
  }, { onConflict: "user_id" });
  if (error) throw error;
}

/**
 * Record that the one-time setup sheet is finished for this account.
 *
 * A separate update rather than a full profile write: the sheet may be
 * skipped before any other answer exists, and a partial write would erase
 * answers the learner already gave.
 */
export async function markProfileOnboardingDone(userId: string) {
  const { error } = await requireClient().from("profiles")
    .update({ onboarding_done: true })
    .eq("user_id", userId);
  if (error) throw error;
}
