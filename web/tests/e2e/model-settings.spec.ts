import { expect, test, type Page } from "@playwright/test";
import { USER_ID, seedSignedIn } from "./support";

const QWEN = "qwen3.5:4b";

/** What the API reports on a developer machine with two models pulled. */
const LOCAL_MODELS = {
  local: true,
  provider: "ollama",
  default: QWEN,
  hint: "",
  models: [
    { id: "qwen3.5:4b", label: "Qwen 3.5 4B", size: 3_200_000_000, parameter_size: "4.7B", quantization: "Q4_K_M" },
    { id: "gemma4:e4b", label: "Gemma 4 E4B", size: 5_000_000_000, parameter_size: "8B", quantization: "Q4_K_M" },
  ],
};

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
      if (table === "debate_sessions" || table === "debate_turns" || table === "learning_plans") {
        return route.fulfill({ json: [] });
      }
      if (table === "debate_analyses") return route.fulfill({ json: null });
      return route.fulfill({ json: [] });
    }
    if (table === "debate_sessions" && request.method() === "POST") {
      return route.fulfill({ status: 201, json: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" } });
    }
    return route.fulfill({ status: 204 });
  });
  await page.route("**/auth/v1/**", (route) => route.fulfill({ json: {} }));
}

test("the local model choice reaches the next health check and debate turn", async ({ page }) => {
  const healthModels: string[] = [];
  const turnModels: Array<string | undefined> = [];
  const warmModels: string[] = [];

  await seedSignedIn(page);
  await page.route("**/api/model/warm*", (route) => {
    warmModels.push(new URL(route.request().url()).searchParams.get("model") ?? "");
    return route.fulfill({ json: { status: "ready", model_available: true, model_loaded: true } });
  });
  await mockSupabase(page);
  await page.route("**/api/models", (route) => route.fulfill({ json: LOCAL_MODELS }));
  await page.route("**/api/health*", (route) => {
    healthModels.push(new URL(route.request().url()).searchParams.get("model") ?? "");
    return route.fulfill({
      json: {
        status: "ready",
        model_available: true,
        laya_available: false,
      },
    });
  });
  await page.route("**/api/debate/stream", async (route) => {
    const payload = route.request().postDataJSON() as { model?: string };
    turnModels.push(payload.model);
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8" },
      body:
        `data: ${JSON.stringify({ final_delta: "Which evidence supports that?" })}\n\n` +
        "data: [DONE]\n\n",
    });
  });

  await page.goto("/");
  await page.waitForFunction(() => window.location.hash === "#/home");
  await page.evaluate(() => {
    window.location.hash = "#/settings";
  });

  await expect(page.getByRole("heading", { name: "Local model" })).toBeVisible();
  // Every model pulled into the daemon is offered, not a fixed allowlist.
  const qwen = page.getByRole("radio", { name: /Qwen 3\.5 4B/ });
  await expect(page.getByRole("radio", { name: /Gemma 4 E4B/ })).toBeVisible();
  await qwen.click();
  await expect(qwen).toHaveAttribute("aria-checked", "true");

  const stored = await page.evaluate(
    (key) => JSON.parse(window.localStorage.getItem(key) ?? "{}").model,
    `verdict-app-settings-v1-${USER_ID}`,
  );
  expect(stored).toBe(QWEN);
  await expect.poll(() => warmModels).toContain(QWEN);

  await page.evaluate(() => {
    window.location.hash = "#/home";
  });
  await page.getByRole("button", { name: "Set up debate" }).first().click();
  await expect(page.getByRole("heading", { name: /Set up your debate/ })).toBeVisible();
  await expect.poll(() => healthModels).toContain(QWEN);

  for (const heading of ["Your motion", "Choose your side.", "Your opponent"]) {
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    if (heading === "Choose your side.") {
      await page.locator(".fixture-side-options").getByRole("button", { name: /Against/ }).click();
    }
    await page.getByRole("button", { name: "Continue" }).click();
  }
  await expect(page.getByRole("heading", { name: "Set the round." })).toBeVisible();
  await page.getByRole("button", { name: "Start rehearsal" }).click();

  await expect(page.getByText("LIVE REHEARSAL")).toBeVisible();
  await expect.poll(() => turnModels).toContain(QWEN);
});

test("your own API key stays in the browser and rides the debate stream", async ({ page }) => {
  const testRequests: Array<{ base_url: string; api_key: string; model: string }> = [];
  let streamHeaders: Record<string, string> = {};

  await seedSignedIn(page);
  await mockSupabase(page);
  await page.route("**/api/models", (route) => route.fulfill({ json: LOCAL_MODELS }));
  await page.route("**/api/model/warm*", (route) =>
    route.fulfill({ json: { status: "ready", model_available: true, model_loaded: true } }),
  );
  await page.route("**/api/health*", (route) =>
    route.fulfill({ json: { status: "ready", model_available: true, laya_available: false } }),
  );
  await page.route("**/api/byok/test", async (route) => {
    testRequests.push(route.request().postDataJSON() as { base_url: string; api_key: string; model: string });
    return route.fulfill({ json: { ok: true, host: "api.groq.com", ms: 42, model: "openai/gpt-oss-20b" } });
  });
  await page.route("**/api/debate/stream", async (route) => {
    streamHeaders = route.request().headers();
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8" },
      body:
        `data: ${JSON.stringify({ final_delta: "Which evidence supports that?" })}\n\n` +
        "data: [DONE]\n\n",
    });
  });

  await page.goto("/");
  await page.waitForFunction(() => window.location.hash === "#/home");
  await page.evaluate(() => {
    window.location.hash = "#/settings";
  });

  await expect(page.getByRole("heading", { name: "Your own API key" })).toBeVisible();
  // The Groq preset fills base URL and model.
  await page.getByRole("button", { name: /^Groq/ }).click();
  await expect(page.getByRole("textbox", { name: "Base URL" })).toHaveValue("https://api.groq.com/openai/v1");
  await expect(page.getByRole("textbox", { name: "Model" })).toHaveValue("openai/gpt-oss-20b");

  await page.getByRole("textbox", { name: "API key" }).fill("gsk_test_1234567890");
  await page.getByRole("checkbox", { name: "Use my key for model calls" }).check();
  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(page.getByText("Connected to api.groq.com in 42 ms.")).toBeVisible();
  expect(testRequests).toHaveLength(1);
  expect(testRequests[0]).toEqual({
    base_url: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-20b",
    api_key: "gsk_test_1234567890",
  });

  const stored = await page.evaluate(() => JSON.parse(window.localStorage.getItem("verdict-byok-v1") ?? "{}"));
  expect(stored.enabled).toBe(true);
  expect(stored.apiKey).toBe("gsk_test_1234567890");

  // The key rides the next debate turn untouched.
  await page.evaluate(() => {
    window.location.hash = "#/home";
  });
  await page.getByRole("button", { name: "Set up debate" }).first().click();
  for (const heading of ["Your motion", "Choose your side.", "Your opponent"]) {
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    if (heading === "Choose your side.") {
      await page.locator(".fixture-side-options").getByRole("button", { name: /Against/ }).click();
    }
    await page.getByRole("button", { name: "Continue" }).click();
  }
  await page.getByRole("button", { name: "Start rehearsal" }).click();
  await expect(page.getByText("LIVE REHEARSAL")).toBeVisible();
  await expect.poll(() => streamHeaders["x-byok-api-key"]).toBe("gsk_test_1234567890");
  expect(streamHeaders["x-byok-base-url"]).toBe("https://api.groq.com/openai/v1");
  expect(streamHeaders["x-byok-model"]).toBe("openai/gpt-oss-20b");

  // Forgetting wipes the key from this browser entirely.
  await page.evaluate(() => {
    window.location.hash = "#/settings";
  });
  await page.getByRole("button", { name: "Forget key" }).click();
  const forgotten = await page.evaluate(() => window.localStorage.getItem("verdict-byok-v1"));
  expect(forgotten).toBeNull();
});

test("a deployed API hides the local picker and keeps the API-key section", async ({ page }) => {
  await seedSignedIn(page);
  await mockSupabase(page);
  await page.route("**/api/models", (route) =>
    route.fulfill({
      json: { local: false, provider: "openai", default: QWEN, hint: "", models: [] },
    }),
  );
  await page.route("**/api/health*", (route) =>
    route.fulfill({ json: { status: "ready", model_available: true, laya_available: false } }),
  );

  await page.goto("/");
  await page.waitForFunction(() => window.location.hash === "#/home");
  await page.evaluate(() => {
    window.location.hash = "#/settings";
  });

  // The browser is on loopback, but the API is deployed: no local picker.
  await expect(page.getByRole("heading", { name: "Your own API key" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Local model" })).toHaveCount(0);
});

