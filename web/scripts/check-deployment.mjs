// Read-only checks in a fresh browser. No credentials, account writes or paid calls.
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";

const site = "https://verdict-teams.pages.dev";
const api = "https://verdict-api-m3yf.onrender.com";
const candidate = process.argv.includes("--candidate");
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  if (candidate) {
    const headers = Object.fromEntries(readFileSync("dist/_headers", "utf8")
      .split("/assets/*")[0].trim().split("\n").slice(1).map(line => {
        const i = line.indexOf(":");
        return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
      }));
    await page.route(site + "/**", route => {
      const pathname = new URL(route.request().url()).pathname;
      const path = resolve("dist", "." + (pathname === "/" ? "/index.html" : pathname));
      assert.ok(path.startsWith(resolve("dist") + sep));
      return route.fulfill({ path, headers });
    });
  }
  await page.goto(site, {waitUntil:"domcontentloaded", timeout:90000});
  await page.locator("h1").first().waitFor({timeout:30000});
  assert.match(await page.title(), /Verdict/);
  await page.goto(site + "/#/account");
  await page.locator('input[type=email]').first().waitFor({timeout:30000});
  console.log(candidate ? "Local Pages build" : "Live Pages", "guest sign-in screen loaded");
  const health = await page.evaluate(async api => {
    const result = await fetch(api + "/api/health", { signal: AbortSignal.timeout(90000) });
    return result.json();
  }, api);
  console.log("Render API", health);
  assert.equal(health.status, "ready");
  const status = await page.evaluate(async api => (await fetch(api + "/api/debate/stream", {
    method: "POST", headers: {"Content-Type":"application/json"}, body: "{}",
    signal: AbortSignal.timeout(30000),
  })).status, api);
  assert.equal(status, 401);
  const code = await page.evaluate(api => new Promise((resolve, reject) => {
    const socket = new WebSocket(api.replace("https:", "wss:") + "/ws/voice");
    const timer = setTimeout(() => { socket.close(); reject(Error("Voice timeout")); }, 30000);
    socket.onopen = () => socket.send(JSON.stringify({type:"auth"}));
    socket.onclose = event => { clearTimeout(timer); resolve(event.code); };
  }), api);
  assert.equal(code, 4401);
  assert.deepEqual(errors, []);
  console.log("HTTP and WebSocket auth boundaries passed");
} finally {
  await browser.close();
}
