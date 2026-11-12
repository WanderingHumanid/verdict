/**
 * The auth callback this page was opened with.
 *
 * This module is imported by `supabase.ts`, so ES module evaluation order runs
 * it *before* the client is constructed. That matters: supabase-js reads the
 * callback URL and clears it while it is still initialising, which erased the
 * recovery token before React could ever look at `window.location`. Reading it
 * here is what makes a password-reset link distinguishable from a fresh visit.
 *
 * Everything is captured once, at startup, and never re-read: by the time any
 * component asks, the URL is already gone.
 */

export type AuthCallbackKind =
  | "recovery"
  | "signup"
  | "invite"
  | "magiclink"
  | "session"
  | "pkce"
  | "error"
  | "none";

export type AuthCallback = {
  kind: AuthCallbackKind;
  errorCode: string | null;
  errorDescription: string | null;
  /** Where the learner asked to land, from our own `?next=` redirect. */
  next: string | null;
};

const TYPES: Record<string, AuthCallbackKind> = {
  recovery: "recovery",
  signup: "signup",
  invite: "invite",
  magiclink: "magiclink",
};

/**
 * Parameters carried by the fragment.
 *
 * Two shapes reach this app: a bare parameter list (`#access_token=…&type=…`)
 * and the router's own fragment (`#/auth`), which only carries auth parameters
 * if a query string is appended to it (`#/auth?type=recovery`).
 */
function fragmentParams(): URLSearchParams {
  const raw = window.location.hash.replace(/^#/, "");
  if (!raw) return new URLSearchParams();
  const question = raw.indexOf("?");
  if (raw.startsWith("/")) {
    return question === -1 ? new URLSearchParams() : new URLSearchParams(raw.slice(question + 1));
  }
  return new URLSearchParams(raw);
}

function readCallback(): AuthCallback {
  if (typeof window === "undefined") {
    return { kind: "none", errorCode: null, errorDescription: null, next: null };
  }

  const fragment = fragmentParams();
  const search = new URLSearchParams(window.location.search);
  // The fragment is what the provider writes; the query is what our own
  // redirect adds. Let the provider win where both carry the same key.
  const read = (key: string) => fragment.get(key) ?? search.get(key);

  const next = search.get("next");
  const errorCode = read("error_code");
  const error = read("error");
  const errorDescription = read("error_description");

  if (error || errorCode || errorDescription) {
    return {
      kind: "error",
      errorCode: errorCode ?? error,
      errorDescription,
      next,
    };
  }

  const type = read("type");
  const known = type ? TYPES[type.toLowerCase()] : undefined;
  if (known) {
    return { kind: known, errorCode: null, errorDescription: null, next };
  }

  // A Google sign-in returns tokens with no `type`; a PKCE link returns `code`.
  if (read("access_token") || read("refresh_token")) {
    return { kind: "session", errorCode: null, errorDescription: null, next };
  }
  if (read("code")) {
    return { kind: "pkce", errorCode: null, errorDescription: null, next };
  }

  return { kind: "none", errorCode: null, errorDescription: null, next };
}

export const authCallback: AuthCallback = Object.freeze(readCallback());

/** True while the page is still resolving a link the learner arrived on. */
export function arrivedFromAuthLink(): boolean {
  return authCallback.kind !== "none" && authCallback.kind !== "error";
}

/** True when the learner opened a password-reset link. */
export function arrivedFromRecovery(): boolean {
  return authCallback.kind === "recovery";
}

/**
 * Whether the failed link was a password reset.
 *
 * The provider's error fragment does not say which kind of link it was, but
 * our own redirect carried `?next=recovery` for a reset, so the error comes
 * back with the same marker. It decides which email the learner is offered:
 * a new reset link, not a signup verification.
 */
export function isRecoveryLinkFailure(): boolean {
  return authCallback.kind === "error" && authCallback.next === "recovery";
}

/**
 * What to tell a learner whose link did not work.
 *
 * A provider link works once and then expires, so the useful next step is
 * always "send another one". The copy names that instead of asking the learner
 * to check a connection that is probably fine.
 */
export function callbackErrorMessage(): string | null {
  if (authCallback.kind !== "error") return null;
  const code = (authCallback.errorCode ?? "").toLowerCase();
  const description = (authCallback.errorDescription ?? "").toLowerCase();
  const expired = code.includes("otp_expired")
    || code.includes("expired")
    || description.includes("expired")
    || description.includes("invalid");
  if (isRecoveryLinkFailure()) {
    return expired
      ? "That reset link has expired, or it was already used — each one works once. Enter your email below and send yourself a new one."
      : "That reset link could not be opened. Enter your email below and send yourself a new one.";
  }
  if (expired) {
    return "That link has expired, or it was already used — each one works once. Enter your email below and send yourself a new link.";
  }
  if (code === "access_denied") {
    return "That link could not be opened. It may have been used already. Enter your email below and send yourself a new one.";
  }
  return "We could not open that link. Enter your email below and send yourself a new one.";
}
