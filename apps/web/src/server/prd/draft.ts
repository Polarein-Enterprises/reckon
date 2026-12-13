/**
 * The review draft: what the PRD review screen edits and what is saved server-side
 * (`prd_documents.proposal`) so a refresh keeps the person's edits.
 *
 * `buildDraft` turns a verified plan (either planner) plus the user's own task list into a draft:
 * - every planner task keeps its verified quote offsets; tasks flagged by the verifier start unchecked
 * - each user-supplied task is linked to its best PRD section by TF-IDF (`similarity.ts`), with the score
 * - user tasks that look like a planner task are flagged as possible duplicates and start unchecked
 *
 * Pure: no I/O. Shared by the plan route, the save/commit actions and the client (types only).
 */
import { z } from "zod";
import { defaultCategoryName, suggestCategory } from "../services/category-defaults";
import { SIZES } from "./plan-schema";
import type { PrdDoc } from "./rule-plan";
import { similarTasks, traceToSections, type TraceableSection } from "./similarity";
import type { SectionCoverage, VerifiedPlan } from "./verify";

export const DRAFT_VERSION = 1 as const;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD");
const key = z.string().min(1).max(60);

export const draftMilestoneSchema = z.object({
  key,
  title: z.string().trim().min(1).max(200),
  dueDate: isoDate.nullable(),
  sectionId: z.string().max(60).nullable(),
});

export const draftEpicSchema = z.object({
  key,
  milestoneKey: key,
  title: z.string().trim().min(1).max(200),
  sectionId: z.string().max(60).nullable(),
});

export const draftTaskSchema = z.object({
  key,
  milestoneKey: key,
  epicKey: key.nullable(),
  title: z.string().trim().min(1, "A task needs a title").max(300),
  description: z.string().max(20_000),
  acceptanceCriteria: z.array(z.string().max(2_000)).max(50),
  size: z.enum(SIZES).nullable(),
  points: z.number().min(0).max(1000).nullable(),
  confidence: z.number().min(0).max(1).nullable(),
  /** Category name or default key (MATH_SPEC 21): the planner's suggestion, editable; matched to the workspace's categories on commit. */
  category: z.string().trim().max(60).nullable().default(null),
  dependsOn: z.array(key).max(50),
  startDate: isoDate.nullable(),
  dueDate: isoDate.nullable(),
  /** Stable section id (`sec_…`) the task traces to, or null. */
  sectionId: z.string().max(60).nullable(),
  /** Verified PRD passage (planner tasks only). */
  quote: z.string().max(2_000).nullable(),
  quoteStart: z.number().int().min(0).nullable(),
  quoteEnd: z.number().int().min(0).nullable(),
  origin: z.enum(["prd", "user"]),
  accepted: z.boolean(),
  needsReview: z.boolean(),
  reasons: z.array(z.string().max(60)).max(20),
  /** User tasks: best PRD section by TF-IDF, with its cosine score (null when nothing reached the threshold). */
  match: z.object({ sectionId: z.string().max(60), score: z.number() }).nullable(),
  /** Possible duplicate of another task in the draft. */
  duplicateOf: z.object({ key, title: z.string().max(300), score: z.number() }).nullable(),
});

export const draftQuestionSchema = z.object({
  key,
  question: z.string().trim().min(1, "A question needs text").max(2_000),
  reason: z.string().max(500),
  sectionId: z.string().max(60).nullable(),
  quote: z.string().max(2_000).nullable(),
  quoteStart: z.number().int().min(0).nullable(),
  quoteEnd: z.number().int().min(0).nullable(),
  origin: z.enum(["prd", "unverified_task", "user"]),
});

export const draftCoverageSchema = z.object({
  sectionId: z.string(),
  title: z.string(),
  path: z.array(z.string()),
  taskCount: z.number().int(),
  gap: z.boolean(),
});

export const reviewDraftSchema = z.object({
  version: z.literal(DRAFT_VERSION),
  generator: z.enum(["rules", "ai"]),
  model: z.string().nullable(),
  /** Plain notice for the top of the review (AI off, AI failed and rules were used, …). */
  notice: z.string().max(1_000).nullable(),
  milestones: z.array(draftMilestoneSchema).max(200),
  epics: z.array(draftEpicSchema).max(1_000),
  tasks: z.array(draftTaskSchema).max(2_000),
  questions: z.array(draftQuestionSchema).max(500),
  coverage: z.array(draftCoverageSchema).max(2_000),
  warnings: z.array(z.string().max(1_000)).max(100),
  stats: z.object({
    tasksProposed: z.number().int(),
    tasksVerified: z.number().int(),
    tasksDemoted: z.number().int(),
    userTasks: z.number().int(),
    userTasksMatched: z.number().int(),
    duplicates: z.number().int(),
  }),
  usage: z.object({ inputTokens: z.number(), outputTokens: z.number(), costUsd: z.number() }).nullable(),
  /** Project name and dates as edited on the review screen (null until the person changes them). */
  project: z
    .object({ name: z.string().max(200), startDate: isoDate.nullable(), targetDate: isoDate.nullable() })
    .nullable()
    .default(null),
});

export type ReviewDraft = z.infer<typeof reviewDraftSchema>;
export type DraftTask = z.infer<typeof draftTaskSchema>;
export type DraftMilestone = z.infer<typeof draftMilestoneSchema>;
export type DraftEpic = z.infer<typeof draftEpicSchema>;
export type DraftQuestion = z.infer<typeof draftQuestionSchema>;

/** A task the person supplied with the PRD (pasted lines or CSV). */
export interface UserTask {
  title: string;
  points: number | null;
  size: (typeof SIZES)[number] | null;
  dueDate: string | null;
}

/** Milestone that collects user tasks with no home in the plan. */
export const USER_MILESTONE_TITLE = "From your task list";

export interface BuildDraftOptions {
  userTasks?: UserTask[];
  notice?: string | null;
  usage?: ReviewDraft["usage"];
}

function traceable(doc: PrdDoc): TraceableSection[] {
  return doc.tree.sections
    .filter((s) => s.kind !== "preamble")
    .map((s) => ({ id: s.id, title: s.title, path: s.path, ownText: s.ownText }));
}

export function buildDraft(plan: VerifiedPlan, doc: PrdDoc, opts: BuildDraftOptions = {}): ReviewDraft {
  const milestones: DraftMilestone[] = [];
  const epics: DraftEpic[] = [];
  const tasks: DraftTask[] = [];
  const usedEpicKeys = new Set<string>();

  for (const m of plan.milestones) {
    milestones.push({ key: m.key, title: m.title.slice(0, 200) || "Untitled milestone", dueDate: m.suggested_due, sectionId: m.source_section_id });
    for (const e of m.epics) {
      let ek = `${m.key}.${e.key}`;
      while (usedEpicKeys.has(ek)) ek += "_";
      usedEpicKeys.add(ek);
      epics.push({ key: ek, milestoneKey: m.key, title: (e.title || m.title).slice(0, 200), sectionId: e.source_section_id });
      for (const t of e.tasks) {
        tasks.push({
          key: t.key,
          milestoneKey: m.key,
          epicKey: ek,
          title: t.title.slice(0, 300) || "Untitled task",
          description: t.description,
          acceptanceCriteria: t.acceptance_criteria.slice(0, 50),
          size: t.size,
          points: t.points,
          confidence: t.confidence,
          category: t.category ? defaultCategoryName(t.category) : null,
          dependsOn: t.depends_on,
          startDate: t.suggested_start,
          dueDate: t.suggested_due,
          sectionId: t.verification.sectionId,
          quote: doc.text.slice(t.verification.quoteStart, t.verification.quoteEnd),
          quoteStart: t.verification.quoteStart,
          quoteEnd: t.verification.quoteEnd,
          origin: "prd",
          accepted: !t.verification.needsReview,
          needsReview: t.verification.needsReview,
          reasons: t.verification.reasons,
          match: null,
          duplicateOf: null,
        });
      }
    }
  }

  // User-supplied tasks: link to sections, flag duplicates of planner tasks.
  const userTasks = opts.userTasks ?? [];
  const sections = traceable(doc);
  const corpus = sections.map((s) => [s.title, s.ownText].join("\n"));
  const plannerTasks = tasks.map((t) => ({ id: t.key, title: t.title, description: t.description }));
  let matched = 0;
  let duplicates = 0;
  let userN = 0;
  const msForSection = (sectionId: string): string | null => {
    // The milestone already holding a task from this section, else one whose source section contains it.
    const hit = tasks.find((t) => t.origin === "prd" && t.sectionId === sectionId);
    if (hit) return hit.milestoneKey;
    const ancestors = new Set<string>();
    for (let cur = doc.tree.byId.get(sectionId); cur; cur = cur.parentId ? doc.tree.byId.get(cur.parentId) : undefined) ancestors.add(cur.id);
    return milestones.find((m) => m.sectionId && ancestors.has(m.sectionId))?.key ?? null;
  };
  let userMilestoneKey: string | null = null;
  for (const u of userTasks) {
    const k = `u${++userN}`;
    const trace = sections.length > 0 ? traceToSections({ title: u.title }, sections) : { best: null };
    const match = trace.best ? { sectionId: trace.best.sectionId, score: round3(trace.best.score) } : null;
    if (match) matched++;
    const dup = plannerTasks.length > 0 ? similarTasks({ title: u.title }, plannerTasks, { corpus, limit: 1 })[0] : undefined;
    const dupTask = dup ? tasks.find((t) => t.key === dup.b) : undefined;
    if (dupTask) duplicates++;
    let milestoneKey = match ? msForSection(match.sectionId) : null;
    if (!milestoneKey && dupTask) milestoneKey = dupTask.milestoneKey;
    if (!milestoneKey) {
      if (!userMilestoneKey) {
        userMilestoneKey = "m_user";
        milestones.push({ key: userMilestoneKey, title: USER_MILESTONE_TITLE, dueDate: null, sectionId: null });
      }
      milestoneKey = userMilestoneKey;
    }
    const reasons: string[] = [];
    if (!match) reasons.push("not_in_prd");
    if (dupTask) reasons.push("possible_duplicate");
    tasks.push({
      key: k,
      milestoneKey,
      epicKey: null,
      title: u.title.slice(0, 300),
      description: "",
      acceptanceCriteria: [],
      size: u.size,
      points: u.points,
      confidence: null,
      category: defaultCategoryName(suggestCategory(u.title)),
      dependsOn: [],
      startDate: null,
      dueDate: u.dueDate,
      sectionId: match?.sectionId ?? null,
      quote: null,
      quoteStart: null,
      quoteEnd: null,
      origin: "user",
      accepted: !dupTask,
      needsReview: reasons.length > 0,
      reasons,
      match,
      duplicateOf: dupTask && dup ? { key: dupTask.key, title: dupTask.title, score: round3(dup.score) } : null,
    });
  }

  const questions: DraftQuestion[] = plan.questions.map((q) => ({
    key: q.key,
    question: q.question.slice(0, 2_000),
    reason: q.reason.slice(0, 500),
    sectionId: q.source_section_id,
    quote: q.quoteStart !== null && q.quoteEnd !== null ? doc.text.slice(q.quoteStart, q.quoteEnd) : null,
    quoteStart: q.quoteStart,
    quoteEnd: q.quoteEnd,
    origin: q.origin,
  }));

  return {
    version: DRAFT_VERSION,
    generator: plan.generator,
    model: plan.model,
    notice: opts.notice ?? null,
    milestones,
    epics,
    tasks,
    questions,
    coverage: coverageSummary(plan.coverage),
    warnings: plan.warnings,
    stats: {
      tasksProposed: plan.stats.tasksIn,
      tasksVerified: plan.stats.tasksVerified,
      tasksDemoted: plan.stats.tasksDemoted,
      userTasks: userTasks.length,
      userTasksMatched: matched,
      duplicates,
    },
    usage: opts.usage ?? null,
    project: null,
  };
}

function coverageSummary(coverage: SectionCoverage[]): ReviewDraft["coverage"] {
  return coverage
    .filter((c) => c.measurable)
    .map((c) => ({ sectionId: c.sectionId, title: c.title, path: c.path, taskCount: c.taskCount, gap: c.gap }));
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Confidence as a word for the review screen. Thresholds match verify.ts (below 0.6 is flagged). */
export function confidenceWord(c: number | null): "high" | "medium" | "low" | null {
  if (c === null) return null;
  if (c >= 0.85) return "high";
  if (c >= 0.6) return "medium";
  return "low";
}

/** Plain words for verifier/merge reasons, shown next to flagged tasks. */
export const REASON_TEXT: Record<string, string> = {
  low_confidence: "Low confidence",
  no_confidence: "Not rated",
  no_size: "No size",
  section_corrected: "Quote found in a different section than claimed",
  points_snapped: "Points moved onto the size scale",
  dates_removed: "Dates removed: none in the PRD or your inputs",
  dependency_removed: "A dependency was removed",
  not_in_prd: "No matching PRD section",
  possible_duplicate: "Possible duplicate",
};
