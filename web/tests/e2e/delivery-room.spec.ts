import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { USER_ID, seedSignedIn } from "./support";

const SPOKEN = fileURLToPath(new URL("./fixtures/spoken.wav", import.meta.url));

async function mockSupabase(page: Page) {
  await page.route("**/rest/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const table = url.pathname.split("/").pop();
    if (request.method() === "GET") {
      if (table === "profiles") {
        return route.fulfill({
          json: {
            user_id: USER_ID,
            display_name: "Learner A",
            experience: "developing",
            goals: null,
            retain_audio: false,
            purpose: null,
            practice_goal: null,
            focus_areas: [],
            preferences_updated_at: null,
            app_settings: null,
          },
        });
      }
      if (table === "debate_analyses") return route.fulfill({ json: null });
      return route.fulfill({ json: [] });
    }
    return route.fulfill({ status: 204 });
  });
  await page.route("**/auth/v1/**", (route) => route.fulfill({ json: {} }));
}

const TRANSCRIPT = "Phones away help students focus on the lesson.";

const DELIVERY_REVIEW = {
  transcript: TRANSCRIPT,
  segments: [{ text: TRANSCRIPT, start: 0, end: 2 }],
  signals: {
    wpm: 120,
    words: 8,
    duration_sec: 2,
    filler_count: 0,
    filler_rate_per_100w: 0,
    pause_count: 0,
    longest_pause_sec: 0,
    repetition_count: 0,
    revision_count: 0,
    prolongation_count: 0,
    events: [],
  },
  retained: false,
};

const DELIVERY_REPORT = {
  transcript: TRANSCRIPT,
  communication_score: 4,
  strengths: ["Steady pace."],
  drills: [{
    start: 0,
    end: 2,
    pattern: "steady",
    what_happened: "The close stayed at one pace.",
    try_this: "Land the final claim a little slower.",
    example: "That is why the ban should stand.",
  }],
  next_line: "Keep the closing claim in one sentence.",
};

test("after a delivery take, the room offers only another take", async ({ page }) => {
  await seedSignedIn(page);
  await mockSupabase(page);
  await page.route("**/api/models", (route) =>
    route.fulfill({
      json: {
        local: true,
        provider: "ollama",
        default: "qwen3.5:4b",
        hint: "",
        models: [{ id: "qwen3.5:4b", label: "Qwen 3.5 4B", size: 3_389_983_735, parameter_size: "4.7B" }],
      },
    }),
  );
  await page.route("**/api/health*", (route) =>
    route.fulfill({ json: { status: "ready", model_available: true, laya_available: false } }),
  );
  await page.route(/\/api\/presentation\/transcribe$/, (route) =>
    route.fulfill({ json: DELIVERY_REVIEW }),
  );
  await page.route(/\/api\/presentation\/coach$/, (route) =>
    route.fulfill({ json: DELIVERY_REPORT }),
  );
  await page.route("**/rest/v1/presentation_feedback*", (route) =>
    route.fulfill({ status: 201, json: [{ id: "11111111-1111-4111-8111-111111111111" }] }),
  );

  await page.goto("/");
  await page.waitForFunction(() => window.location.hash === "#/home");
  await page.evaluate(() => { window.location.hash = "#/present"; });
  await expect(page.getByText("DELIVERY ROOM / SOLO PRACTICE")).toBeVisible();

  // Before a take, leaving the room is allowed.
  await expect(page.getByRole("button", { name: /Start a debate/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Back home" })).toBeVisible();

  await page.setInputFiles('input[type="file"][aria-label="Upload audio file"]', SPOKEN);
  await page.getByRole("button", { name: /Review delivery/ }).click();

  // The reviewed take offers exactly one next step: another take.
  await expect(page.getByRole("button", { name: /Retake delivery/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Start a debate/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Back home" })).toHaveCount(0);

  // Retaking clears the report but keeps the arena and home options off screen.
  await page.getByRole("button", { name: /Retake delivery/ }).click();
  await expect(page.getByRole("button", { name: /Review delivery/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: /Start a debate/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Back home" })).toHaveCount(0);
});
