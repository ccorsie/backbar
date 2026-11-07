/**
 * Smoke test of a production build: starts .output/server/index.mjs against the back-bar-test project, runs src/test/served.smoke.test.ts over HTTP (accounts, menus, inventory,
 * purchasing and notifications per role), then stops the server.
 * Run it from a throwaway worktree built with test-project values, as the README describes, never from a checkout holding the live .env.
 *
 *   RBAC_TEST_URL=... RBAC_TEST_PUBLISHABLE_KEY=... RBAC_TEST_SECRET_KEY=... RBAC_TEST_PASSWORD_SEED=... bun scripts/smoke-served.ts
 *
 * Refuses to start unless everything points at the test project. The server gets its env explicitly, for that process only, and never reads a .env file.
 * Production runs Node 22, but Node isn't on this PC, so this runs the same build with Bun.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, openSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { isTestProjectUrl, TEST_PROJECT_REF } from "../src/test/rbac-fixtures";

const LIVE_REF = "vekoiyiobozidxflbndl";
const OUTPUT = ".output";
const url = process.env["RBAC_TEST_URL"];
const key = process.env["RBAC_TEST_PUBLISHABLE_KEY"];
const secret = process.env["RBAC_TEST_SECRET_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
const port = process.env["SMOKE_PORT"] ?? "3199";
if (!url || !key || !secret || !seed) throw new Error("Set RBAC_TEST_URL, RBAC_TEST_PUBLISHABLE_KEY, RBAC_TEST_SECRET_KEY and RBAC_TEST_PASSWORD_SEED.");
if (!isTestProjectUrl(url)) throw new Error("Refusing to start the server against anything but the back-bar-test project.");
if (!existsSync(path.join(OUTPUT, "server", "index.mjs"))) throw new Error("No build found. Run build:selfhost here first.");

// A .env here feeds the build and any `bun run`, so it must be test-project only.
if (existsSync(".env")) {
  const env = readFileSync(".env", "utf8");
  if (env.includes(LIVE_REF) || !env.includes(TEST_PROJECT_REF)) throw new Error("Refusing to run: the .env here isn't test-project only.");
  if (/^SUPABASE_SERVICE_ROLE_KEY=.+$/m.test(env)) throw new Error("Refusing to run: the secret key belongs in the process env, not a .env file.");
}
// The website has its Supabase project baked in at build time, so check the build too.
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === "node_modules" ? [] : walk(path.join(dir, e.name))) : [path.join(dir, e.name)]));
const code = walk(OUTPUT).filter((f) => /\.(m?js|html|json)$/.test(f));
if (code.some((f) => readFileSync(f, "utf8").includes(LIVE_REF))) throw new Error("Refusing to run: this build refers to the live project.");
if (!walk(path.join(OUTPUT, "public")).some((f) => f.endsWith(".js") && readFileSync(f, "utf8").includes(TEST_PROJECT_REF))) throw new Error("Refusing to run: this build wasn't made with test-project values.");

const base = `http://127.0.0.1:${port}`;
const log = openSync(path.join(OUTPUT, "smoke-server.log"), "w");
const server = spawn(process.execPath, ["--no-env-file", path.join(OUTPUT, "server", "index.mjs")], {
  env: { PATH: process.env["PATH"], SystemRoot: process.env["SystemRoot"], NODE_ENV: "production", HOST: "127.0.0.1", PORT: port, SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: key, SUPABASE_SERVICE_ROLE_KEY: secret },
  stdio: ["ignore", log, log],
});

let status = 1;
try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await new Promise((r) => setTimeout(r, 500));
    up = await fetch(`${base}/api/public/health`).then((r) => r.ok, () => false);
  }
  if (!up) throw new Error(`The server didn't start. See ${path.join(OUTPUT, "smoke-server.log")}.`);
  const run = spawnSync(process.execPath, ["run", "test", "src/test/served.smoke.test.ts"], { env: { ...process.env, SMOKE_BASE_URL: base, SMOKE_OUTPUT_DIR: OUTPUT }, stdio: "inherit" });
  status = run.status ?? 1;
} finally {
  server.kill();
}
process.exit(status);
