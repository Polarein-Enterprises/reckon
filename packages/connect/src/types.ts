/**
 * The contract between Reckon and any app that holds a task sheet (PBS first). Nothing here knows about a host app:
 * the host hands over a `SheetInput`, gets a `ReckonReport`, and draws it (packages/connect/src/react does that with
 * plain React and CSS variables). Reading only: nothing in this package writes back to the sheet.
 */

/** The words of the page parts. Also here because a server page cannot read a constant from a "use client" file. */
export { RECKON_ABOUT, RECKON_LABELS, type LabelKey, type Labels } from "./react/labels";

/** What a column holds, in host-neutral words. "other" = the host has a type Reckon has no use for. */
export type ColumnKind = "title" | "text" | "number" | "select" | "multi_select" | "status" | "date" | "person" | "checkbox" | "relation" | "created_time" | "edited_time" | "duration" | "id" | "other";

export interface SheetOption {
  id: string;
  name: string;
  /** The host's own grouping of a status, when it has one. */
  group?: "todo" | "in_progress" | "complete" | null;
}

export interface SheetColumn {
  id: string;
  name: string;
  kind: ColumnKind;
  options?: SheetOption[];
  /** A relation's role when the host knows it. */
  relation?: "parent" | "blocked_by" | "other" | null;
}

/** Option, person and row values are ids. A date is ISO (YYYY-MM-DD or an instant); a range has `end`. A duration is minutes. */
export type SheetValue = null | string | number | boolean | string[] | { start: string | null; end?: string | null };

export interface SheetRow {
  id: string;
  parentId?: string | null;
  createdAt?: string | null;
  values: Record<string, SheetValue>;
  /** Optional: characters of text in the row's own page or description. Only the length, never the text. */
  descriptionLength?: number | null;
}

/** One recorded change of one cell, oldest first. `from` null = first time set. */
export interface SheetChange {
  rowId: string;
  columnId: string;
  from: SheetValue;
  to: SheetValue;
  at: string;
  by?: string | null;
}

export interface SheetPerson {
  id: string;
  name: string;
}

/** The parts of a task Reckon looks for. */
export const FIELDS = ["title", "status", "start", "due", "completed", "assignee", "points", "size", "estimate_hours", "milestone", "priority", "category", "parent", "blocked_by", "blocked_reason", "created"] as const;
export type Field = (typeof FIELDS)[number];

export type StatusMeaning = "todo" | "in_progress" | "blocked" | "in_review" | "done" | "cancelled";

/** What a person corrected. A missing key = recognise it; null = this sheet has no such column. */
export interface MappingOverrides {
  columns?: Partial<Record<Field, string | null>>;
  /** Status option id (or checkbox "true" / "false") -> meaning. */
  statuses?: Record<string, StatusMeaning>;
}

export interface SheetInput {
  id: string;
  title: string;
  columns: SheetColumn[];
  rows: SheetRow[];
  changes?: SheetChange[];
  /** Columns whose changes the host records at all; without a column here Reckon must not read "no change" as "never changed". */
  trackedColumns?: string[];
  people?: SheetPerson[];
  /** ISO instant and IANA zone of "now". Passed in, never read from the clock. */
  now: string;
  timeZone: string;
  /** ISO weekdays that are worked, 1 = Monday. Default 1-5. */
  workdays?: number[];
  holidays?: string[];
  overrides?: MappingOverrides;
  /** Who is looking. Numbers about named people other than `personId` appear only for "lead". */
  viewer: { role: "lead" | "member"; personId?: string | null };
}

export interface FieldMatch {
  field: Field;
  columnId: string | null;
  columnName: string | null;
  /** certain = the column's type or a recorded relation says so; likely = name and values agree; guess = one of them. */
  confidence: "certain" | "likely" | "guess" | "set_by_person" | "none";
  /** One plain sentence a user can check. */
  why: string;
}

export interface Recognition {
  /** False when this is not a task sheet (nothing that works as a status or completion). `reason` then says what is missing. */
  isTaskSheet: boolean;
  reason: string | null;
  fields: FieldMatch[];
  statuses: { optionId: string; name: string; meaning: StatusMeaning; confidence: FieldMatch["confidence"] }[];
  /** Changes when the sheet's shape or the overrides change, not when a cell does. */
  fingerprint: string;
}

/* ------------------------------------------------------------------ the report: data only, no markup */

export type Tone = "neutral" | "good" | "warning" | "bad";

export interface Stat {
  id: string;
  label: string;
  value: string;
  /** One line under the value. */
  note?: string | null;
  tone?: Tone;
  /** What the number means and how it was worked out, for a hover text. */
  explain?: string | null;
}

export type Block =
  | { type: "stats"; items: Stat[] }
  | { type: "progress"; pct: number; label: string; parts?: { label: string; count: number; tone: Tone }[] }
  /** Lines over dates (burn-up, plan against actual). `y` null = no value that day. */
  | { type: "lines"; title: string; yLabel: string; series: { id: string; label: string; role: "actual" | "plan" | "scope" | "forecast"; points: { x: string; y: number | null }[] }[]; bands?: { label: string; fromX: string; toX: string }[]; markers?: { x: string; label: string; tone?: Tone }[] }
  /** Bars that share one scale. */
  | { type: "bars"; title: string; unit: string; items: { id: string; label: string; value: number; display: string; note?: string | null; tone?: Tone; rowId?: string | null }[]; mark?: { value: number; label: string } | null }
  /** Likely finish dates: 20 dots, each 1 chance in 20. */
  | { type: "dots"; title: string; points: { x: string; count: number }[]; markers?: { x: string; label: string }[] }
  | { type: "table"; title: string; columns: { id: string; label: string; align?: "left" | "right" }[]; rows: { id: string; rowId?: string | null; cells: { text: string; tone?: Tone; explain?: string | null }[] }[] }
  | { type: "note"; tone: Tone; text: string };

export interface Section {
  id: string;
  title: string;
  /** Null when there is enough data; else one plain sentence on what the sheet needs before this can be shown. */
  missing: string | null;
  blocks: Block[];
}

/** Something missing or wrong in the sheet. Worst first. Everything after `field` is optional for a host that draws its own page. */
export interface Gap {
  /** The problem, in one sentence. */
  text: string;
  /** The column to choose or correct, when that can help. */
  field: Field | null;
  /** bad = a main part cannot be shown; warning = a number may be wrong; neutral = something is left out. */
  tone?: Tone;
  /** What it may do to the report. */
  effect?: string;
  fix?: string;
  /** The first tasks it concerns, and how many there are in all. */
  rows?: { rowId: string; name: string }[];
  rowCount?: number;
}

export interface ReckonReport {
  schema: "reckon.report-view.v1";
  engine: string;
  asOf: string;
  recognition: Recognition;
  /** One or two plain sentences: where this stands and when it is likely to finish. */
  summary: string;
  tone: Tone;
  sections: Section[];
  /** What the sheet lacks that limits these numbers, most useful first. */
  gaps: Gap[];
}


