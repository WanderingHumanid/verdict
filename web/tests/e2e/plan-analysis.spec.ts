import { expect, test, type Page } from "@playwright/test";
import { USER_ID, seedSignedIn } from "./support";

const SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const PLAN = {
  headline: "Build one stronger evidence habit.",
  summary: "Your last rounds made claims without pointing to a source.",
  weak_spots: [{
    key: "evidence_strength",
    label: "Evidence",
    evidence: "Two rounds named no source for the central claim.",
    first_step: "Bring one source per major claim.",
  }],
  drills: [{
    weak_spot: "evidence_strength",
    title: "Source sprint",
    minutes: 5,
    steps: ["Pick one claim.", "Find one source for it."],
    success_check: "Every claim has a citation.",
  }],
  milestones: [{
    week: 1,
    focus: ["evidence_strength"],
    practice: "One sourced case per day.",
    win_condition: "Three sources in every round.",
  }],
  next_session: "Run a five-minute evidence round.",
  generated_for: 1,
  gaps: [],
};

const STORED_PLAN = {
  id: "22222222-2222-4222-8222-222222222222",
  plan: PLAN,
  sessions_considered: 1,
  created_at: new Date().toISOString(),
};

const ANALYSIS_REPORT = {
  ratings: {
    clarity: { score: 4, note: "Clear claim." },
    relevance: { score: 4, note: "On the motion." },
    evidence_strength: { score: 3, note: "One example." },
    logical_consistency: { score: 4, note: "Consistent case." },
    persuasiveness: { score: 4, note: "Direct appeal." },
  },
  fallacies: [],
  strengths: ["Clear structure."],
  next_steps: ["Add one more source."],
  counterarguments: [],
  gaps: [],
};

const VERDICT = {
  overall: 4.2,
  dimensions: [
    { key: "argument" },
    { key: "evidence" },
    { key: "logical" },
    { key: "rebuttal" },
    { key: "communication" },
  ],
};

const SESSION = {
  id: SESSION_ID,
  topic: "Should schools ban phones during lessons?",
  learner_position: "for",
  persona: "skeptic",
  difficulty: "challenge",
  duration_minutes: 5,
  status: "completed",
  started_at: new Date().toISOString(),
  finished_at: new Date().toISOString(),
  created_at: new Date().toISOString(),
};

async function mockSupabase(
  page: Page,
  options: { emptyArchive: boolean; planPosts: () => number },
) {
  await page.route("**/rest/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const table = url.pathname.split("/").pop();
    const select = url.searchParams.get("select") ?? "";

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
      if (table === "debate_sessions") return route.fulfill({ json: options.emptyArchive ? [] : [SESSION] });
      if (table === "debate_analyses") {
        if (select.includes("report")) {
          return route.fulfill({ json: [{ report: ANALYSIS_REPORT, superseded: false }] });
        }
        return route.fulfill({ json: [{ session_id: SESSION_ID, verdict: VERDICT }] });
      }
      if (table === "learning_plans") {
        return route.fulfill({ json: options.emptyArchive ? [] : [STORED_PLAN] });
      }
      if (table === "learning_plan_drills") return route.fulfill({ json: [] });
      if (table === "presentation_feedbacks") return route.fulfill({ json: [] });
      return route.fulfill({ json: [] });
    }

    if (table === "learning_plans" && request.method() === "POST") {
      options.planPosts();
      return route.fulfill({
        status: 201,
        json: { ...STORED_PLAN, sessions_considered: 0 },
      });
    }
    return route.fulfill({ status: 204 });
  });
  await page.route("**/auth/v1/**", (route) => route.fulfill({ json: {} }));
}

async function mockAppShell(page: Page) {
  await page.route("**/api/models", (route) =>
    route.fulfill({ json: { local: false, provider: "openai", default: "qwen3.5:4b", hint: "", models: [] } }),
  );
  await page.route("**/api/health*", (route) =>
    route.fulfill({ json: { status: "ready", model_available: true, laya_available: false } }),
  );
  await page.route("**/api/coach/plan", (route) =>
    route.fulfill({ json: { plan: PLAN, gaps: [] } }),
  );
}

function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

test("skill evidence requires review and supports reopening and forgetting", async ({page}) => {
  await seedSignedIn(page);
  await mockSupabase(page, {emptyArchive:false, planPosts: () => {}});
  await mockAppShell(page);
  const item = {
    skill_id: "claim_scope", outcome: "success", turn_index: 0,
    quote: "During lessons only", note: "A specific boundary.",
  };
  let saved = false;
  let imported = false;
  await page.route("**/rest/v1/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const table = url.pathname.split("/").pop();
    if (table === "skills") return route.fulfill({json: [
      {id:"claim_scope",label:"Qualify a claim"}, {id:"premise_identification",label:"Identify a premise"},
      {id:"delivery",label:"Delivery"},
    ]});
    if (table === "presentation_feedbacks") {
      const take = {created_at: SESSION.started_at, topic: SESSION.topic};
      const signals = {duration_sec: 10, wpm: 120, pause_count: 1};
      return route.fulfill({json: [
        {...take, id: "legacy", signals: {...signals, events: [{start: 9, end: 11}]}},
        {...take, id: "measured", signals: {...signals, events: [{start: 6, end: 8}]}},
      ]});
    }
    if (table === "record_delivery_evidence") {
      expect(request.postDataJSON()).toEqual({p_feedback:"measured"});
      const count = imported ? 0 : 1;
      imported = true;
      return route.fulfill({json:count});
    }
    if (table === "skill_edges") return route.fulfill({json: [
      {prerequisite:"claim_scope",dependent:"premise_identification"},
    ]});
    if (table === "debate_analyses" && url.searchParams.get("select") === "evidence_revision")
      return route.fulfill({json:{evidence_revision:"revision-1"}});
    if (table === "debate_sessions" && url.searchParams.has("id"))
      return route.fulfill({json:SESSION});
    if (table === "debate_turns") return route.fulfill({json:[
      {turn_index:0, speaker:"learner",content:item.quote},
    ]});
    if (table === "record_skill_evidence") {
      expect(request.postDataJSON()).toEqual({
        p_session:SESSION_ID,p_revision:"revision-1",p_assistance:"unknown",p_items:[item],
      });
      saved = true;
      return route.fulfill({json:1});
    }
    if (table === "observations") {
      if (request.method() === "DELETE") {
        expect(url.searchParams.get("id")).toBe("eq.obs-1");
        saved = false;
        return route.fulfill({status:204});
      }
      return route.fulfill({json:saved ? [{
        ...item, id:"obs-1",source_type:"debate",source_id:SESSION_ID,topic:SESSION.topic,
        observed_at:SESSION.started_at,assistance:"unknown",rubric_version:1,
      }] : []});
    }
    return route.fallback();
  });
  await page.route("**/api/coach/assess", route => route.fulfill({json:{items:[item]}}));
  await page.route("**/api/coach/skills", route => {
    expect(route.request().postData()).not.toContain(item.quote);
    return route.fulfill({json:{claim_scope:{state:saved ? "observed" : "unassessed"}}});
  });
  await page.goto("/");
  await page.getByRole("button",{name:"Analysis",exact:true}).click();
  const region = page.getByRole("region",{name:"Skill evidence"});
  const click = (name:string) => region.getByRole("button",{name,exact:true}).click();
  await click("Open skill map");
  await region.getByLabel("Practice record").selectOption(SESSION_ID);
  await click("Check reasoning");
  await expect(region.getByText(item.quote)).toBeVisible();
  expect(saved).toBe(false);
  await click("Save observations");
  await expect(region.getByText("Open source debate")).toBeVisible();
  await page.reload();
  await click("Open skill map");
  await expect(region.getByText(item.quote)).toBeVisible();
  await click("Forget observation");
  await click("Confirm removal");
  await expect(region.getByText(item.quote)).toHaveCount(0);
  expect(saved).toBe(false);
  const source = region.getByLabel("Practice record");
  await source.selectOption("take:legacy");
  await expect(region.getByRole("button", {name:"Save timed events"})).toBeDisabled();
  await expect(region.getByText(/no measured intervals/)).toBeVisible();
  await source.selectOption("take:measured");
  await click("Save timed events");
  await expect(region.getByText("Saved 1 timed event.")).toBeVisible();
  await click("Save timed events");
  await expect(region.getByText(/already saved/)).toBeVisible();
});

test("analysis and plan render, build a plan, and the header switches tabs", async ({ page }) => {
  const errors = watchErrors(page);
  let planPosts = 0;

  await seedSignedIn(page);
  await mockSupabase(page, { emptyArchive: true, planPosts: () => { planPosts += 1; } });
  await mockAppShell(page);

  await page.goto("/");
  await page.waitForFunction(() => window.location.hash === "#/home");

  await page.getByRole("button", { name: "Analysis", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Your analysis" })).toBeVisible();
  await expect(page.getByText("Your first completed argument review will set a baseline here.")).toBeVisible();

  await page.getByRole("button", { name: "My plan", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Practice plan" })).toBeVisible();
  await page.getByRole("button", { name: /Build my plan/ }).click();
  await expect(page.getByRole("heading", { name: PLAN.headline })).toBeVisible();
  await expect(page.getByText("Source sprint")).toBeVisible();
  await expect(page.getByRole("button", { name: /Mark done/ }).first()).toBeVisible();
  expect(planPosts).toBe(1);

  // A header item must land on its section even after an internal tab was chosen.
  await page.getByRole("tab", { name: "Archive" }).click();
  await expect(page.getByRole("heading", { name: "Saved debates" })).toBeVisible();
  await page.getByRole("button", { name: "Analysis", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Your analysis" })).toBeVisible();
  await page.getByRole("tab", { name: "Archive" }).click();
  await page.getByRole("button", { name: "My plan", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Practice plan" })).toBeVisible();

  expect(errors).toEqual([]);
});

test("analysis uses saved scores and an existing plan tracks drill completion", async ({ page }) => {
  const errors = watchErrors(page);
  let planPosts = 0;

  await seedSignedIn(page);
  await mockSupabase(page, { emptyArchive: false, planPosts: () => { planPosts += 1; } });
  await mockAppShell(page);

  await page.goto("/");
  await page.waitForFunction(() => window.location.hash === "#/home");
  await page.getByRole("button", { name: "Analysis", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Your analysis" })).toBeVisible();
  // A saved verdict is shown out of 100, from the scorecard's 1–5 scale.
  await expect(page.getByText("84 / 100")).toBeVisible();
  const history = page.getByRole("region", { name: "Skill history" });
  await expect(history.getByText("Evidence · 3.0/5 average across 1 rated debate")).toBeVisible();
  await expect(history.getByText("One example.")).toBeVisible();
  await history.getByRole("combobox").selectOption("clarity");
  await expect(history.getByText("Clear claim.")).toBeVisible();
  await expect(history.getByText("One example.")).toHaveCount(0);
  // The analysis tab previews the saved plan.
  await expect(page.getByText(PLAN.headline)).toBeVisible();

  await page.getByRole("button", { name: "My plan", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Practice plan" })).toBeVisible();
  await expect(page.getByText("Source sprint")).toBeVisible();

  const markDone = page.getByRole("button", { name: /Mark done/ }).first();
  await markDone.click();
  await expect(page.getByRole("button", { name: "Done" }).first()).toHaveAttribute("aria-pressed", "true");
  expect(planPosts).toBe(0);

  expect(errors).toEqual([]);
});
