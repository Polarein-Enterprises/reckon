/**
 * Person-level measures (MATH_SPEC.md section 18): score interval (Bayesian bootstrap), estimation bias, flow
 * efficiency, score control chart (XmR), throughput per active day. Exact rationals throughout; the interval uses the
 * shared sfc32 stream so it equals the Python reference bit for bit.
 */
import { Calendar, dayNum, isoDate, type CalendarInput, type DayNum } from "./calendar";
import { cycleTimeDays } from "./cycle-time";
import { cmpStr, effortUnits, sizeClass, statusEvents, type EffortProjectInput } from "./effort";
import { Rational, fmt1, frac, quantileType1, roundHalfEven, sqrtFloor } from "./rational";
import { Sfc32 } from "./rng";
import { THIN_DATA_TASKS, scoreDetail, typicalCycleDays, weightedScore, type Component, type ScoreInput } from "./score";

const TWO32 = 4294967296n;
export const CI_DRAWS = 2000;
/** Every measure in this section needs 5 tasks (the thin-data threshold of 11). */
export const MIN_TASKS = 5;
export const WINDOW_DAYS = 90;
export const XMR_MIN_MONTHS = 6;
export const XMR_BASELINE_MAX = 24;
/** 2.66 = 3 / d2, d2 = 1.128 for moving ranges of two. */
export const XMR_E2 = Rational.of(133, 50);
/** Western Electric rule 4: 8 in a row on one side of the centre line. */
export const XMR_RUN = 8;

// ------------------------------------------------------------------ 18.1 score interval

export interface ScoreIntervalInput extends ScoreInput {
  /** Bootstrap draws (default 2,000). */
  draws?: number;
}

export interface ScoreIntervalResult {
  schema: "reckon.score_interval_result.v1";
  person_id: string;
  score: string | null;
  score_display: number | null;
  tasks_counted: number;
  draws: number;
  seed: string;
  level: string;
  available: boolean;
  reason: "no_score" | "too_few_tasks" | null;
  lo: string | null;
  hi: string | null;
  lo_display: number | null;
  hi_display: number | null;
  degenerate_draws: number;
  text: string | null;
}

/** 80% interval for the monthly score: seeded Bayesian bootstrap over the counted tasks (18.1). */
export function scoreInterval(inp: ScoreIntervalInput): ScoreIntervalResult {
  const det = scoreDetail(inp);
  const res = det.result;
  const rows = det.rows;
  const draws = Math.trunc(inp.draws ?? CI_DRAWS);
  if (!(draws >= 1)) throw new RangeError("draws must be >= 1");
  const seed = `${inp.person_id}|${inp.period.start}|${inp.as_of}|score-ci`;
  const n = rows.length;
  const base = {
    schema: "reckon.score_interval_result.v1" as const,
    person_id: inp.person_id,
    score: res.score,
    score_display: res.score_display,
    tasks_counted: n,
    draws,
    seed,
    level: "4/5",
  };
  const none = { lo: null, hi: null, lo_display: null, hi_display: null, degenerate_draws: 0, text: null };
  if (res.score === null) return { ...base, available: false, reason: "no_score", ...none };
  if (n < MIN_TASKS) return { ...base, available: false, reason: "too_few_tasks", ...none };
  // Estimate-accuracy ratios on a common denominator, so a draw is integer sums.
  let lden = 1n;
  for (const r of rows) if (r.ea !== null) lden = (lden * r.ea.d) / gcd(lden, r.ea.d);
  const eaNum = rows.map((r) => (r.ea === null ? null : (r.ea.n * lden) / r.ea.d));
  const u = rows.map((r) => BigInt(r.u));
  const rng = new Sfc32(seed);
  const scores: Rational[] = [];
  let degenerate = 0;
  const us = new Array<number>(Math.max(n - 1, 0));
  for (let k = 0; k < draws; k++) {
    for (let i = 0; i < n - 1; i++) us[i] = rng.nextU32();
    us.sort((a, b) => a - b);
    let prev = 0n;
    let sA = 0n;
    let sD = 0n;
    let sT = 0n;
    let sON = 0n;
    let sQ = 0n;
    let sEn = 0n;
    let sEd = 0n;
    for (let i = 0; i < n; i++) {
      const cur = i < n - 1 ? BigInt(us[i] as number) : TWO32;
      const w = (cur - prev) * (u[i] as bigint);
      prev = cur;
      const r = rows[i] as (typeof rows)[number];
      if (r.inA) sA += w;
      if (r.inD) {
        sD += w;
        if (r.qOk) sQ += w;
        const en = eaNum[i] as bigint | null;
        if (en !== null) {
          sEn += w * en;
          sEd += w;
        }
      }
      if (r.inT) {
        sT += w;
        if (r.onTime) sON += w;
      }
    }
    const comp: Record<Component, Rational | null> = {
      delivery: sA ? Rational.of(100n * sD, sA) : null,
      reliability: sT ? Rational.of(100n * sON, sT) : null,
      estimate_accuracy: sEd ? Rational.of(100n * sEn, sEd * lden) : null,
      quality: sD ? Rational.of(100n * sQ, sD) : null,
      collaboration: det.collaboration,
    };
    const s = weightedScore(comp, det.weights);
    if (s === null) degenerate++;
    else scores.push(s);
  }
  scores.sort((a, b) => a.cmp(b));
  const lo = quantileType1(scores, Rational.of(1, 10));
  const hi = quantileType1(scores, Rational.of(9, 10));
  const sd = res.score_display as number;
  const loD = Math.min(roundHalfEven(lo), sd);
  const hiD = Math.max(roundHalfEven(hi), sd);
  return {
    ...base,
    available: true,
    reason: null,
    lo: lo.toString(),
    hi: hi.toString(),
    lo_display: loD,
    hi_display: hiD,
    degenerate_draws: degenerate,
    text: `${sd} (likely ${loD}–${hiD})`,
  };
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}

// ------------------------------------------------------------------ shared input (18.3, 18.4)

export interface PersonTasksInput {
  schema?: "reckon.person_tasks.v1";
  as_of: string;
  calendar?: CalendarInput;
  /** Exactly one of person_id and project_id. */
  subject: { person_id?: string; project_id?: string };
  window_days?: number;
  projects: (EffortProjectInput & { id: string })[];
}

function subjectOf(inp: PersonTasksInput): { person: string | null; project: string | null } {
  const person = inp.subject.person_id ?? null;
  const project = inp.subject.project_id ?? null;
  if ((person === null) === (project === null)) throw new RangeError("subject needs exactly one of person_id and project_id");
  return { person, project };
}

function windowDays(inp: PersonTasksInput): number {
  const w = Math.trunc(inp.window_days ?? WINDOW_DAYS);
  if (!(w >= 1)) throw new RangeError("window_days must be >= 1");
  return w;
}

/** Done, started work items of the subject completed in (as_of - window_days, as_of]. */
function windowItems(inp: PersonTasksInput) {
  const asOf = dayNum(inp.as_of);
  const lo = asOf - (windowDays(inp) - 1);
  const { person, project } = subjectOf(inp);
  const out: { pj: PersonTasksInput["projects"][number]; t: PersonTasksInput["projects"][number]["tasks"][number] }[] = [];
  for (const pj of inp.projects) {
    if (project !== null && pj.id !== project) continue;
    for (const t of pj.tasks) {
      if ((t.parent_id ?? null) !== null || t.status !== "done") continue;
      if (!(t.started_date && t.completed_date)) continue;
      const cd = dayNum(t.completed_date);
      if (cd < lo || cd > asOf) continue;
      if (person !== null && !(t.assignees ?? []).includes(person)) continue;
      out.push({ pj, t });
    }
  }
  return out;
}

// ------------------------------------------------------------------ 18.3 estimation bias

export interface BiasRow {
  project_id: string;
  task_id: string;
  size_class: string;
  cycle_days: number;
  typical_days: string;
  ratio: string;
}

export interface BiasResult {
  schema: "reckon.bias_result.v1";
  subject: PersonTasksInput["subject"];
  window_days: number;
  tasks: number;
  excluded_no_typical: number;
  typical_cycle_days: Record<string, string>;
  rows: BiasRow[];
  available: boolean;
  reason: "not_enough_tasks" | null;
  ratio_low: string | null;
  ratio_high: string | null;
  factor_squared: string | null;
  factor_display: string | null;
  direction: "slower" | "faster" | "typical" | null;
  text: string | null;
}

/**
 * Median over finished tasks of log2(cycle time / typical for its size), reported as the factor 2^median (18.3). The
 * median of the logs is the log of the median ratio, so factor^2 = (lower middle ratio) x (upper middle ratio) exactly.
 */
export function estimationBias(inp: PersonTasksInput): BiasResult {
  const cal = new Calendar(inp.calendar ?? {});
  const asOf = dayNum(inp.as_of);
  const { person } = subjectOf(inp);
  const typical = typicalCycleDays(inp.projects, cal, asOf);
  const units = new Map<string, Record<string, number>>();
  for (const pj of inp.projects) units.set(pj.id, effortUnits(pj).units_cu);
  const rows: (BiasRow & { r: Rational })[] = [];
  let noTyp = 0;
  for (const { pj, t } of windowItems(inp)) {
    const cls = sizeClass((units.get(pj.id) as Record<string, number>)[t.id] as number);
    const typ = typical.get(cls);
    if (typ === undefined) {
      noTyp++;
      continue;
    }
    const ct = cycleTimeDays(cal, dayNum(t.started_date as string), dayNum(t.completed_date as string));
    const r = Rational.of(ct).div(typ);
    rows.push({ project_id: pj.id, task_id: t.id, size_class: cls, cycle_days: ct, typical_days: typ.toString(), ratio: r.toString(), r });
  }
  rows.sort((a, b) => cmpStr(a.project_id, b.project_id) || cmpStr(a.task_id, b.task_id));
  const typOut: Record<string, string> = {};
  for (const k of [...typical.keys()].sort(cmpStr)) typOut[k] = (typical.get(k) as Rational).toString();
  const n = rows.length;
  const base = {
    schema: "reckon.bias_result.v1" as const,
    subject: inp.subject,
    window_days: windowDays(inp),
    tasks: n,
    excluded_no_typical: noTyp,
    typical_cycle_days: typOut,
    rows: rows.map(({ r: _r, ...rest }) => rest),
  };
  if (n < MIN_TASKS) {
    return {
      ...base,
      available: false,
      reason: "not_enough_tasks",
      ratio_low: null,
      ratio_high: null,
      factor_squared: null,
      factor_display: null,
      direction: null,
      text: null,
    };
  }
  const rs = rows.map((x) => x.r).sort((a, b) => a.cmp(b));
  const h = Math.floor(n / 2);
  const lo = (n % 2 ? rs[h] : rs[h - 1]) as Rational;
  const hi = rs[h] as Rational;
  const fsq = lo.mul(hi);
  const f = sqrtFloor(fsq);
  const disp = fmt1(f);
  const tenths = roundHalfEven(f.mul(10));
  const direction = tenths > 10 ? "slower" : tenths < 10 ? "faster" : "typical";
  const who = person !== null ? "Your tasks" : "Tasks in this project";
  const text =
    direction === "typical"
      ? `${who} usually take about the typical time for their size`
      : `${who} usually take ${disp}× the typical time for their size`;
  return {
    ...base,
    available: true,
    reason: null,
    ratio_low: lo.toString(),
    ratio_high: hi.toString(),
    factor_squared: fsq.toString(),
    factor_display: disp,
    direction,
    text,
  };
}

// ------------------------------------------------------------------ 18.4 flow efficiency

export interface FlowRow {
  project_id: string;
  task_id: string;
  cycle_days: number;
  active_days: number;
  blocked_days: number;
  review_days: number;
  other_days: number;
}

export interface FlowResult {
  schema: "reckon.flow_result.v1";
  subject: PersonTasksInput["subject"];
  window_days: number;
  tasks: number;
  excluded_no_events: number;
  totals: Omit<FlowRow, "project_id" | "task_id">;
  rows: FlowRow[];
  available: boolean;
  reason: "not_enough_tasks" | null;
  efficiency: string | null;
  efficiency_display: number | null;
  blocked_share: string | null;
  review_share: string | null;
  other_share: string | null;
  text: string | null;
}

const FLOW_CLASS: Record<string, "active" | "blocked" | "review"> = {
  in_progress: "active",
  blocked: "blocked",
  in_review: "review",
};

/** Active (in progress) working days / cycle-time working days over finished tasks with a status history (18.4). */
export function flowEfficiency(inp: PersonTasksInput): FlowResult {
  const cal = new Calendar(inp.calendar ?? {});
  const rows: FlowRow[] = [];
  let noEvents = 0;
  for (const { pj, t } of windowItems(inp)) {
    const evs = statusEvents(pj, t.id);
    if (evs.length === 0) {
      noEvents++;
      continue;
    }
    const s = dayNum(t.started_date as string);
    const c = dayNum(t.completed_date as string);
    const ct = cycleTimeDays(cal, s, c);
    let days: DayNum[] = [];
    for (let x = s; x <= c; x++) if (cal.isWorkingDay(x)) days.push(x);
    if (days.length === 0) days = [c];
    const cIso = isoDate(c);
    let doneFrom = "in_progress";
    for (const e of evs) if (e.to === "done" && e.date === cIso) doneFrom = String(e.from);
    const cnt = { active: 0, blocked: 0, review: 0, other: 0 };
    const evDays = evs.map((e) => dayNum(e.date));
    for (const x of days) {
      let st = "in_progress";
      if (x === c) st = doneFrom;
      else for (let i = 0; i < evs.length; i++) if ((evDays[i] as number) <= x) st = String((evs[i] as (typeof evs)[number]).to);
      cnt[FLOW_CLASS[st] ?? "other"]++;
    }
    rows.push({
      project_id: pj.id,
      task_id: t.id,
      cycle_days: ct,
      active_days: cnt.active,
      blocked_days: cnt.blocked,
      review_days: cnt.review,
      other_days: cnt.other,
    });
  }
  rows.sort((a, b) => cmpStr(a.project_id, b.project_id) || cmpStr(a.task_id, b.task_id));
  const totals = { cycle_days: 0, active_days: 0, blocked_days: 0, review_days: 0, other_days: 0 };
  for (const r of rows) {
    totals.cycle_days += r.cycle_days;
    totals.active_days += r.active_days;
    totals.blocked_days += r.blocked_days;
    totals.review_days += r.review_days;
    totals.other_days += r.other_days;
  }
  const base = {
    schema: "reckon.flow_result.v1" as const,
    subject: inp.subject,
    window_days: windowDays(inp),
    tasks: rows.length,
    excluded_no_events: noEvents,
    totals,
    rows,
  };
  if (rows.length < MIN_TASKS) {
    return {
      ...base,
      available: false,
      reason: "not_enough_tasks",
      efficiency: null,
      efficiency_display: null,
      blocked_share: null,
      review_share: null,
      other_share: null,
      text: null,
    };
  }
  const ctd = totals.cycle_days;
  const fe = Rational.of(totals.active_days, ctd);
  const pct = roundHalfEven(fe.mul(100));
  return {
    ...base,
    available: true,
    reason: null,
    efficiency: fe.toString(),
    efficiency_display: pct,
    blocked_share: Rational.of(totals.blocked_days, ctd).toString(),
    review_share: Rational.of(totals.review_days, ctd).toString(),
    other_share: Rational.of(totals.other_days, ctd).toString(),
    text: `Worked on ${pct}% of the days tasks were open`,
  };
}

// ------------------------------------------------------------------ 18.5 score control chart (XmR)

export interface XmrInput {
  schema?: "reckon.xmr.v1";
  /** Monthly scores, oldest first; `value` null for a month without a score. */
  points: { period: string; value: string | number | null }[];
}

export interface XmrResult {
  schema: "reckon.xmr_result.v1";
  months: number;
  skipped_months: number;
  available: boolean;
  verdict: "real_change" | "normal_variation" | "not_enough_history";
  direction: "up" | "down" | null;
  centre: string | null;
  mean_moving_range: string | null;
  upper_limit: string | null;
  lower_limit: string | null;
  limits_display: [number, number] | null;
  latest_period: string | null;
  latest: string | null;
  rule_1: boolean;
  rule_4: boolean;
  text: string;
}

function clamp100(x: Rational): Rational {
  return x.lt(0) ? Rational.ZERO : x.gt(100) ? Rational.of(100) : x;
}

/** XmR natural process limits from the months before the latest; Western Electric rules 1 and 4 on the latest (18.5). */
export function scoreControlChart(inp: XmrInput): XmrResult {
  const pts = inp.points;
  for (let i = 1; i < pts.length; i++) {
    if (!((pts[i - 1] as (typeof pts)[number]).period < (pts[i] as (typeof pts)[number]).period)) {
      throw new RangeError("points must be in increasing period order");
    }
  }
  const vals: [string, Rational][] = [];
  for (const p of pts) if (p.value !== null && p.value !== undefined) vals.push([p.period, Rational.from(p.value)]);
  const base = { schema: "reckon.xmr_result.v1" as const, months: vals.length, skipped_months: pts.length - vals.length };
  if (vals.length < XMR_MIN_MONTHS) {
    return {
      ...base,
      available: false,
      verdict: "not_enough_history",
      direction: null,
      centre: null,
      mean_moving_range: null,
      upper_limit: null,
      lower_limit: null,
      limits_display: null,
      latest_period: vals.length ? (vals[vals.length - 1] as [string, Rational])[0] : null,
      latest: null,
      rule_1: false,
      rule_4: false,
      text: `Not enough history: ${vals.length} of ${XMR_MIN_MONTHS} months`,
    };
  }
  const [latestP, latest] = vals[vals.length - 1] as [string, Rational];
  const basev = vals.slice(0, -1).slice(-XMR_BASELINE_MAX).map((v) => v[1]);
  let sum = Rational.ZERO;
  for (const v of basev) sum = sum.add(v);
  const xbar = sum.div(basev.length);
  let mr = Rational.ZERO;
  for (let i = 1; i < basev.length; i++) {
    const dlt = (basev[i] as Rational).sub(basev[i - 1] as Rational);
    mr = mr.add(dlt.lt(0) ? dlt.neg() : dlt);
  }
  const mrbar = mr.div(basev.length - 1);
  const unpl = xbar.add(XMR_E2.mul(mrbar));
  const lnpl = xbar.sub(XMR_E2.mul(mrbar));
  const rule1 = latest.gt(unpl) || latest.lt(lnpl);
  const run = vals.slice(-XMR_RUN).map((v) => v[1]);
  const rule4 = run.length === XMR_RUN && (run.every((v) => v.gt(xbar)) || run.every((v) => v.lt(xbar)));
  const direction = latest.gt(xbar) ? "up" : latest.lt(xbar) ? "down" : null;
  const loD = roundHalfEven(clamp100(lnpl));
  const hiD = roundHalfEven(clamp100(unpl));
  let text: string;
  if (rule1) {
    text = `A real change: ${roundHalfEven(latest)} is ${direction === "up" ? "above" : "below"} the usual range of ${loD}–${hiD}`;
  } else if (rule4) {
    text = `A real change: ${XMR_RUN} months in a row ${direction === "up" ? "above" : "below"} the usual level of ${roundHalfEven(xbar)}`;
  } else {
    text = `Within normal variation: the usual range is ${loD}–${hiD}`;
  }
  const change = rule1 || rule4;
  return {
    ...base,
    available: true,
    verdict: change ? "real_change" : "normal_variation",
    direction: change ? direction : null,
    centre: xbar.toString(),
    mean_moving_range: mrbar.toString(),
    upper_limit: unpl.toString(),
    lower_limit: lnpl.toString(),
    limits_display: [loD, hiD],
    latest_period: latestP,
    latest: latest.toString(),
    rule_1: rule1,
    rule_4: rule4,
    text,
  };
}

// ------------------------------------------------------------------ 18.6 throughput per active day

export interface PersonThroughputResult {
  schema: "reckon.person_throughput_result.v1";
  person_id: string;
  period: { start: string; end: string };
  delivered_cu: number;
  active_days: number;
  units_per_active_day: string | null;
  display: string | null;
  confidence: "low" | "normal";
  comparable_across_people: false;
  text: string | null;
}

/**
 * Delivered units (11, set D) per working day on which the person changed a task's status (18.6). For the person's
 * own trend only; never compared across people.
 */
export function personThroughput(inp: ScoreInput): PersonThroughputResult {
  const res = scoreDetail(inp).result;
  const person = inp.person_id;
  const cal = new Calendar(inp.calendar ?? {});
  const p0 = dayNum(inp.period.start);
  const p1 = dayNum(inp.period.end);
  const asOf = dayNum(inp.as_of);
  const last = Math.min(p1, asOf);
  const active = new Set<number>();
  for (const pj of inp.projects) {
    for (const e of pj.events ?? []) {
      if (e.type !== "status" || (e.actor_id ?? null) !== person || (e.from ?? null) === (e.to ?? null)) continue;
      let x = dayNum(e.date);
      if (x > asOf) continue;
      x = cal.prev(x);
      if (p0 <= x && x <= last) active.add(x);
    }
  }
  const days = active.size;
  const dcu = res.units.delivered_cu;
  const value = days ? Rational.of(dcu, 100 * days) : null;
  const low = days < MIN_TASKS || res.tasks_counted < THIN_DATA_TASKS;
  return {
    schema: "reckon.person_throughput_result.v1",
    person_id: person,
    period: inp.period,
    delivered_cu: dcu,
    active_days: days,
    units_per_active_day: frac(value),
    display: value === null ? null : fmt1(value),
    confidence: low ? "low" : "normal",
    comparable_across_people: false,
    text: value === null ? null : `${fmt1(value)} units per active day`,
  };
}
