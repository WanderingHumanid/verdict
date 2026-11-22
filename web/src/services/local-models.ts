import { apiUrl } from "../config";
import { DEFAULT_LOCAL_MODEL, isLoopbackHost, isLocalModel } from "./app-settings";

/**
 * The local models this browser can actually run.
 *
 * The API is the source of truth: it reports `local: true` only when the API
 * itself was reached over loopback, so a deployed frontend (whose API is a
 * public host) never offers a model picker it cannot honour. When the request
 * fails, we fall back to a loopback-hostname check so local development still
 * works against an older API.
 */

export type LocalModelInfo = {
  id: string;
  label: string;
  sizeBytes: number | null;
  parameterSize: string | null;
  quantization: string | null;
};

export type LocalModelsStatus = {
  /** This machine's Ollama can answer requests from the API. */
  local: boolean;
  /** The provider the API resolved for this request. */
  provider: string;
  /** The model the API uses when a request does not choose one. */
  defaultModel: string;
  models: LocalModelInfo[];
  /** Why local models are unavailable or ignored, when that needs saying. */
  hint: string;
};

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function normalizeModel(value: unknown): LocalModelInfo | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!isLocalModel(id)) return null;
  return {
    id,
    label: stringOrNull(raw.label) ?? id,
    sizeBytes: typeof raw.size === "number" && raw.size > 0 ? raw.size : null,
    parameterSize: stringOrNull(raw.parameter_size),
    quantization: stringOrNull(raw.quantization),
  };
}

/** A compact, human size for a model on disk: 4.7 GB, 900 MB. */
export function formatModelSize(bytes: number | null): string {
  if (!bytes || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

const UNREACHABLE: LocalModelsStatus = {
  local: isLoopbackHost(),
  provider: "unknown",
  defaultModel: DEFAULT_LOCAL_MODEL,
  models: [],
  hint: "The API could not list local models. Check that the backend is running, then reopen Settings.",
};

export async function loadLocalModels(): Promise<LocalModelsStatus> {
  try {
    const response = await fetch(apiUrl("/api/models"), { credentials: "omit" });
    if (!response.ok) return UNREACHABLE;
    const payload = (await response.json()) as Record<string, unknown>;
    const models = Array.isArray(payload.models)
      ? payload.models.map(normalizeModel).filter((model): model is LocalModelInfo => Boolean(model))
      : [];
    return {
      local: payload.local === true,
      provider: typeof payload.provider === "string" ? payload.provider : "unknown",
      defaultModel: typeof payload.default === "string" && isLocalModel(payload.default)
        ? payload.default
        : DEFAULT_LOCAL_MODEL,
      models,
      hint: typeof payload.hint === "string" ? payload.hint : "",
    };
  } catch {
    return UNREACHABLE;
  }
}
