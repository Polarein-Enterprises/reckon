/**
 * Plan shape shared by the AI planner, the rule-based planner, the verifier and the review screen.
 *
 * `AiPlanSchema` is what Claude must return (sent as a JSON schema via structured outputs).
 * `PlanDraft` is the looser in-app shape: the rule-based planner leaves size/points/confidence empty.
 */
import { z } from "zod";
import { DEFAULT_CATEGORY_KEYS, type DefaultCategoryKey } from "../services/category-defaults";

export const SIZES = ["XS", "S", "M", "L", "XL"] as const;
export type Size = (typeof SIZES)[number];

/** Effort units per size (brief section 9.1). Used to snap model points onto the scale. */
export const SIZE_POINTS: Record<Size, number> = { XS: 1, S: 2, M: 3, L: 5, XL: 8 };
export const ALLOWED_POINTS = [1, 2, 3, 5, 8, 13] as const;

const isoDate = z.string().describe("ISO date YYYY-MM-DD");

export const AiTaskSchema = z.object({
  key: z.string().describe("Local key unique within the plan, e.g. t1, t2"),
  title: z.string().describe("Short imperative title, under 80 characters"),
  description: z.string().describe("One or two sentences restating what the PRD asks for. No new scope."),
  acceptance_criteria: z
    .array(z.string())
    .describe("Checks taken from the PRD text. Empty if the PRD states none; do not invent any."),
  size: z.enum(SIZES).describe("Relative effort: XS < half a day, S about a day, M 2-3 days, L about a week, XL more than a week"),
  points: z.number().int().describe("Effort points on the scale 1, 2, 3, 5, 8, 13, consistent with size"),
  confidence: z
    .number()
    .describe("0 to 1: how sure you are that the PRD asks for exactly this task. Below 0.6 means a person should check it."),
  category: z
    .enum(DEFAULT_CATEGORY_KEYS)
    .nullable()
    .optional()
    .describe("Kind of work: build, fix, design, write, research, review, operate, support or other"),
  depends_on: z.array(z.string()).describe("Keys of tasks that must finish first, only when the PRD implies the order"),
  suggested_start: isoDate.nullable().describe("Only when the PRD or the user gave dates; otherwise null"),
  suggested_due: isoDate.nullable().describe("Only when the PRD or the user gave dates; otherwise null"),
  source_section_id: z.string().describe("The id attribute of the <section> the quote comes from"),
  source_quote: z
    .string()
    .describe("Exact, contiguous text copied from that section (one sentence or list item, at most 300 characters)"),
});

export const AiEpicSchema = z.object({
  key: z.string(),
  title: z.string(),
  source_section_id: z.string().nullable(),
  tasks: z.array(AiTaskSchema),
});

export const AiMilestoneSchema = z.object({
  key: z.string(),
  title: z.string(),
  source_section_id: z.string().nullable(),
  suggested_due: isoDate.nullable().describe("Only when the PRD or the user gave a date for it; otherwise null"),
  epics: z.array(AiEpicSchema),
});

export const AiQuestionSchema = z.object({
  key: z.string(),
  question: z.string().describe("A question for the PRD owner, in plain language"),
  reason: z.string().describe("Why it blocks planning: ambiguous, missing, contradictory, or no clear owner"),
  source_section_id: z.string().nullable(),
  source_quote: z.string().nullable().describe("Exact text the question is about, or null if it is about something missing"),
});

export const AiPlanSchema = z.object({
  milestones: z.array(AiMilestoneSchema),
  questions: z.array(AiQuestionSchema),
});

export type AiPlan = z.infer<typeof AiPlanSchema>;
export type AiTask = z.infer<typeof AiTaskSchema>;

/* ---------- In-app draft shape (both planners produce this) ---------- */

export interface PlanTask {
  key: string;
  title: string;
  description: string;
  acceptance_criteria: string[];
  size: Size | null;
  points: number | null;
  confidence: number | null;
  /** Suggested kind of work (MATH_SPEC 21), a default category key; absent or null when none. */
  category?: DefaultCategoryKey | null;
  depends_on: string[];
  suggested_start: string | null;
  suggested_due: string | null;
  source_section_id: string;
  source_quote: string;
}

export interface PlanEpic {
  key: string;
  title: string;
  source_section_id: string | null;
  tasks: PlanTask[];
}

export interface PlanMilestone {
  key: string;
  title: string;
  source_section_id: string | null;
  suggested_due: string | null;
  epics: PlanEpic[];
}

export interface PlanQuestion {
  key: string;
  question: string;
  reason: string;
  source_section_id: string | null;
  source_quote: string | null;
}

export interface PlanDraft {
  generator: "rules" | "ai";
  model: string | null;
  milestones: PlanMilestone[];
  questions: PlanQuestion[];
  warnings: string[];
}

export function aiPlanToDraft(plan: AiPlan, model: string): PlanDraft {
  return { generator: "ai", model, milestones: plan.milestones, questions: plan.questions, warnings: [] };
}

export function allTasks(plan: { milestones: PlanMilestone[] }): PlanTask[] {
  return plan.milestones.flatMap((m) => m.epics.flatMap((e) => e.tasks));
}
