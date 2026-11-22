export type ReplyLength = "concise" | "standard";
export type ThemePreference = "classic" | "new";

/** The fallback local model when no daemon list is available. */
export const DEFAULT_LOCAL_MODEL = "qwen3.5:4b";

/**
 * A local Ollama model id.
 *
 * The set is decided by the machine: whatever has been pulled into the daemon
 * on localhost can be chosen. The type stays a string so a newly pulled model
 * never needs a frontend change; `isLocalModel` checks the id's shape instead.
 */
export type LocalModel = string;

const LOCAL_MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/;

export function isLocalModel(value: unknown): value is LocalModel {
  return typeof value === "string" && LOCAL_MODEL_NAME.test(value);
}

/** Friendly names for the models this project documents; others are prettified. */
const KNOWN_MODEL_LABELS: Record<string, string> = {
  "qwen3.5:4b": "Qwen 3.5 4B",
  "gemma4:e4b": "Gemma 4 E4B",
};

/** A readable name for any Ollama model id, including ones pulled after this build. */
export function modelLabel(id: string): string {
  const known = KNOWN_MODEL_LABELS[id];
  if (known) return known;
  const [repo, tag] = id.split("@", 1)[0].split(":");
  const base = (repo.split("/").pop() ?? repo).replace(/[_-]+/g, " ").trim();
  const pretty = base ? base.replace(/\b\w/g, (letter) => letter.toUpperCase()) : id;
  return tag ? `${pretty} ${tag.toUpperCase()}` : pretty;
}

/**
 * Best-effort localhost check, used only when the API cannot answer
 * `/api/models`. The API is authoritative because a deployed frontend may be
 * served from any host while only a loopback API can reach this machine's
 * Ollama.
 */
export function isLoopbackHost(): boolean {
  try {
    if (import.meta.env?.VITE_LOCAL_MODELS === "1") return true;
    const host = window.location?.hostname ?? "";
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  } catch {
    return false;
  }
}

export type ApplicationSettings = {
  adaptiveTactics: boolean;
  usePracticeHistory: boolean;
  /** Show opponent replies in the exchange as they are written or spoken. */
  streamReplies: boolean;
  replyLength: ReplyLength;
  theme: ThemePreference;
  /** Which local Ollama model answers turns and reviews practice. */
  model: LocalModel;
};

const DEFAULT_SETTINGS: ApplicationSettings = {
  adaptiveTactics: true,
  usePracticeHistory: true,
  streamReplies: true,
  replyLength: "standard",
  theme: "new",
  model: DEFAULT_LOCAL_MODEL,
};

/**
 * Settings cached before a sign-in resolves.
 *
 * Practice is signed in only, so this key never represents a guest learner: it
 * holds the defaults the shell renders for the moment before the session loads.
 */
export const PENDING_SETTINGS_KEY = "pending-session";

const settingsKey = (userId: string) => `verdict-app-settings-v1-${userId}`;
const memoryCache = new Map<string, ApplicationSettings>();

export function normalizeApplicationSettings(value: unknown): ApplicationSettings {
  if (!value || typeof value !== "object") return { ...DEFAULT_SETTINGS };
  const raw = value as Record<string, unknown>;
  return {
    adaptiveTactics: typeof raw.adaptiveTactics === "boolean" ? raw.adaptiveTactics : DEFAULT_SETTINGS.adaptiveTactics,
    usePracticeHistory: typeof raw.usePracticeHistory === "boolean" ? raw.usePracticeHistory : DEFAULT_SETTINGS.usePracticeHistory,
    streamReplies: typeof raw.streamReplies === "boolean" ? raw.streamReplies : DEFAULT_SETTINGS.streamReplies,
    replyLength: raw.replyLength === "concise" ? "concise" : "standard",
    theme: raw.theme === "classic" ? "classic" : "new",
    model: isLocalModel(raw.model) ? raw.model : DEFAULT_LOCAL_MODEL,
  };
}

export function loadApplicationSettings(userId: string): ApplicationSettings {
  const cached = memoryCache.get(userId);
  if (cached) return { ...cached };
  try {
    const stored = window.localStorage.getItem(settingsKey(userId));
    const settings = stored ? normalizeApplicationSettings(JSON.parse(stored)) : { ...DEFAULT_SETTINGS };
    memoryCache.set(userId, settings);
    return { ...settings };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function cacheApplicationSettings(userId: string, settings: ApplicationSettings): boolean {
  const normalized = normalizeApplicationSettings(settings);
  memoryCache.set(userId, normalized);
  try {
    window.localStorage.setItem(settingsKey(userId), JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}
