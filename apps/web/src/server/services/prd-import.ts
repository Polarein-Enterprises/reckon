import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, isNull, min, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "../../db/rls";
import {
  prdDocuments,
  prdQuestions,
  prdSections,
  projects,
  taskDependencies,
  tasks,
  workspaceHolidays,
  workspaces,
} from "../../db/schema";
import { resolveWorkspaceSettings } from "../../db/workspace-settings";
import { reviewDraftSchema, type ReviewDraft, type UserTask } from "../prd/draft";
import { paceFromCompletions, type Pace } from "../prd/fit";
import { sectionRole, type PrdDoc } from "../prd/rule-plan";
import { parseSections, type SectionTree } from "../prd/sections";
import { findQuote, fnv1a } from "../prd/text";
import { conflict, invalid, notFound } from "../result";
import { logActivity } from "./activity";
import { assertCanWorkspace } from "./authz";
import { categoryKey, defaultCategoryName, listTaskCategories } from "./categories";
import { createProject } from "./projects";
import { isoDate as isoDateSchema } from "./schemas";
import type { Ctx } from "./types";

/* ================================================================== upload */

/** Extras given with the PRD (stored in prd_documents.context). */
export interface PrdUploadContext {
  projectName: string | null;
  startDate: string | null;
  targetDate: string | null;
  /** Team member names as typed. Passed to the planner as context; never assigned automatically. */
  team: string[];
  userTasks: UserTask[];
  /** Extraction warnings and skipped task-list lines, shown on the review screen. */
  warnings: string[];
}

export interface PrdUploadInput {
  title: string;
  fileName: string | null;
  mimeType: string | null;
  /** pdf | docx | markdown | text */
  sourceType: string;
  byteSize: number;
  text: string;
  context: PrdUploadContext;
}

export interface PrdSectionDTO {
  /** Row id (uuid). */
  id: string;
  /** Id from the heading path (`sec_…`), used by plans and quotes. */
  stableId: string;
  parentStableId: string | null;
  numbering: string | null;
  heading: string;
  level: number;
  depth: number;
  path: string[];
  role: string;
  /** Offsets into the document text. */
  start: number;
  bodyStart: number;
  ownEnd: number;
  end: number;
}

export interface PrdUploadResult {
  documentId: string;
  title: string;
  sections: PrdSectionDTO[];
  warnings: string[];
  /** The extracted text: section offsets and quotes index into it. */
  text: string;
  context: PrdUploadContext;
}

export function contentHash(text: string): string {
  // Not a security hash: identifies identical uploads. sha-256 would need node:crypto on the client too.
  return `fnv1a:${fnv1a(text)}:${text.length}`;
}

/** Parse and store a PRD and its section tree. */
export async function storePrdUpload(tx: Tx, ctx: Ctx, input: PrdUploadInput): Promise<PrdUploadResult> {
  assertCanWorkspace(ctx, "project.create");
  const tree = parseSections(input.text);
  const documentId = randomUUID();
  await tx.insert(prdDocuments).values({
    workspaceId: ctx.workspaceId,
    id: documentId,
    title: input.title.slice(0, 200) || "Untitled PRD",
    sourceType: input.sourceType,
    fileName: input.fileName,
    mimeType: input.mimeType,
    byteSize: input.byteSize,
    contentText: input.text,
    contentHash: contentHash(input.text),
    context: input.context,
    createdByUserId: ctx.userId,
  });
  const rowIds = new Map<string, string>(tree.sections.map((s) => [s.id, randomUUID()]));
  if (tree.sections.length > 0) {
    // Parents come before children in document order, so one insert satisfies the parent FK.
    await tx.insert(prdSections).values(
      tree.sections.map((s, i) => ({
        workspaceId: ctx.workspaceId,
        id: rowIds.get(s.id) as string,
        prdDocumentId: documentId,
        parentId: s.parentId ? (rowIds.get(s.parentId) ?? null) : null,
        numbering: s.number,
        heading: s.title.slice(0, 500),
        level: s.level,
        body: s.ownText,
        position: i,
        stableId: s.id,
        path: s.path,
        kind: s.kind,
        role: sectionRole(tree, s),
        startOffset: s.start,
        bodyStart: s.bodyStart,
        ownEnd: s.ownEnd,
        endOffset: s.end,
      })),
    );
  }
  await logActivity(tx, ctx, {
    projectId: null,
    action: "prd.uploaded",
    entityType: "prd_document",
    entityId: documentId,
    details: { sourceType: input.sourceType, sections: tree.sections.length, bytes: input.byteSize },
  });
  return {
    documentId,
    title: input.title,
    sections: sectionDtos(tree, rowIds),
    warnings: input.context.warnings,
    text: input.text,
    context: input.context,
  };
}

function sectionDtos(tree: SectionTree, rowIds: Map<string, string>): PrdSectionDTO[] {
  return tree.sections.map((s) => ({
    id: rowIds.get(s.id) ?? s.id,
    stableId: s.id,
    parentStableId: s.parentId,
    numbering: s.number,
    heading: s.title,
    level: s.level,
    depth: s.depth,
    path: s.path,
    role: sectionRole(tree, s),
    start: s.start,
    bodyStart: s.bodyStart,
    ownEnd: s.ownEnd,
    end: s.end,
  }));
}

/* ================================================================== read */

export interface PrdDocumentRecord {
  id: string;
  title: string;
  fileName: string | null;
  sourceType: string;
  text: string;
  context: PrdUploadContext;
  projectId: string | null;
  draft: ReviewDraft | null;
  draftUpdatedAt: string | null;
  createdAt: string;
}

const emptyContext: PrdUploadContext = { projectName: null, startDate: null, targetDate: null, team: [], userTasks: [], warnings: [] };

function readContext(raw: unknown): PrdUploadContext {
  const c = (raw ?? {}) as Partial<PrdUploadContext>;
  return {
    projectName: c.projectName ?? null,
    startDate: c.startDate ?? null,
    targetDate: c.targetDate ?? null,
    team: Array.isArray(c.team) ? c.team : [],
    userTasks: Array.isArray(c.userTasks) ? c.userTasks : [],
    warnings: Array.isArray(c.warnings) ? c.warnings : [],
  };
}

/** The document, its upload extras and its saved draft (null when no plan was made yet). */
export async function getPrdDocument(tx: Tx, ctx: Ctx, documentId: string): Promise<PrdDocumentRecord> {
  if (!z.uuid().safeParse(documentId).success) throw notFound("PRD");
  const [d] = await tx
    .select()
    .from(prdDocuments)
    .where(and(eq(prdDocuments.workspaceId, ctx.workspaceId), eq(prdDocuments.id, documentId)))
    .limit(1);
  if (!d) throw notFound("PRD");
  const parsed = d.proposal ? reviewDraftSchema.safeParse(d.proposal) : null;
  return {
    id: d.id,
    title: d.title,
    fileName: d.fileName,
    sourceType: d.sourceType,
    text: d.contentText,
    context: readContext(d.context),
    projectId: d.projectId,
    draft: parsed?.success ? parsed.data : null,
    draftUpdatedAt: d.proposalUpdatedAt ? d.proposalUpdatedAt.toISOString() : null,
    createdAt: d.createdAt.toISOString(),
  };
}

/** Rebuilds the section tree from the stored text. Section ids are a function of the text, so they match the stored rows. */
export function prdDocFromText(text: string): PrdDoc {
  return { text, tree: parseSections(text) };
}

export interface PrdReviewDTO {
  document: Omit<PrdDocumentRecord, "draft" | "draftUpdatedAt">;
  sections: PrdSectionDTO[];
  draft: ReviewDraft | null;
  draftUpdatedAt: string | null;
}

/** Everything the review screen needs for one document. */
export async function getPrdReview(tx: Tx, ctx: Ctx, documentId: string): Promise<PrdReviewDTO> {
  const doc = await getPrdDocument(tx, ctx, documentId);
  const rows = await tx
    .select({ id: prdSections.id, stableId: prdSections.stableId })
    .from(prdSections)
    .where(and(eq(prdSections.workspaceId, ctx.workspaceId), eq(prdSections.prdDocumentId, documentId)));
  const tree = parseSections(doc.text);
  const { draft, draftUpdatedAt, ...document } = doc;
  return { document, sections: sectionDtos(tree, new Map(rows.map((r) => [r.stableId, r.id]))), draft, draftUpdatedAt };
}

/* ================================================================== draft */

/** Saves the review draft. Refused once the PRD has been turned into a project. */
export async function savePrdDraft(tx: Tx, ctx: Ctx, documentId: string, draft: ReviewDraft, opts: { at?: Date } = {}): Promise<{ savedAt: string }> {
  assertCanWorkspace(ctx, "project.create");
  const at = opts.at ?? new Date();
  const [row] = await tx
    .update(prdDocuments)
    .set({ proposal: draft, proposalUpdatedAt: at, parsedBy: draft.generator })
    .where(and(eq(prdDocuments.workspaceId, ctx.workspaceId), eq(prdDocuments.id, documentId), isNull(prdDocuments.projectId)))
    .returning({ id: prdDocuments.id });
  if (!row) {
    const [exists] = await tx
      .select({ projectId: prdDocuments.projectId })
      .from(prdDocuments)
      .where(and(eq(prdDocuments.workspaceId, ctx.workspaceId), eq(prdDocuments.id, documentId)))
      .limit(1);
    if (!exists) throw notFound("PRD");
    throw conflict("This PRD has already been turned into a project.");
  }
  return { savedAt: at.toISOString() };
}

/* ================================================================== commit */

export const commitPrdInput = z
  .object({
    documentId: z.uuid(),
    name: z.string().trim().min(1, "Give the project a name").max(200),
    startDate: isoDateSchema.nullish(),
    targetDate: isoDateSchema.nullish(),
    draft: reviewDraftSchema,
  })
  .refine((v) => !v.startDate || !v.targetDate || v.startDate <= v.targetDate, {
    message: "The target date is before the start date",
    path: ["targetDate"],
  });
export type CommitPrdInput = z.input<typeof commitPrdInput>;

export interface CommitPrdResult {
  projectId: string;
  taskCount: number;
  milestoneCount: number;
  questionCount: number;
  baselineVersion: number | null;
}

const POINT_RE = (n: number) => Math.round(n * 100) / 100;

/**
 * Creates the project from the reviewed draft: accepted tasks only, each linked to its PRD section
 * and verified quote; milestones that keep at least one task; questions as prd_questions. Baseline v1
 * is frozen by createProject in the same transaction.
 */
export async function commitPrdImport(tx: Tx, ctx: Ctx, raw: CommitPrdInput, opts: { at?: Date } = {}): Promise<CommitPrdResult> {
  assertCanWorkspace(ctx, "project.create");
  const input = commitPrdInput.parse(raw);
  const { draft } = input;
  const [doc] = await tx
    .select()
    .from(prdDocuments)
    .where(and(eq(prdDocuments.workspaceId, ctx.workspaceId), eq(prdDocuments.id, input.documentId)))
    .for("update");
  if (!doc) throw notFound("PRD");
  if (doc.projectId) throw conflict("This PRD has already been turned into a project.");
  const text = doc.contentText;

  const sectionRows = await tx
    .select({ id: prdSections.id, stableId: prdSections.stableId })
    .from(prdSections)
    .where(and(eq(prdSections.workspaceId, ctx.workspaceId), eq(prdSections.prdDocumentId, doc.id)));
  const sectionUuid = new Map(sectionRows.map((r) => [r.stableId, r.id]));

  // Accepted tasks grouped by milestone in milestone order; empty milestones are dropped.
  const accepted = draft.tasks.filter((t) => t.accepted);
  if (accepted.length === 0) throw invalid("Accept at least one task before creating the project.");
  const keptMilestones = draft.milestones.filter((m) => accepted.some((t) => t.milestoneKey === m.key));
  const orphans = accepted.filter((t) => !keptMilestones.some((m) => m.key === t.milestoneKey));
  const ordered = [...keptMilestones.flatMap((m) => accepted.filter((t) => t.milestoneKey === m.key)), ...orphans];
  const msIndex = new Map(keptMilestones.map((m, i) => [m.key, i]));
  const epicTitle = new Map(draft.epics.map((e) => [e.key, e.title]));

  // Re-verify every quote against the stored text; store the exact slice so prd_quote is always a substring.
  let tree: SectionTree | null = null;
  const resolved = ordered.map((t) => {
    let quote: string | null = null;
    let sectionId = t.sectionId && sectionUuid.has(t.sectionId) ? t.sectionId : null;
    if (t.quote) {
      if (t.quoteStart !== null && t.quoteEnd !== null && t.quoteEnd <= text.length && text.slice(t.quoteStart, t.quoteEnd) === t.quote) {
        quote = t.quote;
      } else {
        const span = findQuote(text, t.quote);
        if (span) {
          quote = text.slice(span.start, span.end);
          tree ??= parseSections(text);
          const deepest = tree.sections.filter((s) => span.start >= s.start && span.start < Math.max(s.end, s.start + 1)).sort((a, b) => b.depth - a.depth)[0];
          if (deepest) sectionId = deepest.id;
        }
      }
    }
    return { t, quote, sectionId };
  });

  const description = (t: (typeof ordered)[number]) => {
    const parts: string[] = [];
    if (t.description.trim()) parts.push(t.description.trim());
    const epic = t.epicKey ? epicTitle.get(t.epicKey) : null;
    const ms = draft.milestones.find((m) => m.key === t.milestoneKey);
    if (epic && ms && epic !== ms.title && epic !== t.title) parts.push(`Epic: ${epic}`);
    const ac = t.acceptanceCriteria.map((a) => a.trim()).filter(Boolean);
    if (ac.length) parts.push(`Acceptance criteria:\n${ac.map((a) => `- ${a}`).join("\n")}`);
    const s = parts.join("\n\n");
    return s ? s.slice(0, 20_000) : null;
  };

  // Suggested categories (names or default keys) -> the workspace's categories in use; no match stays uncategorised.
  const usable = new Map((await listTaskCategories(tx, ctx)).map((c) => [categoryKey(c.name), c.id]));
  const categoryIdOf = (c: string | null) => (c ? (usable.get(categoryKey(defaultCategoryName(c))) ?? null) : null);

  const created = await createProject(
    tx,
    ctx,
    {
      name: input.name,
      description: `Imported from ${doc.fileName ?? doc.title}.`,
      startDate: input.startDate ?? null,
      targetDate: input.targetDate ?? null,
      progressMethod: "weighted_effort",
      milestones: keptMilestones.map((m) => ({ name: m.title, dueDate: m.dueDate, weight: 1 })),
      tasks: resolved.map(({ t }) => ({
        title: t.title,
        description: description(t),
        status: "todo" as const,
        priority: "none" as const,
        size: t.size,
        estimatePoints: t.points === null ? null : POINT_RE(t.points),
        categoryId: categoryIdOf(t.category),
        startDate: t.startDate,
        dueDate: t.dueDate,
        milestoneIndex: msIndex.get(t.milestoneKey) ?? null,
      })),
    },
    { at: opts.at, source: "prd" },
  );
  const projectId = created.project.id;

  // createProject inserts tasks with position = index; map back to draft keys.
  const rows = await tx
    .select({ id: tasks.id, position: tasks.position })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.projectId, projectId)))
    .orderBy(asc(tasks.position));
  const idByKey = new Map<string, string>();
  rows.forEach((r) => {
    const item = resolved[r.position];
    if (item) idByKey.set(item.t.key, r.id);
  });

  for (const { t, quote, sectionId } of resolved) {
    const id = idByKey.get(t.key);
    const sid = sectionId ? (sectionUuid.get(sectionId) ?? null) : null;
    if (!id || (!sid && !quote)) continue;
    await tx
      .update(tasks)
      .set({ prdSectionId: sid, prdQuote: quote })
      .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.id, id)));
  }

  const deps: Array<typeof taskDependencies.$inferInsert> = [];
  for (const { t } of resolved) {
    const id = idByKey.get(t.key);
    if (!id) continue;
    for (const dep of new Set(t.dependsOn)) {
      const other = idByKey.get(dep);
      if (other && other !== id) deps.push({ workspaceId: ctx.workspaceId, taskId: id, dependsOnTaskId: other });
    }
  }
  if (deps.length) await tx.insert(taskDependencies).values(deps).onConflictDoNothing();

  await tx
    .update(projects)
    .set({ source: "prd" })
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, projectId)));

  const questions = draft.questions.filter((q) => q.question.trim());
  if (questions.length) {
    await tx.insert(prdQuestions).values(
      questions.map((q) => ({
        workspaceId: ctx.workspaceId,
        prdDocumentId: doc.id,
        prdSectionId: q.sectionId ? (sectionUuid.get(q.sectionId) ?? null) : null,
        question: q.question.trim(),
        status: "open" as const,
      })),
    );
  }

  await tx
    .update(prdDocuments)
    .set({ projectId, proposal: draft, proposalUpdatedAt: opts.at ?? new Date(), parsedBy: draft.generator })
    .where(and(eq(prdDocuments.workspaceId, ctx.workspaceId), eq(prdDocuments.id, doc.id)));

  await logActivity(tx, ctx, {
    projectId,
    action: "prd.imported",
    entityType: "prd_document",
    entityId: doc.id,
    details: {
      generator: draft.generator,
      model: draft.model,
      tasksAccepted: accepted.length,
      tasksRejected: draft.tasks.length - accepted.length,
      questions: questions.length,
    },
    at: opts.at,
  });

  return {
    projectId,
    taskCount: resolved.length,
    milestoneCount: keptMilestones.length,
    questionCount: questions.length,
    baselineVersion: created.baseline?.version ?? null,
  };
}

/* ================================================================== coverage */

export interface PrdCoverageSectionDTO {
  id: string;
  stableId: string;
  parentId: string | null;
  numbering: string | null;
  heading: string;
  level: number;
  /** Depth in the section tree (0 = top). */
  depth: number;
  path: string[];
  /** work | non_work | non_goals | questions | milestones | acceptance */
  role: string;
  /** Tasks linked to this section itself (deleted and cancelled tasks excluded). */
  taskCount: number;
  doneCount: number;
  /** doneCount / taskCount, or null when there are no tasks. */
  doneShare: number | null;
  /** The same, including every subsection. */
  rollupTaskCount: number;
  rollupDoneCount: number;
  rollupDoneShare: number | null;
  /** A work section with its own text and no subsections: the PRD expects work here. */
  expectsWork: boolean;
  /** expectsWork and no tasks (including subsections). */
  uncovered: boolean;
}

export interface PrdCoverageQuestionDTO {
  id: string;
  question: string;
  sectionId: string | null;
  sectionHeading: string | null;
  createdAt: string;
}

/** Stable DTO for the project view's "PRD coverage" section (brief §7 item 7). */
export interface PrdCoverageDTO {
  projectId: string;
  /** The PRD the project was imported from (latest if several), or null. */
  document: { id: string; title: string; fileName: string | null; sourceType: string; createdAt: string } | null;
  sections: PrdCoverageSectionDTO[];
  /** Sections that expect work and have no tasks, in document order. */
  uncoveredSections: Array<Pick<PrdCoverageSectionDTO, "id" | "numbering" | "heading" | "path">>;
  openQuestions: PrdCoverageQuestionDTO[];
  totals: {
    sections: number;
    workSections: number;
    workSectionsCovered: number;
    /** Project tasks (not deleted or cancelled). */
    tasks: number;
    /** Of those, tasks linked to a PRD section. */
    tasksLinked: number;
    tasksLinkedDone: number;
    /** Tasks with no PRD section ("not in the PRD"). */
    tasksUnlinked: number;
  };
}

const share = (done: number, total: number) => (total > 0 ? done / total : null);

/**
 * PRD coverage for a project. RLS scopes every query to the caller's workspace; the caller
 * (project view) checks project access before calling this.
 */
export async function getPrdCoverage(tx: Tx, projectId: string): Promise<PrdCoverageDTO> {
  const empty: PrdCoverageDTO = {
    projectId,
    document: null,
    sections: [],
    uncoveredSections: [],
    openQuestions: [],
    totals: { sections: 0, workSections: 0, workSectionsCovered: 0, tasks: 0, tasksLinked: 0, tasksLinkedDone: 0, tasksUnlinked: 0 },
  };
  if (!z.uuid().safeParse(projectId).success) return empty;
  const [doc] = await tx
    .select({ id: prdDocuments.id, title: prdDocuments.title, fileName: prdDocuments.fileName, sourceType: prdDocuments.sourceType, createdAt: prdDocuments.createdAt })
    .from(prdDocuments)
    .where(eq(prdDocuments.projectId, projectId))
    .orderBy(desc(prdDocuments.createdAt))
    .limit(1);

  const taskRows = await tx
    .select({ sectionId: tasks.prdSectionId, status: tasks.status })
    .from(tasks)
    .where(and(eq(tasks.projectId, projectId), isNull(tasks.deletedAt), ne(tasks.status, "cancelled")));
  if (!doc) {
    return { ...empty, totals: { ...empty.totals, tasks: taskRows.length, tasksUnlinked: taskRows.length } };
  }

  const secRows = await tx
    .select()
    .from(prdSections)
    .where(eq(prdSections.prdDocumentId, doc.id))
    .orderBy(asc(prdSections.position));
  const childCount = new Map<string, number>();
  for (const s of secRows) if (s.parentId) childCount.set(s.parentId, (childCount.get(s.parentId) ?? 0) + 1);
  const byId = new Map(secRows.map((s) => [s.id, s]));
  const own = new Map<string, { n: number; done: number }>();
  let linked = 0;
  let linkedDone = 0;
  for (const t of taskRows) {
    if (!t.sectionId || !byId.has(t.sectionId)) continue;
    linked++;
    const done = t.status === "done" ? 1 : 0;
    linkedDone += done;
    const c = own.get(t.sectionId) ?? { n: 0, done: 0 };
    c.n++;
    c.done += done;
    own.set(t.sectionId, c);
  }
  const rollup = new Map<string, { n: number; done: number }>();
  for (const [sid, c] of own) {
    for (let cur = byId.get(sid); cur; cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
      const r = rollup.get(cur.id) ?? { n: 0, done: 0 };
      r.n += c.n;
      r.done += c.done;
      rollup.set(cur.id, r);
    }
  }
  const depthOf = (id: string): number => {
    let d = 0;
    for (let cur = byId.get(id); cur?.parentId; cur = byId.get(cur.parentId)) d++;
    return d;
  };

  const sections: PrdCoverageSectionDTO[] = secRows.map((s) => {
    const o = own.get(s.id) ?? { n: 0, done: 0 };
    const r = rollup.get(s.id) ?? { n: 0, done: 0 };
    const expectsWork = s.role === "work" && s.kind !== "preamble" && s.body.trim().length > 0 && !childCount.has(s.id);
    return {
      id: s.id,
      stableId: s.stableId,
      parentId: s.parentId,
      numbering: s.numbering,
      heading: s.heading,
      level: s.level,
      depth: depthOf(s.id),
      path: Array.isArray(s.path) ? s.path : [],
      role: s.role,
      taskCount: o.n,
      doneCount: o.done,
      doneShare: share(o.done, o.n),
      rollupTaskCount: r.n,
      rollupDoneCount: r.done,
      rollupDoneShare: share(r.done, r.n),
      expectsWork,
      uncovered: expectsWork && r.n === 0,
    };
  });

  const qRows = await tx
    .select({ id: prdQuestions.id, question: prdQuestions.question, sectionId: prdQuestions.prdSectionId, createdAt: prdQuestions.createdAt })
    .from(prdQuestions)
    .where(and(eq(prdQuestions.prdDocumentId, doc.id), eq(prdQuestions.status, "open")))
    .orderBy(asc(prdQuestions.createdAt), asc(prdQuestions.id));

  const work = sections.filter((s) => s.expectsWork);
  return {
    projectId,
    document: { id: doc.id, title: doc.title, fileName: doc.fileName, sourceType: doc.sourceType, createdAt: doc.createdAt.toISOString() },
    sections,
    uncoveredSections: sections.filter((s) => s.uncovered).map((s) => ({ id: s.id, numbering: s.numbering, heading: s.heading, path: s.path })),
    openQuestions: qRows.map((q) => ({
      id: q.id,
      question: q.question,
      sectionId: q.sectionId,
      sectionHeading: q.sectionId ? (byId.get(q.sectionId)?.heading ?? null) : null,
      createdAt: q.createdAt.toISOString(),
    })),
    totals: {
      sections: sections.length,
      workSections: work.length,
      workSectionsCovered: work.filter((s) => !s.uncovered).length,
      tasks: taskRows.length,
      tasksLinked: linked,
      tasksLinkedDone: linkedDone,
      tasksUnlinked: taskRows.length - linked,
    },
  };
}

/* ================================================================== pace */

export interface WorkspaceCalendar {
  working_weekdays: number[];
  holidays: string[];
  timezone: string;
  /** Today in the workspace's time zone. */
  today: string;
}

function todayIn(timeZone: string, now: Date): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export async function getWorkspaceCalendar(tx: Tx, ctx: Ctx, now = new Date()): Promise<WorkspaceCalendar> {
  const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, ctx.workspaceId)).limit(1);
  const settings = resolveWorkspaceSettings(ws?.settings ?? {});
  const holidays = await tx.select({ date: workspaceHolidays.date }).from(workspaceHolidays).where(eq(workspaceHolidays.workspaceId, ctx.workspaceId));
  let timezone = settings.timezone;
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
  } catch {
    timezone = "UTC";
  }
  return { working_weekdays: settings.workingWeekdays, holidays: holidays.map((h) => h.date), timezone, today: todayIn(timezone, now) };
}

/**
 * The workspace's recent pace: median completed points per working day over the last 60 working days,
 * across all projects. `kind: "none"` when there is not enough history; never a guessed pace.
 */
export async function getWorkspacePace(tx: Tx, ctx: Ctx, now = new Date()): Promise<{ pace: Pace; calendar: WorkspaceCalendar }> {
  const calendar = await getWorkspaceCalendar(tx, ctx, now);
  const day = sql<string>`to_char(timezone(${calendar.timezone}, ${tasks.completedAt}), 'YYYY-MM-DD')`;
  const done = and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.status, "done"), isNull(tasks.deletedAt));
  const [first] = await tx.select({ first: min(tasks.completedAt) }).from(tasks).where(done);
  if (!first?.first) return { pace: paceFromCompletions([], calendar.today, calendar), calendar };
  // 60 working days fit in well under 150 calendar days unless the calendar is mostly holidays.
  const since = new Date(now.getTime() - 150 * 86_400_000);
  const rows = await tx
    .select({ date: day, points: tasks.estimatePoints })
    .from(tasks)
    .where(and(done, gte(tasks.completedAt, since)));
  const completions = rows.map((r) => ({ date: r.date, points: r.points == null ? 0 : Number(r.points) }));
  const firstDay = todayIn(calendar.timezone, first.first instanceof Date ? first.first : new Date(first.first as unknown as string));
  // Include the first completion date even if it is outside the 150-day query, so history length is right.
  completions.push({ date: firstDay, points: 0 });
  return { pace: paceFromCompletions(completions, calendar.today, calendar), calendar };
}

export { emptyContext };
