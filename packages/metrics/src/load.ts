/**
 * Load (MATH_SPEC.md section 17): a person's open work in working days at their own recent pace, per project and
 * across the workspace's active projects. Mirrors math-ref/load.py; golden cases `load_*`.
 */
import { dayNum, type DayNum } from "./calendar";
import { Project } from "./project";
import { Rational, roundHalfEven } from "./rational";
import { history } from "./throughput";
import type { ProjectInput, TaskInput } from "./types";

/** W = min(LOAD_WINDOW_MAX, history_days). */
export const LOAD_WINDOW_MAX = 30;
export const LOAD_TEXT_NO_OPEN = "No open work";
export const LOAD_TEXT_NO_PACE = "No completions in the last 30 working days";

export interface LoadInput {
  schema?: "reckon.load.v1";
  person_id: string;
  /** The workspace's active projects (not archived; planning, active or paused). */
  projects: ProjectInput[];
}

export interface ProjectLoad {
  project_id: string;
  window_days: number;
  /** Open work items assigned to the person (a count). */
  open_items: number;
  /** open_c and done_c: exact hundredths of a point, "n/d", split equally between assignees. */
  open_c: string;
  done_c: string;
  /** W x open_c / done_c as "n/d"; "0/1" with no open work; null without completions in the window. */
  days: string | null;
  /** Whole working days, half to even; null when days is null. */
  display: number | null;
  text: string;
}

export interface WorkspaceLoad {
  /** Open work items across the projects (counts can be added; points cannot). */
  open_items: number;
  projects_with_open_work: number;
  /** Projects with open work but no completions in their window: no pace, so not in `days`. */
  unpaced_projects: number;
  /** Per project, sorted by project id. */
  projects: ProjectLoad[];
  /** The largest per-project load among projects with open work and a pace; "0/1" with no open work; null when
   * every project with open work lacks a pace. */
  days: string | null;
  display: number | null;
  /** The project whose load is `days` (ties: the smaller id); null when days is 0 or null. */
  binding_project_id: string | null;
  text: string;
}

export interface PersonLoad extends WorkspaceLoad {
  person_id: string;
}

/** Text for a load with a pace, n = roundHalfEven(days). 0 < days <= 1/2 rounds to 0: "Less than 1 working day". */
export function loadText(n: number): string {
  if (n === 0) return "Less than 1 working day of work";
  return `About ${n} working day${n === 1 ? "" : "s"} of work`;
}

/** Load from its parts (section 17): open_c, done_c (hundredths, exact) and the window W in working days. */
export function loadFromParts(openC: Rational, doneC: Rational, windowDays: number): Pick<ProjectLoad, "days" | "display" | "text"> {
  if (openC.isZero()) return { days: Rational.ZERO.toString(), display: 0, text: LOAD_TEXT_NO_OPEN };
  if (windowDays === 0 || doneC.isZero()) return { days: null, display: null, text: LOAD_TEXT_NO_PACE };
  const days = openC.mul(windowDays).div(doneC);
  const n = roundHalfEven(days);
  return { days: days.toString(), display: n, text: loadText(n) };
}

/** Section 17, one project: the person's open work there in working days at their own recent pace there. */
export function projectLoad(input: ProjectInput | Project, personId: string): ProjectLoad {
  const pr = input instanceof Project ? input : new Project(input);
  const W = Math.min(LOAD_WINDOW_MAX, history(pr).historyDays);
  const window = new Set<DayNum>(W > 0 ? pr.cal.lastN(pr.asOf, W) : []);
  let openC = Rational.ZERO;
  let doneC = Rational.ZERO;
  let openItems = 0;
  for (const t of pr.items as readonly TaskInput[]) {
    const who = t.assignees ?? [];
    if (!who.includes(personId)) continue;
    const share = Rational.of(pr.pts(t), who.length);
    if (t.status === "done") {
      if (t.completed_date && window.has(pr.cal.prev(dayNum(t.completed_date)))) doneC = doneC.add(share);
    } else {
      openItems++;
      openC = openC.add(share);
    }
  }
  return {
    project_id: pr.id,
    window_days: W,
    open_items: openItems,
    open_c: openC.toString(),
    done_c: doneC.toString(),
    ...loadFromParts(openC, doneC, W),
  };
}

/**
 * Section 17, workspace: the largest per-project load among projects where the person has open work and a pace.
 * At the recent pace and mix every project's open work is finished after its own load, so all of it is finished
 * after the largest; adding them would count the same working days more than once. Projects with open work and no
 * recent completions are counted in `unpaced_projects` and named in the text.
 */
export function combineLoads(perProject: readonly ProjectLoad[]): WorkspaceLoad {
  const ids = new Set(perProject.map((p) => p.project_id));
  if (ids.size !== perProject.length) throw new RangeError("duplicate project id in load input");
  const rows = [...perProject].sort((a, b) => (a.project_id < b.project_id ? -1 : a.project_id > b.project_id ? 1 : 0));
  const withOpen = rows.filter((p) => Rational.from(p.open_c).gt(0));
  const paced = withOpen.filter((p) => p.days !== null);
  const unpaced = withOpen.length - paced.length;
  const base = {
    open_items: rows.reduce((a, p) => a + p.open_items, 0),
    projects_with_open_work: withOpen.length,
    unpaced_projects: unpaced,
    projects: rows,
  };
  if (withOpen.length === 0) return { ...base, days: Rational.ZERO.toString(), display: 0, binding_project_id: null, text: LOAD_TEXT_NO_OPEN };
  if (paced.length === 0) return { ...base, days: null, display: null, binding_project_id: null, text: LOAD_TEXT_NO_PACE };
  let best = paced[0] as ProjectLoad;
  for (const p of paced.slice(1)) if (Rational.from(p.days as string).gt(Rational.from(best.days as string))) best = p;
  const n = roundHalfEven(Rational.from(best.days as string));
  let text = loadText(n);
  if (unpaced > 0) text += `, plus ${unpaced} project${unpaced === 1 ? "" : "s"} with no recent completions`;
  return { ...base, days: best.days, display: n, binding_project_id: best.project_id, text };
}

/** `reckon.load.v1` -> one person's load across the given active projects (golden fn `personLoad`). */
export function personLoad(input: LoadInput): PersonLoad {
  const pid = input.person_id;
  return { person_id: pid, ...combineLoads((input.projects ?? []).map((p) => projectLoad(p, pid))) };
}
