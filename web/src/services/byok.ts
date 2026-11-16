import { apiUrl } from "../config";

/**
 * BYOK: a learner's own OpenAI-compatible endpoint for model calls.
 *
 * The key lives only in this browser's localStorage and is sent to the API
 * with each AI request, validated there, used for that request only, and
 * never written to disk or logged. Settings is the only screen that may
 * write this key; every other consumer only reads it.
 */
export type ByokProvider = "groq" | "openai" | "custom";

export type ByokConfig = {
  /** Use the key for model calls; when false the deployment's model is used. */
  enabled: boolean;
  provider: ByokProvider;
  baseUrl: string;
  model: string;
  apiKey: string;
};

export const BYOK_PRESETS: Record<Exclude<ByokProvider, "custom">, { baseUrl: string; model: string; hint: string }> = {
  groq: {
    baseUrl: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-20b",
    hint: "console.groq.com → API Keys",
  },
  openai: {
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    hint: "platform.openai.com → API keys",
  },
};

const STORAGE_KEY = "verdict-byok-v1";

export const EMPTY_BYOK: ByokConfig = {
  enabled: false,
  provider: "groq",
  baseUrl: "",
  model: "",
  apiKey: "",
};

export function isByokReady(config: ByokConfig): boolean {
  return Boolean(
    config.enabled &&
      config.baseUrl.trim() &&
      config.model.trim() &&
      config.apiKey.trim().length >= 8,
  );
}

export function normalizeByok(value: unknown): ByokConfig {
  if (!value || typeof value !== "object") return { ...EMPTY_BYOK };
  const raw = value as Record<string, unknown>;
  const provider: ByokProvider =
    raw.provider === "openai" || raw.provider === "custom" ? raw.provider : "groq";
  return {
    enabled: Boolean(raw.enabled),
    provider,
    baseUrl: typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "",
    model: typeof raw.model === "string" ? raw.model.trim() : "",
    apiKey: typeof raw.apiKey === "string" ? raw.apiKey.trim() : "",
  };
}

export function loadByok(): ByokConfig {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored ? normalizeByok(JSON.parse(stored)) : { ...EMPTY_BYOK };
  } catch {
    return { ...EMPTY_BYOK };
  }
}

export function saveByok(config: ByokConfig): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeByok(config)));
    return true;
  } catch {
    return false;
  }
}

export function clearByok(): boolean {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

/** Headers that carry the learner's own endpoint with any AI request. */
export function byokHeaders(): Record<string, string> {
  const config = loadByok();
  if (!isByokReady(config)) return {};
  return {
    "X-BYOK-Base-URL": config.baseUrl.trim(),
    "X-BYOK-API-Key": config.apiKey.trim(),
    "X-BYOK-Model": config.model.trim(),
  };
}

/** Merge BYOK headers into an existing header map. */
export function withByok(headers: Record<string, string>): Record<string, string> {
  return { ...headers, ...byokHeaders() };
}

/** The same credentials for the voice socket, whose handshake cannot carry headers. */
export function byokPayload(): { base_url: string; model: string; api_key: string } | undefined {
  const config = loadByok();
  if (!isByokReady(config)) return undefined;
  return {
    base_url: config.baseUrl.trim(),
    model: config.model.trim(),
    api_key: config.apiKey.trim(),
  };
}

export type ByokTestResult = { ok: boolean; message: string; ms?: number };

export async function testByok(
  accessToken: string | undefined,
  config: Pick<ByokConfig, "baseUrl" | "model" | "apiKey">,
): Promise<ByokTestResult> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  let response: Response;
  try {
    response = await fetch(apiUrl("/api/byok/test"), {
      method: "POST",
      headers,
      credentials: "omit",
      body: JSON.stringify({
        base_url: config.baseUrl.trim(),
        api_key: config.apiKey.trim(),
        model: config.model.trim(),
      }),
    });
  } catch {
    return { ok: false, message: "The API could not reach your provider. Check the base URL." };
  }
  const payload = (await response.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
    host?: string;
    ms?: number;
  } | null;
  if (response.status === 401) {
    return { ok: false, message: "Sign out and back in, then test again." };
  }
  if (payload?.ok) {
    return { ok: true, message: `Connected to ${payload.host ?? "your endpoint"} in ${payload.ms ?? "?"} ms.`, ms: payload.ms };
  }
  return { ok: false, message: payload?.error ?? `The provider did not answer (${response.status}).` };
}
