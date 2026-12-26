/**
 * Team-level distribution measures (MATH_SPEC.md section 20): workload balance (Gini), knowledge concentration
 * (Herfindahl-Hirschman index, bus factor), dependency critical path. Exact rationals throughout.
 */
import { dayNum, isoDate } from "./calendar";
import { cycleTimeDays } from "./cycle-time";
import { cmpStr, unitsOf, shareOf, sizeClass } from "./effort";
import { LearnedWorkspace } from "./learned";
import { durationAnswer } from "./learned/masked";
import { medianLeft } from "./learned/stages";
import { Project } from "./project";
import { Rational, fmt1, fmt2, medianExact, roundHalfEven } from "./rational";
import type { ProjectInput } from "./types";
import { trackRecord } from "./tasks";

export const GINI_MIN_PEOPLE = 3;
export const CONC_WINDOW_DAYS = 90;
export const CONC_MIN_ITEMS = 5;
export const CP_LOOKBACK_DAYS = 180;
export const CP_MIN_SAMPLES = 5;

// ------------------------------------------------------------------ 20.1 workload balance

export interface WorkloadBalanceInput {
  schema?: "reckon.workload_balance.v1";
  /** Workspace load per active person (personLoad `days`, section 17); null = no pace. */
  people: { person_id: string; load_days: string | number | null }[];
}

export interface WorkloadBalanceResult {
  schema: "reckon.workload_balance_result.v1";
  people_counted: number;
  people_without_pace: string[];
  available: boolean;
  reason: "not_enough_people" | null;
  gini: string | null;
  gini_display: string | null;
  max_possible: string | null;
  mean_days: string | null;
  most_loaded: string | null;
  label: "even" | "uneven" | "concentrated" | null;
}

/** Gini coefficient of workspace load across active people with a pace (20.1). */
export function workloadBalance(inp: WorkloadBalanceInput): WorkloadBalanceResult {
  const ids = new Set(inp.people.map((p) => p.person_id));
  if (ids.size !== inp.people.length) throw new RangeError("duplicate person id");
  const paced: [Rational, string][] = [];
  const noPace: string[] = [];
  for (const p of inp.people) {
    if (p.load_days === null || p.load_days === undefined) noPace.push(p.person_id);
    else paced.push([Rational.from(p.load_days), p.person_id]);
  }
  for (const [x] of paced) if (x.lt(0)) throw new RangeError("negative load");
  paced.sort((a, b) => a[0].cmp(b[0]) || cmpStr(a[1], b[1]));
  noPace.sort(cmpStr);
  const n = paced.length;
  const base = { schema: "reckon.workload_balance_result.v1" as const, people_counted: n, people_without_pace: noPace };
  if (n < GINI_MIN_PEOPLE) {
    return {
      ...base,
      available: false,
      reason: "not_enough_people",
      gini: null,
      gini_display: null,
      max_possible: null,
      mean_days: null,
      most_loaded: null,
      label: null,
    };
  }
  let total = Rational.ZERO;
  let ranked = Rational.ZERO;
  paced.forEach(([x], i) => {
    total = total.add(x);
    ranked = ranked.add(x.mul(i + 1));
  });
  const g = total.isZero() ? Rational.ZERO : ranked.mul(2).div(total.mul(n)).sub(Rational.of(n + 1, n));
  const top = (paced[n - 1] as [Rational, string])[0];
  const topId = paced.filter(([x]) => x.eq(top)).map(([, id]) => id).sort(cmpStr)[0] as string;
  const label = g.lt(Rational.of(1, 5)) ? "even" : g.lt(Rational.of(2, 5)) ? "uneven" : "concentrated";
  return {
    ...base,
    available: true,
    reason: null,
    gini: g.toString(),
    gini_display: fmt2(g),
    max_possible: Rational.of(n - 1, n).toString(),
    mean_days: total.div(n).toString(),
    most_loaded: topId,
    label,
  };
}

// ------------------------------------------------------------------ 20.2 knowledge concentration and bus factor

export interface ConcentrationInput {
  schema?: "reckon.concentration.v1";
  project: ProjectInput;
  window_days?: number;
}

export interface ConcentrationResult {
  schema: "reckon.concentration_result.v1";
  project_id: string;
  as_of: string;
  window_days: number;
  completed_items: number;
  assigned_cu: number;
  unassigned_cu: number;
  people: { person_id: string; units_cu: number; share: string }[];
  available: boolean;
  reason: "not_enough_completions" | null;
  hhi: string | null;
  hhi_display: string | null;
  effective_people: string | null;
  effective_display: string | null;
  bus_factor: number | null;
  text: string | null;
}

/** HHI of finished effort units by person over the window, effective number of people and bus factor (20.2). */
export function workConcentration(inp: ConcentrationInput): ConcentrationResult {
  const pr = new Project(inp.project);
  const window = Math.trunc(inp.window_days ?? CONC_WINDOW_DAYS);
  if (!(window >= 1)) throw new RangeError("window_days must be >= 1");
  const lo = pr.asOf - (window - 1);
  const units = unitsOf(pr);
  const by = new Map<string, number>();
  let items = 0;
  let unassigned = 0;
  for (const t of pr.items) {
    if (t.status !== "done" || !t.completed_date) continue;
    const cd = dayNum(t.completed_date);
    if (cd < lo || cd > pr.asOf) continue;
    const who = [...new Set(t.assignees ?? [])].sort(cmpStr);
    const u = units[t.id] as number;
    if (who.length === 0) {
      unassigned += u;
      continue;
    }
    items++;
    for (const p of who) by.set(p, (by.get(p) ?? 0) + shareOf(u, who, p));
  }
  let total = 0;
  for (const v of by.values()) total += v;
  const order = [...by.entries()].sort((a, b) => b[1] - a[1] || cmpStr(a[0], b[0]));
  const base = {
    schema: "reckon.concentration_result.v1" as const,
    project_id: pr.id,
    as_of: pr.asOfIso,
    window_days: window,
    completed_items: items,
    assigned_cu: total,
    unassigned_cu: unassigned,
    people: order.map(([p, c]) => ({ person_id: p, units_cu: c, share: Rational.of(c, total).toString() })),
  };
  if (items < CONC_MIN_ITEMS || total === 0) {
    return {
      ...base,
      available: false,
      reason: "not_enough_completions",
      hhi: null,
      hhi_display: null,
      effective_people: null,
      effective_display: null,
      bus_factor: null,
      text: null,
    };
  }
  let hhi = Rational.ZERO;
  for (const [, c] of order) {
    const s = Rational.of(c, total);
    hhi = hhi.add(s.mul(s));
  }
  let acc = 0;
  let k = 0;
  for (const [, c] of order) {
    acc += c;
    k++;
    if (2 * acc >= total) break;
  }
  const eff = Rational.ONE.div(hhi);
  return {
    ...base,
    available: true,
    reason: null,
    hhi: hhi.toString(),
    hhi_display: fmt2(hhi),
    effective_people: eff.toString(),
    effective_display: fmt1(eff),
    bus_factor: k,
    text: `Half of the finished work in the last ${window} days was done by ${k} ${k === 1 ? "person" : "people"}`,
  };
}

// ------------------------------------------------------------------ 20.3 dependency critical path

export interface DependencyInput {
  /** `task_id` cannot finish before `depends_on_task_id` (the task_dependencies table). */
  task_id: string;
  depends_on_task_id: string;
}

export interface CriticalPathTask {
  task_id: string;
  duration_days: string;
  duration_source: "learned" | "size_class" | "project";
  earliest_start: string;
  earliest_finish: string;
  slack_days: string;
}

export interface CriticalPathResult {
  schema: "reckon.critical_path_result.v1";
  project_id: string;
  as_of: string;
  available: boolean;
  reason: "no_dependencies" | "no_open_dependencies" | "not_enough_history" | "cycle" | null;
  duration_source: "learned" | "size_class" | "project" | "mixed" | null;
  length_days: string | null;
  length_display: number | null;
  finish_date: string | null;
  chain: string[];
  critical_task_ids: string[];
  tasks: CriticalPathTask[];
  edges_used: number;
  edges_ignored: number;
}

/**
 * Longest chain of open work items by expected remaining cycle time (20.3). Ignores capacity. 28.4: each length is the
 * trained duration model's median time left, unless the team's own history has proved much closer (27.2.4).
 * `workspace`: the workspace's projects, for the model's team inputs; the project alone by default.
 */
export function criticalPath(inp: ProjectInput, workspace: readonly ProjectInput[] = [inp]): CriticalPathResult {
  const pr = new Project(inp);
  const deps = inp.dependencies ?? [];
  const base = { schema: "reckon.critical_path_result.v1" as const, project_id: pr.id, as_of: pr.asOfIso };
  const empty = {
    duration_source: null,
    length_days: null,
    length_display: null,
    finish_date: null,
    chain: [] as string[],
    critical_task_ids: [] as string[],
    tasks: [] as CriticalPathTask[],
    edges_used: 0,
    edges_ignored: 0,
  };
  if (deps.length === 0) return { ...base, ...empty, available: false, reason: "no_dependencies" };
  const units = unitsOf(pr);
  const lo = pr.asOf - CP_LOOKBACK_DAYS;
  const byCls = new Map<string, number[]>();
  const allCt: number[] = [];
  for (const t of pr.items) {
    if (t.status !== "done" || !t.started_date || !t.completed_date) continue;
    const cd = dayNum(t.completed_date);
    if (cd < lo || cd > pr.asOf) continue;
    const cls = sizeClass(units[t.id] as number);
    const ct = cycleTimeDays(pr.cal, dayNum(t.started_date), cd);
    const list = byCls.get(cls) ?? [];
    list.push(ct);
    byCls.set(cls, list);
    allCt.push(ct);
  }
  const typ = new Map<string, Rational>();
  for (const [c, v] of byCls) if (v.length >= CP_MIN_SAMPLES) typ.set(c, medianExact(v));
  const projMed = allCt.length >= CP_MIN_SAMPLES ? medianExact(allCt) : null;
  const open = new Map<string, (typeof pr.items)[number]>();
  for (const t of pr.items) if (t.status !== "done") open.set(t.id, t);
  const edgeKeys = new Set<string>();
  const edges: [string, string][] = [];
  let ignored = 0;
  for (const e of deps) {
    const a = e.task_id;
    const b = e.depends_on_task_id;
    if (open.has(a) && open.has(b) && a !== b) {
      const key = JSON.stringify([b, a]);
      if (!edgeKeys.has(key)) {
        edgeKeys.add(key);
        edges.push([b, a]); // b must finish before a
      }
    } else ignored++;
  }
  if (edges.length === 0) return { ...base, ...empty, available: false, reason: "no_open_dependencies", edges_ignored: ignored };
  const fail = (reason: "not_enough_history" | "cycle"): CriticalPathResult => ({
    ...base,
    ...empty,
    available: false,
    reason,
    edges_used: edges.length,
    edges_ignored: ignored,
  });
  let ws: LearnedWorkspace | null = null;
  const mode = pr.settings.mc.duration_model;
  if (pr.settings.mc.prediction === "ml") {
    const all = workspace.map((p) => (p.project.id === pr.id ? pr : new Project(p)));
    ws = new LearnedWorkspace(all);
    if ((typ.size > 0 || projMed !== null) && trackRecord(all, ws, mode).switched) ws = null;
  }
  if (ws === null && typ.size === 0 && projMed === null) return fail("not_enough_history");
  const dur = new Map<string, Rational>();
  const src = new Map<string, "learned" | "size_class" | "project">();
  const next = isoDate(pr.cal.add(pr.asOf, 1));
  for (const [id, t] of open) {
    if (ws !== null) {
      // A task not started yet is asked as if it started on the next working day.
      const began = !!t.started_date && dayNum(t.started_date) <= pr.asOf;
      const { c, kind } = durationAnswer(pr, ws, began ? t : { ...t, started_date: next }, mode);
      dur.set(id, Rational.of(medianLeft(kind, c, began ? pr.cal.index(dayNum(t.started_date as string), pr.asOf) : 0)));
      src.set(id, "learned");
      continue;
    }
    const cls = sizeClass(units[id] as number);
    let bd = typ.get(cls) ?? null;
    if (bd !== null) src.set(id, "size_class");
    else {
      bd = projMed;
      src.set(id, "project");
    }
    if (bd === null) return fail("not_enough_history");
    if (t.started_date) {
      const age = pr.cal.index(dayNum(t.started_date), pr.asOf);
      const left = bd.sub(age);
      dur.set(id, left.lt(1) ? Rational.ONE : left);
    } else dur.set(id, bd);
  }
  const ids = [...open.keys()].sort(cmpStr);
  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  for (const id of ids) {
    preds.set(id, []);
    succs.set(id, []);
  }
  edges.sort((x, y) => cmpStr(x[0], y[0]) || cmpStr(x[1], y[1]));
  for (const [b, a] of edges) {
    (preds.get(a) as string[]).push(b);
    (succs.get(b) as string[]).push(a);
  }
  const indeg = new Map<string, number>();
  for (const id of ids) indeg.set(id, (preds.get(id) as string[]).length);
  const ready = ids.filter((id) => indeg.get(id) === 0);
  const topo: string[] = [];
  let head = 0;
  while (head < ready.length) {
    const x = ready[head++] as string;
    topo.push(x);
    for (const y of succs.get(x) as string[]) {
      const k = (indeg.get(y) as number) - 1;
      indeg.set(y, k);
      if (k === 0) {
        // Keeps `ready` ascending.
        let lo = head;
        let hi = ready.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (cmpStr(ready[mid] as string, y) < 0) lo = mid + 1;
          else hi = mid;
        }
        ready.splice(lo, 0, y);
      }
    }
  }
  if (topo.length !== ids.length) return fail("cycle");
  const es = new Map<string, Rational>();
  const ef = new Map<string, Rational>();
  for (const x of topo) {
    let s = Rational.ZERO;
    for (const p of preds.get(x) as string[]) if ((ef.get(p) as Rational).gt(s)) s = ef.get(p) as Rational;
    es.set(x, s);
    ef.set(x, s.add(dur.get(x) as Rational));
  }
  let length = Rational.ZERO;
  for (const v of ef.values()) if (v.gt(length)) length = v;
  const ls = new Map<string, Rational>();
  for (const x of [...topo].reverse()) {
    let f = length;
    for (const s of succs.get(x) as string[]) if ((ls.get(s) as Rational).lt(f)) f = ls.get(s) as Rational;
    ls.set(x, f.sub(dur.get(x) as Rational));
  }
  const end = ids.filter((x) => (ef.get(x) as Rational).eq(length))[0] as string;
  const chain = [end];
  for (;;) {
    const cur = chain[chain.length - 1] as string;
    const nxt = (preds.get(cur) as string[]).filter((p) => (ef.get(p) as Rational).eq(es.get(cur) as Rational)).sort(cmpStr);
    if (nxt.length === 0) break;
    chain.push(nxt[0] as string);
  }
  chain.reverse();
  const crit = ids
    .filter((x) => (ls.get(x) as Rational).eq(es.get(x) as Rational))
    .sort((a, b) => (es.get(a) as Rational).cmp(es.get(b) as Rational) || cmpStr(a, b));
  const sources = new Set(src.values());
  return {
    ...base,
    available: true,
    reason: null,
    duration_source: sources.size === 1 ? ([...sources][0] as "learned" | "size_class" | "project") : "mixed",
    length_days: length.toString(),
    length_display: roundHalfEven(length),
    finish_date: isoDate(pr.cal.add(pr.asOf, Number(length.ceil()))),
    chain,
    critical_task_ids: crit,
    tasks: ids.map((x) => ({
      task_id: x,
      duration_days: (dur.get(x) as Rational).toString(),
      duration_source: src.get(x) as "learned" | "size_class" | "project",
      earliest_start: (es.get(x) as Rational).toString(),
      earliest_finish: (ef.get(x) as Rational).toString(),
      slack_days: (ls.get(x) as Rational).sub(es.get(x) as Rational).toString(),
    })),
    edges_used: edges.length,
    edges_ignored: ignored,
  };
}
