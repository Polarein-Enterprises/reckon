/** Reading cells. Every reader returns null for what it does not understand; none throws and none reads the clock. */
import { fold } from "./names";
import type { SheetColumn, SheetInput, SheetValue } from "./types";

const iso = (y: number, m: number, d: number): string | null => {
  if (y < 1970 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
};

/** Zone-aware dates. One formatter per zone; quarter hours are remembered because sheets repeat them. */
export class Zone {
  readonly name: string;
  private readonly fmt: Intl.DateTimeFormat;
  private readonly seen = new Map<number, string>();
  constructor(zone: string) {
    let name = "UTC";
    try {
      new Intl.DateTimeFormat("en-CA", { timeZone: zone });
      if (typeof zone === "string" && zone !== "") name = zone;
    } catch {
      // unknown zone: UTC
    }
    this.name = name;
    this.fmt = new Intl.DateTimeFormat("en-CA", { timeZone: name, year: "numeric", month: "2-digit", day: "2-digit" });
  }
  /** The local date of an instant. Zone offsets are whole quarter hours, so a quarter hour has one date. */
  dateOf(ms: number): string | null {
    if (!Number.isFinite(ms) || ms < 0 || ms > 4_133_980_800_000) return null;
    const q = Math.floor(ms / 900_000);
    let s = this.seen.get(q);
    if (s === undefined) {
      const parts = this.fmt.formatToParts(q * 900_000);
      const get = (t: string) => parts.find((x) => x.type === t)?.value ?? "";
      s = `${get("year")}-${get("month")}-${get("day")}`;
      this.seen.set(q, s);
    }
    return s;
  }
}

const INSTANT = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/** "Now" as the host gave it: an instant, or a plain date, which is that day in the sheet's own zone. Null = unusable. */
export function nowOf(now: unknown, zone: Zone): { ms: number; date: string } | null {
  if (typeof now === "string" && DAY_ONLY.test(now.trim())) {
    const d = textDate(now, zone, "dmy");
    // The latest moment that is still this day somewhere; what is recorded after the day itself is left out by date.
    return d === null ? null : { ms: Date.parse(`${d}T00:00:00Z`) + 36 * 3_600_000, date: d };
  }
  const ms = instantMs(now);
  const date = ms === null ? null : zone.dateOf(ms);
  return ms === null || date === null ? null : { ms, date };
}
/** Milliseconds of an ISO instant, else null. An instant without a zone is read as UTC. */
export function instantMs(s: unknown): number | null {
  if (typeof s !== "string" || s.length > 40 || !INSTANT.test(s)) return null;
  const t = s.replace(" ", "T");
  const ms = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/i.test(t) ? t : `${t}Z`);
  return Number.isFinite(ms) && ms >= 0 && ms <= 4_133_980_800_000 ? ms : null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const monthOf = (s: string): number => MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1;
const yearOf = (s: string): number => (s.length === 2 ? 2000 + Number(s) : Number(s));
export type DayOrder = "dmy" | "mdy";
const NUMERIC_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/;

/** One written date: ISO, 12/03/2026, 12 Mar 2026, March 12, 2026. A date without a year is not guessed. */
export function textDate(raw: string, zone: Zone, order: DayOrder): string | null {
  const s = raw.trim();
  if (s.length < 6 || s.length > 40) return null;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) return iso(Number(m[1]), Number(m[2]), Number(m[3]));
  const ms = instantMs(s);
  if (ms !== null) return zone.dateOf(ms);
  m = NUMERIC_DATE.exec(s);
  if (m) {
    const [a, b, y] = [Number(m[1]), Number(m[2]), yearOf(m[3] as string)];
    return order === "dmy" ? iso(y, b, a) : iso(y, a, b);
  }
  const t = s.replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+/i, "");
  m = /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,9})\.?,?[\s-]+(\d{4}|\d{2})$/.exec(t);
  if (m) return iso(yearOf(m[3] as string), monthOf(m[2] as string), Number(m[1]));
  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/.exec(t);
  return m ? iso(Number(m[3]), monthOf(m[1] as string), Number(m[2])) : null;
}

const MONTH_FIRST_ZONE = /^(America\/(New_York|Chicago|Denver|Los_Angeles|Phoenix|Detroit|Boise|Anchorage|Indiana\/.*|Kentucky\/.*|North_Dakota\/.*)|Pacific\/Honolulu|US\/.*)$/;
/** 12/03/2026: the column itself says which part is the day when any value goes above 12; else the zone's habit. */
export function dayOrder(texts: Iterable<string>, zone: Zone): { order: DayOrder; proven: boolean; numeric: boolean } {
  let first = 0;
  let second = 0;
  let numeric = false;
  for (const s of texts) {
    const m = NUMERIC_DATE.exec(s.trim());
    if (!m) continue;
    numeric = true;
    if (Number(m[1]) > 12) first++;
    if (Number(m[2]) > 12) second++;
  }
  if (first > second) return { order: "dmy", proven: true, numeric };
  if (second > first) return { order: "mdy", proven: true, numeric };
  return { order: MONTH_FIRST_ZONE.test(zone.name) ? "mdy" : "dmy", proven: false, numeric };
}

export interface DateRange {
  start: string | null;
  end: string | null;
}

export type Size = "XS" | "S" | "M" | "L" | "XL";
const SIZES = new Map<string, Size>();
for (const [k, words] of [
  ["XS", "xs|xxs|x small|extra small|tiny|very small|trivial|bahut chhota"],
  ["S", "s|small|chhota|chota|छोटा|petit|klein|pequeno"],
  ["M", "m|medium|med|mid|madhyam|मध्यम|moyen|mittel|mediano|average"],
  ["L", "l|large|big|bada|बड़ा|grand|gross|grande"],
  ["XL", "xl|xxl|xxxl|x large|extra large|huge|very large|very big|bahut bada"],
] as const)
  for (const s of words.split("|")) SIZES.set(fold(s), k);

export const sizeWord = (name: string): Size | null => SIZES.get(fold(name.slice(0, 60).replace(/\([^()]*\)/g, " "))) ?? null;
/** "Effort: Low / Medium / High": only used for a column that is named like a size. */
export function levelWord(name: string): Size | null {
  const n = fold(name);
  return n === "low" ? "S" : n === "medium" || n === "moderate" ? "M" : n === "high" ? "L" : null;
}

/** "3", "3 pts", "1,200", "2.5h" -> the number in front; null for anything else. */
export function textNumber(raw: string): number | null {
  const m = /^\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:pts?|points?|sp|h|hrs?|hours?)?\s*$/i.exec(raw.slice(0, 40));
  return m ? Number((m[1] as string).replace(/,/g, "")) : null;
}
/** "2h 30m", "90 min", "1.5h", "3" -> hours. Days are not turned into hours: a day's length is not known. */
export function textHours(raw: string): number | null {
  const s = raw.slice(0, 40).trim().toLowerCase();
  const m = /^(?:(\d+(?:\.\d+)?)\s*h(?:rs?|ours?)?)?\s*(?:(\d+(?:\.\d+)?)\s*m(?:ins?|inutes?)?)?$/.exec(s);
  if (m && (m[1] || m[2])) return Number(m[1] ?? 0) + Number(m[2] ?? 0) / 60;
  return textNumber(s);
}

/** Host text on its way to the page: one line, no control or direction-changing characters, cut at 160. Never markup. */
export function plainText(s: unknown): string {
  if (typeof s !== "string") return "";
  const t = s
    .slice(0, 600)
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const c = Array.from(t);
  return c.length > 160 ? `${c.slice(0, 159).join("")}…` : t;
}

export interface Label {
  id: string;
  name: string;
}

const NOBODY = /^(unassigned|none|nobody|na|n a|tbd|no one)$/;

/** The engine keeps results by id in plain objects, where this one name would not be an entry. */
export const isId = (x: unknown): x is string => typeof x === "string" && x !== "" && x !== "__proto__";

/** What a column holds is judged by this many filled cells. */
export const SAMPLE = 2000;
/** One column with its cells, read once: the same readers serve recognition and calculation. */
export class Column {
  readonly col: SheetColumn;
  readonly id: string;
  readonly name: string;
  readonly folded: string;
  /** Cell by row index; empty cells are null. */
  readonly cells: SheetValue[];
  readonly filled: number;
  readonly options: Map<string, NonNullable<SheetColumn["options"]>[number]>;
  private readonly zone: Zone;
  /** Folded name -> id; null when two people share the name, because then a written name says nothing sure. */
  private readonly people: Map<string, string | null>;
  private orderMemo: ReturnType<typeof dayOrder> | null = null;

  constructor(col: SheetColumn, input: SheetInput, zone: Zone) {
    this.col = col;
    this.id = col.id;
    this.name = plainText(col.name);
    this.folded = fold(this.name);
    this.zone = zone;
    this.cells = input.rows.map((r): SheetValue => {
      const v = r.values && Object.hasOwn(r.values, col.id) ? r.values[col.id] : null;
      if (v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0)) return null;
      return v;
    });
    let filled = 0;
    for (const v of this.cells) if (v !== null && (col.kind !== "checkbox" || v === true)) filled++;
    this.filled = filled;
    this.options = new Map((Array.isArray(col.options) ? col.options : []).filter((o) => o && typeof o.id === "string").map((o) => [o.id, o]));
    this.people = new Map();
    for (const q of input.people ?? []) {
      const f = fold(String(q.name ?? ""));
      const known = this.people.get(f);
      this.people.set(f, known === undefined || known === q.id ? q.id : null);
    }
  }

  private labelMemo: Label[] | null = null;
  /** The labels in the first filled cells. */
  get sampleLabels(): Label[] {
    return (this.labelMemo ??= this.cells.filter((v) => v !== null).slice(0, SAMPLE).flatMap((v) => this.labels(v)));
  }

  get order(): ReturnType<typeof dayOrder> {
    return (this.orderMemo ??= dayOrder(this.cells.filter((v): v is string => typeof v === "string"), this.zone));
  }

  /** The dates in a value of this column; a single date is a start with no end. */
  range(v: SheetValue | undefined): DateRange {
    const one = (x: unknown): string | null => (typeof x === "string" ? textDate(x, this.zone, this.order.order) : null);
    if (v !== null && typeof v === "object" && !Array.isArray(v)) return { start: one(v.start), end: one(v.end) };
    // Two written dates take under 100 characters; a longer text is not a range, and is not searched for one.
    if (typeof v === "string" && this.col.kind === "text" && v.length <= 100) {
      const parts = v.split(/\s+(?:-|–|—|to|→|->)\s+/);
      const [a, b] = parts.length === 2 ? parts.map(one) : [];
      if (a && b) return { start: a, end: b };
    }
    return { start: one(v), end: null };
  }
  /** Start of a range, or the date. */
  from(v: SheetValue | undefined): string | null {
    return this.range(v).start;
  }
  /** End of a range, or the date. */
  until(v: SheetValue | undefined): string | null {
    const r = this.range(v);
    return r.end ?? r.start;
  }

  /** Options, links or written words of a cell. A link whose name the host did not pass has an empty name. */
  labels(v: SheetValue | undefined): Label[] {
    if (typeof v === "boolean") return [{ id: String(v), name: String(v) }];
    if (typeof v === "number") return Number.isFinite(v) ? [{ id: String(v), name: String(v) }] : [];
    const list = Array.isArray(v) ? v.filter(isId) : isId(v) ? [v] : [];
    const linked = this.col.kind === "relation" || this.col.kind === "person";
    return list.map((s) => {
      const o = this.options.get(s);
      if (o) return { id: s, name: plainText(o.name) };
      if (linked) return { id: s, name: "" };
      return { id: this.options.size > 0 ? s : fold(s) || s.trim(), name: this.options.size > 0 ? "" : plainText(s) };
    });
  }

  /** People of a cell. Written names are split and matched to the host's people when the name is the same. */
  persons(v: SheetValue | undefined): Label[] {
    if (this.col.kind === "person") {
      const list = Array.isArray(v) ? v : [v];
      return [...new Set(list.filter(isId))].map((id) => ({ id, name: "" }));
    }
    const out = new Map<string, string>();
    for (const l of this.labels(v)) {
      for (const n of l.name.split(/\s*(?:,|;|\/|&|\+|\band\b)\s*/i)) {
        const f = fold(n);
        if (f !== "" && !NOBODY.test(f)) out.set(this.people.get(f) ?? `name:${f}`, n);
      }
    }
    return [...out].map(([id, name]) => ({ id, name }));
  }

  number(v: SheetValue | undefined): number | null {
    const n = typeof v === "number" ? v : typeof v === "string" ? textNumber(this.options.get(v)?.name ?? v) : null;
    return n !== null && Number.isFinite(n) && n >= 0 ? n : null;
  }
  hours(v: SheetValue | undefined): number | null {
    let n: number | null = null;
    if (typeof v === "number") n = this.col.kind === "duration" || / (min|minute)$/.test(` ${this.folded}`) ? v / 60 : v;
    else if (typeof v === "string") n = textHours(this.options.get(v)?.name ?? v);
    return n !== null && Number.isFinite(n) && n >= 0 && n <= 10_000 ? n : null;
  }
}
