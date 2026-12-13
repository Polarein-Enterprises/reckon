import "server-only";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { combineLoads, type ProjectLoad } from "@reckon/metrics";
import type { Tx } from "../../db/rls";
import { projects } from "../../db/schema";
import { ACTIVE, TEAM_PROJECT_LIMIT } from "./assignments";
import { getProjectView } from "./project-view";
import type { Ctx } from "./types";

/**
 * /workload: each person's open work across active projects, with MATH_SPEC 17 load.
 * Rows come from getProjectView, which applies MATH_SPEC 26.7: a project's leads (and founders, admins, team leads)
 * get every contributor, anyone else only their own row. Projects the caller cannot read are already hidden by RLS.
 */

export interface WorkloadProjectDTO {
  projectId: string;
  projectName: string;
  openItems: number;
  /** Open points in this project's own scale (never added across projects). */
  openPoints: string;
  overdue: number;
  loadText: string;
}

export interface WorkloadPersonDTO {
  personId: string;
  displayName: string;
  avatarUrl: string | null;
  openItems: number;
  overdue: number;
  /** MATH_SPEC 17 workspace load (largest per-project load). */
  load: { days: string | null; display: number | null; text: string };
  projects: WorkloadProjectDTO[];
}

export interface WorkloadDTO {
  /** People with open work, most open items first. */
  people: WorkloadPersonDTO[];
  /** Workspace-local date the loads are computed as of; null with no active projects. */
  asOf: string | null;
  projectsOmitted: number;
}

export async function getWorkload(tx: Tx, ctx: Ctx, opts: { now?: Date } = {}): Promise<WorkloadDTO> {
  const rows = await tx
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(eq(projects.workspaceId, ctx.workspaceId), isNull(projects.archivedAt), inArray(projects.status, [...ACTIVE])))
    .orderBy(asc(projects.name), asc(projects.id));
  const shown = rows.slice(0, TEAM_PROJECT_LIMIT);

  const byPerson = new Map<string, WorkloadPersonDTO & { loads: ProjectLoad[] }>();
  let asOf: string | null = null;
  for (const p of shown) {
    const view = await getProjectView(tx, ctx, p.id, {
      now: opts.now,
      persist: false,
      activity: { limit: 1 },
      measures: false,
    });
    asOf ??= view.header.asOf;
    for (const c of view.contributors) {
      if (c.assigned === 0) continue;
      let person = byPerson.get(c.personId);
      if (!person) {
        person = {
          personId: c.personId,
          displayName: c.displayName,
          avatarUrl: c.avatarUrl,
          openItems: 0,
          overdue: 0,
          load: { days: null, display: null, text: "" },
          projects: [],
          loads: [],
        };
        byPerson.set(c.personId, person);
      }
      person.openItems += c.assigned;
      person.overdue += c.overdue;
      person.projects.push({
        projectId: p.id,
        projectName: p.name,
        openItems: c.assigned,
        openPoints: c.openPoints,
        overdue: c.overdue,
        loadText: c.load.text,
      });
      person.loads.push({
        project_id: p.id,
        window_days: c.load.windowDays,
        open_items: c.assigned,
        open_c: c.load.openC,
        done_c: c.load.doneC,
        days: c.load.days,
        display: c.load.display,
        text: c.load.text,
      });
    }
  }

  const people = [...byPerson.values()].map(({ loads, ...p }) => {
    const w = combineLoads(loads);
    p.projects.sort((a, b) => b.openItems - a.openItems || a.projectName.localeCompare(b.projectName));
    return { ...p, load: { days: w.days, display: w.display, text: w.text } };
  });
  people.sort((a, b) => b.openItems - a.openItems || a.displayName.localeCompare(b.displayName));
  return { people, asOf, projectsOmitted: rows.length - shown.length };
}
