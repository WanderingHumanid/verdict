import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TOPIC = "A four-day work week is better for everyone";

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

const SESSION = {
  id: SESSION_ID,
  topic: TOPIC,
  learner_position: "for",
  persona: "skeptic",
  difficulty: "challenge",
  duration_minutes: 5,
  status: "completed",
  started_at: "2026-10-20T10:00:00.000Z",
  finished_at: "2026-10-20T10:05:00.000Z",
  created_at: "2026-10-20T10:00:00.000Z",
};

const TURNS = [
  ["learner", "A four-day week is better because overworked people produce worse work. A UK study of 61 companies found revenue held steady while burnout fell. For example, when teams kept the same pay and cut meetings, rested workers focus better, so output per hour rises."],
  ["opponent", "That's a compelling start, but \u201cbetter for everyone\u201d is the fatal flaw here. A flat revenue line doesn't prove sustained productivity; it ignores sectors that rely on labor intensity or lack automation. If burnout drops but wages don't rise, does anyone benefit? How do you defend this model in a competitive market where demand exceeds available hours?"],
  ["learner", "Even if some roles need coverage, that is a scheduling problem, not a reason to keep 5 days for everyone. Hospitals and shops already use staggered shifts because coverage can rotate. It is evidence from trials shows staff retention rates which saves hiring costs."],
  ["opponent", "Staggered shifts absorb the same four fewer hours; they just spread staffing. What stages do, without reducing the fundamental labor requirement. Staggered shifts just spread existing work; they don't reduce total hours unless output per hour rises significantly. Your model assumes retention saving offset staffing needs, but what about industries where demand strictly outpaces supply? How do trials prove this works without increasing overall headcount?"],
  ["learner", "A four-day work week gives people more time for family, hobbies, and personal responsibilities. It reduces stress and helps workers maintain a healthier balance between their job and personal lives. Happier employees are more likely to stay motivated and perform well at work."],
  ["opponent", "You're focusing on the individual, but \u201cbetter for everyone\u201d includes businesses with tight margins or sectors like manufacturing and healthcare that cannot simply pause operations. In those industries, can you guarantee that a 4-day week won't cause shortages? How does your model ensure stability for every sector simultaneously?"],
];

const REPORT = {
  ratings: {
    clarity: { score: 4, note: "The barrister states their points clearly and concisely, using simple language to explain the benefits of reduced hours." },
    relevance: { score: 5, note: "The arguments directly support the 'for' position by addressing productivity, burnout, and retention." },
    evidence_strength: { score: 3, note: "The learner cites a specific study (UK, 61 companies) which adds credibility, but the evidence is limited to one sector and does not address the opponent's concerns about labor-intensive industries." },
    logical_consistency: { score: 4, note: "The internal logic holds together: less work leads to better focus, which leads to maintained revenue. However, the leap from 'output per hour rises' to 'better for everyone' is slightly tenuous without addressing capacity constraints." },
    persuasiveness: { score: 3, note: "The argument is persuasive regarding employee well-being but struggles to convince skeptics about its universal applicability across all economic sectors." },
  },
  fallacies: [],
  strengths: [
    "Cites a specific study (UK, 61 companies) to ground the claim in data rather than just intuition.",
    "Effectively connects reduced hours to burnout reduction and improved focus in a causal chain.",
    "Uses concrete sectors (healthcare, retail) to ground the argument in real economic settings.",
  ],
  next_steps: [
    "Address the opponent's counter-argument regarding labor-intensive sectors by acknowledging where the model might fail.",
    "Propose specific adaptations for those industries, such as staggered staffing, instead of assuming universal applicability.",
    "Clarify how increased output per hour can guarantee stability in markets with high demand without simply hiring more people.",
  ],
  counterarguments: [
    { kind: "Logical", response: "Your argument relies on a false equivalence between 'fewer days' and 'better output': simply reducing hours does not logically guarantee higher productivity unless the quality of work per hour rises, which your opening case only asserts without proving.", question: "ASK: if output per hour does not rise significantly, how does mathematically justify that fewer total hours still deliver better overall economic value to everyone?" },
    { kind: "Evidence", response: "Your citation of a single UK study with 61 companies is insufficient to generalize the benefit to 'everyone', particularly sectors like manufacturing and healthcare where shift patterns and minimum staffing levels differ drastically from office environments.", question: "ASK: what specific data points or comparative studies exist that prove this model works consistently across industries ranging from high-tech services to manual labor?" },
    { kind: "Ethical", response: "Arguing that a four-day week is better for 'everyone' ignores the ethical strain on workers in low-wage and shift-based sectors, where compressing five days into four raises wage and working conditions; if revenue stays flat while hours drop, employees may face reduced income or job security.", question: "ASK: how do you ethically defend a model where workers potentially lose income if they lose hours without guaranteeing that their total compensation remains adequate?" },
    { kind: "Practical", response: "In competitive markets with high demand, reducing operating hours without increasing output per hour is a liability. Your suggestion of staggered shifts is a workaround for coverage but does not solve the fundamental problem of insufficient total hours.", question: "ASK: how would you respond to a hospital or delivery firm that says customer demand when they cannot hire enough staff to cover reduced daily hours?" },
    { kind: "Policy", response: "From a policy perspective, mandating or encouraging a universal four-day week without addressing sector-specific needs could lead to widespread shortages and economic disruption, failing the 'everyone' criterion.", question: "ASK: how do you propose policy should accommodate industries with rigid labor requirements without causing systemic workforce shortages?" },
  ],
  gaps: [],
};

const VERDICT = {
  overall: 3.6,
  dimensions: [
    { key: "argument", weight_pct: 30, score: 4.0, note: "Strong, relevant. Work on persuasiveness — the argument is persuasive regarding employee well-being but struggles to convince skeptics about its universal applicability across all economic sectors.", citations: ["A four-day week is better because overworked people produce worse work."] },
    { key: "evidence", weight_pct: 20, score: 3.0, note: "The learner cites a specific study (UK, 61 companies) which adds credibility, but the evidence is limited to one sector and does not address the opponent's concerns about labor-intensive industries.", citations: ["A UK study of 61 companies found revenue held steady while burnout fell."] },
    { key: "logical", weight_pct: 20, score: 4.0, note: "The internal logic holds together: less work leads to better focus, which leads to maintained revenue. However, the leap from 'output per hour rises' to 'better for everyone' is slightly tenuous without addressing capacity constraints.", citations: [] },
    { key: "rebuttal", weight_pct: 15, score: 3.2, note: "1 of 2 opponent points answered on their own terms — I developed one direct rebuttal and one tangential response that restates the position rather than answering it before adding a new claim.", citations: ["A four-day week gives people more time for family, hobbies, and personal responsibilities."] },
    { key: "communication", weight_pct: 15, score: 3.4, note: "The closing take is measured and clear. Pace stays controlled, but a few filler patches and one long pause soften the final claim.", citations: ["...the end of the day, having fewer hours forces a cleaner process"] },
  ],
  gaps: [],
};

const DELIVERY = {
  transcript: "The evidence is not that the work disappears. It is that the work gets cleaner. A four-day week forces a team to stop confusing motion with progress. The trial data shows us that when the calendar shrinks, the meeting sprawl shrinks with it. That is the mechanism. Fewer hours did not mean less output in the UK trial. It meant less theatre. And that is precisely why the model deserves a real test, not a blanket dismissal.",
  signals: {
    wpm: 148,
    words: 96,
    duration_sec: 39,
    filler_count: 6,
    filler_rate_per_100w: 6.3,
    pause_count: 4,
    longest_pause_sec: 1.8,
    repetition_count: 1,
    revision_count: 0,
    prolongation_count: 0,
    events: [
      { kind: "rushed", start: 2, end: 9, label: "Fast opening", detail: "The first claim arrives at 168 wpm, before the listener has settled into the take." },
      { kind: "hesitant", start: 14, end: 19, label: "Hesitant patch", detail: "Two filler clusters and a false start sit around the word 'mechanism'." },
      { kind: "paused", start: 26, end: 29, label: "Long pause", detail: "A 1.8 second silence lands before the final claim and costs the line its momentum." },
      { kind: "steady", start: 31, end: 38, label: "Steady close", detail: "The last sentence settles into a measured 132 wpm and lands cleanly." },
    ],
  },
  report: {
    communication_score: 3,
    strengths: [
      "The final claim lands clearly; the sentence structure is easy to follow by ear.",
      "Pace is controlled through the middle of the take, with deliberate emphasis.",
    ],
    drills: [
      { start: 2, end: 9, pattern: "rushed", what_happened: "You launch at 168 wpm; the opening clause compresses and the first number blurs.", try_this: "Take a breath before 'The evidence'. Let the first sentence sit at 140 wpm.", example: "The evidence is not that the work disappears. / It is that the work gets cleaner." },
      { start: 14, end: 19, pattern: "hesitant", what_happened: "Two filler clusters land around 'mechanism', softening the causal link.", try_this: "Replace the filler with a half-beat pause; keep the subject and verb together.", example: "That is the mechanism: fewer hours, less theatre, same output." },
      { start: 26, end: 29, pattern: "paused", what_happened: "A long pause opens a gap between the evidence and the conclusion.", try_this: "Use a shorter breath and drive straight into 'And that is precisely why'.", example: "Fewer hours meant less theatre — and that is why it deserves a real test." },
    ],
    next_line: "Keep the final claim to one sentence, then stop.",
    content_reviewable: true,
  },
  retained: false,
};

function seed() {
  return {
    sb: JSON.stringify({
      access_token: "test-access-token",
      refresh_token: "test-refresh-token",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: USER_ID,
        aud: "authenticated",
        role: "authenticated",
        email: "learner-a@example.com",
        app_metadata: {},
        user_metadata: {},
        created_at: "2026-10-01T10:00:00.000Z",
      },
    }),
  };
}

const width = Number(process.argv[2] ?? 1440);
const out = process.argv[3] ?? "/tmp/opencode/verdict-current.png";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width, height: 1100 }, deviceScaleFactor: 1 });
const { sb } = seed();
await page.addInitScript(([key, value, uid]) => {
  window.localStorage.setItem(key, value);
  window.localStorage.setItem(`verdict-onboarding-v2-${uid}`, "done");
  window.localStorage.setItem(`verdict-learner-prefs-v1-${uid}`, JSON.stringify({ focus: ["argument", "confidence"], purpose: "university", goal: "structure", experience: "developing", completedAt: "2026-10-20T10:00:00.000Z" }));
  window.localStorage.setItem(`verdict-app-settings-v1-${uid}`, JSON.stringify({ adaptiveTactics: true, usePracticeHistory: true, streamReplies: true, replyLength: "standard", theme: "new", model: "qwen3.5:4b" }));
}, ["sb-sumxaudhtxtiszgxniqr-auth-token", sb, USER_ID]);

await page.route("**/rest/v1/**", (route) => {
  const request = route.request();
  if (request.method() !== "GET") return route.fulfill({ status: 204 });
  const url = new URL(request.url());
  const table = url.pathname.split("/").pop();
  if (table === "profiles") return route.fulfill({ json: PROFILE });
  if (table === "debate_sessions") return route.fulfill({ json: SESSION });
  if (table === "debate_turns") return route.fulfill({ json: TURNS.map(([speaker, content], i) => ({ id: `turn-${i}`, speaker, content, turn_index: i, kind: "standard", challenge_depth: null, challenge_target: null })) });
  if (table === "debate_analyses") {
    return route.fulfill({ json: url.search.includes("select=verdict") ? { verdict: VERDICT } : { report: REPORT, superseded: false } });
  }
  if (table === "presentation_feedbacks") return route.fulfill({ json: DELIVERY });
  return route.fulfill({ json: [] });
});
await page.route("**/auth/v1/**", (route) => route.fulfill({ json: {} }));
await page.route("**/api/**", (route) => route.fulfill({ json: { status: "ready", model_available: true, laya_available: false } }));

await page.goto(`http://127.0.0.1:5173/#/verdict/${SESSION_ID}`);
await page.waitForSelector(".verdict-content-review");
await page.waitForTimeout(600);
const data = await page.evaluate(() => {
  const pick = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { top: Math.round(r.top + window.scrollY), bottom: Math.round(r.bottom + window.scrollY), height: Math.round(r.height), width: Math.round(r.width) }; };
  return {
    viewport: { w: window.innerWidth, h: window.innerHeight },
    scrollHeight: document.documentElement.scrollHeight,
    page: pick('.verdict-page'),
    content: pick('.verdict-content-review'),
    desk: pick('.verdict-desk'),
    rail: pick('.verdict-desk-rail'),
    main: pick('.verdict-desk-main'),
    reviewBlock: pick('.verdict-desk-review'),
    nav: pick('.vr-jump'),
    board: pick('.vr-board-grid'),
    col1: pick('.vr-board-col:nth-child(1)'),
    col2: pick('.vr-board-col:nth-child(2)'),
    delivery: pick('.vr-delivery'),
    rubric: pick('.vr-rubric'),
    logic: pick('.vr-logic'),
    counterpoints: pick('.vr-counterpoints'),
    weights: pick('.vr-weights'),
    transcript: pick('.vr-transcript'),
    method: pick('.vr-method'),
    finale: pick('.verdict-finale'),
    score: pick('.verdict-rail-score'),
    coaching: pick('.analysis-coaching-grid'),
  };
});
console.log(JSON.stringify(data, null, 2));
await browser.close();
console.log(out);
