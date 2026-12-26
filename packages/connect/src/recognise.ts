/**
 * Which column is what. No AI, no network, no clock: a fixed set of words plus what the cells hold.
 *
 * Every (field, column) pair gets a score from its name and its values; the highest scores win, one column per field.
 * A pair whose kind or values contradict the field scores nothing, and two equally weak candidates cancel out: a gap
 * the user can fill is better than a wrong match he does not notice.
 */
import { cyrb128 } from "@reckon/metrics";
import { FOREIGN_COLUMN, FOREIGN_SHEET, FOREIGN_TITLE, TASK_SHEET, TASK_TITLE, fold, hasPhrase, nameFit } from "./names";
import { meaningOf, type MeaningGuess } from "./statuses";
import { FIELDS, type Field, type FieldMatch, type Recognition, type SheetColumn, type SheetInput, type StatusMeaning } from "./types";
import { Column, SAMPLE, Zone, isId, nowOf, levelWord, sizeWord } from "./values";

/** Below this a match is not made. */
const ACCEPT = 0.33;
/** Below this, two equal candidates count as "cannot tell". */
const CLEAR = 0.5;
const PRIORITY_WORD = /^(p ?[0-5]|highest|high|medium|normal|low|lowest|urgent|critical|blocker|asap|minor|major|trivial|must have|should have|could have|wont have|must|should|could|uchch|madhyam|उच्च|मध्यम|निम्न)$/;

const DONE_BOX = /^(is |task |all )?(done|complete|completed|finished|closed|ho gaya|हो गया|पूर्ण|पूरा|khatam|hecho|erledigt|fertig|fait|termine)$/;

interface Candidate {
  field: Field;
  col: Column;
  score: number;
  /** The host itself says so (a kind or relation role), not a word. */
  certain: boolean;
  nameSays: boolean;
  valuesSay: boolean;
}

export interface Reading {
  recognition: Recognition;
  columns: Map<string, Column>;
  /** Status option id -> meaning; for a checkbox "true" / "false". */
  meanings: Map<string, StatusMeaning>;
  zone: Zone;
  /** Columns left out because the table has more than `MAX_COLUMNS`. */
  unread: number;
}

/** Reading a column costs time for every row. Above this, the columns whose name or kind says least are left out. */
export const MAX_COLUMNS = 60;
/** Free of the order of the columns: by what the name and kind say, then by id. */
function readable(input: SheetInput): SheetColumn[] {
  const seen = new Set<string>();
  const all = input.columns.filter((c) => typeof c.id === "string" && !seen.has(c.id) && seen.add(c.id) !== undefined);
  if (all.length <= MAX_COLUMNS) return all;
  const byHand = new Set(Object.values(input.overrides?.columns ?? {}));
  const KINDS: readonly string[] = ["title", "status", "relation", "person", "date", "created_time", "checkbox", "select"];
  const rank = (c: SheetColumn): number => {
    if (byHand.has(c.id) || c.relation === "parent" || c.relation === "blocked_by") return 9;
    const folded = fold(c.name.slice(0, 200));
    const k = KINDS.indexOf(c.kind);
    return (c.kind === "title" ? 5 : 0) + 3 * Math.max(0, ...FIELDS.map((f) => nameFit(f, folded))) + (k < 0 ? 0 : 1 - k / 20);
  };
  return all
    .map((c) => [rank(c), c] as const)
    .sort((a, b) => b[0] - a[0] || (a[1].id < b[1].id ? -1 : 1))
    .slice(0, MAX_COLUMNS)
    .map(([, c]) => c);
}

const share = (n: number, d: number): number => (d > 0 ? n / d : 0);

interface OptionStats {
  guesses: { id: string; name: string; g: MeaningGuess }[];
  work: number;
  foreign: number;
  done: boolean;
}

/** The status choices of a column: its options, or the distinct words of a text column. */
function optionStats(c: Column): OptionStats | null {
  let list: { id: string; name: string; group: "todo" | "in_progress" | "complete" | null }[];
  if (c.col.kind === "text") {
    const seen = new Map<string, string>();
    for (const v of c.cells) {
      for (const l of c.labels(v)) if (l.name !== "" && !seen.has(l.id)) seen.set(l.id, l.name);
      if (seen.size > 15) return null;
    }
    if (seen.size === 0 || (seen.size > 4 && seen.size > c.filled / 2)) return null;
    list = [...seen].map(([id, name]) => ({ id, name, group: null })).sort((a, b) => (a.id < b.id ? -1 : 1));
  } else {
    list = [...c.options.values()].map((o) => ({ id: o.id, name: String(o.name ?? ""), group: o.group ?? null }));
  }
  if (list.length === 0) return null;
  const guesses = list.map((o) => ({ id: o.id, name: o.name, g: meaningOf(o.name, o.group) }));
  const words = list.map((o) => meaningOf(o.name));
  return {
    guesses,
    work: share(words.filter((x) => x.by === "word").length, words.length),
    foreign: share(words.filter((x) => x.foreign).length, words.length),
    done: guesses.some((x) => x.g.meaning === "done" && x.g.by !== "nothing"),
  };
}

/** Everything about the sheet the scoring of one column may need. */
interface Context {
  input: SheetInput;
  rowIds: Set<string>;
  today: string;
  /** Rows known to be finished, by index; null before the status column is known. */
  done: boolean[] | null;
}

/** `name`: the field reads this kind of column's name by its own rule (a tick box called "Done"). */
type Fit = { value: number; certain?: boolean; name?: number } | null;

/** How well a column's kind and cells fit a field; null = they rule it out. */
function valueFit(field: Field, c: Column, cx: Context, name: number): Fit {
  const kind = c.col.kind;
  const filled = c.cells.filter((v) => v !== null);
  const sample = filled.slice(0, SAMPLE);
  const parses = (f: (v: (typeof sample)[number]) => unknown): number => share(sample.filter((v) => f(v) !== null).length, sample.length);
  const distinct = (): number => new Set(c.sampleLabels.map((l) => l.id)).size;
  const oneOf = (...ks: string[]) => ks.includes(kind);

  const dateLike = (): number | null => {
    if (kind === "date") return sample.length > 0 ? 0.6 : 0.4;
    if (kind !== "text" || sample.length === 0) return null;
    return parses((v) => c.from(v)) >= 0.8 ? 0.6 : null;
  };

  switch (field) {
    case "title": {
      if (kind === "title") return { value: 1, certain: true };
      if (kind !== "text") return null;
      const d = distinct();
      if (sample.length === 0) return name >= 0.8 ? { value: 0.4 } : null;
      return share(d, sample.length) >= 0.6 && parses((v) => c.from(v)) < 0.5 ? { value: 0.6 } : name === 1 ? { value: 0.2 } : null;
    }
    case "status": {
      if (kind === "checkbox") return name >= 0.8 || DONE_BOX.test(c.folded) ? { value: 0.3, name: 1 } : null;
      if (!oneOf("status", "select", "text")) return null;
      const s = optionStats(c);
      if (!s) return kind === "status" && name >= 0 ? { value: 0.3 } : null;
      if (s.foreign >= 0.34) return null;
      const grouped = kind === "status" && s.guesses.some((x) => x.g.by === "group");
      if (name < 0 || (!grouped && !(s.done && s.work >= 0.5) && !(name >= 0.8 && s.work >= 0.5))) return null;
      return { value: Math.min(1, s.work * 0.8 + (s.done ? 0.2 : 0)) + (kind === "status" ? 0.15 : 0), certain: kind === "status" };
    }
    case "start":
    case "due": {
      const v = dateLike();
      if (v === null) return null;
      if (field === "due" && cx.done && filled.length > 0) {
        const open = c.cells.some((x, i) => x !== null && !(cx.done as boolean[])[i]);
        const ahead = sample.some((x) => (c.until(x) ?? "") > cx.today);
        return { value: open || ahead ? Math.min(1, v + 0.2) : v - 0.3 };
      }
      return { value: v };
    }
    case "completed": {
      const v = dateLike();
      if (v === null) return null;
      if (sample.length === 0 || !cx.done) return { value: v - (name === 1 ? 0 : 0.3) };
      const future = share(sample.filter((x) => (c.until(x) ?? "") > cx.today).length, sample.length);
      const onDone = share(c.cells.filter((x, i) => x !== null && (cx.done as boolean[])[i]).length, filled.length);
      if (future > 0.1 || (name < 1 && onDone < 0.9 && cx.done.some(Boolean))) return null;
      return { value: onDone >= 0.9 && cx.done.some((d) => !d) ? 1 : v };
    }
    case "created": {
      if (kind === "created_time") return { value: 1, certain: true };
      const v = dateLike();
      return v !== null && name > 0 && !sample.some((x) => (c.until(x) ?? "") > cx.today) ? { value: v } : null;
    }
    case "assignee": {
      if (name < 0) return null;
      if (kind === "person") return { value: sample.length > 0 ? 0.6 : 0.4 };
      if (!oneOf("text", "select", "multi_select") || name === 0) return null;
      const d = distinct();
      if (kind === "text" && (sample.length === 0 || (d > 8 && d > sample.length * 0.6))) return null;
      return parses((v) => c.number(v)) > 0.3 || parses((v) => c.from(v)) > 0.3 ? null : { value: 0.4 };
    }
    case "points": {
      if (name <= 0 || !oneOf("number", "select", "text")) return null;
      if (sample.length === 0) return kind === "number" ? { value: 0.4 } : null;
      if (parses((v) => c.number(v)) < 0.8) return null;
      if (kind === "text" && sample.some((v) => typeof v === "string" && /\d\s*(h|hrs?|hours?|m|min)\b/i.test(v))) return null;
      return { value: 0.6 };
    }
    case "estimate_hours": {
      if (name <= 0 || !oneOf("number", "duration", "text", "select")) return null;
      if (kind === "duration") return { value: 0.9 };
      const timed = share(sample.filter((v) => typeof v === "string" && /\d\s*(h|hrs?|hours?|m|mins?|minutes?)\b/i.test(c.options.get(v)?.name ?? v)).length, sample.length);
      if (name < 1 && timed < 0.5) return / (hour|hr|minute|min)( |$)/.test(` ${c.folded}`) && kind === "number" ? { value: 0.4 } : null;
      if (sample.length === 0) return kind === "number" ? { value: 0.4 } : null;
      return parses((v) => c.hours(v)) >= 0.8 ? { value: timed >= 0.5 ? 0.9 : 0.6 } : null;
    }
    case "size": {
      if (!oneOf("select", "text") || name < 0) return null;
      const names = c.options.size > 0 ? [...c.options.values()].map((o) => String(o.name ?? "")) : [...new Set(c.sampleLabels.map((l) => l.name))];
      if (names.length === 0) return null;
      const words = share(names.filter((n) => sizeWord(n) !== null).length, names.length);
      const levels = share(names.filter((n) => levelWord(n) !== null).length, names.length);
      // Low / Medium / High is a size only when the column is called one; Small / Medium / Large always is.
      if (words >= 0.6 && names.some((n) => !["m", "medium", "med", "mid"].includes(fold(n)) && sizeWord(n) !== null)) return { value: 1 };
      return name >= 0.8 && levels >= 0.9 && names.length >= 2 ? { value: 0.1 } : null;
    }
    case "priority": {
      if (!oneOf("select", "status", "text", "number")) return null;
      const names = c.options.size > 0 ? [...c.options.values()].map((o) => String(o.name ?? "")) : [...new Set(c.sampleLabels.map((l) => l.name))];
      if (kind === "number") return name >= 0.8 && parses((v) => c.number(v)) >= 0.8 && distinct() <= 10 ? { value: 0.3 } : null;
      if (names.length === 0) return name === 1 ? { value: 0.3 } : null;
      if (names.length > 12) return null;
      const words = share(names.filter((n) => PRIORITY_WORD.test(fold(n)) || PRIORITY_WORD.test(fold(n).split(" ")[0] as string)).length, names.length);
      return words >= 0.6 ? { value: 1 } : name >= 0.8 ? { value: 0.3 } : null;
    }
    case "milestone":
    case "category": {
      if (name <= 0) return null;
      const ok = field === "milestone" ? ["select", "status", "relation", "text", "multi_select"] : ["select", "multi_select", "text"];
      if (!ok.includes(kind)) return null;
      if (kind === "relation") {
        const self = c.col.relation === "parent" || c.col.relation === "blocked_by";
        return self ? null : { value: 0.6 };
      }
      if (kind === "text") {
        const d = distinct();
        return sample.length > 0 && d <= 30 && d <= sample.length / 2 ? { value: 0.4 } : null;
      }
      return { value: kind === "multi_select" ? 0.3 : 0.6 };
    }
    case "parent":
    case "blocked_by": {
      const role = c.col.relation ?? null;
      if (role === field) return { value: 1, certain: true };
      if (role === "parent" || role === "blocked_by" || name <= 0 || !oneOf("relation", "text")) return null;
      const ids = sample.flatMap((v) => (Array.isArray(v) ? v : [v])).filter((x) => typeof x === "string");
      if (ids.length === 0) return kind === "relation" ? { value: 0.3 } : null;
      const inside = share(ids.filter((x) => cx.rowIds.has(x as string)).length, ids.length);
      return inside >= 0.6 ? { value: 1 } : null;
    }
    case "blocked_reason": {
      if (name <= 0 || !oneOf("text", "select")) return null;
      return parses((v) => c.from(v)) > 0.5 && sample.length > 0 ? null : { value: 0.4 };
    }
  }
}

const HOW: Record<Field, string> = {
  title: "names the tasks",
  status: "says how far each task is",
  start: "holds start dates",
  due: "holds due dates",
  completed: "holds the dates tasks were finished",
  assignee: "says who does each task",
  points: "holds a number for the size of each task",
  size: "holds sizes such as small or large",
  estimate_hours: "holds planned hours",
  milestone: "groups tasks into stages",
  priority: "ranks how urgent tasks are",
  category: "says what kind of work each task is",
  parent: "links sub-tasks to their main task",
  blocked_by: "links tasks that wait for each other",
  blocked_reason: "says why a task is stuck",
  created: "says when each task was added",
};
const NONE: Record<Field, string> = {
  title: "No column names the tasks.",
  status: "No column says whether a task is done.",
  start: "No column holds start dates.",
  due: "No column holds due dates.",
  completed: "No column holds the date a task was finished.",
  assignee: "No column clearly says who does each task.",
  points: "No column holds points for the size of a task.",
  size: "No column holds sizes such as small or large.",
  estimate_hours: "No column holds planned hours.",
  milestone: "No column groups tasks into milestones or phases.",
  priority: "No column ranks how urgent tasks are.",
  category: "No column says what kind of work a task is.",
  parent: "No column links sub-tasks to a main task.",
  blocked_by: "No column links tasks that wait for each other.",
  blocked_reason: "No column says why a task is stuck.",
  created: "No column says when a task was added.",
};

function confidenceOf(c: Candidate): FieldMatch["confidence"] {
  if (c.certain) return "certain";
  return c.nameSays && c.valuesSay ? "likely" : "guess";
}
function whyOf(c: Candidate): string {
  const n = `"${c.col.name || "Unnamed"}"`;
  if (c.certain) return `${n} ${HOW[c.field]}; the table itself marks it that way.`;
  if (c.nameSays && c.valuesSay) return `${n} ${HOW[c.field]}, going by its name and what is in it.`;
  return c.nameSays ? `${n} probably ${HOW[c.field]}, going by its name only.` : `${n} probably ${HOW[c.field]}, going by what is in it only.`;
}

/** Order-free: columns are compared by id, options by id; no cell is read. */
function fingerprintOf(input: SheetInput): string {
  const cmp = (a: unknown[], b: unknown[]) => (String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0);
  const columns = input.columns
    .map((c) => [c.id, c.name, c.kind, c.relation ?? null, (Array.isArray(c.options) && c.kind !== "relation" && c.kind !== "person" ? c.options : []).map((o) => [o?.id, o?.name, o?.group ?? null]).sort(cmp)])
    .sort(cmp);
  const o = input.overrides ?? {};
  const shape = JSON.stringify([columns, Object.entries(o.columns ?? {}).sort(cmp), Object.entries(o.statuses ?? {}).sort(cmp)]);
  return cyrb128(shape)
    .map((x) => (x >>> 0).toString(16).padStart(8, "0"))
    .join("");
}

const MEANINGS: readonly string[] = ["todo", "in_progress", "blocked", "in_review", "done", "cancelled"];

/** Recognition plus the parsed columns, so the calculation does not read the sheet twice. */
export function readSheet(input: SheetInput): Reading {
  const zone = new Zone(input.timeZone);
  const columns = new Map<string, Column>();
  const kept = readable(input);
  for (const c of kept) columns.set(c.id, new Column(c, input, zone));
  const cx: Context = { input, rowIds: new Set(input.rows.map((r) => r.id)), today: nowOf(input.now, zone)?.date ?? "2100-12-31", done: null };

  const chosen = new Map<Field, FieldMatch>();
  const byHand = new Set<string>();
  const overrides = input.overrides?.columns ?? {};
  for (const f of FIELDS) {
    if (!Object.hasOwn(overrides, f)) continue;
    const id = overrides[f];
    if (id === null) chosen.set(f, { field: f, columnId: null, columnName: null, confidence: "set_by_person", why: "Set by hand: this table has no such column." });
    else if (id !== undefined && columns.has(id)) {
      const c = columns.get(id) as Column;
      byHand.add(id);
      chosen.set(f, { field: f, columnId: id, columnName: c.name, confidence: "set_by_person", why: `"${c.name || "Unnamed"}" was picked by hand.` });
    }
  }

  const candidate = (field: Field, col: Column): Candidate | null => {
    const words = nameFit(field, col.folded);
    const v = valueFit(field, col, cx, words);
    if (!v) return null;
    const n = v.name ?? words;
    const score = v.certain && field !== "status" ? 2 : 0.6 * Math.max(0, n) + 0.4 * v.value;
    return { field, col, score, certain: v.certain === true, nameSays: n >= 0.5, valuesSay: v.value >= 0.3 };
  };
  /** Equal names: the real start before the planned one. */
  const actual = (c: Candidate): number => (c.field === "start" && /^(actual|started)/.test(c.col.folded) && c.col.filled > 0 ? 1 : 0);
  /** Higher score, then the fuller column, then the name: never the position in the sheet. */
  const better = (a: Candidate, b: Candidate): number =>
    b.score - a.score ||
    FIELDS.indexOf(a.field) - FIELDS.indexOf(b.field) ||
    actual(b) - actual(a) ||
    b.col.filled - a.col.filled ||
    (a.col.folded < b.col.folded ? -1 : a.col.folded > b.col.folded ? 1 : a.col.id < b.col.id ? -1 : 1);

  const used = new Set<string>(byHand);
  const settle = (fields: readonly Field[]): void => {
    const open = fields.filter((f) => !chosen.has(f));
    const all = open.flatMap((f) => [...columns.values()].filter((c) => !used.has(c.id)).map((c) => candidate(f, c)).filter((c): c is Candidate => c !== null && c.score >= ACCEPT)).sort(better);
    for (const c of all) {
      if (chosen.has(c.field) || used.has(c.col.id)) continue;
      const rival = c.score < CLEAR ? all.find((o) => o !== c && o.field === c.field && !used.has(o.col.id) && Math.abs(o.score - c.score) < 1e-9) : undefined;
      if (rival) {
        const names = [c.col.name, rival.col.name].sort();
        chosen.set(c.field, { field: c.field, columnId: null, columnName: null, confidence: "none", why: `"${names[0]}" and "${names[1]}" could both be it, so none was picked.` });
        continue;
      }
      used.add(c.col.id);
      chosen.set(c.field, { field: c.field, columnId: c.col.id, columnName: c.col.name, confidence: confidenceOf(c), why: whyOf(c) });
    }
  };

  // The status first: which rows are done tells a due date from a finish date.
  settle(["title"]);
  settle(["status"]);
  const statuses: Recognition["statuses"] = [];
  const meanings = new Map<string, StatusMeaning>();
  const statusCol = columns.get(chosen.get("status")?.columnId ?? "") ?? null;
  if (statusCol) {
    const set = input.overrides?.statuses ?? {};
    const add = (id: string, name: string, meaning: StatusMeaning, confidence: FieldMatch["confidence"]) => {
      const own = Object.hasOwn(set, id) && MEANINGS.includes(set[id] as string) ? (set[id] as StatusMeaning) : null;
      meanings.set(id, own ?? meaning);
      statuses.push({ optionId: id, name, meaning: own ?? meaning, confidence: own ? "set_by_person" : confidence });
    };
    if (statusCol.col.kind === "checkbox") {
      add("true", "Ticked", "done", "certain");
      add("false", "Not ticked", "todo", "certain");
    } else {
      const s = optionStats(statusCol);
      const guesses = s?.guesses ?? [];
      // "Approved" is the end of the line only when nothing else is.
      const firmDone = guesses.some((x) => x.g.meaning === "done" && (x.g.by === "group" || x.g.by === "word"));
      for (const { id, name, g } of guesses) {
        const meaning = g.by === "vague" && g.meaning === "done" && firmDone ? "in_review" : g.meaning;
        add(id, name, meaning, g.by === "group" ? "certain" : g.by === "word" ? "likely" : "guess");
      }
    }
    cx.done = statusCol.cells.map((v) => {
      if (statusCol.col.kind === "checkbox") return meanings.get(String(v === true)) === "done";
      const l = statusCol.labels(v)[0];
      return l !== undefined && meanings.get(l.id) === "done";
    });
  }
  settle(FIELDS.filter((f) => f !== "title" && f !== "status"));
  if (!statusCol && !chosen.get("completed")?.columnId) chosen.delete("completed");

  // One date column can hold both ends.
  const withEnds = (id: string | null | undefined): Column | null => {
    const c = columns.get(id ?? "");
    if (!c) return null;
    const cells = c.cells.filter((v) => v !== null).slice(0, SAMPLE);
    const both = cells.filter((v) => {
      const r = c.range(v);
      return r.start !== null && r.end !== null;
    }).length;
    return both > 0 && share(both, cells.length) >= 0.3 ? c : null;
  };
  const range = (field: Field, c: Column, confidence: FieldMatch["confidence"]) =>
    chosen.set(field, { field, columnId: c.id, columnName: c.name, confidence, why: `"${c.name || "Unnamed"}" holds a start and an end; the ${field === "start" ? "start" : "end"} is used here.` });
  const free = (f: Field) => !chosen.get(f)?.columnId && chosen.get(f)?.confidence !== "set_by_person";
  if (free("start") && free("due")) {
    const spans = [...columns.values()].filter((c) => !used.has(c.id) && withEnds(c.id) !== null && nameFit("created", c.folded) <= 0);
    if (spans.length === 1) {
      const c = spans[0] as Column;
      used.add(c.id);
      range("start", c, "likely");
      range("due", c, "likely");
    }
  } else if (free("start")) {
    const spans = [...columns.values()].filter((c) => !used.has(c.id) && withEnds(c.id) !== null && nameFit("created", c.folded) <= 0);
    const c = withEnds(chosen.get("due")?.columnId) ?? (spans.length === 1 ? (spans[0] as Column) : null);
    if (c) {
      used.add(c.id);
      range("start", c, "likely");
    }
  } else if (free("due")) {
    const c = withEnds(chosen.get("start")?.columnId);
    if (c) range("due", c, "likely");
  }
  if (free("assignee")) {
    const people = [...columns.values()].filter((c) => c.col.kind === "person" && !used.has(c.id) && nameFit("assignee", c.folded) === 0);
    if (people.length === 1) {
      const c = people[0] as Column;
      used.add(c.id);
      chosen.set("assignee", { field: "assignee", columnId: c.id, columnName: c.name, confidence: "guess", why: `"${c.name || "Unnamed"}" is the only column with people that could mean who does the task.` });
    }
  }
  // Dates nobody named: two columns always in order are a start and an end; a single one is a due date only when it
  // looks ahead for open work.
  if (statusCol && free("due")) {
    const dates = [...columns.values()].filter((c) => !used.has(c.id) && (["start", "due", "completed", "created"] as const).every((f) => nameFit(f, c.folded) === 0) && valueFit("start", c, cx, 0) !== null && c.filled > 0);
    const ahead = (c: Column) => c.cells.some((v, i) => (c.until(v) ?? "") > cx.today && !(cx.done as boolean[])[i]);
    const guess = (field: Field, c: Column, why: string) => {
      used.add(c.id);
      chosen.set(field, { field, columnId: c.id, columnName: c.name, confidence: "guess", why });
    };
    if (dates.length === 1 && ahead(dates[0] as Column)) {
      const c = dates[0] as Column;
      guess("due", c, `"${c.name || "Unnamed"}" is the only date column and looks ahead for open tasks, so it is read as the due date.`);
    } else if (dates.length === 2 && free("start")) {
      const [a, b] = dates as [Column, Column];
      let n = 0;
      let ab = 0;
      let ba = 0;
      a.cells.forEach((v, i) => {
        const x = a.from(v);
        const y = b.from(b.cells[i]);
        if (x === null || y === null) return;
        n++;
        if (x < y) ab++;
        if (y < x) ba++;
      });
      const [first, last] = ab >= ba ? [a, b] : [b, a];
      if (n >= 3 && Math.min(ab, ba) / n <= 0.1 && Math.max(ab, ba) / n >= 0.5 && ahead(last)) {
        guess("start", first, `"${first.name}" comes before "${last.name}" in almost every row, so it is read as the start.`);
        guess("due", last, `"${last.name}" comes after "${first.name}" in almost every row, so it is read as the due date.`);
      }
    }
  }

  const rowsHaveParents = input.rows.some((r) => typeof r.parentId === "string" && cx.rowIds.has(r.parentId));
  const rowsHaveDates = input.rows.some((r) => typeof r.createdAt === "string");
  const fields = FIELDS.map((f): FieldMatch => {
    const m = chosen.get(f);
    if (m?.columnId || m?.confidence === "set_by_person") return m;
    if (f === "parent" && rowsHaveParents) return { field: f, columnId: null, columnName: null, confidence: "certain", why: "Taken from the table's own sub-tasks; no column is needed." };
    if (f === "created" && rowsHaveDates) return { field: f, columnId: null, columnName: null, confidence: "certain", why: "Taken from the date each row was added; no column is needed." };
    return m ?? { field: f, columnId: null, columnName: null, confidence: "none", why: NONE[f] };
  });

  const verdict = isTaskList(input, fields, columns, statusCol, rowsHaveParents);
  return { unread: input.columns.length - kept.length, recognition: { ...verdict, fields, statuses, fingerprint: fingerprintOf(input) }, columns, meanings, zone };
}

/** A list of invoices has a status and a due date too, so the whole sheet is weighed, not only its status column. */
function isTaskList(input: SheetInput, fields: readonly FieldMatch[], columns: ReadonlyMap<string, Column>, statusCol: Column | null, subTasks: boolean): { isTaskSheet: boolean; reason: string | null } {
  const at = (f: Field) => fields.find((m) => m.field === f) as FieldMatch;
  const has = (f: Field) => at(f).columnId !== null;
  if (!has("status") && !has("completed")) {
    return { isTaskSheet: false, reason: "No column says whether a task is done. Add a status or a Done tick box, or pick the column by hand." };
  }
  if (at("status").confidence === "set_by_person" || at("completed").confidence === "set_by_person") return { isTaskSheet: true, reason: null };
  const title = columns.get(at("title").columnId ?? "")?.folded ?? "";
  const sheet = fold(String(input.title ?? ""));
  let score = 0;
  const s = statusCol ? optionStats(statusCol) : null;
  if (statusCol?.col.kind === "checkbox") score += 2;
  else if (s) score += s.work >= 0.5 ? (s.done ? 3 : 1) : s.work > 0 ? 1 : 0;
  else score += 1;
  if (has("due")) score += 1;
  if (has("start")) score += 0.5;
  if (has("assignee")) score += 1;
  if (has("points") || has("size") || has("estimate_hours")) score += 1.5;
  if (has("priority")) score += 1;
  if (has("blocked_by") || has("parent") || subTasks) score += 1.5;
  if (has("milestone") || has("blocked_reason")) score += 0.5;
  if (hasPhrase(title, TASK_TITLE)) score += 2;
  if (hasPhrase(sheet, TASK_SHEET)) score += 1.5;
  const strange = [...columns.values()].filter((c) => hasPhrase(c.folded, FOREIGN_COLUMN) && !fields.some((m) => m.columnId === c.id && m.field !== "title"));
  score -= Math.min(4, strange.length);
  if (hasPhrase(title, FOREIGN_TITLE) && !hasPhrase(title, TASK_TITLE)) score -= 2;
  if (hasPhrase(sheet, FOREIGN_SHEET) && !hasPhrase(sheet, TASK_SHEET)) score -= 2;
  if (score >= 2.5) return { isTaskSheet: true, reason: null };
  const names = strange.slice(0, 2).map((c) => `"${c.name}"`);
  return {
    isTaskSheet: false,
    reason: names.length > 0 ? `This looks like a different kind of list (it has ${names.join(" and ")}), not a list of tasks. If it is one, pick the status column by hand.` : "This does not look like a list of tasks. If it is one, pick the status column by hand.",
  };
}

export function recognise(input: SheetInput): Recognition {
  return readSheet(sane(input)).recognition;
}

/** Hosts send JSON: missing lists become empty ones, repeated or nameless rows are dropped. Nothing else is changed. */
export function sane(input: SheetInput): SheetInput {
  const seen = new Set<string>();
  const list = <T>(x: T[] | undefined | null): T[] => (Array.isArray(x) ? x.filter((y) => y !== null && typeof y === "object") : []);
  return {
    ...input,
    columns: list(input.columns).map((c) => ({ ...c, name: typeof c.name === "string" ? c.name : "" })),
    rows: list(input.rows).filter((r) => isId(r.id) && !seen.has(r.id) && seen.add(r.id) !== undefined),
    changes: list(input.changes),
    people: list(input.people).filter((p) => typeof p.id === "string"),
    viewer: input.viewer?.role === "lead" ? { role: "lead", personId: input.viewer.personId ?? null } : { role: "member", personId: input.viewer?.personId ?? null },
  };
}
