import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { PlanDraft, PlanTask } from "./plan-schema";
import { buildRulePlan } from "./rule-plan";
import { parseSections } from "./sections";
import { verifyPlan } from "./verify";

const text = `# Spec

## Inbox
Approvers must see a list of payments, sorted by due date.
Approvers can't approve their own payments.

## Audit
Every approval must be recorded with the user and a timestamp.

## Reports
Finance needs a monthly report.
`;
const doc = { text, tree: parseSections(text) };
const sec = (title: string) => doc.tree.sections.find((s) => s.title === title)!.id;

function task(partial: Partial<PlanTask> & { key: string; source_quote: string }): PlanTask {
  return {
    title: partial.key,
    description: "",
    acceptance_criteria: [],
    size: "M",
    points: 3,
    confidence: 0.9,
    depends_on: [],
    suggested_start: null,
    suggested_due: null,
    source_section_id: sec("Inbox"),
    ...partial,
  };
}

function draft(tasks: PlanTask[], extra: Partial<PlanDraft> = {}): PlanDraft {
  return {
    generator: "ai",
    model: "test",
    milestones: [{ key: "m1", title: "M1", source_section_id: null, suggested_due: null, epics: [{ key: "e1", title: "E1", source_section_id: null, tasks }] }],
    questions: [],
    warnings: [],
    ...extra,
  };
}

describe("verifyPlan", () => {
  it("verifies quotes despite curly quotes, case and line breaks, and records offsets", () => {
    const v = verifyPlan(draft([task({ key: "t1", source_quote: "approvers can’t approve their OWN payments." })]), doc);
    const t = v.milestones[0].epics[0].tasks[0];
    expect(text.slice(t.verification.quoteStart, t.verification.quoteEnd)).toBe("Approvers can't approve their own payments");
    expect(t.verification.needsReview).toBe(false);
    expect(v.stats.tasksVerified).toBe(1);
  });

  it("demotes tasks with invented quotes to questions, or drops them", () => {
    const d = draft([task({ key: "t1", title: "Add Slack alerts", source_quote: "Approvers get Slack alerts." })]);
    const demoted = verifyPlan(d, doc);
    expect(demoted.stats).toMatchObject({ tasksIn: 1, tasksVerified: 0, tasksDemoted: 1 });
    expect(demoted.questions[0]).toMatchObject({ origin: "unverified_task" });
    expect(demoted.questions[0].question).toContain("Add Slack alerts");
    expect(demoted.milestones).toEqual([]);
    const dropped = verifyPlan(d, doc, { unverified: "drop" });
    expect(dropped.stats.tasksDropped).toBe(1);
    expect(dropped.questions).toEqual([]);
  });

  it("corrects a wrong section id and flags it for review", () => {
    const v = verifyPlan(draft([task({ key: "t1", source_quote: "Every approval must be recorded", source_section_id: sec("Inbox") })]), doc);
    const t = v.milestones[0].epics[0].tasks[0];
    expect(t.source_section_id).toBe(sec("Audit"));
    expect(t.verification.reasons).toContain("section_corrected");
    expect(t.verification.needsReview).toBe(true);
  });

  it("flags low confidence, clamps confidence and snaps points to the size", () => {
    const v = verifyPlan(
      draft([
        task({ key: "t1", source_quote: "sorted by due date", confidence: 0.4, size: "L", points: 2 }),
        task({ key: "t2", source_quote: "Every approval must be recorded", source_section_id: sec("Audit"), confidence: 1.7, size: "L", points: 8 }),
      ]),
      doc,
    );
    const [t1, t2] = v.milestones[0].epics[0].tasks;
    expect(t1.verification.reasons).toEqual(expect.arrayContaining(["low_confidence", "points_snapped"]));
    expect(t1.points).toBe(5);
    expect(t1.verification.needsReview).toBe(true);
    expect(t2.points).toBe(8); // neighbour on the scale is accepted
    expect(t2.confidence).toBe(1);
  });

  it("removes invented dates unless the PRD or the user gave dates", () => {
    const d = draft([task({ key: "t1", source_quote: "sorted by due date", suggested_due: "2027-05-01" })]);
    const noDates = verifyPlan(d, doc);
    expect(noDates.milestones[0].epics[0].tasks[0].suggested_due).toBeNull();
    expect(noDates.milestones[0].epics[0].tasks[0].verification.reasons).toContain("dates_removed");
    const withUserDate = verifyPlan(d, doc, { userContext: "Target date: 30 June 2027" });
    expect(withUserDate.milestones[0].epics[0].tasks[0].suggested_due).toBe("2027-05-01");
  });

  it("drops unknown dependencies and breaks cycles", () => {
    const v = verifyPlan(
      draft([
        task({ key: "t1", source_quote: "sorted by due date", depends_on: ["t2", "t9"] }),
        task({ key: "t2", source_quote: "Every approval must be recorded", source_section_id: sec("Audit"), depends_on: ["t1"] }),
      ]),
      doc,
    );
    const [t1, t2] = v.milestones[0].epics[0].tasks;
    expect(t1.depends_on).toEqual(["t2"]);
    expect(t2.depends_on).toEqual([]);
    expect(v.warnings.some((w) => w.includes("circular"))).toBe(true);
  });

  it("nulls question quotes that are not in the PRD", () => {
    const v = verifyPlan(
      draft([], {
        questions: [
          { key: "q1", question: "Which report format?", reason: "missing", source_section_id: null, source_quote: "Finance needs a monthly report" },
          { key: "q2", question: "Invented?", reason: "x", source_section_id: null, source_quote: "Not in the document at all" },
        ],
      }),
      doc,
    );
    expect(v.questions[0].source_section_id).toBe(sec("Reports"));
    expect(v.questions[1].source_quote).toBeNull();
    expect(v.stats.questionsWithUnverifiedQuote).toBe(1);
  });

  it("reports coverage and gaps per section", () => {
    const v = verifyPlan(draft([task({ key: "t1", source_quote: "sorted by due date" })]), doc);
    const cov = Object.fromEntries(v.coverage.map((c) => [c.title, c]));
    expect(cov.Inbox).toMatchObject({ taskCount: 1, gap: false });
    expect(cov.Audit.gap).toBe(true);
    expect(cov.Spec.taskCount).toBe(1); // parent counts descendants
    expect(v.stats).toMatchObject({ workSections: 3, workSectionsCovered: 1 });
  });

  it("every rule-plan task verifies (property over generated bullet documents)", () => {
    fc.assert(
      fc.property(
        fc.array(fc.array(fc.constantFrom("export", "CSV", "users", "must", "sync", "“fast”", "offline", "list", "items", "(beta)"), { minLength: 2, maxLength: 8 }), { minLength: 1, maxLength: 8 }),
        (items) => {
          const body = items.map((words) => `- ${words.join(" ")}`).join("\n");
          const t = `# App\n\n## Work\n${body}\n`;
          const d = { text: t, tree: parseSections(t) };
          const v = verifyPlan(buildRulePlan(d), d);
          expect(v.stats.tasksDemoted).toBe(0);
          expect(v.stats.tasksVerified).toBe(v.stats.tasksIn);
        },
      ),
    );
  });
});
