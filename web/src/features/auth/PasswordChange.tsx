import { useState } from "react";
import { KeyRound, LoaderCircle } from "lucide-react";
import { useAuth } from "./AuthProvider";
import { supabase } from "./supabase";
import { PASSWORD_RULE, passwordSchema } from "./password-policy";
import "./password.css";

function passwordErrorMessage(error: unknown) {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  if (message.includes("invalid login credentials")) return "That current password is not right.";
  if (message.includes("rate limit") || message.includes("too many")) return "Too many attempts in a short time. Wait a little, then try again.";
  if (message.includes("weak password") || message.includes("password should")) return PASSWORD_RULE;
  return "We could not change your password. Check your connection and try again.";
}

/**
 * Change the password after proving the current one.
 *
 * Shared by the Settings screen and the classic learner-space Settings tab, so
 * the two surfaces cannot drift. `updateUser` alone would accept the change on
 * any live session; asking for the current password keeps a borrowed tab from
 * locking the owner out.
 */
export function PasswordChange() {
  const { user } = useAuth();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});

  // A Google-only account has no password to confirm. Asking for one would be
  // a dead end, so the form says how to set a password instead.
  const hasPasswordSignIn = user?.identities?.some((identity) => identity.provider === "email") ?? true;

  if (!user) return null;

  if (!hasPasswordSignIn) {
    return (
      <p className="password-note">
        This account signs in with Google, so there is no password to confirm. To add one, sign out and use
        "Forgot your password?" on the sign-in page with this email, then return here to change it.
      </p>
    );
  }

  function clearFeedback() {
    setNotice("");
    setErrors({});
  }

  async function changePassword() {
    if (!user?.email || busy) return;
    setNotice("");
    const nextErrors: Record<string, string> = {};
    const parsed = passwordSchema.safeParse(newPassword);
    if (!currentPassword) nextErrors.current = "Enter your current password.";
    if (!parsed.success) nextErrors.next = parsed.error.issues[0].message;
    if (parsed.success && confirmPassword !== newPassword) nextErrors.confirm = "The passwords do not match.";
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    if (!supabase) {
      setErrors({ form: "Account access is not configured on this site. Try again later or contact the site owner." });
      return;
    }
    setBusy(true);
    try {
      const { error: verifyError } = await supabase.auth.signInWithPassword({
        email: user.email,
        password: currentPassword,
      });
      if (verifyError) {
        setErrors({ current: passwordErrorMessage(verifyError) });
        return;
      }
      const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
      if (updateError) throw updateError;
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setNotice("Your password has been changed. Use the new one the next time you sign in.");
    } catch (error) {
      setErrors({ form: passwordErrorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="password-form"
      onSubmit={(event) => { event.preventDefault(); void changePassword(); }}
      noValidate
    >
      <label className="password-field">
        <span>Current password</span>
        <input
          id="password-current"
          name="current-password"
          type="password"
          autoComplete="current-password"
          value={currentPassword}
          onChange={(event) => { setCurrentPassword(event.target.value); clearFeedback(); }}
          aria-invalid={Boolean(errors.current)}
          aria-describedby={errors.current ? "password-current-error" : undefined}
          placeholder="Enter the password you use now"
        />
        {errors.current && <small className="password-error" id="password-current-error">{errors.current}</small>}
      </label>
      <label className="password-field">
        <span>New password</span>
        <input
          id="password-new"
          name="new-password"
          type="password"
          autoComplete="new-password"
          maxLength={72}
          value={newPassword}
          onChange={(event) => { setNewPassword(event.target.value); clearFeedback(); }}
          aria-invalid={Boolean(errors.next)}
          aria-describedby={errors.next ? "password-new-error" : "password-rule"}
          placeholder="Create a strong password"
        />
        {errors.next && <small className="password-error" id="password-new-error">{errors.next}</small>}
      </label>
      <label className="password-field">
        <span>Confirm new password</span>
        <input
          id="password-confirm"
          name="confirm-password"
          type="password"
          autoComplete="new-password"
          maxLength={72}
          value={confirmPassword}
          onChange={(event) => { setConfirmPassword(event.target.value); clearFeedback(); }}
          aria-invalid={Boolean(errors.confirm)}
          aria-describedby={errors.confirm ? "password-confirm-error" : undefined}
          placeholder="Enter the new password again"
        />
        {errors.confirm && <small className="password-error" id="password-confirm-error">{errors.confirm}</small>}
      </label>
      {errors.form && <p className="password-form-error" role="alert">{errors.form}</p>}
      {notice && <p className="password-notice" role="status">{notice}</p>}
      <div className="password-actions">
        <button className="password-submit" type="submit" disabled={busy}>
          {busy ? <LoaderCircle size={15} className="spin" /> : <KeyRound size={15} />}
          {busy ? "Changing password" : "Change password"}
        </button>
        <span id="password-rule">{PASSWORD_RULE}</span>
      </div>
    </form>
  );
}
