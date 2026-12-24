// Run against the Playwright fixture build served on port 4173.
import { chromium } from "playwright";

const BASE = "http://127.0.0.1:4173";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const STORAGE_KEY = "sb-test-auth-token";
const SETTINGS_KEY = `verdict-app-settings-v1-${USER_ID}`;

const APP_SETTINGS = {
  adaptiveTactics: true,
  usePracticeHistory: true,
  streamReplies: true,
  replyLength: "standard",
  theme: "classic",
  model: "qwen3.5:4b",
};

const PROFILE = {
  user_id: USER_ID,
  display_name: "Existing Learner",
  experience: "developing",
  goals: "Original goal",
  retain_audio: false,
  purpose: "school",
  practice_goal: "structure",
  focus_areas: ["argument"],
  preferences_updated_at: "2026-10-01T00:00:00Z",
  onboarding_done: true,
  app_settings: APP_SETTINGS,
};

const session = {
  access_token: "tok", refresh_token: "ref", token_type: "bearer", expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: {
    id: USER_ID, aud: "authenticated", role: "authenticated", email: "a@example.com",
    app_metadata: {}, user_metadata: {}, created_at: "2026-10-01T10:00:00Z",
    identities: [{ provider: "email" }],
  },
};

const browser = await chromium.launch();
const results = [];
function check(name, pass, detail) {
  results.push({ name, pass });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}

async function openAccount({ profileStatus = 200 } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const writes = [];
  await page.route("**/api/**", (r) => r.fulfill({ json: { status: "ready", model_available: true, laya_available: false } }));
  await page.route("**/storage/v1/**", (r) => r.fulfill({ json: [] }));
  await page.route("**/rest/v1/**", (route) => {
    const request = route.request();
    const table = new URL(request.url()).pathname.split("/").pop();
    if (request.method() === "GET") {
      if (table === "profiles") {
        return route.fulfill({ status: profileStatus, contentType: "application/json", body: JSON.stringify(profileStatus === 200 ? PROFILE : { message: "boom" }) });
      }
      if (table === "debate_analyses") return route.fulfill({ json: null });
      return route.fulfill({ json: [] });
    }
    if (table === "profiles") {
      writes.push(request.postDataJSON());
      return route.fulfill({ status: 201, json: {} });
    }
    return route.fulfill({ status: 204, body: "" });
  });
  await page.route("**/auth/v1/**", (route) => {
    if (route.request().url().endsWith("/user")) {
      return route.fulfill({ json: session.user });
    }
    return route.fulfill({ json: {} });
  });
  await page.addInitScript(([key, value, settingsKey, settings]) => {
    window.localStorage.setItem(key, value);
    window.localStorage.setItem(settingsKey, settings);
  }, [STORAGE_KEY, JSON.stringify(session), SETTINGS_KEY, JSON.stringify(APP_SETTINGS)]);

  await page.goto(BASE + "/#/account", { waitUntil: "networkidle" });
  await page.waitForTimeout(1800);
  await page.getByRole("tab", { name: "Settings" }).click();
  await page.waitForTimeout(700);
  return { ctx, page, writes };
}

// === 1. Saving the room then the coach settings keeps both ===
{
  const { ctx, page, writes } = await openAccount();
  await page.fill("#profile-name", "Classic Ada");
  await page.selectOption("#profile-experience", "confident");
  await page.fill("#profile-goals", "Win the school final.");
  await page.getByRole("radio", { name: /Competitions and MUN/ }).click();
  await page.getByRole("radio", { name: /Hold my nerve/ }).click();
  await page.getByRole("button", { name: "Save your room" }).click();
  await page.waitForTimeout(1200);
  const roomWrite = writes[0] ?? {};
  check("Classic settings save the profile and room", roomWrite.display_name === "Classic Ada" && roomWrite.experience === "confident" && roomWrite.purpose === "competition" && roomWrite.practice_goal === "nerves", JSON.stringify(roomWrite));

  await page.getByRole("checkbox", { name: "Use adaptive debate moves" }).uncheck();
  await page.getByRole("radio", { name: /^Short/ }).click();
  await page.getByRole("button", { name: "Save app settings" }).click();
  await page.waitForTimeout(1200);
  const appWrite = writes[1] ?? {};
  check("The coach save keeps the room answers", appWrite.purpose === "competition" && appWrite.practice_goal === "nerves" && appWrite.display_name === "Classic Ada", JSON.stringify(appWrite));
  check("The coach save writes the new choices", appWrite.app_settings?.adaptiveTactics === false && appWrite.app_settings?.replyLength === "concise", JSON.stringify(appWrite.app_settings));
  await ctx.close();
}

// === 2. A failed profile read disables both classic save buttons ===
{
  const { ctx, page, writes } = await openAccount({ profileStatus: 500 });
  const state = await page.evaluate(() => ({
    warning: [...document.querySelectorAll("[role=status]")].some((e) => /did not load/i.test(e.textContent)),
    roomDisabled: [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Save your room"))?.disabled,
    appDisabled: [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Save app settings"))?.disabled,
  }));
  check("A failed classic read warns", state.warning === true, JSON.stringify(state));
  check("A failed classic read disables both saves", state.roomDisabled === true && state.appDisabled === true, JSON.stringify(state));
  check("A failed classic read writes nothing", writes.length === 0, String(writes.length));
  await ctx.close();
}

// === 3. The classic tab can change the password too ===
{
  const { ctx, page } = await openAccount();
  let tokenBody = null;
  let updateBody = null;
  await page.route("**/auth/v1/token**", (r) => {
    tokenBody = r.request().postDataJSON();
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...session, user: session.user }) });
  });
  await page.route("**/auth/v1/user**", (r) => {
    if (r.request().method() === "PUT") updateBody = r.request().postDataJSON();
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(session.user) });
  });

  check("The classic tab has an Account security section", await page.getByRole("heading", { name: "Account security" }).count() === 1);
  await page.fill("#password-current", "OldPassword123");
  await page.fill("#password-new", "NewPassword456");
  await page.fill("#password-confirm", "NewPassword456");
  await page.getByRole("button", { name: /^Change password$/ }).click();
  await page.waitForTimeout(1500);
  const notices = await page.evaluate(() => [...document.querySelectorAll("[role=status]")].map((e) => e.textContent.trim()));
  check("The classic tab confirms the current password", tokenBody?.password === "OldPassword123", JSON.stringify(tokenBody));
  check("The classic tab sends the new password", updateBody?.password === "NewPassword456", JSON.stringify(updateBody));
  check("The classic tab confirms the change", notices.some((n) => /password has been changed/i.test(n)), JSON.stringify(notices));
  await ctx.close();
}

console.log("\n=== SUMMARY ===");
const failed = results.filter((r) => !r.pass);
console.log(`${results.length - failed.length}/${results.length} passed`);
if (failed.length) console.log("FAILED: " + failed.map((f) => f.name).join(", "));
await browser.close();
process.exitCode = failed.length ? 1 : 0;
