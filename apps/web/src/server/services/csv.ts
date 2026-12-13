import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import Papa from "papaparse";
import type { z } from "zod";
import type { Tx } from "../../db/rls";
import { milestones, people, taskAssignees, taskEvents } from "../../db/schema";
import { invalid } from "../result";
import { logActivity, touchProject } from "./activity";
import { assertCan } from "./authz";
import type { TaskStatus } from "./dto";
import { findOrCreatePersonByName } from "./people";
import type { csvCommitInput } from "./schemas";
import { CATEGORY_NAME_MAX, categoryKey, resolveCategoryNames } from "./categories";
import { insertTaskBatch } from "./tasks";
import type { Ctx, ServiceOpts } from "./types";

/**
 * CSV import. Columns (header names are matched case-insensitively, with aliases):
 *   title (required) | status | points | size | assignee | due | milestone | category | estimate_hours
 * Without a header row the columns are read in the order above; a one-column file is a list of titles.
 * `status`: backlog, todo, in progress, in review, done, cancelled (and common synonyms).
 * `points`: a number with at most two decimals. `size`: XS, S, M, L, XL.
 * `assignee`: one or more names separated by `;` `|` or `,`. `due`: YYYY-MM-DD.
 * `milestone`: a milestone name; unknown names create a milestone.
 * `category`: a task category name (MATH_SPEC 21), matched without regard to case; unknown names create a category
 * (guests cannot create one: the cell is then left empty). `estimate_hours`: hours, a number with at most two decimals.
 */
export const CSV_COLUMNS = ["title", "status", "points", "size", "assignee", "due", "milestone", "category", "estimate_hours"] as const;
export type CsvColumn = (typeof CSV_COLUMNS)[number];
export const MAX_CSV_ROWS = 5000;

const ALIASES: Record<CsvColumn, string[]> = {
  title: ["title", "name", "task", "task name", "summary"],
  status: ["status", "state"],
  points: ["points", "point", "estimate", "estimate points", "story points", "effort", "pts"],
  size: ["size", "t-shirt", "tshirt", "t-shirt size"],
  assignee: ["assignee", "assignees", "owner", "assigned to"],
  due: ["due", "due date", "due_date", "deadline", "due on"],
  milestone: ["milestone", "epic", "phase"],
  category: ["category", "kind of work", "work type", "type of work", "task type"],
  estimate_hours: ["estimate_hours", "estimate hours", "estimated hours", "hours", "hours estimate", "time estimate", "hrs"],
};

const STATUS_WORDS: Record<string, TaskStatus> = {
  backlog: "backlog",
  todo: "todo",
  "to do": "todo",
  "to-do": "todo",
  open: "todo",
  new: "todo",
  "in progress": "in_progress",
  "in-progress": "in_progress",
  in_progress: "in_progress",
  doing: "in_progress",
  started: "in_progress",
  "in review": "in_review",
  "in-review": "in_review",
  in_review: "in_review",
  review: "in_review",
  done: "done",
  complete: "done",
  completed: "done",
  closed: "done",
  finished: "done",
  cancelled: "cancelled",
  canceled: "cancelled",
  "won't do": "cancelled",
};

const SIZES = new Set(["XS", "S", "M", "L", "XL"]);

export interface CsvRow {
  /** 1-based position in the file, counting the header row. */
  rowNumber: number;
  title: string;
  status: TaskStatus;
  points: number | null;
  size: "XS" | "S" | "M" | "L" | "XL" | null;
  assignees: string[];
  dueDate: string | null;
  milestone: string | null;
  category: string | null;
  estimateHours: number | null;
  errors: string[];
}

export interface ParsedCsv {
  hasHeader: boolean;
  /** Column -> index in the file, for the columns found. */
  columns: Partial<Record<CsvColumn, number>>;
  /** Header cells that matched no known column (ignored). */
  ignoredColumns: string[];
  rows: CsvRow[];
  /** Problems with the file as a whole (bad quoting, too many rows, no title column). */
  fileErrors: string[];
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

function detectColumns(first: string[]): { hasHeader: boolean; columns: Partial<Record<CsvColumn, number>>; ignored: string[] } {
  const columns: Partial<Record<CsvColumn, number>> = {};
  const ignored: string[] = [];
  first.forEach((cell, i) => {
    const n = norm(cell);
    const col = CSV_COLUMNS.find((c) => ALIASES[c].includes(n));
    if (col && columns[col] === undefined) columns[col] = i;
    else if (n) ignored.push(cell.trim());
  });
  if (columns.title !== undefined) return { hasHeader: true, columns, ignored };
  // No recognisable header: positional.
  const positional: Partial<Record<CsvColumn, number>> = {};
  CSV_COLUMNS.slice(0, Math.min(first.length, CSV_COLUMNS.length)).forEach((c, i) => (positional[c] = i));
  return { hasHeader: false, columns: positional, ignored: [] };
}

function parseDate(v: string): string | null {
  const m = /^(\d{4})[-/](\d{2})[-/](\d{2})$/.exec(v.trim());
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}

/** Pure: no database access. */
export function parseTaskCsv(csv: string): ParsedCsv {
  const fileErrors: string[] = [];
  const text = csv.replace(/^﻿/, "");
  const parsed = Papa.parse<string[]>(text, { header: false, skipEmptyLines: "greedy" });
  for (const e of parsed.errors) {
    if (e.code === "UndetectableDelimiter") continue; // a single-column file
    fileErrors.push(`Row ${(e.row ?? 0) + 1}: ${e.message}`);
  }
  const data = parsed.data;
  if (data.length === 0) return { hasHeader: false, columns: {}, ignoredColumns: [], rows: [], fileErrors: [...fileErrors, "The file has no rows."] };

  const { hasHeader, columns, ignored } = detectColumns(data[0]);
  const body = hasHeader ? data.slice(1) : data;
  if (body.length > MAX_CSV_ROWS) {
    return { hasHeader, columns, ignoredColumns: ignored, rows: [], fileErrors: [...fileErrors, `The file has more than ${MAX_CSV_ROWS} rows. Split it.`] };
  }
  const cell = (row: string[], c: CsvColumn) => {
    const i = columns[c];
    return i === undefined ? "" : (row[i] ?? "").trim();
  };

  const rows: CsvRow[] = body.map((row, idx) => {
    const errors: string[] = [];
    const rowNumber = idx + 1 + (hasHeader ? 1 : 0);
    const title = cell(row, "title").replace(/\s+/g, " ");
    if (!title) errors.push("Title is empty.");
    else if (title.length > 300) errors.push("Title is longer than 300 characters.");

    let status: TaskStatus = "todo";
    const rawStatus = cell(row, "status");
    if (rawStatus) {
      const s = STATUS_WORDS[norm(rawStatus)];
      if (s) status = s;
      else errors.push(`Unknown status "${rawStatus}". Use backlog, todo, in progress, in review, done or cancelled.`);
    }

    let points: number | null = null;
    const rawPoints = cell(row, "points");
    if (rawPoints) {
      const n = Number(rawPoints.replace(",", "."));
      if (!Number.isFinite(n) || n < 0 || n > 100000) errors.push(`Points "${rawPoints}" is not a number between 0 and 100000.`);
      else if (Math.round(n * 100) / 100 !== n) errors.push(`Points "${rawPoints}" has more than two decimals.`);
      else points = n;
    }

    let size: CsvRow["size"] = null;
    const rawSize = cell(row, "size");
    if (rawSize) {
      const u = rawSize.toUpperCase();
      if (SIZES.has(u)) size = u as CsvRow["size"];
      else errors.push(`Size "${rawSize}" must be XS, S, M, L or XL.`);
    }

    const assignees = cell(row, "assignee")
      .split(/[;|,]/)
      .map((s) => s.trim().replace(/\s+/g, " "))
      .filter(Boolean)
      .slice(0, 20);

    let dueDate: string | null = null;
    const rawDue = cell(row, "due");
    if (rawDue) {
      dueDate = parseDate(rawDue);
      if (!dueDate) errors.push(`Due date "${rawDue}" must be YYYY-MM-DD.`);
    }

    const milestone = cell(row, "milestone").replace(/\s+/g, " ").slice(0, 200) || null;

    const category = cell(row, "category").replace(/\s+/g, " ") || null;
    if (category && category.length > CATEGORY_NAME_MAX) errors.push(`Category "${category.slice(0, 20)}..." is longer than ${CATEGORY_NAME_MAX} characters.`);

    let estimateHours: number | null = null;
    const rawHours = cell(row, "estimate_hours");
    if (rawHours) {
      const n = Number(rawHours.replace(",", ".").replace(/\s*h(ours?|rs?)?$/i, ""));
      if (!Number.isFinite(n) || n < 0 || n > 10000) errors.push(`Hours "${rawHours}" is not a number between 0 and 10000.`);
      else if (Math.round(n * 100) / 100 !== n) errors.push(`Hours "${rawHours}" has more than two decimals.`);
      else estimateHours = n;
    }
    return { rowNumber, title, status, points, size, assignees, dueDate, milestone, category, estimateHours, errors };
  });

  if (hasHeader && columns.title === undefined) fileErrors.push("No title column found.");
  return { hasHeader, columns, ignoredColumns: ignored, rows, fileErrors };
}

export interface CsvPreview {
  hasHeader: boolean;
  columns: Partial<Record<CsvColumn, number>>;
  ignoredColumns: string[];
  totalRows: number;
  validRows: number;
  errorRows: number;
  fileErrors: string[];
  /** First 100 rows, with their errors. */
  rows: CsvRow[];
  /** Every row that has errors (up to 200), so none is hidden by the 100-row cut. */
  errors: { rowNumber: number; errors: string[] }[];
  /** Milestones, categories the commit would create / people it would add. */
  newMilestones: string[];
  newCategories: string[];
  newPeople: string[];
}

/** Parses and checks the file against the project, changing nothing. */
export async function previewTaskCsv(tx: Tx, ctx: Ctx, input: { projectId: string; csv: string }): Promise<CsvPreview> {
  await assertCan(tx, ctx, "task.edit", input.projectId);
  const parsed = parseTaskCsv(input.csv);
  const existingMs = await tx
    .select({ name: milestones.name })
    .from(milestones)
    .where(and(eq(milestones.workspaceId, ctx.workspaceId), eq(milestones.projectId, input.projectId)));
  const existingPeople = await tx.select({ name: people.displayName }).from(people).where(eq(people.workspaceId, ctx.workspaceId));
  const msKnown = new Set(existingMs.map((m) => m.name.toLowerCase()));
  const { ids: catKnown } = await resolveCategoryNames(tx, ctx, parsed.rows.map((r) => r.category));
  const newCats = new Map<string, string>();
  const pKnown = new Set(existingPeople.map((p) => p.name.toLowerCase()));
  const newMs = new Map<string, string>();
  const newPeople = new Map<string, string>();
  for (const r of parsed.rows) {
    if (r.errors.length) continue;
    if (r.milestone && !msKnown.has(r.milestone.toLowerCase())) newMs.set(r.milestone.toLowerCase(), r.milestone);
    if (r.category && !catKnown.has(categoryKey(r.category)) && ctx.role !== "guest") newCats.set(categoryKey(r.category), r.category);
    for (const a of r.assignees) if (!pKnown.has(a.toLowerCase())) newPeople.set(a.toLowerCase(), a);
  }
  const bad = parsed.rows.filter((r) => r.errors.length > 0);
  return {
    hasHeader: parsed.hasHeader,
    columns: parsed.columns,
    ignoredColumns: parsed.ignoredColumns,
    totalRows: parsed.rows.length,
    validRows: parsed.rows.length - bad.length,
    errorRows: bad.length,
    fileErrors: parsed.fileErrors,
    rows: parsed.rows.slice(0, 100),
    errors: bad.slice(0, 200).map((r) => ({ rowNumber: r.rowNumber, errors: r.errors })),
    newMilestones: [...newMs.values()],
    newCategories: [...newCats.values()],
    newPeople: [...newPeople.values()],
  };
}

export interface CsvCommitResult {
  imported: number;
  skipped: number;
  createdMilestones: number;
  createdCategories: number;
  createdPeople: number;
  errors: { rowNumber: number; errors: string[] }[];
}

type CommitInput = z.input<typeof csvCommitInput>;

/** Re-parses on the server (the preview is never trusted), then inserts in one transaction. */
export async function commitTaskCsv(tx: Tx, ctx: Ctx, input: CommitInput, opts: ServiceOpts = {}): Promise<CsvCommitResult> {
  await assertCan(tx, ctx, "project.edit", input.projectId);
  await assertCan(tx, ctx, "task.edit", input.projectId);
  const parsed = parseTaskCsv(input.csv);
  if (parsed.fileErrors.length) throw invalid(parsed.fileErrors[0], { csv: parsed.fileErrors.join(" ") });
  const bad = parsed.rows.filter((r) => r.errors.length > 0);
  if (bad.length && (input.onError ?? "abort") === "abort") {
    throw invalid(`${bad.length} row${bad.length === 1 ? "" : "s"} have errors, so nothing was imported. Fix them or import the valid rows only.`, {
      csv: `First problem, row ${bad[0].rowNumber}: ${bad[0].errors[0]}`,
    });
  }
  const good = parsed.rows.filter((r) => r.errors.length === 0);
  if (good.length === 0) throw invalid("There are no valid rows to import.");

  const at = opts.at ?? new Date();
  const msByName = new Map<string, string>();
  for (const m of await tx
    .select({ id: milestones.id, name: milestones.name })
    .from(milestones)
    .where(and(eq(milestones.workspaceId, ctx.workspaceId), eq(milestones.projectId, input.projectId)))) {
    msByName.set(m.name.toLowerCase(), m.id);
  }
  let createdMilestones = 0;
  const [{ next }] = await tx
    .select({ next: sql<number>`coalesce(max(${milestones.position}), -1) + 1` })
    .from(milestones)
    .where(and(eq(milestones.workspaceId, ctx.workspaceId), eq(milestones.projectId, input.projectId)));
  let position = Number(next);
  for (const r of good) {
    if (r.milestone && !msByName.has(r.milestone.toLowerCase())) {
      const id = randomUUID();
      await tx.insert(milestones).values({ workspaceId: ctx.workspaceId, id, projectId: input.projectId, name: r.milestone, position: position++ });
      msByName.set(r.milestone.toLowerCase(), id);
      createdMilestones++;
    }
  }

  // Guests cannot create categories (RLS); their unknown names stay empty.
  const cats = await resolveCategoryNames(tx, ctx, good.map((r) => r.category), { create: ctx.role !== "guest" });
  const categoryOf = (r: CsvRow) => (r.category ? (cats.ids.get(categoryKey(r.category)) ?? null) : null);

  const peopleBefore = new Set((await tx.select({ n: people.displayName }).from(people).where(eq(people.workspaceId, ctx.workspaceId))).map((p) => p.n.toLowerCase()));
  const personIds = new Map<string, { id: string; displayName: string }>();
  let createdPeople = 0;
  for (const r of good) {
    for (const name of r.assignees) {
      const key = name.toLowerCase();
      if (personIds.has(key)) continue;
      const p = await findOrCreatePersonByName(tx, ctx, name);
      personIds.set(key, { id: p.id, displayName: p.displayName });
      if (!peopleBefore.has(key)) createdPeople++;
    }
  }

  const ids = good.map(() => randomUUID());
  await insertTaskBatch(
    tx,
    ctx,
    input.projectId,
    good.map((r, i) => ({
      id: ids[i],
      draft: {
        title: r.title,
        description: null,
        status: r.status,
        priority: "none" as const,
        size: r.size,
        estimatePoints: r.points,
        estimateHours: r.estimateHours,
        categoryId: categoryOf(r),
        milestoneId: r.milestone ? (msByName.get(r.milestone.toLowerCase()) ?? null) : null,
        parentId: null,
        startDate: null,
        dueDate: r.dueDate,
        blockedReason: null,
      },
    })),
    { ...opts, at, source: "import" },
  );

  const links: (typeof taskAssignees.$inferInsert)[] = [];
  const evs: (typeof taskEvents.$inferInsert)[] = [];
  good.forEach((r, i) => {
    for (const name of new Set(r.assignees.map((a) => a.toLowerCase()))) {
      const p = personIds.get(name);
      if (!p) continue;
      links.push({ workspaceId: ctx.workspaceId, taskId: ids[i], personId: p.id, assignedAt: at });
      evs.push({
        workspaceId: ctx.workspaceId,
        projectId: input.projectId,
        taskId: ids[i],
        kind: "assignee_added",
        toValue: { personId: p.id, displayName: p.displayName },
        actorUserId: ctx.userId,
        source: "import",
        occurredAt: at,
      });
    }
  });
  if (links.length) {
    await tx.insert(taskAssignees).values(links);
    await tx.insert(taskEvents).values(evs);
  }
  await logActivity(tx, ctx, {
    projectId: input.projectId,
    action: "task.csv_imported",
    entityType: "project",
    entityId: input.projectId,
    details: { imported: good.length, skipped: bad.length, createdMilestones, createdCategories: cats.created.length, createdPeople },
    at: opts.at,
  });
  await touchProject(tx, ctx, input.projectId, opts.at);
  return {
    imported: good.length,
    skipped: bad.length,
    createdMilestones,
    createdCategories: cats.created.length,
    createdPeople,
    errors: bad.slice(0, 200).map((r) => ({ rowNumber: r.rowNumber, errors: r.errors })),
  };
}

