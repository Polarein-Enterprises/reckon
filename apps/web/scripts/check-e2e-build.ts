/**
 * Proves that only a build made for the e2e suite has test hooks (review R4, ticket RVPOL).
 *
 * Builds the app twice, like the Dockerfile does (no runtime env, `RECKON_E2E_BUILD` removed) and
 * like playwright.config.ts does (`RECKON_E2E_BUILD=1`), each into its own dist folder. Then:
 *   1. the compiled server code has no `__RECKON_E2E_BUILD__` left (the constant was inlined);
 *   2. each build is started in production mode WITH `RECKON_E2E_BUILD=1`, `E2E_OTP_FILE` and
 *      `TRUST_PROXY=1` set at runtime, and asked for four sign-in codes from one client address:
 *      the normal build writes no code file and answers the fourth request 429 (Better Auth's
 *      per-IP limit, 3 a minute, is not lifted); the e2e build writes four codes and answers 200;
 *   3. each build is started with `NOTION_API_BASE` set: the normal build refuses to boot, the
 *      e2e build serves.
 *
 *   TEST_DATABASE_URL=postgres://reckon_app:…/reckon_test_x pnpm exec tsx scripts/check-e2e-build.ts
 *   … --skip-build   reuse .next-check-prod and .next-check-e2e
 *
 * Needs a migrated database (the app role's URL). Takes about two minutes, most of it building.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const databaseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Set TEST_DATABASE_URL (app role) to a migrated database.");
const skipBuild = process.argv.includes("--skip-build");

const builds = [
  { name: "normal", dist: ".next-check-prod", e2e: false, port: 3471 },
  { name: "e2e", dist: ".next-check-e2e", e2e: true, port: 3472 },
] as const;

const failures: string[] = [];
function check(ok: boolean, what: string) {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
}

/** The environment of a shell with no Reckon variables (the Docker build has none). */
function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NODE_ENV: "production" };
  for (const key of ["PATH", "HOME", "TMPDIR", "LANG", "PNPM_HOME"]) if (process.env[key]) env[key] = process.env[key];
  env.NEXT_TELEMETRY_DISABLED = "1";
  return env;
}

function build(dist: string, e2e: boolean) {
  rmSync(path.join(root, dist), { recursive: true, force: true });
  const env: NodeJS.ProcessEnv = { ...cleanEnv(), NEXT_DIST_DIR: dist, ...(e2e ? { RECKON_E2E_BUILD: "1" } : {}) };
  console.log(`building ${dist}${e2e ? " with RECKON_E2E_BUILD=1" : ""} …`);
  // next build adds the dist folder's types to tsconfig.json; keep the checked-in file as it is.
  const tsconfig = readFileSync(path.join(root, "tsconfig.json"), "utf8");
  try {
    const r = spawnSync("pnpm", ["exec", "next", "build"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
    if (r.status !== 0) throw new Error(`next build into ${dist} failed:\n${r.stdout}\n${r.stderr}`);
  } finally {
    writeFileSync(path.join(root, "tsconfig.json"), tsconfig);
  }
}

function serverFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) out.push(...serverFiles(p));
    else if (p.endsWith(".js")) out.push(p);
  }
  return out;
}

async function startServer(dist: string, port: number, extra: Record<string, string>): Promise<{ proc: ChildProcess; output: () => string; exited: Promise<number | null> }> {
  const appUrl = `http://localhost:${port}`;
  const env: NodeJS.ProcessEnv = {
    ...cleanEnv(),
    NEXT_DIST_DIR: dist,
    DATABASE_URL: databaseUrl!,
    BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
    ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    APP_URL: appUrl,
    BETTER_AUTH_URL: appUrl,
    ALLOWED_EMAILS: "",
    JOBS_MODE: "inline",
    ...extra,
  };
  const proc = spawn("pnpm", ["exec", "next", "start", "--port", String(port)], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let log = "";
  proc.stdout.on("data", (d: Buffer) => (log += d.toString()));
  proc.stderr.on("data", (d: Buffer) => (log += d.toString()));
  const exited = new Promise<number | null>((resolve) => proc.on("exit", (code: number | null) => resolve(code)));
  return { proc, output: () => log, exited };
}

function stop(proc: ChildProcess) {
  if (proc.pid && proc.exitCode === null) {
    try {
      process.kill(-proc.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
}

/** Resolves true when /sign-in answers, false when the process exits first or 60 s pass. */
async function ready(port: number, exited: Promise<number | null>): Promise<boolean> {
  const state = { gone: false };
  void exited.then(() => (state.gone = true));
  const deadline = Date.now() + 60_000;
  while (!state.gone && Date.now() < deadline) {
    try {
      const res = await fetch(`http://localhost:${port}/sign-in`);
      if (res.ok) return true;
    } catch {
      /* not listening yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function checkSignInCodes(b: (typeof builds)[number]) {
  const dir = mkdtempSync(path.join(tmpdir(), "reckon-check-"));
  const otpFile = path.join(dir, "otp.jsonl");
  const s = await startServer(b.dist, b.port, { RECKON_E2E_BUILD: "1", E2E_OTP_FILE: otpFile, TRUST_PROXY: "1" });
  try {
    check(await ready(b.port, s.exited), `${b.name} build starts with RECKON_E2E_BUILD=1 and E2E_OTP_FILE set`);
    const ip = `203.0.113.${1 + Math.floor(Math.random() * 250)}`;
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await fetch(`http://localhost:${b.port}/api/auth/email-otp/send-verification-otp`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: `http://localhost:${b.port}`, "x-forwarded-for": ip },
        body: JSON.stringify({ email: `check-${randomBytes(4).toString("hex")}@example.com`, type: "sign-in" }),
      });
      statuses.push(res.status);
    }
    const lines = existsSync(otpFile) ? readFileSync(otpFile, "utf8").trim().split("\n").filter(Boolean).length : 0;
    if (b.e2e) {
      check(lines === 4, `e2e build writes every code to E2E_OTP_FILE (${lines} of 4)`);
      check(statuses.every((st) => st === 200), `e2e build lifts the per-IP sign-in limit (statuses ${statuses.join(", ")})`);
    } else {
      check(statuses.slice(0, 3).every((st) => st === 200), `normal build sends codes (statuses ${statuses.join(", ")})`);
      check(!existsSync(otpFile), "normal build writes no E2E_OTP_FILE");
      check(statuses[3] === 429, `normal build keeps the per-IP limit: 4th request in a minute is ${statuses[3]}`);
    }
  } finally {
    stop(s.proc);
    await s.exited;
    rmSync(dir, { recursive: true, force: true });
  }
}

async function checkNotionBase(b: (typeof builds)[number]) {
  const s = await startServer(b.dist, b.port, { RECKON_E2E_BUILD: "1", NOTION_API_BASE: "http://127.0.0.1:9" });
  try {
    const up = await ready(b.port, s.exited);
    if (b.e2e) check(up, "e2e build accepts NOTION_API_BASE");
    else check(!up && /NOTION_API_BASE[\s\S]*refused in production/.test(s.output()), "normal build refuses to start with NOTION_API_BASE (and RECKON_E2E_BUILD=1)");
  } finally {
    stop(s.proc);
    await s.exited;
  }
}

async function main() {
  for (const b of builds) {
    if (!skipBuild) build(b.dist, b.e2e);
    const files = serverFiles(path.join(root, b.dist, "server"));
    const leftover = files.filter((f) => readFileSync(f, "utf8").includes("__RECKON_E2E_BUILD__"));
    check(files.length > 0 && leftover.length === 0, `${b.name} build: __RECKON_E2E_BUILD__ inlined in all ${files.length} server files`);
  }
  for (const b of builds) {
    await checkSignInCodes(b);
    await checkNotionBase(b);
  }
  if (failures.length) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall checks passed");
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
