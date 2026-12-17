import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadEnv } from "vite";

for (const file of readdirSync("dist", { recursive: true })) {
  const info = statSync(join("dist", file));
  if (info.isFile() && info.size > 25 * 1024 * 1024) {
    throw new Error(`${file} exceeds the Cloudflare Pages asset limit`);
  }
}
if (process.env.CF_PAGES === "1") {
  const env = loadEnv("production", process.cwd(), "VITE_");
  function httpsOrigin(name) {
    const value = env[name]?.trim();
    if (!value || !value.startsWith("https://") || new URL(value).origin !== value.replace(/\/$/, "")) {
      throw new Error(`Set ${name} to an HTTPS origin without a path`);
    }
    return new URL(value).origin;
  }
  const api = httpsOrigin("VITE_API_BASE_URL");
  const auth = httpsOrigin("VITE_SUPABASE_URL");
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "";
  const legacy = key.startsWith("eyJ") && JSON.parse(Buffer.from(key.split(".")[1], "base64url")).role === "anon";
  if (!legacy && !key.startsWith("sb_publishable_")) throw new Error("Provide a public Supabase key");
  if (env.VITE_BROWSER_SPEECH === "1") console.warn("Ignoring development-only browser speech on Pages");
  const ws = api.replace(/^https:/, "wss:");
  writeFileSync("dist/_headers", `/*
  Content-Security-Policy: default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' ${api} ${ws} ${auth} blob:; img-src 'self' data: blob: ${auth}; media-src 'self' blob: data: ${auth}; font-src 'self' data:
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(self), geolocation=()
/assets/*
  Cache-Control: public, max-age=31536000, immutable
`);
}

