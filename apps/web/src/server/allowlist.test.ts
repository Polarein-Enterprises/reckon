import { describe, expect, it } from "vitest";
import { DEMO_EMAIL, isAllowedBy, seedSignInLines } from "./allowlist";

describe("allowlist", () => {
  it("an empty list lets anyone in; otherwise only listed addresses, case and spaces ignored", () => {
    expect(isAllowedBy([], "anyone@example.com")).toBe(true);
    expect(isAllowedBy(["a@x.com"], " A@X.com ")).toBe(true);
    expect(isAllowedBy(["a@x.com"], "b@x.com")).toBe(false);
  });

  it("has no exception for the demo address", () => {
    expect(isAllowedBy(["you@example.com"], DEMO_EMAIL)).toBe(false);
  });
});

describe("seed sign-in lines", () => {
  it("names the address to sign in with", () => {
    expect(seedSignInLines(DEMO_EMAIL, [], "http://localhost:3000")).toEqual([
      "sign in at http://localhost:3000/sign-in as demo@reckon.local (with RESEND_API_KEY empty, the code is printed in the dev server log)",
    ]);
  });

  it("when ALLOWED_EMAILS would refuse it, prints the line to put in .env.local", () => {
    const lines = seedSignInLines(DEMO_EMAIL, ["you@example.com"], "http://localhost:3000");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toMatch(/does not include demo@reckon\.local/);
    expect(lines[2]).toBe("  ALLOWED_EMAILS=you@example.com,demo@reckon.local");
    expect(seedSignInLines(DEMO_EMAIL, ["you@example.com", DEMO_EMAIL], "http://x")).toHaveLength(1);
  });
});
