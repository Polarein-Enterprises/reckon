import { describe, expect, it } from "vitest";
import type { AiAvailability, PlanClient } from "./ai-plan";
import { confidenceWord, reviewDraftSchema, USER_MILESTONE_TITLE } from "./draft";
import type { AiPlan } from "./plan-schema";
import { AI_OFF_NOTICE, planPrd, type PipelineEvent } from "./pipeline";
import { parseSections } from "./sections";

const text = `# Checkout

## Saved cards
- Users can save a card at checkout
- Users can delete a saved card

## Receipts
Receipts must be emailed within one minute of payment.

## Non-goals
- Crypto payments
`;
const doc = { text, tree: parseSections(text) };
const sec = (title: string) => doc.tree.sections.find((s) => s.title === title)!.id;

const input = { title: "Checkout", startDate: null, targetDate: "2027-03-31", team: ["Asha"], userTasks: [] };

async function collect(gen: AsyncGenerator<PipelineEvent>) {
  const out: PipelineEvent[] = [];
  for await (const e of gen) out.push(e);
  return out;
}
const draftOf = (events: PipelineEvent[]) => {
  const d = events.find((e) => e.type === "draft");
  if (d?.type !== "draft") throw new Error("no draft");
  return d.draft;
};

const aiOn: AiAvailability = { enabled: true, reason: null, config: { model: "claude-opus-5-5", maxCostUsd: 1, effort: "medium", refusalFallback: true } };
const aiOff: AiAvailability = { enabled: false, reason: "no key", config: aiOn.config };

function fakeClient(plan: AiPlan | null, stopReason = "end_turn"): PlanClient {
  const json = JSON.stringify(plan);
  return {
    beta: {
      messages: {
        countTokens: async () => ({ input_tokens: 1_000 }),
        stream: (params: Record<string, unknown>) => ({
          async *[Symbol.asyncIterator]() {
            yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: json } };
          },
          finalMessage: async () => ({
            model: params.model,
            stop_reason: stopReason,
            parsed_output: plan,
            content: [{ type: "text", text: json }],
            usage: { input_tokens: 1_000, output_tokens: 2_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, iterations: [] },
          }),
        }),
      },
    },
  } as unknown as PlanClient;
}

const task = (key: string, title: string, quote: string, section: string, confidence: number) => ({
  key,
  title,
  description: title,
  acceptance_criteria: [],
  size: "S" as const,
  points: 2,
  confidence,
  depends_on: [],
  suggested_start: null,
  suggested_due: null,
  source_section_id: section,
  source_quote: quote,
});

const aiPlan: AiPlan = {
  milestones: [
    {
      key: "m1",
      title: "Cards",
      source_section_id: sec("Saved cards"),
      suggested_due: "2027-02-01",
      epics: [
        {
          key: "e1",
          title: "Saved cards",
          source_section_id: sec("Saved cards"),
          tasks: [
            task("t1", "Save a card", "Users can save a card at checkout", sec("Saved cards"), 0.92),
            task("t2", "Email receipts", "Receipts must be emailed within one minute of payment.", sec("Receipts"), 0.5),
            task("t3", "Apple Pay", "Users can pay with Apple Pay", sec("Saved cards"), 0.8),
          ],
        },
      ],
    },
  ],
  questions: [],
};

describe("planPrd", () => {
  it("without a key: rule-based plan, says AI is off, verified quotes", async () => {
    const events = await collect(planPrd(doc, input, { ai: aiOff }));
    expect(events.find((e) => e.type === "notice")).toEqual({ type: "notice", message: AI_OFF_NOTICE });
    const draft = draftOf(events);
    expect(reviewDraftSchema.safeParse(draft).success).toBe(true);
    expect(draft.generator).toBe("rules");
    expect(draft.notice).toBe(AI_OFF_NOTICE);
    expect(draft.tasks.map((t) => t.title)).toEqual(["Save a card at checkout", "Delete a saved card", "Receipts must be emailed within one minute of payment"]);
    expect(draft.tasks.every((t) => t.accepted && text.slice(t.quoteStart!, t.quoteEnd!) === t.quote)).toBe(true);
    expect(draft.tasks.some((t) => /crypto/i.test(t.title))).toBe(false);
  });

  it("with a key: Claude's plan is verified; unquotable tasks become questions; low confidence is flagged", async () => {
    const events = await collect(planPrd(doc, input, { ai: aiOn, client: fakeClient(aiPlan) }));
    const draft = draftOf(events);
    expect(draft.generator).toBe("ai");
    expect(draft.usage?.costUsd).toBeGreaterThan(0);
    expect(draft.tasks.map((t) => t.key)).toEqual(["t1", "t2"]);
    expect(draft.questions.some((q) => q.origin === "unverified_task" && q.question.includes("Apple Pay"))).toBe(true);
    const low = draft.tasks.find((t) => t.key === "t2")!;
    expect(low.needsReview).toBe(true);
    expect(low.accepted).toBe(false);
    expect(low.sectionId).toBe(sec("Receipts"));
    expect(confidenceWord(low.confidence)).toBe("low");
    expect(draft.milestones[0].dueDate).toBe("2027-02-01");
    expect(events.some((e) => e.type === "progress" && /costs at most/.test(e.message))).toBe(true);
  });

  it("falls back to the rule-based plan when Claude refuses, and says so", async () => {
    const events = await collect(planPrd(doc, input, { ai: aiOn, client: fakeClient(null, "refusal") }));
    const draft = draftOf(events);
    expect(draft.generator).toBe("rules");
    expect(draft.notice).toMatch(/Claude could not plan this PRD/);
    expect(draft.tasks.length).toBe(3);
  });

  it("mode rules skips Claude even with a key", async () => {
    const draft = draftOf(await collect(planPrd(doc, input, { ai: aiOn, client: fakeClient(aiPlan), mode: "rules" })));
    expect(draft.generator).toBe("rules");
  });

  it("links the person's tasks to sections, flags duplicates and keeps unmatched ones in their own milestone", async () => {
    const userTasks = [
      { title: "Delete saved cards", points: 3, size: null, dueDate: null },
      { title: "Receipt email template", points: null, size: "S" as const, dueDate: "2027-01-15" },
      { title: "Dark mode", points: null, size: null, dueDate: null },
    ];
    const draft = draftOf(await collect(planPrd(doc, { ...input, userTasks }, { ai: aiOff })));
    const [dup, receipt, dark] = draft.tasks.filter((t) => t.origin === "user");
    expect(dup.duplicateOf?.title).toBe("Delete a saved card");
    expect(dup.accepted).toBe(false);
    expect(dup.match?.sectionId).toBe(sec("Saved cards"));
    expect(receipt.match?.sectionId).toBe(sec("Receipts"));
    expect(receipt.milestoneKey).toBe(draft.tasks.find((t) => t.origin === "prd" && t.sectionId === sec("Receipts"))!.milestoneKey);
    expect(receipt.dueDate).toBe("2027-01-15");
    expect(dark.match).toBeNull();
    expect(dark.reasons).toEqual(["not_in_prd"]);
    expect(draft.milestones.find((m) => m.key === dark.milestoneKey)?.title).toBe(USER_MILESTONE_TITLE);
    // "Receipt email template" overlaps the PRD's receipt-email task, so it is flagged too.
    expect(receipt.duplicateOf?.title).toBe("Receipts must be emailed within one minute of payment");
    expect(draft.stats).toMatchObject({ userTasks: 3, userTasksMatched: 2, duplicates: 2 });
  });
});
