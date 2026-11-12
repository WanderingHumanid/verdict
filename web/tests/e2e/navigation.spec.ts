import { expect, test, type Page } from "@playwright/test";
import { USER_ID, seedSignedIn } from "./support";

const FRESH_USER_ID = "22222222-2222-4222-8222-222222222222";

const PROFILE = {
  user_id: USER_ID,
  display_name: "Learner A",
  experience: "developing",
  goals: null,
  retain_audio: false,
  purpose: "university",
  practice_goal: "structure",
  focus_areas: ["argument"],
  preferences_updated_at: null,
  onboarding_done: true,
  app_settings: null,
};

const REPORT = {
  ratings: {
    clarity: { score: 4, note: "Clear." },
    relevance: { score: 4, note: "On topic." },
    evidence_strength: { score: 3, note: "Thin." },
    logical_consistency: { score: 4, note: "Consistent." },
    persuasiveness: { score: 4, note: "Direct." },
  },
  fallacies: [],
  strengths: ["A clear case."],
  next_steps: ["Name the study."],
  counterarguments: [],
  gaps: [],
};

const VERDICT = {
  overall: 3.9,
  dimensions: [
    { key: "argument", weight_pct: 30, score: 4, note: "Clear.", citations: [] },
    { key: "evidence", weight_pct: 20, score: 3, note: "Thin.", citations: [] },
    { key: "logical", weight_pct: 20, score: 4, note: "Consistent.", citations: [] },
    { key: "rebuttal", weight_pct: 15, score: 4, note: "Answered.", citations: [] },
    { key: "communication", weight_pct: 15, score: 4, note: "Direct.", citations: [] },
  ],
  gaps: [],
};

const SESSION = {
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  topic: "Should schools ban phones?",
  learner_position: "for",
  persona: "skeptic",
  difficulty: "challenge",
  duration_minutes: 5,
  status: "completed",
  started_at: "2026-11-01T10:00:00.000Z",
  finished_at: "2026-11-01T10:05:00.000Z",
  created_at: "2026-11-01T10:00:00.000Z",
};

const TURNS = [
  {
    id: "turn-1",
    speaker: "learner",
    content: "Phones distract students from the lesson in front of them.",
    turn_index: 0,
    kind: "standard",
    challenge_depth: null,
    challenge_target: null,
  },
  {
    id: "turn-2",
    speaker: "opponent",
    content: "Which study separates a phone ban from better teaching?",
    turn_index: 1,
    kind: "standard",
    challenge_depth: null,
    challenge_target: null,
  },
];

async function mock(page: Page, profile: typeof PROFILE = PROFILE) {
  await page.route("**/rest/v1/**", (route) => {
    if (route.request().method() !== "GET") return route.fulfill({ status: 204 });
    const url = new URL(route.request().url());
    const table = url.pathname.split("/").pop();
    if (table === "profiles") return route.fulfill({ json: profile });
    if (table === "debate_sessions") return route.fulfill({ json: SESSION });
    if (table === "debate_turns") return route.fulfill({ json: TURNS });
    if (table === "debate_analyses") {
      return route.fulfill({
        json: url.search.includes("select=verdict")
          ? { verdict: VERDICT }
          : { report: REPORT, superseded: false },
      });
    }
    if (table === "presentation_feedbacks") return route.fulfill({ json: null });
    return route.fulfill({ json: [] });
  });
  await page.route("**/auth/v1/**", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/**", (route) =>
    route.fulfill({ json: { status: "ready", model_available: true, laya_available: false } }),
  );
}

async function seedSnapshot(page: Page) {
  await page.addInitScript(
    (uid) => {
      window.sessionStorage.setItem(
        "verdict-arena-snapshot",
        JSON.stringify({
          messages: [
            { id: "m1", speaker: "learner", content: "A restored argument about phones." },
          ],
          ownerId: uid,
          draft: "",
          secondsLeft: 290,
          duration: 5,
          topicChoice: "Should schools ban phones?",
          customTopic: "",
          position: "for",
          persona: "skeptic",
          difficulty: "challenge",
          sessionId: 1,
          startedAt: Date.now(),
          recordId: null,
          continuation: false,
          continuedHistoryCount: 0,
          savedAt: Date.now(),
        }),
      );
    },
    USER_ID,
  );
}

test("Back and Forward move between the screens the learner visited", async ({ page }) => {
  await seedSignedIn(page);
  await mock(page);
  await page.goto("/");
  await expect(page).toHaveURL(/#\/home$/);

  await page.locator(".programme-nav").getByRole("button", { name: "Debate" }).click();
  await expect(page).toHaveURL(/#\/setup$/);
  await expect(page.getByRole("heading", { name: "Your motion" })).toBeVisible();

  await page.evaluate(() => window.history.back());
  await expect(page).toHaveURL(/#\/home$/);
  await expect(page.locator(".programme-header")).toBeVisible();

  await page.evaluate(() => window.history.forward());
  await expect(page).toHaveURL(/#\/setup$/);
  await expect(page.getByRole("heading", { name: "Your motion" })).toBeVisible();
});

test("a new account is routed through onboarding before the setup it asked for", async ({ page }) => {
  // An account that has never seen the sheet: no local onboarding mark, and the
  // landing CTA has asked for `setup` as its destination.
  const session = {
    access_token: "test-access-token",
    refresh_token: "test-refresh-token",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: {
      id: FRESH_USER_ID,
      aud: "authenticated",
      role: "authenticated",
      email: "learner-b@example.com",
      app_metadata: {},
      user_metadata: {},
      created_at: "2026-11-01T10:00:00.000Z",
    },
  };
  await page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
      window.sessionStorage.setItem("verdict-auth-destination", "setup");
    },
    ["sb-test-auth-token", JSON.stringify(session)],
  );
  // No saved answers either: an answer would itself mark onboarding complete.
  await mock(page, {
    ...PROFILE,
    user_id: FRESH_USER_ID,
    display_name: null,
    experience: null,
    purpose: null,
    practice_goal: null,
    focus_areas: [],
    onboarding_done: false,
  });

  await page.goto("/#/auth");
  await expect(page).toHaveURL(/#\/onboarding$/);
  await expect(page.getByRole("heading", { name: "Set your room." })).toBeVisible();

  // Skipping the sheet still opens the room the learner asked for.
  await page.getByRole("button", { name: /Skip for now/ }).click();
  await expect(page).toHaveURL(/#\/setup$/);
});

test("a cold setup load restores the last room", async ({ page }) => {
  await seedSignedIn(page);
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "verdict-last-room-v1",
      JSON.stringify({ position: "against", persona: "diplomat", difficulty: "warm-up", duration: 9 }),
    );
  });
  await mock(page);

  await page.goto("/#/setup");
  const summary = page.getByLabel("Your match summary");
  await expect(summary).toBeVisible();
  await expect(summary.getByText("Against", { exact: true })).toBeVisible();
  await expect(summary.getByText("9 minutes")).toBeVisible();
});

test("a reloaded room restores the unfinished round", async ({ page }) => {
  await seedSignedIn(page);
  await seedSnapshot(page);
  await mock(page);

  await page.goto("/#/arena");
  await expect(page).toHaveURL(/#\/arena$/);
  await expect(page.getByText("LIVE REHEARSAL")).toBeVisible();
  await expect(page.getByText("A restored argument about phones.", { exact: true })).toBeVisible();
});

test("an expired session offers sign-in without dropping the round", async ({ page }) => {
  await seedSignedIn(page);
  await seedSnapshot(page);
  await mock(page);
  await page.route("**/api/debate/stream*", (route) =>
    route.fulfill({ status: 401, json: { detail: "Sign in to use the debate service." } }),
  );

  await page.goto("/#/arena");
  const composer = page.getByLabel(/Your argument/);
  await expect(composer).toBeVisible();
  await composer.fill("The evidence is clear.");
  await composer.press("Enter");

  await expect(page.getByText("Your session expired. Sign in again to keep this round.")).toBeVisible();
  await page.getByRole("button", { name: "Sign in again" }).click();
  await expect(page).toHaveURL(/#\/auth$/);
  await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.sessionStorage.getItem("verdict-auth-destination")))
    .toBe("arena");
});

test("each screen sets its own title and focuses its heading", async ({ page }) => {
  await seedSignedIn(page);
  await mock(page);

  await page.goto("/#/settings");
  await expect(page).toHaveTitle("Settings | Verdict");
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeFocused();

  await page.locator(".programme-nav").getByRole("button", { name: "Debate" }).click();
  await expect(page).toHaveTitle("Set up a round | Verdict");
});

test("a result link rebuilds the scorecard from the archive", async ({ page }) => {
  await seedSignedIn(page);
  await mock(page);

  await page.goto(`/#/verdict/${SESSION.id}`);
  await expect(page).toHaveURL(new RegExp(`#/verdict/${SESSION.id}$`));
  await expect(page.locator(".score-figure b")).toHaveText(/78/);
  await expect(page.getByText("Should schools ban phones?").first()).toBeVisible();
});
