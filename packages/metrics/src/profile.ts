/**
 * Person and team work profiles (MATH_SPEC.md 23.3, 23.4): every person-level (team-level) measure in one call, each
 * with its minimum-data status and display text. Composition only: every number comes from the function that defines
 * it, so the page that renders this can never disagree with the rest of the product.
 */
import type { CalendarInput } from "./calendar";
import { cmpStr, effortUnits, type CategoryScale } from "./effort";
import { personLoad } from "./load";
import { estimationBias, flowEfficiency, personThroughput, scoreControlChart, scoreInterval } from "./person";
import { scorePerson, type CollaborationInput, type ScoreInput, type Weights } from "./score";
import { workConcentration, workloadBalance } from "./team";
import type { ProjectInput } from "./types";
import {
  collaborationNetwork,
  commitment,
  effortMix,
  focus,
  littlesLaw,
  timeInStatus,
  waitTimes,
  type WaitTimesResult,
  type WorkTasksInput,
} from "./work";

export interface Measure<T = unknown> {
  /** MATH_SPEC section that defines it. */
  section: string;
  available: boolean;
  /** Why it is not available (minimum-data rule); null when available. */
  reason: string | null;
  /** Display text; null when not available. */
  text: string | null;
  result: T;
}

function m<T>(section: string, result: T, available: boolean, reason: string | null | undefined, text: string | null | undefined): Measure<T> {
  return { section, available: !!available, reason: available ? null : (reason ?? null), text: available ? (text ?? null) : null, result };
}

export interface PersonAnalysisInput {
  schema?: "reckon.person_analysis.v1";
  person_id: string;
  as_of: string;
  as_of_at: string;
  calendar?: CalendarInput;
  /** The score period (11), usually the current calendar month. */
  period: { start: string; end: string };
  /** Window for sections 18.3-18.4 and 22-23 (default 90 calendar days). */
  window_days?: number;
  /** Weeks for the commitment ratio (default 8). */
  weeks?: number;
  /** Score-interval draws (default 2,000). */
  draws?: number;
  weights?: Weights;
  lead_roles?: string[];
  collaboration?: CollaborationInput;
  /** Monthly scores for the control chart (18.5), oldest first. */
  score_history?: { period: string; value: string | number | null }[];
  /** Projects whose open work counts toward load (17); default every project given. */
  load_project_ids?: string[];
  /** People for the help network (23.2); default everyone assigned or acting in the projects. */
  team?: string[];
  projects: ProjectInput[];
}

export interface TeamAnalysisInput {
  schema?: "reckon.team_analysis.v1";
  people: string[];
  as_of: string;
  calendar?: CalendarInput;
  window_days?: number;
  weeks?: number;
  projects: ProjectInput[];
}

function check(inp: { as_of: string; projects: ProjectInput[] }): ProjectInput[] {
  const ids = inp.projects.map((p) => p.project.id);
  if (new Set(ids).size !== ids.length) throw new RangeError("duplicate project id");
  for (const p of inp.projects) if (p.as_of !== inp.as_of) throw new RangeError("every project must have the profile's as_of");
  return inp.projects;
}

function tasksInput(inp: { as_of: string; calendar?: CalendarInput; window_days?: number; projects: ProjectInput[] }, subject: WorkTasksInput["subject"]): WorkTasksInput {
  return {
    schema: "reckon.person_tasks.v1",
    as_of: inp.as_of,
    calendar: inp.calendar ?? {},
    subject,
    window_days: inp.window_days ?? 90,
    projects: inp.projects.map((p) => ({ id: p.project.id, tasks: p.tasks ?? [], events: p.events ?? [] })),
  };
}

function waitText(wt: WaitTimesResult): string | null {
  for (const k of ["pickup", "review", "blocked"] as const) if (wt[k].available) return wt[k].text ?? null;
  return null;
}

export interface EffortBasisResult {
  schema: "reckon.effort_basis_result.v1";
  projects: { project_id: string; basis: string; scale_c: string | null; categories: Record<string, CategoryScale> }[];
  text: string | null;
}

/** Section 21: the effort basis and category scales of each project. */
export function effortBasis(projects: readonly ProjectInput[]): EffortBasisResult {
  const rows = [...projects]
    .sort((a, b) => cmpStr(a.project.id, b.project.id))
    .map((p) => {
      const eu = effortUnits({ tasks: p.tasks ?? [] });
      return { project_id: p.project.id, basis: eu.basis, scale_c: eu.scale_c, categories: eu.categories ?? {} };
    });
  const kinds = new Map<string, number>();
  for (const r of rows) kinds.set(r.basis, (kinds.get(r.basis) ?? 0) + 1);
  const words: Record<string, string> = { points: "points", size: "sizes", hours: "hours", none: "task counts" };
  const text =
    "Effort measured in " +
    [...kinds.entries()]
      .sort((a, b) => cmpStr(a[0], b[0]))
      .map(([k, n]) => `${words[k]} (${n} project${n === 1 ? "" : "s"})`)
      .join(", ");
  return { schema: "reckon.effort_basis_result.v1", projects: rows, text: rows.length > 0 ? text : null };
}

export interface PersonAnalysisResult {
  schema: "reckon.person_analysis_result.v1";
  person_id: string;
  as_of: string;
  window_days: number;
  comparable_across_people: false;
  measures: Record<string, Measure>;
}

/** Every person-level measure of sections 11, 17, 18 and 21-23 for one person (23.3). */
export function analysePerson(inp: PersonAnalysisInput): PersonAnalysisResult {
  const projects = check(inp);
  const pid = inp.person_id;
  const scoreIn: ScoreInput = {
    schema: "reckon.score.v1",
    person_id: pid,
    period: inp.period,
    as_of: inp.as_of,
    as_of_at: inp.as_of_at,
    calendar: inp.calendar ?? {},
    projects: projects.map((p) => ({ id: p.project.id, owner_id: p.project.owner_id ?? null, tasks: p.tasks ?? [], events: p.events ?? [] })),
    collaboration: inp.collaboration ?? {},
  };
  if (inp.weights !== undefined) scoreIn.weights = inp.weights;
  if (inp.lead_roles !== undefined) scoreIn.lead_roles = inp.lead_roles;
  const pt = tasksInput(inp, { person_id: pid });
  const out: Record<string, Measure> = {};

  const sc = scorePerson(scoreIn);
  const soFar = sc.period_state === "in_progress" ? " so far" : "";
  out.score = m("11", sc, sc.headline === "shown", sc.headline, `${sc.score_display} out of 100${soFar}`);
  const si = scoreInterval({ ...scoreIn, draws: inp.draws ?? 2000 });
  out.score_interval = m("18.1", si, si.available, si.reason, si.text);
  const loadIds = inp.load_project_ids;
  const lp = projects.filter((p) => loadIds === undefined || loadIds === null || loadIds.includes(p.project.id));
  const ld = personLoad({ schema: "reckon.load.v1", person_id: pid, projects: lp });
  out.load = m("17", ld, ld.days !== null, "no_pace", ld.text);
  const eb = estimationBias(pt as never);
  out.estimation_bias = m("18.3", eb, eb.available, eb.reason, eb.text);
  const fe = flowEfficiency(pt as never);
  out.flow_efficiency = m("18.4", fe, fe.available, fe.reason, fe.text);
  const xm = scoreControlChart({ schema: "reckon.xmr.v1", points: inp.score_history ?? [] });
  out.control_chart = m("18.5", xm, xm.available, xm.verdict, xm.text);
  const th = personThroughput(scoreIn);
  out.throughput_per_active_day = m("18.6", th, th.units_per_active_day !== null, "no_active_days", th.text);
  const ebasis = effortBasis(projects);
  out.effort_basis = m("21", ebasis, projects.length > 0, "no_projects", ebasis.text);
  const tis = timeInStatus(pt);
  out.time_in_status = m("22.1", tis, tis.available, tis.reason, tis.text);
  const wt = waitTimes(pt);
  out.wait_times = m("22.4", wt, wt.available, "not_enough_items", waitText(wt));
  const fo = focus(pt);
  out.focus = m("22.5", fo, fo.wip.available, "no_work_in_progress", fo.wip.text);
  const cm = commitment({ ...pt, weeks: inp.weeks ?? 8 });
  out.commitment = m("22.6", cm, cm.available, cm.reason, cm.text);
  const em = effortMix(pt);
  out.effort_mix = m("23.1", em, em.available, em.reason, em.text);
  let team = inp.team;
  if (team === undefined || team === null) {
    const seen = new Set<string>([pid]);
    for (const p of projects) {
      for (const t of p.tasks ?? []) for (const a of t.assignees ?? []) seen.add(a);
      for (const e of p.events ?? []) if (e.actor_id) seen.add(e.actor_id);
    }
    team = [...seen].sort(cmpStr);
  } else if (!team.includes(pid)) team = [...new Set([...team, pid])].sort(cmpStr);
  const net = collaborationNetwork({
    schema: "reckon.team.v1",
    as_of: inp.as_of,
    calendar: inp.calendar ?? {},
    people: team,
    projects: pt.projects,
    window_days: inp.window_days ?? 90,
  });
  const row = net.people.find((r) => r.person_id === pid);
  if (!row) throw new Error("person missing from the help network");
  const mine = net.edges.filter((e) => e.from === pid || e.to === pid);
  out.collaboration = m("23.2", { ...row, edges: mine }, mine.length > 0, "no_collaboration", row.text);
  return {
    schema: "reckon.person_analysis_result.v1",
    person_id: pid,
    as_of: inp.as_of,
    window_days: inp.window_days ?? 90,
    comparable_across_people: false,
    measures: out,
  };
}

export interface TeamAnalysisResult {
  schema: "reckon.team_analysis_result.v1";
  people: string[];
  as_of: string;
  window_days: number;
  measures: Record<string, Measure>;
}

/** Team-level measures of sections 20-23 plus Gini, bus factor and the bottleneck (23.4). */
export function analyseTeam(inp: TeamAnalysisInput): TeamAnalysisResult {
  const projects = check(inp);
  const people = [...inp.people];
  const pt = tasksInput(inp, { person_ids: people });
  const out: Record<string, Measure> = {};
  const tis = timeInStatus(pt);
  out.time_in_status = m("22.1", tis, tis.available, tis.reason, tis.text);
  out.bottleneck = m(
    "22.1",
    { bottleneck: tis.bottleneck, share_of_waiting: tis.bottleneck_share_of_waiting },
    tis.available && tis.bottleneck !== null,
    !tis.available ? tis.reason : tis.bottleneck_reason,
    tis.text,
  );
  const wt = waitTimes(pt);
  out.wait_times = m("22.4", wt, wt.available, "not_enough_items", waitText(wt));
  const cm = commitment({ ...pt, weeks: inp.weeks ?? 8 });
  out.commitment = m("22.6", cm, cm.available, cm.reason, cm.text);
  const em = effortMix(pt);
  out.effort_mix = m("23.1", em, em.available, em.reason, em.text);
  const net = collaborationNetwork({
    schema: "reckon.team.v1",
    as_of: inp.as_of,
    calendar: inp.calendar ?? {},
    people,
    projects: pt.projects,
    window_days: inp.window_days ?? 90,
  });
  out.collaboration = m("23.2", net, net.available, net.reason, net.text);
  const loads = [...people].sort(cmpStr).map((p) => ({
    person_id: p,
    load_days: personLoad({ schema: "reckon.load.v1", person_id: p, projects }).days,
  }));
  const wb = workloadBalance({ schema: "reckon.workload_balance.v1", people: loads });
  out.workload_balance = m("20.1", wb, wb.available, wb.reason, wb.available ? `Workload is ${wb.label} (Gini ${wb.gini_display})` : null);
  const byId = [...projects].sort((a, b) => cmpStr(a.project.id, b.project.id));
  const conc = byId.map((p) => workConcentration({ schema: "reckon.concentration.v1", project: p, window_days: inp.window_days ?? 90 }));
  const ok = conc.filter((c) => c.available);
  const low = ok.length > 0 ? Math.min(...ok.map((c) => c.bus_factor as number)) : null;
  out.bus_factor = m("20.2", { lowest: low, projects: conc }, ok.length > 0, "not_enough_completions", `Lowest bus factor across projects: ${low}`);
  const ll = byId.map((p) => littlesLaw(p));
  const flagged = ll.filter((r) => r.available && !r.consistent).map((r) => r.project_id).sort(cmpStr);
  out.data_quality = m(
    "22.3",
    { projects: ll, flagged },
    ll.some((r) => r.available),
    "not_enough_history",
    flagged.length === 0
      ? "Status data looks consistent in every project"
      : `Status data looks unreliable in ${flagged.length} project${flagged.length === 1 ? "" : "s"}`,
  );
  return {
    schema: "reckon.team_analysis_result.v1",
    people: [...people].sort(cmpStr),
    as_of: inp.as_of,
    window_days: inp.window_days ?? 90,
    measures: out,
  };
}
