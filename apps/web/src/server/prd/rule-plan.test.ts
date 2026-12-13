import { describe, expect, it } from "vitest";
import { allTasks } from "./plan-schema";
import { buildRulePlan, isQuestionItem, makeTitle, ownRole } from "./rule-plan";
import { parseSections, type Section } from "./sections";

function plan(text: string) {
  const tree = parseSections(text);
  return { text, tree, plan: buildRulePlan({ text, tree }) };
}

const prd = `# Exports PRD

## Goals
- Users must be happy.

## Non-goals
- Users must not get PDF export.

## 1. Requirements

### 1.1 CSV export
- Users must be able to export the task list to CSV.
  - Columns match the visible table.
- Export maybe includes archived tasks?

The system should email a link when the export is ready. Exports are kept for 7 days.

### 1.2 Limits
| ID | Requirement | Priority |
|---|---|---|
| EX-1 | Exports over 10,000 rows run in the background. | Must |
| EX-2 | Add Excel format. | Won't |

## Acceptance criteria

**AC for EX-1**
- Given 20,000 rows, the user gets an email within 5 minutes.

## Rollout
| Phase | Date |
|---|---|
| Beta (1.1) | 15 March 2027 |
| GA | TBD |

## Open questions
- Who can export other people's tasks?
`;

describe("buildRulePlan", () => {
  const { text, tree, plan: p } = plan(prd);
  const tasks = allTasks(p);
  const titles = tasks.map((t) => t.title);

  it("makes tasks from list items, requirement rows and modal sentences only in work sections", () => {
    expect(titles).toEqual([
      "Export the task list to CSV",
      "Email a link when the export is ready",
      "Exports over 10,000 rows run in the background",
    ]);
    expect(titles.some((t) => /happy|PDF/i.test(t))).toBe(false);
    expect(titles.some((t) => /Excel/.test(t))).toBe(false); // Won't-have row
  });

  it("cites an exact passage of the PRD in the right section for every task", () => {
    for (const t of tasks) {
      expect(text.includes(t.source_quote)).toBe(true);
      const sec = tree.byId.get(t.source_section_id) as Section;
      expect(text.slice(sec.bodyStart, sec.end)).toContain(t.source_quote);
    }
  });

  it("leaves sizes, points, confidence and dates empty", () => {
    for (const t of tasks) {
      expect(t.size).toBeNull();
      expect(t.points).toBeNull();
      expect(t.confidence).toBeNull();
      expect(t.suggested_due).toBeNull();
    }
  });

  it("turns nested items and acceptance-criteria sections into acceptance criteria", () => {
    expect(tasks[0].acceptance_criteria).toEqual(["Columns match the visible table."]);
    expect(tasks[2].acceptance_criteria).toEqual(["Given 20,000 rows, the user gets an email within 5 minutes."]);
  });

  it("uses the PRD's own milestones with their dates and assigns epics by section number", () => {
    expect(p.milestones.map((m) => [m.title, m.suggested_due])).toEqual([
      ["Beta", "2027-03-15"],
      ["GA", null],
    ]);
    expect(p.milestones[0].epics.map((e) => e.title)).toEqual(["CSV export", "Limits"]);
  });

  it("asks about question items, ambiguity and open questions", () => {
    const qs = p.questions.map((q) => q.question);
    expect(qs).toContain("Export maybe includes archived tasks?");
    expect(qs).toContain("Who can export other people's tasks?");
    expect(qs.some((q) => q.includes("GA | TBD"))).toBe(true);
    for (const q of p.questions) expect(q.source_quote === null || text.includes(q.source_quote)).toBe(true);
  });

  it("falls back to one milestone per work section when the PRD has none", () => {
    const { plan: q } = plan("# App\n\n## Accounts\n- sign in with email\n\n## Design\n- dark mode\n\n## Out of scope\n- web version\n");
    expect(q.milestones.map((m) => m.title)).toEqual(["Accounts", "Design"]);
    expect(allTasks(q).map((t) => t.title)).toEqual(["Sign in with email", "Dark mode"]);
  });

  it("returns an empty plan for a document with no work", () => {
    const { plan: q } = plan("# Background\nWe looked at the market.\n");
    expect(q.milestones).toEqual([]);
  });
});

describe("helpers", () => {
  it("makeTitle strips numbering and subject + modal but keeps negation and passives", () => {
    expect(makeTitle("4.1.1 Admins must be able to create a policy. More text.")).toBe("Create a policy");
    expect(makeTitle("An approver must not approve their own payment.")).toBe("An approver must not approve their own payment");
    expect(makeTitle("Audit entries must be immutable.")).toBe("Audit entries must be immutable");
    expect(makeTitle("FR-2 **Associates** record a grade.")).toBe("Associates record a grade");
    expect(makeTitle("x ".repeat(80)).length).toBeLessThanOrEqual(91);
  });
  it("isQuestionItem only when the item opens with a question", () => {
    expect(isQuestionItem("weekly summary? not sure anyone wants this")).toBe(true);
    expect(isQuestionItem("privacy policy needs updating – who owns that?")).toBe(false);
    expect(isQuestionItem("expiry date: user picks it. maybe OCR?")).toBe(false);
  });
  it("ownRole classifies common PRD headings", () => {
    const role = (title: string) => ownRole({ title } as Section);
    expect(role("Goals and non-goals")).toBe("non_work");
    expect(role("Not in v1")).toBe("non_goals");
    expect(role("Open stuff")).toBe("questions");
    expect(role("Rollout")).toBe("milestones");
    expect(role("Launch")).toBe("work");
    expect(role("User management")).toBe("work");
  });
});
