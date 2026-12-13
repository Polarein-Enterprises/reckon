import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { builtForE2E, testHooksAllowed } from "./e2e-build";
import { parseEnv } from "./env";

// Outside a Next build (vitest, the tsx worker, scripts) the build-time constant does not exist.
// Only `next build` with RECKON_E2E_BUILD=1 defines it (next.config.ts, compiler.defineServer);
// vi.stubGlobal stands in for that build here. scripts/check-e2e-build.ts checks real builds.
const base = {
  DATABASE_URL: "postgres://x",
  BETTER_AUTH_SECRET: "s".repeat(32),
  ENCRYPTION_KEY: randomBytes(32).toString("base64"),
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("test hooks outside a Next build (worker, scripts)", () => {
  it("are on in development and tests", () => {
    vi.stubEnv("NODE_ENV", "test");
    expect(testHooksAllowed()).toBe(true);
    vi.stubEnv("NODE_ENV", "development");
    expect(testHooksAllowed()).toBe(true);
  });

  it("stay off in production even with RECKON_E2E_BUILD=1 set at runtime", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RECKON_E2E_BUILD", "1");
    vi.stubEnv("E2E_OTP_FILE", "/tmp/otp.jsonl");
    expect(builtForE2E()).toBe(false);
    expect(testHooksAllowed()).toBe(false);
  });

  it("refuse NOTION_API_BASE in production even with RECKON_E2E_BUILD=1 set at runtime", () => {
    vi.stubEnv("RECKON_E2E_BUILD", "1");
    expect(() => parseEnv({ ...base, NODE_ENV: "production", RECKON_E2E_BUILD: "1", NOTION_API_BASE: "https://evil.example" })).toThrow(
      /NOTION_API_BASE[\s\S]*refused in production/,
    );
  });
});

describe("test hooks in a build made for the e2e suite", () => {
  it("are on in production only when the build defined the constant as true", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubGlobal("__RECKON_E2E_BUILD__", false);
    expect(testHooksAllowed()).toBe(false);
    vi.stubGlobal("__RECKON_E2E_BUILD__", "1");
    expect(testHooksAllowed()).toBe(false);
    vi.stubGlobal("__RECKON_E2E_BUILD__", true);
    expect(testHooksAllowed()).toBe(true);
    expect(parseEnv({ ...base, NODE_ENV: "production", NOTION_API_BASE: "http://localhost:3399" }).NOTION_API_BASE).toBe("http://localhost:3399");
  });
});
