import path from "node:path";
import { config as loadEnv } from "dotenv";
import { defineConfig, devices } from "@playwright/test";

// E2E suite. Tests live in ./e2e.
//
// By default the suite runs against a production build (`next build` into .next-e2e, then
// `next start`). The dev server compiles every route on first hit and grew past 5 GB of resident
// memory during one full run on this 4-core, 15 GB machine; with other dev servers on the same box
// it was killed mid-run (ticket E2EW). A production server stays around 300-500 MB.
//
//   pnpm e2e                          build, start on E2E_PORT (default 3000) and run everything
//   E2E_SKIP_BUILD=1 pnpm e2e         reuse the last .next-e2e build
//   E2E_SERVER=dev pnpm e2e           run against `next dev` instead (slower, uses more memory)
//   E2E_BASE_URL=http://… pnpm e2e    run against a server you started yourself
//
// The build is made with RECKON_E2E_BUILD=1, which turns on the test hooks (sign-in codes written
// to E2E_OTP_FILE, the fake Notion base URL) in that build only; see src/server/e2e-build.ts.
loadEnv({ path: path.join(__dirname, ".env.local"), quiet: true });

const PORT = Number(process.env.E2E_PORT ?? 3000);
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`;
const isCI = !!process.env.CI;
const dev = process.env.E2E_SERVER === "dev";
// Sign-in codes are stored hashed, so the server writes each issued code to this file (test-only
// hook in src/server/auth.ts). Workers inherit the variable.
process.env.E2E_OTP_FILE ??= path.join(__dirname, "test-results", "e2e-otp.jsonl");
const FAKE_NOTION_PORT = Number(process.env.FAKE_NOTION_PORT ?? 3399);

const buildEnv = { RECKON_E2E_BUILD: "1", NEXT_DIST_DIR: ".next-e2e" };
const appCommand = dev
  ? `pnpm dev --port ${PORT}`
  : `${process.env.E2E_SKIP_BUILD ? "" : "pnpm build && "}pnpm start --port ${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results",
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  // Three browsers plus the server and Postgres fit 4 cores without starving the server; more
  // workers made timings flaky when other jobs shared the machine. E2E_WORKERS overrides.
  workers: Number(process.env.E2E_WORKERS ?? 3),
  reporter: isCI ? [["github"], ["html", { open: "never" }]] : "list",
  timeout: 30_000,
  expect: { timeout: 5_000 },
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    // Use a Chromium already on disk when the cache holds a different revision than this Playwright expects.
    ...(process.env.E2E_CHROMIUM ? { launchOptions: { executablePath: process.env.E2E_CHROMIUM } } : {}),
  },
  projects: [
    // Signs in once per role (founder = the seeded demo owner, member, guest) and saves the
    // cookies, so specs reuse them instead of asking for codes (5 per address per 10 minutes).
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    { name: "desktop", use: { ...devices["Desktop Chrome"] }, dependencies: ["setup"] },
    { name: "phone", use: { ...devices["Pixel 7"] }, dependencies: ["setup"] },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : [
        {
          // Local stand-in for api.notion.com (e2e/helpers/fake-notion.ts).
          command: "pnpm exec tsx e2e/helpers/fake-notion.ts",
          url: `http://localhost:${FAKE_NOTION_PORT}/__health`,
          reuseExistingServer: true,
          env: { FAKE_NOTION_PORT: String(FAKE_NOTION_PORT) },
        },
        {
          command: appCommand,
          url: `${baseURL}/sign-in`,
          reuseExistingServer: !isCI,
          timeout: dev ? 120_000 : 600_000,
          env: {
            ...(dev ? {} : buildEnv),
            // Better Auth builds its URLs and checks the Origin header against these, so they must match the port under test.
            APP_URL: baseURL,
            BETTER_AUTH_URL: baseURL,
            E2E_OTP_FILE: process.env.E2E_OTP_FILE,
            // Specs sign up fresh addresses (e2e+…@example.com); an allowlist in .env.local would refuse them.
            ALLOWED_EMAILS: "",
            NOTION_API_BASE: `http://localhost:${FAKE_NOTION_PORT}`,
            // No worker process runs during e2e, so recomputes happen in the request.
            JOBS_MODE: "inline",
            FEATURE_PHASE2: process.env.E2E_PHASE2 === "off" ? "0" : "1",
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      ],
});
