/// <reference types="node" />
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, expect, it } from "vitest";
import { buildReport } from "../src/index";
import { tracked } from "./make";

const dir = mkdtempSync(join(tmpdir(), "reckon-export-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const run = (to: string) => execFileSync(process.execPath, [resolve(import.meta.dirname, "../../../scripts/export-connect.mjs"), to], { encoding: "utf8", stdio: "pipe" });

it("the exported folder works alone, gives the same report, and is the same every time", { timeout: 120_000 }, async () => {
  const [a, b] = [join(dir, "a"), join(dir, "b")];
  run(a);
  run(b);
  expect(readFileSync(join(a, "VERSION"), "utf8")).toBe(readFileSync(join(b, "VERSION"), "utf8"));
  const alone = (await import(/* @vite-ignore */ join(a, "index.js"))) as { buildReport: typeof buildReport };
  const s = tracked(60);
  expect(JSON.stringify(alone.buildReport(s))).toBe(JSON.stringify(buildReport(s)));
  expect(readFileSync(join(a, "THIRD_PARTY_NOTICES.md"), "utf8")).toContain("CC BY 4.0");
  const page = readFileSync(join(a, "react/index.js"), "utf8");
  expect(page.startsWith('"use client";')).toBe(true);
});
it("does not overwrite a folder it did not make", () => {
  writeFileSync(join(dir, "mine.txt"), "keep");
  expect(() => run(dir)).toThrow();
  expect(readFileSync(join(dir, "mine.txt"), "utf8")).toBe("keep");
});
