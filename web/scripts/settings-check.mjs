// Run against the Playwright fixture build served on port 4173.
import { chromium } from "playwright";

const BASE = "http://127.0.0.1:4173";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const STORAGE_KEY = "sb-test-auth-token";
const SETTINGS_KEY = `verdict-app-settings-v1-${USER_ID}`;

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
  app_settings: {
    adaptiveTactics: true,
    usePracticeHistory: true,
    streamReplies: true,
    replyLength: "standard",
    theme: "new",
    model: "qwen3.5:4b",
  },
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

async function openSettings({ profileStatus = 200, profile = PROFILE } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const writes = [];
  const deletes = [];
  let currentProfileStatus = profileStatus;
  await page.route("**/api/**", (r) => r.fulfill({ json: { status: "ready", model_available: true, laya_available: false } }));
  await page.route("**/api/models", (route) => route.fulfill({
    json: {
      local: true,
      provider: "ollama",
      default: "qwen3.5:4b",
      hint: "",
      models: [
        { id: "qwen3.5:4b", label: "Qwen 3.5 4B", size: 3200000000, parameter_size: "4.7B", quantization: "Q4_K_M" },
        { id: "gemma4:e4b", label: "Gemma 4 E4B", size: 5000000000, parameter_size: "8B", quantization: "Q4_K_M" },
      ],
    },
  }));
  await page.route("**/storage/v1/**", (r) => r.fulfill({ json: [] }));
  await page.route("**/rest/v1/**", (route) => {
    const request = route.request();
    const table = new URL(request.url()).pathname.split("/").pop();
    if (request.method() === "GET") {
      if (table === "profiles") {
        return route.fulfill({ status: currentProfileStatus, contentType: "application/json", body: JSON.stringify(currentProfileStatus === 200 ? profile : { message: "boom" }) });
      }
      return route.fulfill({ json: [] });
    }
    if (request.method() === "DELETE") {
      deletes.push(table);
      return route.fulfill({ status: 204, body: "" });
    }
    if (table === "profiles") {
      writes.push(request.postDataJSON());
      return route.fulfill({ status: 201, json: {} });
    }
    return route.fulfill({ status: 204, body: "" });
  });
  await page.route("**/auth/v1/**", (route) => route.fulfill({ json: {} }));
  await page.addInitScript(([key, value, settingsKey, settings]) => {
    window.localStorage.setItem(key, value);
    window.localStorage.setItem(settingsKey, settings);
  }, [STORAGE_KEY, JSON.stringify(session), SETTINGS_KEY, JSON.stringify(PROFILE.app_settings)]);

  await page.goto(BASE + "/#/settings", { waitUntil: "networkidle" });
  await page.waitForTimeout(1800);
  return {
    ctx,
    page,
    writes,
    deletes,
    setProfileStatus: (status) => { currentProfileStatus = status; },
  };
}

// === 1. The saved profile pre-fills the form ===
{
  const { ctx, page } = await openSettings();
  const values = await page.evaluate(() => ({
    name: document.querySelector("#settings-profile input[type=text]")?.value,
    experience: document.querySelector("#settings-profile select")?.value,
    goals: document.querySelector("#settings-profile textarea")?.value,
    audio: document.querySelector("#settings-profile input[type=checkbox]")?.checked,
  }));
  check("Profile pre-fills from the account", values.name === "Existing Learner" && values.experience === "developing" && values.goals === "Original goal", JSON.stringify(values));
  await ctx.close();
}

// === 2. Every control saves into one complete profile row ===
{
  const { ctx, page, writes } = await openSettings();
  await page.getByLabel("Name shown in Verdict").fill("Ada Lovelace");
  await page.getByLabel("Debate experience").selectOption("confident");
  await page.getByLabel("Personal practice goals").fill("Hold my nerve in finals.");
  await page.getByRole("checkbox", { name: /keep delivery recordings/i }).check();
  await page.getByRole("radio", { name: /Competitions and MUN/ }).click();
  await page.getByRole("radio", { name: /Hold my nerve/ }).click();
  await page.getByRole("checkbox", { name: /Steadier delivery/ }).check();
  await page.getByRole("checkbox", { name: "Use adaptive debate moves" }).uncheck();
  await page.getByRole("checkbox", { name: "Use saved practice history" }).uncheck();
  await page.getByRole("button", { name: /^Short$/ }).click();
  await page.getByRole("radio", { name: /Gemma 4 E4B/ }).click();
  await page.getByRole("button", { name: "Save all settings" }).click();
  await page.waitForTimeout(1500);

  const saved = writes[0] ?? {};
  const settings = saved.app_settings ?? {};
  check("Save writes the edited profile fields", saved.display_name === "Ada Lovelace" && saved.experience === "confident" && saved.goals === "Hold my nerve in finals." && saved.retain_audio === true, JSON.stringify(saved));
  check("Save writes the practice answers", saved.purpose === "competition" && saved.practice_goal === "nerves" && JSON.stringify(saved.focus_areas) === JSON.stringify(["argument", "delivery"]), JSON.stringify(saved));
  check("Save writes the coach and model choices", settings.adaptiveTactics === false && settings.usePracticeHistory === false && settings.replyLength === "concise" && settings.model === "gemma4:e4b", JSON.stringify(settings));
  check("Save keeps the account past onboarding", saved.onboarding_done === true, String(saved.onboarding_done));
  const cached = await page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "{}"), SETTINGS_KEY);
  check("Save updates the local cache", cached.model === "gemma4:e4b" && cached.replyLength === "concise" && cached.adaptiveTactics === false, JSON.stringify(cached));
  await expectNotice(page, "Profile, practice preferences, coach and appearance settings are saved to your account.");
  await ctx.close();
}

async function expectNotice(page, text) {
  const notices = await page.evaluate(() => [...document.querySelectorAll("[role=status]")].map((e) => e.textContent.trim()));
  check("Save confirms in the footer", notices.some((notice) => notice.includes(text)), JSON.stringify(notices));
}

// === 3. Appearance applies immediately and is cached ===
{
  const { ctx, page } = await openSettings();
  await page.getByRole("button", { name: /Classic/ }).click();
  await page.waitForTimeout(500);
  const theme = await page.evaluate((key) => ({
    attr: document.documentElement.getAttribute("data-theme"),
    cached: JSON.parse(window.localStorage.getItem(key) ?? "{}").theme,
  }), SETTINGS_KEY);
  check("Theme switches and caches immediately", theme.attr === "classic" && theme.cached === "classic", JSON.stringify(theme));
  await page.getByRole("button", { name: /Matchday/ }).click();
  await page.waitForTimeout(400);
  await ctx.close();
}

// === 4. A failed profile read can still save app-level settings ===
{
  const { ctx, page, writes } = await openSettings({ profileStatus: 500 });
  const state = await page.evaluate(() => ({
    notices: [...document.querySelectorAll("[role=status]")].map((e) => e.textContent.trim()),
    saveDisabled: document.querySelector(".settings-save")?.disabled,
    saveLabel: document.querySelector(".settings-save")?.textContent?.trim(),
    nameDisabled: document.querySelector("#settings-profile input[type=text]")?.matches(":disabled"),
  }));
  check("A failed profile read explains the state", state.notices.some((n) => /couldn.t load your saved profile/i.test(n)), JSON.stringify(state.notices));
  check("A failed profile read keeps app settings saveable", state.saveDisabled === false && /Save app settings/.test(state.saveLabel ?? ""), JSON.stringify(state));
  check("A failed profile read locks profile fields", state.nameDisabled === true, JSON.stringify(state));

  await page.getByRole("button", { name: /Classic/ }).click();
  await page.getByRole("button", { name: "Save app settings" }).click();
  await page.waitForTimeout(1200);
  const saved = writes[0] ?? {};
  const afterSave = await page.evaluate((key) => ({
    cached: JSON.parse(window.localStorage.getItem(key) ?? "{}"),
    notices: [...document.querySelectorAll("[role=status]")].map((e) => e.textContent.trim()),
  }), SETTINGS_KEY);
  check("A failed profile read writes only app settings", !("display_name" in saved) && saved.app_settings?.theme === "classic", JSON.stringify(saved));
  check("A failed profile read keeps the local cache", afterSave.cached.theme === "classic", JSON.stringify(afterSave.cached));
  check("The partial save confirms the profile was untouched", afterSave.notices.some((n) => /profile was left unchanged/i.test(n)), JSON.stringify(afterSave.notices));
  await ctx.close();
}

// === 4b. Retrying a failed profile read restores full saving ===
{
  const { ctx, page, setProfileStatus } = await openSettings({ profileStatus: 500 });
  const before = await page.evaluate(() => ({
    saveLabel: document.querySelector(".settings-save")?.textContent?.trim(),
    retry: [...document.querySelectorAll("button")].some((button) => /Retry profile/.test(button.textContent ?? "")),
  }));
  check("A failed profile read offers a retry", before.retry === true && /Save app settings/.test(before.saveLabel ?? ""), JSON.stringify(before));
  setProfileStatus(200);
  await page.getByRole("button", { name: /Retry profile/ }).click();
  await page.waitForTimeout(1200);
  const after = await page.evaluate(() => ({
    name: document.querySelector("#settings-profile input[type=text]")?.value,
    nameDisabled: document.querySelector("#settings-profile input[type=text]")?.matches(":disabled"),
    saveLabel: document.querySelector(".settings-save")?.textContent?.trim(),
  }));
  check("Retry loads the saved profile", after.name === "Existing Learner" && after.nameDisabled === false, JSON.stringify(after));
  check("Retry restores full saving", /Save all settings/.test(after.saveLabel ?? ""), JSON.stringify(after));
  await ctx.close();
}

// === 5. Export, delete practice data, and the account-delete fallback ===
{
  const { ctx, page, deletes } = await openSettings();
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 8000 }).catch(() => null),
    page.getByRole("button", { name: /Download archive CSV/ }).click(),
  ]);
  check("Archive CSV downloads", download?.suggestedFilename() === "verdict-archive.csv", download?.suggestedFilename() ?? "no download");

  await page.getByRole("button", { name: "Delete all practice data" }).click();
  const armed = await page.getByRole("button", { name: /Tap again to delete practice data/ }).count();
  check("Deleting practice data asks first", armed === 1);
  await page.getByRole("button", { name: /Tap again to delete practice data/ }).click();
  await page.waitForTimeout(1500);
  const deleteState = await page.evaluate(() => ({
    notices: [...document.querySelectorAll("[role=status]")].map((e) => e.textContent.trim()),
  }));
  check("Practice data is deleted across its tables", ["presentation_feedbacks", "debate_sessions", "learning_plans", "custom_topics"].every((t) => deletes.includes(t)), JSON.stringify(deletes));
  check("Deleting practice data confirms", deleteState.notices.some((n) => /practice data was deleted/i.test(n)), JSON.stringify(deleteState.notices));
  check("The account itself is not touched", !deletes.includes("profiles"), JSON.stringify(deletes));

  await page.route("**/functions/v1/delete-account**", (r) => r.fulfill({ status: 404, json: { message: "not deployed" } }));
  await page.getByRole("button", { name: "Delete my account" }).click();
  await page.getByRole("button", { name: /Tap again to delete my account/ }).click();
  await page.waitForTimeout(1500);
  const accountState = await page.evaluate(() => [...document.querySelectorAll("[role=status]")].map((e) => e.textContent.trim()));
  check("A missing delete function explains the fallback", accountState.some((n) => /not enabled on this server yet/i.test(n)), JSON.stringify(accountState));
  await ctx.close();
}

// === 6. The Account security anchor survives a reload ===
{
  const { ctx, page } = await openSettings();
  await page.getByRole("link", { name: "Account security" }).click();
  await page.waitForTimeout(400);
  const hash = await page.evaluate(() => window.location.hash);
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(1800);
  const after = await page.evaluate(() => ({
    hash: window.location.hash,
    heading: [...document.querySelectorAll("h2")].some((h) => h.textContent.trim() === "Account security"),
  }));
  check("Account security is a real settings section", hash === "#settings-security" && after.hash === "#settings-security", `${hash} → ${after.hash}`);
  check("Reloading the anchor keeps the settings page", after.heading === true, JSON.stringify(after));
  await ctx.close();
}

console.log("\n=== SUMMARY ===");
const failed = results.filter((r) => !r.pass);
console.log(`${results.length - failed.length}/${results.length} passed`);
if (failed.length) console.log("FAILED: " + failed.map((f) => f.name).join(", "));
await browser.close();
process.exitCode = failed.length ? 1 : 0;
