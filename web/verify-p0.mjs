import { chromium } from "playwright";

const BASE = "http://127.0.0.1:5173";
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";

const mk = (id, email) => ({
  access_token: "tok", refresh_token: "ref", token_type: "bearer", expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: { id, aud: "authenticated", role: "authenticated", email, app_metadata: {}, user_metadata: {}, created_at: "2026-10-01T10:00:00Z" },
});

const browser = await chromium.launch();
const results = [];
function check(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}

async function pageWithAuth({ userOk = true, userEmail = "l@example.com", uid = USER_A } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.route("**/api/**", (r) => r.fulfill({ status: 503, body: "offline" }));
  await page.route("**/rest/v1/**", (r) => {
    const u = r.request().url();
    return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(u.includes("/profiles")
      ? { display_name: null, experience: null, goals: null, retain_audio: false, purpose: null, practice_goal: null, focus_areas: [], preferences_updated_at: null, onboarding_done: true, app_settings: null }
      : []) });
  });
  await page.route("**/auth/v1/user**", (r) => r.fulfill({
    status: userOk ? 200 : 401,
    contentType: "application/json",
    body: JSON.stringify(userOk
      ? { id: uid, aud: "authenticated", role: "authenticated", email: userEmail, app_metadata: {}, user_metadata: {}, created_at: "2026-10-01T10:00:00Z" }
      : { message: "invalid" }),
  }));
  await page.route("**/auth/v1/token**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({}) }));
  return { ctx, page };
}

// === 1. Recovery link now opens the new-password form ===
{
  const { ctx, page } = await pageWithAuth({ uid: USER_A });
  await page.goto(BASE + "/#access_token=aaa&expires_in=3600&refresh_token=bbb&token_type=bearer&type=recovery", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const s = await page.evaluate(() => ({
    hash: location.hash,
    recoveryField: Boolean(document.querySelector("#auth-new-password")),
    heading: document.querySelector("#auth-heading")?.textContent?.trim(),
  }));
  check("Recovery link opens the set-new-password form", s.recoveryField === true, JSON.stringify(s));
  await page.screenshot({ path: "/tmp/v-recovery.png", fullPage: false });
  await ctx.close();
}

// === 2. Recovery via ?type=recovery#/auth also works ===
{
  const { ctx, page } = await pageWithAuth({ uid: USER_A });
  await page.goto(BASE + "/?type=recovery#/auth", { waitUntil: "networkidle" });
  await page.waitForTimeout(2000);
  const s = await page.evaluate(() => ({ recoveryField: Boolean(document.querySelector("#auth-new-password")) }));
  check("?type=recovery#/auth reaches the form", s.recoveryField === true, JSON.stringify(s));
  await ctx.close();
}

// === 3. Expired link is announced, not silent ===
{
  const { ctx, page } = await pageWithAuth({ uid: USER_B });
  await page.goto(BASE + "/?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const s = await page.evaluate(() => ({
    hash: location.hash,
    search: location.search,
    alerts: [...document.querySelectorAll("[role=alert]")].map((e) => e.textContent.trim()),
    hasResend: [...document.querySelectorAll("button")].some((b) => /Email me a new link/i.test(b.textContent)),
  }));
  check("Expired link shows a message", s.alerts.some((a) => /expired/i.test(a)), JSON.stringify(s.alerts));
  check("Expired link lands on the sign-in form", s.hash === "#/auth", s.hash);
  check("Expired link offers a resend", s.hasResend === true);
  check("Error params are scrubbed from the URL", s.search === "", s.search);
  await page.screenshot({ path: "/tmp/v-expired.png", fullPage: false });
  await ctx.close();
}

// === 3b. An expired reset link offers a new reset, not a verification ===
{
  const { ctx, page } = await pageWithAuth({ uid: USER_B });
  let resetRequested = false;
  await page.route("**/auth/v1/recover**", (r) => {
    resetRequested = true;
    r.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  await page.goto(BASE + "/?next=recovery#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired", { waitUntil: "networkidle" });
  await page.waitForTimeout(2200);
  const alerts = await page.evaluate(() => [...document.querySelectorAll("[role=alert]")].map((e) => e.textContent.trim()));
  check("Expired reset link is named as a reset", alerts.some((a) => /reset link/i.test(a)), JSON.stringify(alerts));
  await page.fill("#auth-email", "b@example.com");
  await page.getByRole("button", { name: /Send a new reset link/i }).click();
  await page.waitForTimeout(1200);
  const notice = await page.evaluate(() => [...document.querySelectorAll("[role=status]")].map((e) => e.textContent.trim()));
  check("The action sends a reset link, not a verification", resetRequested === true && notice.some((n) => /reset link/i.test(n)), JSON.stringify(notice));
  await ctx.close();
}

// === 3c. An unconfirmed sign-in offers the resend the copy promises ===
{
  const { ctx, page } = await pageWithAuth({ uid: USER_B });
  await page.route("**/auth/v1/token**", (r) => r.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ code: "email_not_confirmed", message: "Email not confirmed" }) }));
  await page.route("**/auth/v1/resend**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.goto(BASE + "/#/auth", { waitUntil: "networkidle" });
  await page.fill("#auth-email", "b@example.com");
  await page.fill("#auth-password", "CorrectHorse123");
  await page.getByRole("button", { name: /Sign in to Verdict/i }).click();
  await page.waitForTimeout(1200);
  const alerts = await page.evaluate(() => [...document.querySelectorAll("[role=alert]")].map((e) => e.textContent.trim()));
  const resend = await page.getByRole("button", { name: /Email me a new link/i }).count();
  check("Unconfirmed sign-in explains the resend", alerts.some((a) => /send a new one below/i.test(a)), JSON.stringify(alerts));
  check("Unconfirmed sign-in shows the resend control", resend === 1);
  await ctx.close();
}

// === 4. Sign out clears the previous learner's round ===
{
  const { ctx, page } = await pageWithAuth({ uid: USER_B, userEmail: "b@example.com" });
  await page.route("**/auth/v1/logout**", (r) => r.fulfill({ status: 204, body: "" }));
  await page.addInitScript(([session, settingsKey, snap]) => {
    window.localStorage.setItem("sb-sumxaudhtxtiszgxniqr-auth-token", session);
    window.localStorage.setItem(settingsKey, JSON.stringify({ adaptiveTactics: true, usePracticeHistory: true, streamReplies: true, replyLength: "standard", theme: "new", model: "qwen3.5:4b" }));
    if (snap) window.sessionStorage.setItem("verdict-arena-snapshot", snap);
  }, [
    JSON.stringify(mk(USER_B, "b@example.com")),
    `verdict-app-settings-v1-${USER_B}`,
    JSON.stringify({
      messages: [
        { id: "m1", speaker: "learner", content: "SECRET-A my father lost his job and I froze in the final." },
        { id: "m2", speaker: "opponent", content: "A reply." },
      ],
      draft: "SECRET-A draft", secondsLeft: 200, duration: 5,
      topicChoice: "Should schools ban phones?", customTopic: "",
      position: "for", persona: "skeptic", difficulty: "challenge",
      sessionId: 7, startedAt: Date.now() - 60000, recordId: null,
      continuation: false, continuedHistoryCount: 0, ownerId: USER_A, savedAt: Date.now(),
    }),
  ]);

  await page.goto(BASE + "/", { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const home = await page.evaluate(() => ({
    offersResume: /REHEARSAL IN PROGRESS/i.test(document.body.innerText),
    snapshotGone: !window.sessionStorage.getItem("verdict-arena-snapshot"),
  }));
  check("A round owned by another account is never offered", home.offersResume === false, JSON.stringify(home));
  check("The foreign snapshot is discarded on load", home.snapshotGone === true);
  await ctx.close();
}

// === 5. Sign out clears this learner's own snapshot ===
{
  const { ctx, page } = await pageWithAuth({ uid: USER_B, userEmail: "b@example.com" });
  await page.route("**/auth/v1/logout**", (r) => r.fulfill({ status: 204, body: "" }));
  await page.addInitScript(([session, settingsKey]) => {
    window.localStorage.setItem("sb-sumxaudhtxtiszgxniqr-auth-token", session);
    window.localStorage.setItem(settingsKey, JSON.stringify({ adaptiveTactics: true, usePracticeHistory: true, streamReplies: true, replyLength: "standard", theme: "new", model: "qwen3.5:4b" }));
  }, [JSON.stringify(mk(USER_B, "b@example.com")), `verdict-app-settings-v1-${USER_B}`]);

  await page.goto(BASE + "/", { waitUntil: "networkidle" });
  await page.waitForTimeout(2200);
  // Seed an owned snapshot, then sign out through Settings.
  await page.evaluate((uid) => {
    window.sessionStorage.setItem("verdict-arena-snapshot", JSON.stringify({
      messages: [{ id: "m1", speaker: "learner", content: "MY OWN ROUND" }],
      draft: "d", secondsLeft: 100, duration: 5, topicChoice: "T", customTopic: "",
      position: "for", persona: "skeptic", difficulty: "challenge",
      sessionId: 1, startedAt: Date.now(), recordId: null, ownerId: uid, savedAt: Date.now(),
    }));
  }, USER_B);
  await page.evaluate(() => { location.hash = "#/settings"; });
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: /^Sign out$/ }).click();
  await page.waitForTimeout(2000);
  const after = await page.evaluate(() => ({
    hash: location.hash,
    snapshotGone: !window.sessionStorage.getItem("verdict-arena-snapshot"),
  }));
  check("Signing out clears the learner's own round", after.snapshotGone === true, JSON.stringify(after));
  await ctx.close();
}

// === 6. Password reset email redirects to the recovery route ===
{
  const { ctx, page } = await pageWithAuth({ uid: USER_B });
  let resetBody = null;
  await page.route("**/auth/v1/recover**", async (r) => {
    // supabase-js sends redirect_to as a query parameter, not a body field.
    resetBody = { body: r.request().postDataJSON(), url: r.request().url() };
    r.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  await page.goto(BASE + "/?x=1#/auth", { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.getByRole("button", { name: /Log in/i }).first().click().catch(() => {});
  await page.waitForTimeout(500);
  await page.fill("#auth-email", "b@example.com");
  await page.getByRole("button", { name: /Forgot your password/i }).click();
  await page.waitForTimeout(1500);
  const redirectUrl = new URL(resetBody?.url ?? "http://invalid").searchParams.get("redirect_to") ?? "";
  check("Reset email redirects to the recovery route", redirectUrl.includes("next=recovery"), redirectUrl || JSON.stringify(resetBody));
  await ctx.close();
}

// === 7. Verification resend works and is announced ===
{
  const { ctx, page } = await pageWithAuth({ uid: USER_B });
  await page.route("**/auth/v1/resend**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.goto(BASE + "/?error=access_denied&error_code=otp_expired&error_description=expired", { waitUntil: "networkidle" });
  await page.waitForTimeout(2200);
  await page.fill("#auth-email", "b@example.com");
  await page.getByRole("button", { name: /Email me a new link/i }).click();
  await page.waitForTimeout(1200);
  const s = await page.evaluate(() => ({
    notices: [...document.querySelectorAll("[role=status]")].map((e) => e.textContent.trim()),
    linkErrorCleared: ![...document.querySelectorAll("[role=alert]")].some((e) => /expired/i.test(e.textContent)),
  }));
  check("Resend confirms a new link was sent", s.notices.some((n) => /new verification link/i.test(n)), JSON.stringify(s.notices));
  check("Resend clears the expired warning", s.linkErrorCleared === true);
  await ctx.close();
}

// === 8. Provider policy errors no longer blame the network ===
{
  const { ctx, page } = await pageWithAuth({ uid: USER_B });
  await page.route("**/auth/v1/signup**", (r) => r.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ code: "signup_disabled", message: "Signups not allowed for this instance" }) }));
  await page.goto(BASE + "/?x=1#/auth", { waitUntil: "networkidle" });
  await page.waitForTimeout(1000);
  await page.getByRole("button", { name: /Create account/i }).first().click();
  await page.waitForTimeout(500);
  await page.fill("#auth-email", "n@example.com");
  await page.fill("#auth-password", "CorrectHorse123");
  await page.fill("#auth-confirmation", "CorrectHorse123");
  await page.getByRole("button", { name: /Create learner account/i }).click();
  await page.waitForTimeout(1500);
  const s = await page.evaluate(() => [...document.querySelectorAll("[role=alert]")].map((e) => e.textContent.trim()));
  check("Signup-disabled is named, not blamed on the connection", s.some((t) => /not being accepted/i.test(t)), JSON.stringify(s));
  await ctx.close();
}

// === 9. Settings changes the password after confirming the current one ===
{
  const account = mk(USER_B, "b@example.com");
  account.user.identities = [{ provider: "email" }];
  const { ctx, page } = await pageWithAuth({ uid: USER_B, userEmail: "b@example.com" });
  let tokenBody = null;
  let updateBody = null;
  await page.route("**/auth/v1/token**", (r) => {
    tokenBody = r.request().postDataJSON();
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(account) });
  });
  await page.route("**/auth/v1/user**", (r) => {
    if (r.request().method() === "PUT") updateBody = r.request().postDataJSON();
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(account.user) });
  });
  await page.addInitScript(([session, settingsKey]) => {
    window.localStorage.setItem("sb-sumxaudhtxtiszgxniqr-auth-token", session);
    window.localStorage.setItem(settingsKey, JSON.stringify({ adaptiveTactics: true, usePracticeHistory: true, streamReplies: true, replyLength: "standard", theme: "new", model: "qwen3.5:4b" }));
  }, [JSON.stringify(account), `verdict-app-settings-v1-${USER_B}`]);

  await page.goto(BASE + "/#/settings", { waitUntil: "networkidle" });
  await page.waitForTimeout(1800);
  await page.fill("#password-current", "OldPassword123");
  await page.fill("#password-new", "NewPassword456");
  await page.fill("#password-confirm", "NewPassword456");
  await page.getByRole("button", { name: /^Change password$/ }).click();
  await page.waitForTimeout(1500);
  const s = await page.evaluate(() => ({
    notices: [...document.querySelectorAll("[role=status]")].map((e) => e.textContent.trim()),
    alerts: [...document.querySelectorAll("[role=alert]")].map((e) => e.textContent.trim()),
    cleared: document.querySelector("#password-new")?.value === "",
  }));
  check("Changing a password confirms the current one first", tokenBody?.password === "OldPassword123", JSON.stringify(tokenBody));
  check("The new password is sent to the account", updateBody?.password === "NewPassword456", JSON.stringify(updateBody));
  check("A changed password is confirmed and the form cleared", s.notices.some((n) => /password has been changed/i.test(n)) && s.cleared === true, JSON.stringify(s));
  await ctx.close();
}

// === 10. A wrong current password stops the change ===
{
  const account = mk(USER_B, "b@example.com");
  account.user.identities = [{ provider: "email" }];
  const { ctx, page } = await pageWithAuth({ uid: USER_B, userEmail: "b@example.com" });
  await page.route("**/auth/v1/token**", (r) => r.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ code: "invalid_credentials", message: "Invalid login credentials" }) }));
  await page.addInitScript(([session, settingsKey]) => {
    window.localStorage.setItem("sb-sumxaudhtxtiszgxniqr-auth-token", session);
    window.localStorage.setItem(settingsKey, JSON.stringify({ adaptiveTactics: true, usePracticeHistory: true, streamReplies: true, replyLength: "standard", theme: "new", model: "qwen3.5:4b" }));
  }, [JSON.stringify(account), `verdict-app-settings-v1-${USER_B}`]);

  await page.goto(BASE + "/#/settings", { waitUntil: "networkidle" });
  await page.waitForTimeout(1800);
  await page.fill("#password-current", "WrongPassword123");
  await page.fill("#password-new", "NewPassword456");
  await page.fill("#password-confirm", "NewPassword456");
  await page.getByRole("button", { name: /^Change password$/ }).click();
  await page.waitForTimeout(1500);
  const failure = await page.evaluate(() => ({
    error: document.querySelector("#password-current-error")?.textContent?.trim() ?? "",
    invalid: document.querySelector("#password-current")?.getAttribute("aria-invalid"),
    formError: [...document.querySelectorAll("[role=alert]")].map((e) => e.textContent.trim()),
  }));
  check(
    "A wrong current password is named",
    /current password is not right/i.test(failure.error) && failure.invalid === "true",
    JSON.stringify(failure),
  );
  await ctx.close();
}

console.log("\n=== SUMMARY ===");
const failed = results.filter((r) => !r.pass);
console.log(`${results.length - failed.length}/${results.length} passed`);
if (failed.length) console.log("FAILED: " + failed.map((f) => f.name).join(", "));
await browser.close();
