import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decrypt, encrypt, generateToken, hashToken, safeEqual } from "../../src/server/crypto";
import { parseEnv } from "../../src/server/env";

describe("crypto", () => {
  it("round-trips, including unicode and empty strings", () => {
    for (const text of ["secret_ntn_abc123", "", "Grüße, 日本語 🙂", "x".repeat(10_000)]) {
      expect(decrypt(encrypt(text))).toBe(text);
    }
  });

  it("uses a fresh IV: same plaintext gives different ciphertext", () => {
    expect(encrypt("same")).not.toBe(encrypt("same"));
  });

  it("is versioned", () => {
    expect(encrypt("a")).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(() => decrypt("v2.AAAA")).toThrow(/version/);
    expect(() => decrypt("garbage")).toThrow();
  });

  it("detects tampering in every part of the payload", () => {
    const ct = encrypt("do not touch");
    const [v, body] = ct.split(".");
    const raw = Buffer.from(body, "base64url");
    for (const index of [0, 11, 12, 27, 28, raw.length - 1]) {
      const copy = Buffer.from(raw);
      copy[index] ^= 0x01;
      expect(() => decrypt(`${v}.${copy.toString("base64url")}`), `byte ${index}`).toThrow();
    }
    expect(() => decrypt(`${v}.${raw.subarray(0, raw.length - 1).toString("base64url")}`)).toThrow();
  });

  it("fails with a different key", () => {
    const ct = encrypt("x");
    expect(() => decrypt(ct, { key: randomBytes(32) })).toThrow();
  });

  it("binds ciphertext to its aad", () => {
    const ct = encrypt("token", { aad: "integration:1" });
    expect(decrypt(ct, { aad: "integration:1" })).toBe("token");
    expect(() => decrypt(ct, { aad: "integration:2" })).toThrow();
    expect(() => decrypt(ct)).toThrow();
  });

  it("hashToken is a stable SHA-256 hex digest", () => {
    expect(hashToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(hashToken("a")).not.toBe(hashToken("b"));
  });

  it("generateToken is long, unique and url safe", () => {
    const a = generateToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(generateToken());
    expect(safeEqual(a, a)).toBe(true);
    expect(safeEqual(a, generateToken())).toBe(false);
  });
});

describe("env", () => {
  const base = {
    DATABASE_URL: "postgres://x",
    BETTER_AUTH_SECRET: "s".repeat(32),
    ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  };
  it("parses with defaults and treats empty strings as unset", () => {
    const e = parseEnv({ ...base, GOOGLE_CLIENT_ID: "", ALLOWED_EMAILS: " A@x.com, b@y.com ,", FEATURE_PHASE2: "true" });
    expect(e.GOOGLE_CLIENT_ID).toBeUndefined();
    expect(e.ALLOWED_EMAILS).toEqual(["a@x.com", "b@y.com"]);
    expect(e.FEATURE_PHASE2).toBe(true);
    expect(parseEnv(base).FEATURE_PHASE2).toBe(false);
    expect(parseEnv(base).ALLOWED_EMAILS).toEqual([]);
  });
  it("explains what is wrong", () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL is required[\s\S]*BETTER_AUTH_SECRET[\s\S]*ENCRYPTION_KEY/);
    expect(() => parseEnv({ ...base, ENCRYPTION_KEY: "short" })).toThrow(/32 bytes/);
  });
  it("accepts NOTION_API_BASE outside production and refuses it in production", () => {
    expect(parseEnv({ ...base, NOTION_API_BASE: "http://localhost:3399" }).NOTION_API_BASE).toBe("http://localhost:3399");
    expect(() => parseEnv({ ...base, NODE_ENV: "production", NOTION_API_BASE: "http://localhost:3399" })).toThrow(/NOTION_API_BASE[\s\S]*refused in production/);
    expect(parseEnv({ ...base, NODE_ENV: "production" }).NOTION_API_BASE).toBeUndefined();
  });
});
