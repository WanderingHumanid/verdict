import { z } from "zod";
import { useEffect, useState, type FormEvent } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, ArrowRight, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { supabase, supabaseConfigured } from "./supabase";
import "./auth.css";

type AuthMode = "sign-in" | "sign-up";

const emailSchema = z.string().trim().min(1, "Enter your email address.").max(254, "Email addresses must be 254 characters or fewer.").email("Enter a valid email address.");
const passwordSchema = z.string()
  .min(12, "Use at least 12 characters.")
  .max(72, "Use 72 characters or fewer.")
  .regex(/[a-z]/, "Add a lowercase letter.")
  .regex(/[A-Z]/, "Add an uppercase letter.")
  .regex(/[0-9]/, "Add a number.");

/**
 * Where a password-reset email should land.
 *
 * The reset link has to come back to a route that opens the new-password form.
 * Sending it to the bare origin dropped the learner on the public page with
 * their session restored and no way to set a password.
 */
function resetRedirectTo(base: string) {
  try {
    const url = new URL(base);
    url.searchParams.set("next", "recovery");
    return url.toString();
  } catch {
    return base;
  }
}

function authErrorText(error: unknown) {
  if (!(error instanceof Error)) return "unknown";
  // Supabase puts the useful reason in `code` when the message is generic:
  // "Signups not allowed for this instance" carries `signup_disabled`.
  const code = "code" in error && typeof error.code === "string" ? ` ${error.code}` : "";
  return `${error.message}${code}`;
}

function getAuthMessage(error: unknown) {
  const normalized = authErrorText(error).toLowerCase();
  if (normalized.includes("invalid login credentials")) return "That email and password do not match. Check them and try again.";
  if (normalized.includes("email not confirmed")) return "Verify your email from the link we sent, then sign in. If it never arrived, send a new one below.";
  if (normalized.includes("already registered") || normalized.includes("already been registered") || normalized.includes("user_already_exists")) return "If this email already has an account, sign in instead. You can also check your inbox for a verification link.";
  if (normalized.includes("rate limit") || normalized.includes("too many requests") || normalized.includes("over_email_send_rate_limit")) return "Too many attempts in a short time. Wait a little, then try again.";
  // A provider policy is not a connection problem, and telling the learner to
  // check their network sends them retrying something that cannot succeed.
  if ((normalized.includes("signup") && normalized.includes("disabled")) || normalized.includes("signups not allowed")) return "New accounts are not being accepted on this site right now.";
  if (normalized.includes("weak password") || normalized.includes("password should")) return "That password was rejected. Use at least 12 characters with an uppercase letter, a lowercase letter, and a number.";
  if (normalized.includes("unable to validate email") || normalized.includes("invalid email")) return "That email address was rejected. Check it and try again.";
  return "We could not complete that request. Check your connection and try again.";
}

function GoogleMark() {
  return (
    <svg className="google-mark" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#4285F4" d="M43.6 24.5c0-1.5-.1-3-.4-4.4H24v8.3h11a9.4 9.4 0 0 1-4.1 6.1v5.1h6.7c3.9-3.6 6-8.9 6-15.1Z" />
      <path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.9l-6.7-5.1c-1.8 1.2-4 2-6.8 2-5.2 0-9.6-3.5-11.2-8.2H5.9v5.3A20 20 0 0 0 24 44Z" />
      <path fill="#FBBC05" d="M12.8 27.8a12 12 0 0 1 0-7.6v-5.3H5.9a20 20 0 0 0 0 18.2l6.9-5.3Z" />
      <path fill="#EA4335" d="M24 12c3 0 5.7 1.1 7.8 3.1l5.9-5.9C34.1 5.9 29.5 4 24 4A20 20 0 0 0 5.9 14.9l6.9 5.3c1.6-4.7 6-8.2 11.2-8.2Z" />
    </svg>
  );
}

export function AuthView({
  purpose,
  initialMode = "sign-in",
  initialRecovering = false,
  initialLinkError = null,
  initialLinkKind = "verification",
  redirectTo,
  onRecoveryChange,
  onBack,
}: {
  purpose?: "voice" | null;
  initialMode?: AuthMode;
  initialRecovering?: boolean;
  initialLinkError?: string | null;
  /** Which email a failed link should offer to send again. */
  initialLinkKind?: "recovery" | "verification";
  redirectTo: string;
  onRecoveryChange: (recovering: boolean) => void;
  onBack: () => void;
}) {
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [recovering, setRecovering] = useState(initialRecovering);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [visiblePassword, setVisiblePassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  // The reason a provider link did not open. It explains the arrival, so it
  // clears once the learner starts working in the form.
  const [linkError, setLinkError] = useState(initialLinkError ?? "");
  // Set when sign-in failed because the address was never confirmed: the
  // error copy promises a resend, so the control has to be there.
  const [needsVerification, setNeedsVerification] = useState(false);
  const [notice, setNotice] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    const emailResult = emailSchema.safeParse(email);
    const passwordResult = mode === "sign-up"
      ? passwordSchema.safeParse(password)
      : z.string().min(1, "Enter your password.").safeParse(password);
    const validEmail = emailResult.success ? emailResult.data : "";
    const validPassword = passwordResult.success ? passwordResult.data : "";
    const nextErrors: Record<string, string> = {};

    if (!emailResult.success) nextErrors.email = emailResult.error.issues[0].message;
    if (!passwordResult.success) nextErrors.password = passwordResult.error.issues[0].message;
    if (mode === "sign-up" && passwordResult.success && confirmation !== password) {
      nextErrors.confirmation = "The passwords do not match.";
    }
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    if (!supabase) {
      setError("Account access is not configured on this site. Try again later or contact the site owner.");
      return;
    }

    setSubmitting(true);
    try {
      if (mode === "sign-up") {
        const { data, error: authError } = await supabase.auth.signUp({
          email: validEmail,
          password: validPassword,
          options: { emailRedirectTo: redirectTo },
        });
        if (authError) throw authError;
        if (!data.session) {
          setNotice("Check your inbox for a verification link. After you confirm your email, return here to sign in.");
          setMode("sign-in");
          setPassword("");
          setConfirmation("");
        }
      } else {
        const { error: authError } = await supabase.auth.signInWithPassword({
          email: validEmail,
          password: validPassword,
        });
        if (authError) throw authError;
      }
    } catch (authError) {
      const text = authErrorText(authError).toLowerCase();
      setError(getAuthMessage(authError));
      setNeedsVerification(/email[_ ]not[_ ]confirmed/.test(text));
    } finally {
      setSubmitting(false);
    }
  }

  async function continueWithGoogle() {
    setError("");
    setNotice("");
    if (!supabase) {
      setError("Account access is not configured on this site. Try again later or contact the site owner.");
      return;
    }
    setSubmitting(true);
    try {
      const { error: authError } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo },
      });
      if (authError) throw authError;
    } catch (authError) {
      setError(getAuthMessage(authError));
      setSubmitting(false);
    }
  }

  useEffect(() => {
    if (!supabase) return;
    // supabase-js resolves the recovery token while the app is booting, so the
    // PASSWORD_RECOVERY event can fire before this form has mounted. The
    // `initialRecovering` prop covers that case; this listener covers the one
    // where the form is already on screen.
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY") {
        setRecovering(true);
        onRecoveryChange(true);
        setLinkError("");
        setError("");
        setNotice("");
      }
    });
    return () => {
      data.subscription.unsubscribe();
    };
  }, [onRecoveryChange]);

  async function submitRecovery(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    const passwordResult = passwordSchema.safeParse(password);
    const nextErrors: Record<string, string> = {};
    if (!passwordResult.success) nextErrors.password = passwordResult.error.issues[0].message;
    if (passwordResult.success && confirmation !== password) {
      nextErrors.confirmation = "The passwords do not match.";
    }
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0 || !supabase) return;
    setSubmitting(true);
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) throw updateError;
      setNotice("Password updated. Sign in with your new password.");
      setRecovering(false);
      onRecoveryChange(false);
      setMode("sign-in");
      setPassword("");
      setConfirmation("");
    } catch (authError) {
      setError(getAuthMessage(authError));
    } finally {
      setSubmitting(false);
    }
  }

  function changeMode(nextMode: AuthMode) {
    setMode(nextMode);
    setError("");
    setLinkError("");
    setNeedsVerification(false);
    setNotice("");
    setFieldErrors({});
    setPassword("");
    setConfirmation("");
  }

  async function sendReset() {
    setError("");
    setLinkError("");
    setNotice("");
    const parsed = emailSchema.safeParse(email);
    if (!parsed.success) {
      setFieldErrors({ email: parsed.error.issues[0].message });
      return;
    }
    if (!supabase) {
      setError("Account access is not configured on this site. Try again later or contact the site owner.");
      return;
    }
    setSubmitting(true);
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(parsed.data, {
        // Recovery is landed on a dedicated route so the new-password form is
        // the destination rather than a page the learner has to go looking for.
        redirectTo: resetRedirectTo(redirectTo),
      });
      if (resetError) throw resetError;
      setNotice("Check your inbox for a password reset link. It opens straight into a page where you choose a new password.");
    } catch (authError) {
      setError(getAuthMessage(authError));
    } finally {
      setSubmitting(false);
    }
  }

  /**
   * Ask for a fresh verification email.
   *
   * An expired confirmation link is otherwise a dead end: the account exists,
   * the learner cannot confirm it, and no control in the form offered a way
   * forward. Resending is that way forward.
   */
  async function resendVerification() {
    setError("");
    setNotice("");
    const parsed = emailSchema.safeParse(email);
    if (!parsed.success) {
      setFieldErrors({ email: parsed.error.issues[0].message });
      return;
    }
    if (!supabase) {
      setError("Account access is not configured on this site. Try again later or contact the site owner.");
      return;
    }
    setSubmitting(true);
    try {
      // The overload that names an address takes no redirect option; sending
      // both is a type error, and the provider rejects the request.
      const { error: resendError } = await supabase.auth.resend({
        type: "signup",
        email: parsed.data,
      });
      if (resendError) throw resendError;
      setLinkError("");
      setNeedsVerification(false);
      setNotice("A new verification link is on its way. It replaces the old one, so use the newest email.");
    } catch (authError) {
      setError(getAuthMessage(authError));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-welcome">
        <button className="auth-back" type="button" onClick={onBack}><ArrowLeft size={15} /> Back to overview</button>
        <h1>Make your case.<br /><em>Keep your progress.</em></h1>
        <p>{purpose === "voice"
          ? "Sign in to continue this rehearsal in the voice room."
          : "Create an account to start a rehearsal and keep your debates, reviews, and practice plan together."}</p>
      </section>

      <section className="auth-workspace" aria-labelledby="auth-heading">
        {recovering ? (
          <>
            <div className="auth-form-head">
              <h2 id="auth-heading">Set a new password.</h2>
              <p>Choose a 12+ character password with uppercase, lowercase, and a number.</p>
            </div>
            <form className="auth-form" onSubmit={(event) => void submitRecovery(event)} noValidate>
              <label htmlFor="auth-new-password">New password</label>
              <input
                id="auth-new-password"
                type={visiblePassword ? "text" : "password"}
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                aria-invalid={Boolean(fieldErrors.password)}
                placeholder="Create a strong password"
              />
              {fieldErrors.password && <span className="auth-field-error">{fieldErrors.password}</span>}
              <label htmlFor="auth-new-confirmation">Confirm new password</label>
              <input
                id="auth-new-confirmation"
                type={visiblePassword ? "text" : "password"}
                autoComplete="new-password"
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
                placeholder="Enter your password again"
              />
              {fieldErrors.confirmation && <span className="auth-field-error">{fieldErrors.confirmation}</span>}
              {error && <div className="auth-feedback is-error" role="alert">{error}</div>}
              {notice && <div className="auth-feedback is-success" role="status">{notice}</div>}
              <button className="auth-submit" type="submit" disabled={submitting}>
                {submitting ? "Updating..." : "Update password"}
                {!submitting && <ArrowRight size={16} />}
              </button>
            </form>
          </>
        ) : (
          <>
        <div className="auth-form-head">
          <div className="auth-tabs" role="group" aria-label="Account access">
            <button type="button" className={mode === "sign-in" ? "active" : ""} onClick={() => changeMode("sign-in")} aria-pressed={mode === "sign-in"}>Sign in{mode === "sign-in" && <motion.span layoutId="auth-tab-ink" className="auth-tab-ink" transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }} />}</button>
            <button type="button" className={mode === "sign-up" ? "active" : ""} onClick={() => changeMode("sign-up")} aria-pressed={mode === "sign-up"}>Create account{mode === "sign-up" && <motion.span layoutId="auth-tab-ink" className="auth-tab-ink" transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }} />}</button>
          </div>
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={mode}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            >
              <h2 id="auth-heading">{mode === "sign-in" ? "Welcome back." : "Create your account."}</h2>
            </motion.div>
          </AnimatePresence>
        </div>

        <button className="auth-google-button" type="button" onClick={() => void continueWithGoogle()} disabled={submitting || !supabase}>
          {submitting ? <LoaderCircle className="spin" size={16} /> : <GoogleMark />}
          Continue with Google
        </button>
        <div className="auth-divider"><span>OR USE YOUR EMAIL</span></div>

        <form className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
          <label htmlFor="auth-email">Email address</label>
          <input
            id="auth-email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            aria-invalid={Boolean(fieldErrors.email)}
            aria-describedby={fieldErrors.email ? "auth-email-error" : undefined}
            placeholder="you@example.com"
          />
          {fieldErrors.email && <span className="auth-field-error" id="auth-email-error">{fieldErrors.email}</span>}

          <div className="auth-password-label"><label htmlFor="auth-password">Password</label>{mode === "sign-up" && <span>12+ characters</span>}</div>
          <div className="auth-password-field">
            <input
              id="auth-password"
              type={visiblePassword ? "text" : "password"}
              autoComplete={mode === "sign-in" ? "current-password" : "new-password"}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={fieldErrors.password ? "auth-password-error" : undefined}
              placeholder={mode === "sign-in" ? "Enter your password" : "Create a strong password"}
            />
            <button type="button" className="auth-password-toggle" aria-label={visiblePassword ? "Hide password" : "Show password"} onClick={() => setVisiblePassword((visible) => !visible)}>
              {visiblePassword ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
          {fieldErrors.password && <span className="auth-field-error" id="auth-password-error">{fieldErrors.password}</span>}

          <AnimatePresence initial={false}>
            {mode === "sign-up" && (
              <motion.div
                key="confirm"
                className="auth-confirm-wrap"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
                style={{ overflow: "hidden" }}
              >
                <label htmlFor="auth-confirmation">Confirm password</label>
                <input
                  id="auth-confirmation"
                  type={visiblePassword ? "text" : "password"}
                  autoComplete="new-password"
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                  aria-invalid={Boolean(fieldErrors.confirmation)}
                  aria-describedby={fieldErrors.confirmation ? "auth-confirmation-error" : undefined}
                  placeholder="Enter your password again"
                />
                {fieldErrors.confirmation && <span className="auth-field-error" id="auth-confirmation-error">{fieldErrors.confirmation}</span>}
              </motion.div>
            )}
          </AnimatePresence>

          {linkError && (
            <div className="auth-feedback is-warning" role="alert">
              <span>{linkError}</span>
              <button
                className="auth-feedback-action"
                type="button"
                onClick={() => void (initialLinkKind === "recovery" ? sendReset() : resendVerification())}
                disabled={submitting || !supabase}
              >
                {initialLinkKind === "recovery" ? "Send a new reset link" : "Email me a new link"}
              </button>
            </div>
          )}
          {error && (
            <div className="auth-feedback is-error" role="alert">
              <span>{error}</span>
              {needsVerification && (
                <button className="auth-feedback-action" type="button" onClick={() => void resendVerification()} disabled={submitting || !supabase}>
                  Email me a new link
                </button>
              )}
            </div>
          )}
          {notice && <div className="auth-feedback is-success" role="status">{notice}</div>}
          {!supabaseConfigured && (
            <div className="auth-config-note" role="status">Account access is not configured on this site. Debate and Analysis stay locked until the site owner connects authentication.</div>
          )}
          <button className="auth-submit" type="submit" disabled={submitting || !supabase}>
            {submitting ? <LoaderCircle className="spin" size={16} /> : null}
            <AnimatePresence mode="wait" initial={false}>
              <motion.span
                key={submitting ? "busy" : mode}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16 }}
              >
                {submitting ? "Connecting..." : mode === "sign-in" ? "Sign in to Verdict" : "Create learner account"}
              </motion.span>
            </AnimatePresence>
            {!submitting && <ArrowRight size={16} />}
          </button>
          <AnimatePresence initial={false}>
            {mode === "sign-in" && (
              <motion.div
                key="reset"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
                style={{ overflow: "hidden" }}
              >
                <button className="auth-text-link" type="button" onClick={() => void sendReset()} disabled={submitting}>
                  Forgot your password? Send a reset link
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </form>
          </>
        )}

        <p className="auth-privacy">Passwords are handled by Supabase Auth. Verdict never sees or stores them.</p>
      </section>
    </main>
  );
}
