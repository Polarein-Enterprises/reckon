import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseSections } from "./sections";
import { findDuplicateTasks, fitVectorizer, similarity, similarTasks, traceToSections } from "./similarity";

describe("similarity", () => {
  const v = fitVectorizer(["export the audit log to csv", "approve payments in bulk", "dark mode"], "tfidf");

  it("is 1 for identical text, 0 for disjoint text, and symmetric", () => {
    expect(similarity(v, "Export audit log", "export audit log")).toBeCloseTo(1, 10);
    expect(similarity(v, "dark mode", "approve payments")).toBe(0);
    fc.assert(
      fc.property(fc.string(), fc.string(), (a, b) => {
        const s1 = similarity(v, a, b);
        expect(s1).toBeCloseTo(similarity(v, b, a), 12);
        expect(s1).toBeGreaterThanOrEqual(0);
        expect(s1).toBeLessThanOrEqual(1);
      }),
    );
  });

  it("character trigrams link spelling variants that word tokens miss", () => {
    const w = fitVectorizer([], "tfidf");
    const c = fitVectorizer([], "tfidf_char");
    expect(similarity(w, "signin flow", "sign-in flow")).toBeLessThan(similarity(c, "signin flow", "sign-in flow"));
  });
});

describe("traceToSections", () => {
  const text = `# App
## Approval inbox
Approvers see payments waiting for a decision, sorted by due date, and can approve in bulk.
## Audit log
Every approval is recorded. Auditors export the log to CSV.
## Notifications
Email approvers when a payment reaches their step.`;
  const sections = parseSections(text).sections;
  const id = (t: string) => sections.find((s) => s.title === t)!.id;

  it("places a hand-written task in the matching section", () => {
    expect(traceToSections({ title: "CSV export for auditors" }, sections).best?.sectionId).toBe(id("Audit log"));
    expect(traceToSections({ title: "Bulk approve" }, sections).best?.sectionId).toBe(id("Approval inbox"));
    expect(traceToSections({ title: "Bulk approve" }, sections, { method: "bm25" }).best?.sectionId).toBe(id("Approval inbox"));
  });
  it("returns null for work the PRD does not mention", () => {
    expect(traceToSections({ title: "Kubernetes autoscaling" }, sections).best).toBeNull();
  });
});

describe("duplicates", () => {
  const tasks = [
    { id: "a", title: "Export audit log to CSV" },
    { id: "b", title: "CSV export of the audit log" },
    { id: "c", title: "Dark mode" },
    { id: "d", title: "Bulk approve payments" },
  ];
  it("finds paraphrased duplicates and nothing else", () => {
    const pairs = findDuplicateTasks(tasks);
    expect(pairs.map((p) => [p.a, p.b])).toEqual([["a", "b"]]);
  });
  it("suggests similar existing tasks for a new one", () => {
    const hits = similarTasks({ title: "Audit log CSV export" }, tasks);
    expect(hits[0].b).toMatch(/^[ab]$/);
    expect(hits.every((h) => h.b !== "c")).toBe(true);
  });
});
