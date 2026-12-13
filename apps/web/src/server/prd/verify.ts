/**
 * Post-processing for any plan draft (AI or rule-based) before the review screen.
 *
 * 1. Every task's `source_quote` is string-matched against the PRD (whitespace, quotes, dashes,
 *    case and Markdown emphasis normalised). Tasks whose quote cannot be found are demoted to
 *    questions (default) or dropped. A quote found in a different section corrects the section id.
 * 2. Tasks with confidence below 0.6, or without a size, are flagged for review.
 * 3. Dependencies on unknown or removed tasks are dropped, and cycles are broken.
 * 4. Suggested dates are removed when neither the PRD nor the user supplied any date.
 * 5. Points are snapped to the size scale when they disagree with the size.
 * 6. Coverage per section: which PRD sections have tasks or questions, and which have none.
 */
import type { PlanDraft, PlanEpic, PlanMilestone, PlanQuestion, PlanTask, Size } from "./plan-schema";
import { ALLOWED_POINTS, SIZE_POINTS, SIZES } from "./plan-schema";
import { sectionRole, type PrdDoc } from "./rule-plan";
import { isWithin, sectionAt, type Section } from "./sections";
import { findDates, findQuote, normaliseWithMap, type NormalisedText } from "./text";

export const LOW_CONFIDENCE = 0.6;

export type ReviewReason =
  | "low_confidence"
  | "no_confidence"
  | "no_size"
  | "section_corrected"
  | "points_snapped"
  | "dates_removed"
  | "dependency_removed";

export interface TaskVerification {
  /** Offsets of the matched quote in the PRD text. */
  quoteStart: number;
  quoteEnd: number;
  /** Section the quote was found in (may differ from what the planner claimed). */
  sectionId: string | null;
  needsReview: boolean;
  reasons: ReviewReason[];
}

export type VerifiedTask = PlanTask & { verification: TaskVerification };
export type VerifiedEpic = Omit<PlanEpic, "tasks"> & { tasks: VerifiedTask[] };
export type VerifiedMilestone = Omit<PlanMilestone, "epics"> & { epics: VerifiedEpic[] };

export interface VerifiedQuestion extends PlanQuestion {
  /** "prd": asked by the planner; "unverified_task": a task whose quote was not found in the PRD. */
  origin: "prd" | "unverified_task";
  quoteStart: number | null;
  quoteEnd: number | null;
}

export interface SectionCoverage {
  sectionId: string;
  title: string;
  path: string[];
  role: string;
  /** Verified tasks citing this section or any of its descendants. */
  taskCount: number;
  questionCount: number;
  /** Work section with body text and no subsections: expected to produce work. */
  measurable: boolean;
  /** Measurable section with no tasks: a gap the PRD owner should look at. */
  gap: boolean;
}

export interface VerifiedPlan {
  generator: PlanDraft["generator"];
  model: string | null;
  milestones: VerifiedMilestone[];
  questions: VerifiedQuestion[];
  coverage: SectionCoverage[];
  stats: {
    tasksIn: number;
    tasksVerified: number;
    tasksDemoted: number;
    tasksDropped: number;
    tasksNeedingReview: number;
    questionsWithUnverifiedQuote: number;
    workSections: number;
    workSectionsCovered: number;
  };
  warnings: string[];
}

export interface VerifyOptions {
  /** What to do with a task whose quote is not in the PRD. Default "question". */
  unverified?: "question" | "drop";
  /** Extra user-supplied context (target date, team, dates). Dates here allow suggested dates. */
  userContext?: string;
}

function snapPoints(size: Size | null, points: number | null): { points: number | null; snapped: boolean } {
  if (size === null) {
    if (points === null) return { points: null, snapped: false };
    const ok = (ALLOWED_POINTS as readonly number[]).includes(points);
    return ok ? { points, snapped: false } : { points: null, snapped: true };
  }
  const expected = SIZE_POINTS[size];
  // Accept the neighbouring scale value (e.g. L=5 or 8); otherwise use the size's value.
  const idx = (ALLOWED_POINTS as readonly number[]).indexOf(expected);
  const ok = points !== null && [ALLOWED_POINTS[idx - 1], expected, ALLOWED_POINTS[idx + 1]].includes(points as (typeof ALLOWED_POINTS)[number]);
  return ok ? { points, snapped: false } : { points: expected, snapped: true };
}

export function verifyPlan(draft: PlanDraft, doc: PrdDoc, opts: VerifyOptions = {}): VerifiedPlan {
  const policy = opts.unverified ?? "question";
  const norm: NormalisedText = normaliseWithMap(doc.text);
  const { tree } = doc;
  const warnings = [...draft.warnings];
  const datesAllowed = findDates(doc.text).length > 0 || (opts.userContext ? findDates(opts.userContext).length > 0 : false);

  const questions: VerifiedQuestion[] = [];
  let qN = draft.questions.length;
  let tasksIn = 0;
  let demoted = 0;
  let dropped = 0;
  let questionsWithUnverifiedQuote = 0;

  const locate = (quote: string | null): { start: number; end: number; section: Section | null } | null => {
    if (!quote) return null;
    const span = findQuote(norm, quote);
    if (!span) return null;
    return { ...span, section: sectionAt(tree, span.start) };
  };

  // Planner questions: keep, but null out quotes that are not in the PRD.
  for (const q of draft.questions) {
    const loc = locate(q.source_quote);
    if (q.source_quote && !loc) questionsWithUnverifiedQuote++;
    questions.push({
      ...q,
      source_quote: loc ? q.source_quote : null,
      source_section_id: loc?.section?.id ?? (q.source_section_id && tree.byId.has(q.source_section_id) ? q.source_section_id : null),
      origin: "prd",
      quoteStart: loc?.start ?? null,
      quoteEnd: loc?.end ?? null,
    });
  }

  const milestones: VerifiedMilestone[] = draft.milestones.map((m) => ({
    ...m,
    source_section_id: m.source_section_id && tree.byId.has(m.source_section_id) ? m.source_section_id : null,
    suggested_due: datesAllowed ? m.suggested_due : null,
    epics: m.epics.map((e) => {
      const tasks: VerifiedTask[] = [];
      for (const t of e.tasks) {
        tasksIn++;
        const loc = locate(t.source_quote);
        if (!loc) {
          if (policy === "drop") {
            dropped++;
          } else {
            demoted++;
            questions.push({
              key: `q${++qN}`,
              question: `Is "${t.title}" part of this PRD? The plan proposed it, but the passage it cited is not in the document.`,
              reason: "The cited passage could not be found in the PRD",
              source_section_id: t.source_section_id && tree.byId.has(t.source_section_id) ? t.source_section_id : null,
              source_quote: null,
              origin: "unverified_task",
              quoteStart: null,
              quoteEnd: null,
            });
          }
          continue;
        }
        const reasons: ReviewReason[] = [];
        let sectionId = loc.section?.id ?? null;
        const claimed = t.source_section_id;
        if (sectionId && claimed !== sectionId) {
          const related = tree.byId.has(claimed) && (isWithin(tree, sectionId, claimed) || isWithin(tree, claimed, sectionId));
          if (!related) reasons.push("section_corrected");
        }
        if (!sectionId) sectionId = tree.byId.has(claimed) ? claimed : null;

        if (t.confidence === null) reasons.push("no_confidence");
        else if (t.confidence < LOW_CONFIDENCE) reasons.push("low_confidence");
        if (t.size === null) reasons.push("no_size");
        const size = t.size && (SIZES as readonly string[]).includes(t.size) ? t.size : null;
        const { points, snapped } = snapPoints(size, t.points);
        if (snapped) reasons.push("points_snapped");
        let { suggested_start, suggested_due } = t;
        if (!datesAllowed && (suggested_start || suggested_due)) {
          suggested_start = null;
          suggested_due = null;
          reasons.push("dates_removed");
        }
        const confidence = t.confidence === null ? null : Math.max(0, Math.min(1, t.confidence));
        tasks.push({
          ...t,
          size,
          points,
          confidence,
          suggested_start,
          suggested_due,
          source_section_id: sectionId ?? t.source_section_id,
          verification: {
            quoteStart: loc.start,
            quoteEnd: loc.end,
            sectionId,
            // Rule-based tasks have no confidence or size by design; they are reviewed as a batch.
            needsReview: reasons.some((r) => r === "low_confidence" || r === "section_corrected" || r === "dates_removed"),
            reasons,
          },
        });
      }
      return { ...e, source_section_id: e.source_section_id && tree.byId.has(e.source_section_id) ? e.source_section_id : null, tasks };
    }),
  }));

  // Dependencies: only on surviving tasks; break cycles by dropping back edges.
  const all = milestones.flatMap((m) => m.epics.flatMap((e) => e.tasks));
  const keys = new Set(all.map((t) => t.key));
  const byKey = new Map(all.map((t) => [t.key, t]));
  for (const t of all) {
    const before = t.depends_on.length;
    t.depends_on = [...new Set(t.depends_on)].filter((k) => keys.has(k) && k !== t.key);
    if (t.depends_on.length !== before) t.verification.reasons.push("dependency_removed");
  }
  const state = new Map<string, 0 | 1 | 2>();
  const visit = (t: VerifiedTask) => {
    state.set(t.key, 1);
    for (const dep of [...t.depends_on]) {
      const s = state.get(dep) ?? 0;
      if (s === 1) {
        t.depends_on = t.depends_on.filter((d) => d !== dep);
        if (!t.verification.reasons.includes("dependency_removed")) t.verification.reasons.push("dependency_removed");
        warnings.push(`Removed a circular dependency between ${t.key} and ${dep}.`);
      } else if (s === 0) {
        const next = byKey.get(dep);
        if (next) visit(next);
      }
    }
    state.set(t.key, 2);
  };
  for (const t of all) if ((state.get(t.key) ?? 0) === 0) visit(t);

  // Drop empty epics and milestones the verifier emptied (keep declared milestones with dates).
  const kept = milestones
    .map((m) => ({ ...m, epics: m.epics.filter((e) => e.tasks.length > 0) }))
    .filter((m) => m.epics.length > 0 || m.suggested_due !== null || draft.generator === "rules");

  const coverage = computeCoverage(doc, all, questions);
  const measurable = coverage.filter((c) => c.measurable);
  return {
    generator: draft.generator,
    model: draft.model,
    milestones: kept,
    questions,
    coverage,
    stats: {
      tasksIn,
      tasksVerified: all.length,
      tasksDemoted: demoted,
      tasksDropped: dropped,
      tasksNeedingReview: all.filter((t) => t.verification.needsReview).length,
      questionsWithUnverifiedQuote,
      workSections: measurable.length,
      workSectionsCovered: measurable.filter((c) => c.taskCount > 0).length,
    },
    warnings,
  };
}

export function computeCoverage(
  doc: PrdDoc,
  tasks: Array<{ verification: { sectionId: string | null } }>,
  questions: Array<{ source_section_id: string | null }>,
): SectionCoverage[] {
  const { tree } = doc;
  return tree.sections.map((s) => {
    const taskCount = tasks.filter((t) => t.verification.sectionId && isWithin(tree, t.verification.sectionId, s.id)).length;
    const questionCount = questions.filter((q) => q.source_section_id && isWithin(tree, q.source_section_id, s.id)).length;
    const role = sectionRole(tree, s);
    const measurable = role === "work" && s.ownText.trim().length > 0 && s.childIds.length === 0;
    return {
      sectionId: s.id,
      title: s.title,
      path: s.path,
      role,
      taskCount,
      questionCount,
      measurable,
      gap: measurable && taskCount === 0,
    };
  });
}
