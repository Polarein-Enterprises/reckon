/** Synthetic sheets. Everything here is invented: no real person, client or task title. */
import type { ColumnKind, Field, SheetChange, SheetColumn, SheetInput, SheetOption, SheetRow, SheetValue, StatusMeaning } from "../src/types";

export const NOW = "2026-12-23T09:30:00.000Z";
const T0 = Date.UTC(2026, 11, 23);
export const day = (k: number): string => new Date(T0 + k * 86_400_000).toISOString().slice(0, 10);
export const at = (k: number, h = 10): string => new Date(T0 + k * 86_400_000 + h * 3_600_000).toISOString();

/** One invented task: its state and dates, from which every layout draws its own columns. */
export interface Fact {
  i: number;
  state: StatusMeaning;
  created: number;
  start: number;
  due: number;
  done: number | null;
  who: number;
  size: number;
}
const VERBS = ["Draft", "Check", "Build", "Plan", "Fix", "Write", "Test", "Design", "Send", "Update"];
const THINGS = ["landing page", "price list", "signup form", "menu card", "photo shoot", "help text", "search box", "weekly report", "store banner", "welcome mail", "map view"];
export const titleOf = (i: number): string => `${VERBS[i % 10]} ${THINGS[i % 11]} ${i + 1}`;
export const PEOPLE = ["Asha", "Bilal", "Chitra", "Dev"].map((name, i) => ({ id: `u${i + 1}`, name }));

export function facts(n = 24): Fact[] {
  return Array.from({ length: n }, (_, i) => {
    const start = -44 + Math.floor((i * 60) / n);
    const length = 3 + ((i * 5) % 7);
    const state: StatusMeaning = start + length < -2 ? (i % 11 === 7 ? "cancelled" : "done") : start < -1 ? (i % 5 === 0 ? "blocked" : i % 4 === 1 ? "in_review" : "in_progress") : "todo";
    return { i, state, created: Math.min(-1, start - 4 - (i % 3)), start, due: start + length + (i % 3) - 1, done: state === "done" ? start + length : null, who: (i * 7) % 4, size: [1, 2, 3, 5, 8][(i * 3) % 5] as number };
  });
}

type Cell = (f: Fact) => SheetValue;
export interface Col {
  name: string;
  kind: ColumnKind;
  cell: Cell;
  options?: SheetOption[];
  relation?: SheetColumn["relation"];
}
export const c = (name: string, kind: ColumnKind, cell: Cell, more: Partial<Col> = {}): Col => ({ name, kind, cell, ...more });

/** A status-like column. `map` gives the option name for each state; missing states fall back to todo. */
export function st(name: string, map: Partial<Record<StatusMeaning, string>>, kind: ColumnKind = "select", groups = false): Col {
  const g: Record<StatusMeaning, "todo" | "in_progress" | "complete"> = { todo: "todo", in_progress: "in_progress", blocked: "in_progress", in_review: "in_progress", done: "complete", cancelled: "complete" };
  const entries = Object.entries(map) as [StatusMeaning, string][];
  const pick = (s: StatusMeaning): string => map[s] ?? (s === "done" ? (map.done as string) : s === "todo" ? (map.todo as string) : (map.in_progress ?? map.todo ?? "")) ?? "";
  if (kind === "text") return c(name, kind, (f) => pick(f.state));
  const id = (word: string) => `${name}:${word}`.toLowerCase().replace(/\s+/g, "-");
  return c(name, kind, (f) => id(pick(f.state)), { options: entries.map(([s, word]) => ({ id: id(word), name: word, ...(groups ? { group: g[s] } : {}) })) });
}
export function sel(name: string, words: string[], kind: ColumnKind = "select", by: (f: Fact) => number = (f) => f.i * 7 + 1): Col {
  const id = (w: string) => `${name}/${w}`;
  return c(name, kind, (f) => (kind === "multi_select" ? [id(words[by(f) % words.length] as string)] : id(words[by(f) % words.length] as string)), { options: words.map((w) => ({ id: id(w), name: w })) });
}
export const title = (name: string, kind: ColumnKind = "title"): Col => c(name, kind, (f) => titleOf(f.i));
export const person = (name: string, by: (f: Fact) => number = (f) => f.who): Col => c(name, "person", (f) => [`u${(by(f) % 4) + 1}`]);
export const date = (name: string, of: (f: Fact) => number | null, kind: ColumnKind = "date", write: (d: string) => SheetValue = (d) => d): Col =>
  c(name, kind, (f) => {
    const k = of(f);
    return k === null ? null : write(day(k));
  });
export const started = (f: Fact): number | null => (f.state === "todo" ? null : f.start);
export const num = (name: string, of: (f: Fact) => number | null, kind: ColumnKind = "number"): Col => c(name, kind, of);
export const text = (name: string, of: (f: Fact) => string | null): Col => c(name, "text", of);
export const dmy = (d: string): string => d.split("-").reverse().join("/");
export const long = (d: string): string => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export interface Layout {
  name: string;
  sheet: string;
  cols: Col[];
  /** Field -> column name. Every field left out must stay unmatched. */
  want: Partial<Record<Field, string>>;
  task?: false;
  /** Option name -> meaning, when the layout is about statuses. */
  statuses?: Record<string, StatusMeaning>;
  rows?: number;
  tweak?: (s: SheetInput) => void;
}

export function build(l: Layout, extra: Partial<SheetInput> = {}): SheetInput {
  const fs = facts(l.rows ?? 24);
  const columns: SheetColumn[] = l.cols.map((x, i) => ({ id: `c${i}`, name: x.name, kind: x.kind, ...(x.options ? { options: x.options } : {}), ...(x.relation !== undefined ? { relation: x.relation } : {}) }));
  const rows: SheetRow[] = fs.map((f) => ({ id: `r${f.i}`, values: Object.fromEntries(l.cols.map((x, i) => [`c${i}`, x.cell(f)])) }));
  const s: SheetInput = { id: `sheet-${l.name}`, title: l.sheet, columns, rows, people: PEOPLE, now: NOW, timeZone: "Asia/Kolkata", viewer: { role: "lead", personId: "u1" }, ...extra };
  l.tweak?.(s);
  return s;
}

/** A full sheet with a recorded status history, as a host that logs changes would pass it. */
export function tracked(n = 60, over: Partial<SheetInput> = {}): SheetInput {
  const l: Layout = {
    name: `tracked-${n}`,
    sheet: "Website tasks",
    cols: [
      title("Task"),
      st("Status", { todo: "To do", in_progress: "Doing", in_review: "Review", blocked: "Blocked", done: "Done", cancelled: "Cancelled" }, "status", true),
      date("Due date", (f) => f.due),
      person("Assignee"),
      num("Points", (f) => (f.i % 6 === 5 ? null : f.size)),
      sel("Phase", ["Discover", "Build", "Launch"], "select", (f) => Math.floor((f.i * 3) / n)),
      sel("Type", ["Bug", "Story", "Task"]),
      sel("Priority", ["High", "Medium", "Low"]),
      c("Blocked by", "relation", (f) => (f.i > 2 && f.i % 4 === 0 ? [`r${f.i - 1}`] : null), { relation: "blocked_by" }),
      text("Blocker", (f) => (f.state === "blocked" ? "Waiting for photos" : null)),
    ],
    want: {},
    rows: n,
  };
  const s = build(l, over);
  const opt = (w: string) => `status:${w}`;
  const changes: SheetChange[] = [];
  for (const f of facts(n)) {
    (s.rows[f.i] as SheetRow).createdAt = at(f.created);
    const go = (from: string, to: string, k: number, h: number) => changes.push({ rowId: `r${f.i}`, columnId: "c1", from: opt(from), to: opt(to), at: at(k, h), by: `u${f.who + 1}` });
    if (f.state === "todo") continue;
    if (f.state === "cancelled") {
      go("to-do", "cancelled", f.start, 9);
      continue;
    }
    go("to-do", "doing", f.start, 9);
    if (f.state === "blocked") go("doing", "blocked", Math.min(-1, f.start + 1), 11);
    if (f.state === "in_review") go("doing", "review", Math.min(-1, f.start + 1), 11);
    if (f.done !== null) {
      if (f.i % 2 === 0) {
        go("doing", "review", f.done - 1, 12);
        go("review", "done", f.done, 15);
      } else go("doing", "done", f.done, 15);
    }
  }
  s.changes = changes.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  s.trackedColumns = ["c1"];
  return { ...s, ...over };
}
