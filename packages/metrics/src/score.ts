/**
 * Personal score, Phase 1 absolute 0-100 (MATH_SPEC.md section 11).
 */
import { Calendar, dayNum, isoDate, type CalendarInput } from "./calendar";
import { cycleTimeDays } from "./cycle-time";
import {
  cmpStr,
  earnsNow,
  effectiveDue,
  effortUnits,
  shareOf,
  sizeClass,
  wasReopened,
  type EffortProjectInput,
  type EffortUnitsResult,
} from "./effort";
import { Rational, frac, medianExact, roundHalfEven } from "./rational";

export const COMPONENTS = ["delivery", "reliability", "estimate_accuracy", "quality", "collaboration"] as const;
export type Component = (typeof COMPONENTS)[number];
export type Weights = Record<Component, number>;
export const DEFAULT_WEIGHTS: Weights = {
  delivery: 40,
  reliability: 25,
  estimate_accuracy: 10,
  quality: 15,
  collaboration: 10,
};
export const LEAD_ROLES = ["founder", "admin", "team_lead"] as const;
/** Fewer counted tasks than this -> confidence "low". */
export const THIN_DATA_TASKS = 5;
const TYPICAL_MIN_SAMPLES = 5;
const TYPICAL_LOOKBACK_DAYS = 180;

export interface CollaborationInput {
  /** false when the workspace has no source for reviews, cleared blockers or check-ins (11.2): component null. */
  available?: boolean;
  reviews_for_others?: number;
  blockers_cleared_for_others?: number;
  checkins_expected?: number;
  checkins_on_time?: number;
}

export interface ScoreInput {
  schema?: "reckon.score.v1";
  person_id: string;
  period: { start: string; end: string };
  as_of: string;
  as_of_at: string;
  calendar?: CalendarInput;
  weights?: Weights;
  lead_roles?: string[];
  projects: (EffortProjectInput & { id: string })[];
  collaboration?: CollaborationInput;
}

export interface ScoreTaskRow {
  project_id: string;
  task_id: string;
  units_cu: number;
  delivered: boolean;
  due: string | null;
  completed: string | null;
}

export interface InFlightRow {
  project_id: string;
  task_id: string;
  units_cu: number;
  due: string;
}

/** 11.1: "shown" = show the number; "too_early" = in progress with fewer than 5 tasks counted; "no_tasks" = none counted. */
export type ScoreHeadline = "shown" | "too_early" | "no_tasks";

export interface ScoreResult {
  schema: "reckon.score_result.v1";
  person_id: string;
  components: Record<Component, string | null>;
  components_display: Record<Component, number | null>;
  weights: Weights;
  score: string | null;
  score_display: number | null;
  tasks_counted: number;
  confidence: "low" | "normal";
  /** Share of the configured weight whose component has data, and why each missing one is missing (11.2). */
  coverage: { weight_share: string; missing: { component: Component; reason: string }[] };
  /** "closed" from the period's last day on (as_of >= end); "in_progress" before. */
  period_state: "in_progress" | "closed";
  /** Last due date that counts: the period end when closed, the day before as_of while in progress. */
  counts_through: string;
  /** Elapsed share of the period in calendar days, "e/len"; "1/1" when closed. Scales the help target. */
  period_elapsed: string;
  headline: ScoreHeadline;
  units: {
    assigned_cu: number;
    delivered_cu: number;
    due_cu: number;
    on_time_cu: number;
    in_flight_cu: number;
    /** Delivered units never re-opened (the Quality numerator), for the leaderboard's unit rates (12.1). */
    never_reopened_cu: number;
  };
  typical_cycle_days: Record<string, string>;
  tasks: ScoreTaskRow[];
  late: { task_id: string; due: string | null; reason: "finished_after_due" | "not_finished_by_due" | "waiting_24h" }[];
  waiting_24h: string[];
  /** Open tasks due later in a period still in progress: listed, not penalised. */
  in_flight: InFlightRow[];
}

/**
 * Collaboration component: mean of min(help, target)/target and on-time check-ins (or help alone if none expected).
 * target = 4 x elapsed share of the period (4 for a closed period), MATH_SPEC 11.1. Null (no data, not zero) when no
 * collaboration source is given or it is marked unavailable (11.2, 1.8.0).
 */
export function collaborationScore(c: CollaborationInput | undefined, elapsed: Rational = Rational.ONE): Rational | null {
  if (c === undefined || c === null || c.available === false) return null;
  const help = Rational.of(Math.trunc(c.reviews_for_others ?? 0) + Math.trunc(c.blockers_cleared_for_others ?? 0));
  const target = elapsed.mul(4);
  const helpScore = (help.lt(target) ? help : target).div(target);
  const exp = Math.trunc(c.checkins_expected ?? 0);
  if (exp > 0) {
    const chk = Rational.of(Math.min(Math.trunc(c.checkins_on_time ?? 0), exp), exp);
    return helpScore.add(chk).mul(100).div(2);
  }
  return helpScore.mul(100);
}

export const MISSING_REASON: Record<Component, string> = {
  delivery: "no_assigned_work",
  reliability: "no_due_work",
  estimate_accuracy: "no_typical_cycle",
  quality: "nothing_delivered",
  collaboration: "no_collaboration_source",
};

/** Share of the configured weight whose component has data (11.2); 0 when no weight is set. */
export function coverageShare(comp: Record<Component, Rational | null>, weights: Weights): Rational {
  let tot = 0;
  let have = 0;
  for (const c of COMPONENTS) {
    tot += weights[c];
    if (comp[c] !== null) have += weights[c];
  }
  return tot ? Rational.of(have, tot) : Rational.ZERO;
}

/** Weighted mean over non-null components, weights renormalised; null when no weight applies. */
export function weightedScore(comp: Record<Component, Rational | null>, weights: Weights): Rational | null {
  let ws = 0;
  let num = Rational.ZERO;
  for (const c of COMPONENTS) {
    const v = comp[c];
    if (v === null) continue;
    ws += weights[c];
    num = num.add(v.mul(weights[c]));
  }
  return ws ? num.div(ws) : null;
}

/** Per-task flags of a counted task (section 11), kept so the bootstrap of 18.1 can re-weight tasks. */
export interface ScoreRowFlags {
  project_id: string;
  task_id: string;
  u: number;
  inA: boolean;
  inD: boolean;
  inT: boolean;
  onTime: boolean;
  qOk: boolean;
  /** min/max cycle-time ratio for a delivered task with a typical value, else null. */
  ea: Rational | null;
}

export interface ScoreDetail {
  result: ScoreResult;
  rows: ScoreRowFlags[];
  collaboration: Rational | null;
  weights: Weights;
}

/**
 * Typical cycle time per size class (11): exact median over started, done work items completed in the 180 days up to
 * `end`, across every project given; only classes with at least 5 such items.
 */
export function typicalCycleDays(projects: readonly EffortProjectInput[], cal: Calendar, end: number): Map<string, Rational> {
  const ref = new Map<string, number[]>();
  for (const pj of projects) {
    const eu = effortUnits(pj);
    for (const t of pj.tasks) {
      if ((t.parent_id ?? null) !== null || t.status !== "done") continue;
      if (!(t.started_date && t.completed_date)) continue;
      const cd = dayNum(t.completed_date);
      if (end - TYPICAL_LOOKBACK_DAYS <= cd && cd <= end) {
        const cls = sizeClass(eu.units_cu[t.id] as number);
        const list = ref.get(cls) ?? [];
        list.push(cycleTimeDays(cal, dayNum(t.started_date), cd));
        ref.set(cls, list);
      }
    }
  }
  const typical = new Map<string, Rational>();
  for (const [c, v] of ref) if (v.length >= TYPICAL_MIN_SAMPLES) typical.set(c, medianExact(v));
  return typical;
}

export function scorePerson(inp: ScoreInput): ScoreResult {
  return scoreDetail(inp).result;
}

export function scoreDetail(inp: ScoreInput): ScoreDetail {
  const person = inp.person_id;
  const p0 = dayNum(inp.period.start);
  const p1 = dayNum(inp.period.end);
  const cal = new Calendar(inp.calendar ?? {});
  const weights = inp.weights ?? DEFAULT_WEIGHTS;
  const leadRoles: readonly string[] = inp.lead_roles ?? LEAD_ROLES;
  const asOfAt = inp.as_of_at;
  const asOf = dayNum(inp.as_of);
  // 11.1: closed from the last day on; while in progress only due dates before today count.
  const closed = asOf >= p1;
  const cutoff = closed ? p1 : asOf - 1;
  const periodDays = p1 - p0 + 1;
  const elapsed = Rational.of(Math.min(Math.max(Math.min(asOf, p1) - p0 + 1, 1), periodDays), periodDays);

  // Typical cycle time per size class: started, done work items completed in the 180 days up to the period end.
  const typical = typicalCycleDays(inp.projects, cal, p1);
  const unitMaps = new Map<string, EffortUnitsResult>();
  for (const pj of inp.projects) unitMaps.set(pj.id, effortUnits(pj));

  let A = 0;
  let D = 0;
  let T = 0;
  let ON = 0;
  let qOk = 0;
  let eaNum = Rational.ZERO;
  let eaDen = 0;
  let FL = 0;
  const inFlight: InFlightRow[] = [];
  const counted: ScoreTaskRow[] = [];
  const rows: ScoreRowFlags[] = [];
  const late: ScoreResult["late"] = [];
  const waiting: string[] = [];
  for (const pj of inp.projects) {
    const units = (unitMaps.get(pj.id) as EffortUnitsResult).units_cu;
    for (const t of pj.tasks) {
      if ((t.parent_id ?? null) !== null || t.status === "cancelled") continue;
      const assignees = t.assignees ?? [];
      if (!assignees.includes(person)) continue;
      const u = shareOf(units[t.id] as number, assignees, person);
      const done = t.status === "done" && !!t.completed_date;
      const cd = done ? dayNum(t.completed_date as string) : null;
      const el = earnsNow(pj, t, asOfAt);
      const due = effectiveDue(pj, t, leadRoles);
      const dd = due === null ? null : dayNum(due);
      const dueCounts = dd !== null && dd <= cutoff;
      const completedInPeriod = cd !== null && p0 <= cd && cd <= p1;
      const dueInPeriod = dd !== null && p0 <= dd && dd <= p1;
      const inA =
        completedInPeriod || (dueInPeriod && !(cd !== null && cd < p0) && (done || dueCounts));
      const inT = dueInPeriod && (done || dueCounts);
      const inD = inA && completedInPeriod && el.eligible;
      if (!(inA || inT)) {
        if (!done && dueInPeriod && (dd as number) > cutoff) {
          FL += u;
          inFlight.push({ project_id: pj.id, task_id: t.id, units_cu: u, due: due as string });
        }
        continue;
      }
      const row: ScoreTaskRow = {
        project_id: pj.id,
        task_id: t.id,
        units_cu: u,
        delivered: inD,
        due,
        completed: done ? (t.completed_date as string) : null,
      };
      const flags: ScoreRowFlags = { project_id: pj.id, task_id: t.id, u, inA, inD, inT, onTime: false, qOk: false, ea: null };
      if (inA) A += u;
      if (inD) {
        D += u;
        if (!wasReopened(pj, t.id)) {
          qOk += u;
          flags.qOk = true;
        }
        if (t.started_date) {
          const typ = typical.get(sizeClass(units[t.id] as number));
          if (typ !== undefined) {
            const ct = Rational.of(cycleTimeDays(cal, dayNum(t.started_date), cd as number));
            const lo = ct.lt(typ) ? ct : typ;
            const hi = ct.gt(typ) ? ct : typ;
            const ratio = lo.div(hi);
            eaNum = eaNum.add(ratio.mul(u));
            eaDen += u;
            flags.ea = ratio;
          }
        }
      }
      if (el.reason === "waiting_24h" && completedInPeriod) waiting.push(t.id);
      if (inT) {
        T += u;
        const onTime = done && el.eligible && (cd as number) <= (dd as number);
        if (onTime) {
          ON += u;
          flags.onTime = true;
        } else {
          const reason = el.reason === "waiting_24h" ? "waiting_24h" : done ? "finished_after_due" : "not_finished_by_due";
          late.push({ task_id: t.id, due, reason });
        }
      }
      counted.push(row);
      rows.push(flags);
    }
  }

  const collab = collaborationScore(inp.collaboration, elapsed);
  const comp: Record<Component, Rational | null> = {
    delivery: A > 0 ? Rational.of(100 * D, A) : null,
    reliability: T > 0 ? Rational.of(100 * ON, T) : null,
    estimate_accuracy: eaDen > 0 ? eaNum.mul(100).div(eaDen) : null,
    quality: D > 0 ? Rational.of(100 * qOk, D) : null,
    collaboration: collab,
  };
  const score = weightedScore(comp, weights);
  const covShare = coverageShare(comp, weights);
  const n = counted.length;
  const components = {} as Record<Component, string | null>;
  const display = {} as Record<Component, number | null>;
  for (const c of COMPONENTS) {
    const v = comp[c];
    components[c] = frac(v);
    display[c] = v === null ? null : roundHalfEven(v);
  }
  const typicalOut: Record<string, string> = {};
  for (const k of [...typical.keys()].sort(cmpStr)) typicalOut[k] = (typical.get(k) as Rational).toString();
  const result: ScoreResult = {
    schema: "reckon.score_result.v1",
    person_id: person,
    components,
    components_display: display,
    weights,
    score: frac(score),
    score_display: score === null ? null : roundHalfEven(score),
    tasks_counted: n,
    confidence: n < THIN_DATA_TASKS || covShare.lt(Rational.of(1, 2)) ? "low" : "normal",
    coverage: {
      weight_share: covShare.toString(),
      missing: COMPONENTS.filter((c) => comp[c] === null).map((c) => ({ component: c, reason: MISSING_REASON[c] })),
    },
    period_state: closed ? "closed" : "in_progress",
    counts_through: isoDate(cutoff),
    period_elapsed: elapsed.toString(),
    headline: n === 0 ? "no_tasks" : !closed && n < THIN_DATA_TASKS ? "too_early" : "shown",
    units: { assigned_cu: A, delivered_cu: D, due_cu: T, on_time_cu: ON, in_flight_cu: FL, never_reopened_cu: qOk },
    typical_cycle_days: typicalOut,
    tasks: counted.sort((a, b) => cmpStr(a.project_id, b.project_id) || cmpStr(a.task_id, b.task_id)),
    late: late.sort((a, b) => cmpStr(a.task_id, b.task_id)),
    waiting_24h: waiting.sort(cmpStr),
    in_flight: inFlight.sort((a, b) => cmpStr(a.project_id, b.project_id) || cmpStr(a.task_id, b.task_id)),
  };
  rows.sort((a, b) => cmpStr(a.project_id, b.project_id) || cmpStr(a.task_id, b.task_id));
  return { result, rows, collaboration: collab, weights };
}
