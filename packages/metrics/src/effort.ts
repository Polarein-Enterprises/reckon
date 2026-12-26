/**
 * Effort units for scoring (MATH_SPEC.md section 10): calibration so the median task = 3 units, 13-unit cap,
 * 24-hour stay-done rule, assignee shares.
 */
import { Rational, frac, int, medianHalfEven } from "./rational";
import type { Size, TaskEvent, TaskInput } from "./types";

export const SIZE_POINTS_C: Record<Size, number> = { XS: 100, S: 200, M: 300, L: 500, XL: 800 };
export const UNIT_CAP_CU = 1300;
export const DEFAULT_UNITS_CU = 300;
/** Size classes by centiunits: <= 1.5 XS, <= 2.5 S, <= 4 M, <= 6.5 L, else XL. */
const SIZE_CLASSES: [number, Size][] = [
  [150, "XS"],
  [250, "S"],
  [400, "M"],
  [650, "L"],
];

export interface EffortProjectInput {
  id?: string;
  owner_id?: string | null;
  tasks: TaskInput[];
  events?: TaskEvent[];
}

export interface CategoryScale {
  items: number;
  sized_items: number;
  scale_c: string | null;
  source: "category" | "project";
}

export interface EffortUnitsResult {
  basis: "points" | "size" | "hours" | "none";
  scale_c: string | null;
  units_cu: Record<string, number>;
  capped: string[];
  /** Present only when some work item has a category (21.1). */
  categories?: Record<string, CategoryScale>;
}

/** A category gets its own scale from this many sized items (21.1). */
export const CATEGORY_MIN_SIZED = 5;

/** Section 10.2: median (half to even); if <= 0, the mean of the positive values; none -> null. */
function scaleOf(known: readonly number[]): Rational | null {
  if (known.length === 0) return null;
  const m = medianHalfEven(known);
  if (m > 0) return Rational.of(m);
  const pos = known.filter((v) => v > 0);
  return pos.length > 0 ? Rational.of(pos.reduce((a, b) => a + b, 0), pos.length) : null;
}

/** Task category (21.1): a non-empty workspace-defined string, else null. */
export function categoryOf(t: TaskInput): string | null {
  const c = t.category;
  return typeof c === "string" && c !== "" ? c : null;
}

/**
 * Centiunits per top-level, non-cancelled task; the median task = 300 (3 units). Basis per project (10.1, 21.2):
 * points > size > hours > none. Scale per project and, when any work item has a category, per (project, category)
 * for categories with at least 5 sized items (21.1). With no category the result is exactly section 10.
 */
export function effortUnits(project: EffortProjectInput): EffortUnitsResult {
  const items = project.tasks.filter((t) => (t.parent_id ?? null) === null && t.status !== "cancelled");
  let basis: EffortUnitsResult["basis"];
  const raw = new Map<string, number | null>();
  if (items.some((t) => t.points_c !== null && t.points_c !== undefined)) {
    basis = "points";
    for (const t of items) raw.set(t.id, t.points_c ?? null);
  } else if (items.some((t) => !!t.size)) {
    basis = "size";
    for (const t of items) raw.set(t.id, t.size ? sizePoints(t.size) : null);
  } else if (items.some((t) => t.estimate_hours_c !== null && t.estimate_hours_c !== undefined)) {
    basis = "hours";
    for (const t of items) raw.set(t.id, t.estimate_hours_c ?? null);
  } else {
    basis = "none";
    for (const t of items) raw.set(t.id, null);
  }
  const scale = scaleOf([...raw.values()].filter((v): v is number => v !== null));
  const catOf = new Map<string, string | null>();
  for (const t of items) catOf.set(t.id, categoryOf(t));
  const cats = [...new Set([...catOf.values()].filter((c): c is string => c !== null))].sort(cmpStr);
  const catScale = new Map<string, Rational | null>();
  const catInfo: Record<string, CategoryScale> = {};
  for (const c of cats) {
    const vals: number[] = [];
    let n = 0;
    for (const [id, v] of raw) {
      if (catOf.get(id) !== c) continue;
      n++;
      if (v !== null) vals.push(v);
    }
    const own = vals.length >= CATEGORY_MIN_SIZED ? scaleOf(vals) : null;
    const sc = own ?? scale;
    catScale.set(c, sc);
    catInfo[c] = { items: n, sized_items: vals.length, scale_c: frac(sc), source: own !== null ? "category" : "project" };
  }
  // The same few point values repeat: each is converted once per scale.
  const convert = (sc: Rational) => {
    const known = new Map<number, { cu: number; over: boolean }>();
    return (v: number): { cu: number; over: boolean } => {
      let r = known.get(v);
      if (!r) {
        const exact = Rational.of(v).mul(300).div(sc);
        r = { cu: Math.min(UNIT_CAP_CU, int(exact.roundHalfEven())), over: exact.gt(UNIT_CAP_CU) };
        known.set(v, r);
      }
      return r;
    };
  };
  const byScale = new Map<Rational, ReturnType<typeof convert>>();
  const units: Record<string, number> = {};
  const capped: string[] = [];
  for (const [id, v] of raw) {
    const c = catOf.get(id) ?? null;
    const sc = c !== null ? (catScale.get(c) ?? null) : scale;
    if (v === null || sc === null) {
      units[id] = DEFAULT_UNITS_CU;
      continue;
    }
    let of = byScale.get(sc);
    if (!of) byScale.set(sc, (of = convert(sc)));
    const { cu, over } = of(v);
    units[id] = cu;
    if (over) capped.push(id);
  }
  capped.sort(cmpStr);
  const out: EffortUnitsResult = { basis, scale_c: frac(scale), units_cu: units, capped };
  if (cats.length > 0) out.categories = catInfo;
  return out;
}

const UNITS = new WeakMap<object, Record<string, number>>();

/** `units_cu` of a parsed project's tasks, worked out once per parsed project. */
export function unitsOf(pr: { readonly tasks: readonly TaskInput[] }): Record<string, number> {
  let u = UNITS.get(pr);
  if (!u) UNITS.set(pr, (u = effortUnits({ tasks: pr.tasks as TaskInput[] }).units_cu));
  return u;
}

function sizePoints(s: string): number {
  const v = SIZE_POINTS_C[s as Size];
  if (v === undefined) throw new RangeError(`unknown size: ${s}`);
  return v;
}

export function sizeClass(cu: number): Size {
  for (const [lim, name] of SIZE_CLASSES) if (cu <= lim) return name;
  return "XL";
}

export function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ------------------------------------------------------------------ task history helpers

/** Status events of a task in time order (stable for equal instants). */
export function statusEvents(project: EffortProjectInput, taskId: string): TaskEvent[] {
  return (project.events ?? [])
    .filter((e) => e.task_id === taskId && e.type === "status")
    .sort((a, b) => cmpStr(a.at, b.at));
}

/** Ever moved out of done to anything except cancelled. */
export function wasReopened(project: EffortProjectInput, taskId: string): boolean {
  return statusEvents(project, taskId).some((e) => e.from === "done" && e.to !== "done" && e.to !== "cancelled");
}

export function firstDoneAt(project: EffortProjectInput, t: TaskInput): string | null {
  for (const e of statusEvents(project, t.id)) if (e.to === "done") return e.at;
  return t.completed_at ?? null;
}

function instantMs(s: string): number {
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) throw new RangeError(`not an instant: ${s}`);
  return ms;
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** 24-hour stay-done rule (10.3): held items earn only once 24 h have passed since completion. */
export function earnsNow(
  project: EffortProjectInput,
  t: TaskInput,
  asOfAt: string,
): { eligible: boolean; reason: "not_done" | "waiting_24h" | null } {
  if (t.status !== "done" || !t.completed_at) return { eligible: false, reason: "not_done" };
  const fd = firstDoneAt(project, t);
  const quick = fd !== null && !!t.created_at && instantMs(fd) - instantMs(t.created_at) < MINUTE_MS;
  if (wasReopened(project, t.id) || quick) {
    if (instantMs(asOfAt) - instantMs(t.completed_at) < DAY_MS) return { eligible: false, reason: "waiting_24h" };
  }
  return { eligible: true, reason: null };
}

/** Due date for reliability: moves count only if made by a lead on or before the current effective due date. */
export function effectiveDue(project: EffortProjectInput, t: TaskInput, leadRoles: readonly string[]): string | null {
  const evs = (project.events ?? [])
    .filter((e) => e.task_id === t.id && e.type === "due_date")
    .sort((a, b) => cmpStr(a.at, b.at));
  if (evs.length === 0) return t.due_date ?? null;
  let eff = (evs[0] as TaskEvent).from as string | null | undefined;
  const owner = project.owner_id ?? null;
  for (const e of evs) {
    const byLead =
      (e.actor_role !== null && e.actor_role !== undefined && leadRoles.includes(e.actor_role)) ||
      (owner !== null && e.actor_id === owner);
    if (byLead && (eff === null || eff === undefined || e.date <= eff)) eff = e.to as string | null | undefined;
  }
  return eff ?? null;
}

/** Person's integer share of a task's centiunits; the remainder goes to the first assignees by id. */
export function shareOf(units: number, assignees: readonly string[], person: string): number {
  const a = [...new Set(assignees)].sort(cmpStr);
  const k = a.length;
  const i = a.indexOf(person);
  if (i < 0) throw new RangeError(`${person} is not an assignee`);
  return Math.floor(units / k) + (i < units % k ? 1 : 0);
}
