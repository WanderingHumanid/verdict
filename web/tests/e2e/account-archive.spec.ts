import { expect, test, type Page } from "@playwright/test";
import { USER_ID, goToAccount, goToHome, seedSignedIn } from "./support";

const TOPICS = [
  "Should schools ban phones?",
  "Should cities make public transport free?",
  "Is AI a threat to creative work?",
  "Should voting be compulsory?",
  "Should universities abolish legacy admissions?",
  "Should social media verify every user?",
  "Should governments tax sugary drinks?",
  "Should we ban single-use plastics?",
];

const SESSIONS = TOPICS.map((topic, index) => ({
  id: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${index}`,
  topic,
  learner_position: index % 2 === 0 ? "for" : "against",
  persona: index % 3 === 0 ? "skeptic" : index % 3 === 1 ? "strategist" : "diplomat",
  difficulty: index % 2 === 0 ? "challenge" : "warm-up",
  duration_minutes: 5,
  status: index === 2 || index === 5 ? "in_progress" : "completed",
  started_at: `2026-10-${String(20 - index).padStart(2, "0")}T10:00:00.000Z`,
  finished_at: index === 2 || index === 5 ? null : `2026-10-${String(20 - index).padStart(2, "0")}T10:05:00.000Z`,
  created_at: `2026-10-${String(20 - index).padStart(2, "0")}T10:00:00.000Z`,
}));

const TURNS = [
  {
    id: "turn-1",
    speaker: "learner",
    content: "Attention improves when phones are away.",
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

const PROFILE = {
  user_id: USER_ID,
  display_name: "Learner A",
  experience: "developing",
  goals: "Hold my nerve in cross-examination.",
  retain_audio: false,
  purpose: "university",
  practice_goal: "structure",
  focus_areas: ["argument", "confidence"],
  preferences_updated_at: "2026-10-20T10:00:00.000Z",
  // No saved settings: the local copy must keep deciding the theme.
  app_settings: null,
};

async function mockSupabase(page: Page) {
  await page.route("**/rest/v1/**", async (route) => {
    if (route.request().method() !== "GET") return route.fulfill({ status: 204 });
    const url = new URL(route.request().url());
    const table = url.pathname.split("/").pop();
    if (table === "profiles") return route.fulfill({ json: PROFILE });
    if (table === "debate_sessions") {
      return route.fulfill({ json: url.search.includes("id=eq.") ? SESSIONS[0] : SESSIONS });
    }
    if (table === "debate_turns") return route.fulfill({ json: TURNS });
    if (table === "debate_analyses") return route.fulfill({ json: null });
    return route.fulfill({ json: [] });
  });
  await page.route("**/auth/v1/**", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/health*", (route) =>
    route.fulfill({
      json: { status: "ready", laya_available: false },
    }),
  );
}

test("an unfinished round is not discarded without asking", async ({ page }) => {
  await seedSignedIn(page);
  await mockSupabase(page);
  await goToHome(page);

  // A saved snapshot with a learner turn in it.
  await page.evaluate((uid) => {
    window.sessionStorage.setItem(
      "verdict-arena-snapshot",
      JSON.stringify({
        messages: [
          { id: "m1", speaker: "learner", content: "Schools should ban phones during lessons." },
        ],
        ownerId: uid,
        draft: "",
        secondsLeft: 240,
        duration: 5,
        topicChoice: "Should schools ban phones during lessons?",
        customTopic: "",
        position: "for",
        persona: "skeptic",
        difficulty: "challenge",
        sessionId: 1,
        startedAt: Date.now(),
        recordId: null,
        savedAt: Date.now(),
      }),
    );
  }, USER_ID);
  await page.reload();
  await expect(page.getByText("REHEARSAL IN PROGRESS")).toBeVisible();

  // Setting up a new round asks before throwing the old one away.
  await page.getByRole("button", { name: "Set up debate" }).first().click();
  for (const heading of ["Your motion", "Choose your side.", "Your opponent", "Set the round."]) {
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    if (heading !== "Set the round.") {
      await page.getByRole("button", { name: "Continue" }).click();
    }
  }
  await page.getByRole("button", { name: "Start rehearsal" }).click();

  await expect(page.getByRole("heading", { name: "You have an unfinished round." })).toBeVisible();
  await expect(page.getByRole("button", { name: /Resume the unfinished round/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Discard it and start this one/ })).toBeVisible();
  // The learner is still in setup, not silently in a new room.
  await expect(page.getByText("LIVE REHEARSAL")).toHaveCount(0);
});

test("the public page's navigation points at sections that exist", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => window.location.hash === "#/");

  const format = page.getByRole("link", { name: "The format" });
  const opponents = page.getByRole("link", { name: "Opponents" });
  await expect(format).toBeVisible();
  await expect(opponents).toBeVisible();
  // Both anchors must land on a real section, not a dead target.
  await expect(page.locator("#how-it-works")).toBeVisible();
  await expect(page.locator("#opponents")).toBeVisible();
  await expect(page.locator("#opponents li")).toHaveCount(3);
});

test("a learner whose account records the setup sheet is not asked again", async ({ page }) => {
  await seedSignedIn(page);
  await mockSupabase(page);
  // The account says the sheet is done, but this browser has no local record
  // of it: the account is the source of truth, so the learner goes home.
  await page.addInitScript(() => {
    window.localStorage.removeItem("verdict-onboarding-v2-11111111-1111-4111-8111-111111111111");
  });
  await page.route("**/rest/v1/profiles*", (route) =>
    route.fulfill({ json: { ...PROFILE, onboarding_done: true } }),
  );

  await page.goto("/");
  await page.waitForFunction(() => window.location.hash === "#/home");
  await expect(page.locator("#welcome-title")).toHaveCount(0);
});

test("the streak counts a round saved today, in the learner's own timezone", async ({ page }) => {
  await seedSignedIn(page);
  await mockSupabase(page);
  // A round saved a moment ago, still "today" locally. A UTC day key would
  // drop it for anyone whose evening is already tomorrow in UTC.
  const today = new Date().toISOString();
  await page.route("**/rest/v1/debate_sessions*", (route) => {
    if (route.request().method() !== "GET") {
      return route.fulfill({ status: 201, json: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" } });
    }
    return route.fulfill({
      json: [{
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        topic: "Should schools ban phones?",
        learner_position: "for",
        persona: "skeptic",
        difficulty: "challenge",
        duration_minutes: 5,
        status: "completed",
        started_at: today,
        finished_at: today,
        created_at: today,
      }],
    });
  });
  await goToAccount(page);

  await expect(page.locator(".progress-stats")).toContainText(/DAY STREAK/);
  await expect(page.locator(".progress-stats")).toContainText("1");
});

test("a kept recording opens through a signed link in the archive", async ({ page }) => {
  await seedSignedIn(page);
  await mockSupabase(page);
  await page.route("**/rest/v1/presentation_feedbacks*", (route) =>
    route.fulfill({
      json: {
        transcript: "Phones away help students focus.",
        signals: { wpm: 118, filler_count: 0, pause_count: 2 },
        report: { communication_score: 4 },
        audio_path: `${USER_ID}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webm`,
      },
    }),
  );
  await page.route("**/storage/v1/object/sign/presentation-audio/**", (route) =>
    route.fulfill({
      json: {
        signedURL: "/storage/v1/object/sign/presentation-audio/kept.webm?token=abc",
      },
    }),
  );
  await goToAccount(page);

  await page.getByRole("tab", { name: "Archive" }).click();
  await page.locator(".archive-row").first().click();
  await expect(page.getByRole("region", { name: "Saved debate transcript" })).toBeVisible();
  // The retention choice must be readable later, not just claimed at save time.
  await expect(page.getByLabel("Your kept delivery recording")).toBeVisible();
  await expect(page.getByRole("link", { name: /Download recording/ })).toBeVisible();
});

test("the archive shows five sessions first and expands on demand", async ({ page }) => {
  await seedSignedIn(page);
  await mockSupabase(page);
  await goToAccount(page);

  await page.getByRole("tab", { name: "Archive" }).click();
  await expect(page.getByRole("heading", { name: "Saved debates" })).toBeVisible();
  await expect(page.locator(".archive-row")).toHaveCount(5);
  await expect(page.getByRole("button", { name: /Show all 8 sessions/ })).toBeVisible();

  await page.getByRole("button", { name: /Show all 8 sessions/ }).click();
  await expect(page.locator(".archive-row")).toHaveCount(8);
  await expect(page.getByRole("button", { name: /Show latest 5/ })).toBeVisible();

  await page.getByRole("button", { name: /Show latest 5/ }).click();
  await expect(page.locator(".archive-row")).toHaveCount(5);
});

test("the analysis tab names the scale of its average and never trends fillers", async ({ page }) => {
  await seedSignedIn(page);
  await mockSupabase(page);
  await goToAccount(page);

  const stats = page.locator(".progress-stats");
  // A rubric average and a weighted verdict are different scales; the tile
  // must state which one this number is.
  await expect(stats).toContainText(/AVG SCORE/);
  await expect(stats).not.toContainText("AVG OVERALL");
  // Filler counts under-report from the transcript, so they are not a trend.
  await expect(stats).not.toContainText("FILLERS / 100W");
  await expect(page.getByText(/Coaching estimate from an AI model/i)).toHaveCount(0);
});

test("the home opens the delivery room as a first-class mode", async ({ page }) => {
  await seedSignedIn(page);
  await mockSupabase(page);

  await goToHome(page);
  await page.getByRole("button", { name: "Delivery", exact: true }).click();
  await expect(page.locator(".programme-header")).toBeVisible();
  await expect(page.locator(".verdict-header")).toHaveCount(0);
  await expect(page.getByText("DELIVERY ROOM / SOLO PRACTICE")).toBeVisible();
  await expect(page.getByText("THE MIC IS YOURS.")).toBeVisible();
});

test("opening a recent round from the home page opens that record in the archive", async ({ page }) => {
  await seedSignedIn(page);
  await mockSupabase(page);

  await goToHome(page);
  await expect(page.locator(".programme-recent-row")).toHaveCount(3);
  await page.locator(".programme-recent-row").first().click();

  await expect(page.getByRole("heading", { name: /Your progress, in focus\./ })).toBeVisible();
  await expect(
    page.locator(".record-detail").getByRole("heading", { name: TOPICS[0] }),
  ).toBeVisible();
  await expect(page.locator(".archive-row.selected")).toHaveCount(1);
});

test("settings keeps the profile, coach settings, and data together", async ({ page }) => {
  await seedSignedIn(page);
  await mockSupabase(page);
  await goToAccount(page);

  await page.getByRole("tab", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Learner profile" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your room" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "How your debate coach works" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your data" })).toBeVisible();
});

test("a guest deep link to the archive opens sign-in instead of the private view", async ({ page }) => {
  await page.goto("/#/account");

  // The link is a request to sign in, not a reason to show the marketing page.
  await expect(page).toHaveURL(/#\/auth$/);
  await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
  // The room the link named is remembered for after sign-in.
  await expect.poll(() => page.evaluate(() => window.sessionStorage.getItem("verdict-auth-destination"))).toBe("account");
  // The private archive is never rendered for a guest.
  await expect(page.locator(".archive-row")).toHaveCount(0);
});

test("an unreadable hash keeps a signed-in learner on their own screen", async ({ page }) => {
  await seedSignedIn(page);
  await mockSupabase(page);
  await goToHome(page);

  // A stale bookmark such as the old marketing anchors must not drop a
  // signed-in learner back onto the public overview.
  await page.evaluate(() => {
    window.location.hash = "#how-it-works";
  });

  await expect(page.locator("#programme-title")).toBeVisible();
  await expect(page.locator("#welcome-title")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Log in" })).toHaveCount(0);
});

test("setup keeps the curated motions when a learner has saved one", async ({ page }) => {
  await seedSignedIn(page);
  await mockSupabase(page);
  await page.route("**/rest/v1/custom_topics*", (route) =>
    route.fulfill({
      json: [
        { id: "topic-1", title: "Should the library stay open later?", domain: null, user_id: USER_ID },
      ],
    }),
  );
  await goToHome(page);

  await page.getByRole("button", { name: "Set up debate" }).first().click();
  await expect(page.getByRole("heading", { name: /Set up your debate/ })).toBeVisible();

  // The learner's own topic leads, and the built-in bank is still offered.
  await expect(page.getByRole("radio", { name: /Should the library stay open later\?/ })).toBeVisible();
  await expect(page.getByRole("radio", { name: /Should social platforms verify every user\?/ })).toBeVisible();
});

test("opening the account with no saved app settings keeps a classic learner classic", async ({ page }) => {
  await seedSignedIn(page, "classic");
  await mockSupabase(page);
  await goToHome(page);

  await page.evaluate(() => {
    window.location.hash = "#/account";
  });
  await expect(page.getByRole("heading", { name: /Your practice/ })).toBeVisible();

  const theme = await page.evaluate(
    (key) => JSON.parse(window.localStorage.getItem(key) ?? "{}").theme,
    `verdict-app-settings-v1-${USER_ID}`,
  );
  expect(theme).toBe("classic");
});
