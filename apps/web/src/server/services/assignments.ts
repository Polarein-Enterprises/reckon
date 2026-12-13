import "server-only";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { combineLoads, GINI_MIN_PEOPLE, workloadBalance, type ProjectLoad, type WorkloadBalanceResult } from "@reckon/metrics";
import type { Tx } from "../../db/rls";
import { memberships, people, projectLeads, projectMembers, projects, user } from "../../db/schema";
import { can, type Role } from "../auth/permissions";
import { conflict, invalid, notFound, ServiceError } from "../result";
import { logActivity } from "./activity";
import { forbidden } from "./authz";
import { getProjectView, type ContributorDTO } from "./project-view";
import { measureStatus, minimum, type MeasureStatusDTO } from "./measure-types";
import type { Ctx } from "./types";
import { isPhase2Active } from "./workspace";

/**
 * Phase 2: who owns, leads and works on which project, and how loaded each person is.
 * Owner = projects.owner_user_id. Lead = project_leads (one per project). Access = project_members.
 * Admins and team leads (the roles with project.edit) assign; everyone else gets "forbidden".
 */

export const ACTIVE = ["planning", "active", "paused"] as const;
/** Most projects whose load is computed for one page view; the page says so when it cuts the list. */
export const TEAM_PROJECT_LIMIT = 40;

export async function assertPhase2(tx: Tx, ctx: Ctx) {
  if (!(await isPhase2Active(tx, ctx.workspaceId))) throw new ServiceError("not_found", "This feature is not turned on for your workspace.");
}

function assertCanAssign(ctx: Ctx) {
  if (!can(ctx.role, "project.edit")) throw forbidden("project.edit");
}

export type Relation = "owner" | "lead" | "member" | "assigned";

export interface TeamProjectLoadDTO {
  projectId: string;
  projectName: string;
  relations: Relation[];
  /** Open work items assigned to the person in this project. */
  openItems: number;
  /** Open points in this project's own scale (never added across projects). */
  openPoints: string;
  overdue: number;
  /** MATH_SPEC 17 load text for this project, e.g. "About 13 working days of work". */
  loadText: string;
  loadDays: number | null;
  /** Exact per-project load parts (MATH_SPEC 17), for the workspace load and its explanation. */
  load: ProjectLoad;
}

/** MATH_SPEC 17 workspace load: the largest per-project load among active projects with open work and a pace. */
export interface WorkspaceLoadDTO {
  /** Exact working days "n/d"; "0/1" with no open work; null when no project with open work has a pace. */
  days: string | null;
  /** Whole working days, half to even. */
  display: number | null;
  /** "About 13 working days of work", "..., plus 1 project with no recent completions", "No open work", ... */
  text: string;
  /** The project that sets the number (ties: the smaller id). */
  bindingProjectId: string | null;
  bindingProjectName: string | null;
  projectsWithOpenWork: number;
  unpacedProjects: number;
}

export interface TeamPersonDTO {
  personId: string;
  displayName: string;
  userId: string | null;
  email: string | null;
  role: Role | null;
  projects: TeamProjectLoadDTO[];
  /** Open work items across projects (a count, so it can be added). */
  openItems: number;
  load: WorkspaceLoadDTO;
}

export interface TeamProjectDTO {
  id: string;
  name: string;
  status: (typeof ACTIVE)[number];
  ownerUserId: string | null;
  leadUserId: string | null;
  members: { userId: string; role: "viewer" | "editor" }[];
}

/** MATH_SPEC 20.1: Gini of workspace load (section 17) across active people with a pace. */
export interface WorkloadBalanceDTO {
  specSection: "20.1";
  status: MeasureStatusDTO;
  peopleCounted: number;
  /** Active people whose load has no pace (left out: their load is unknown, not zero). */
  peopleWithoutPace: { personId: string; displayName: string }[];
  gini: string | null;
  giniDisplay: string | null;
  /** (n - 1) / n: the largest Gini possible with this many people. */
  maxPossible: string | null;
  meanDays: string | null;
  mostLoaded: { personId: string; displayName: string } | null;
  label: "even" | "uneven" | "concentrated" | null;
  /** e.g. "Work is uneven across 6 people (Gini 0.31); Ana carries the most". */
  text: string | null;
  how: string;
}

export interface TeamViewDTO {
  people: TeamPersonDTO[];
  projects: TeamProjectDTO[];
  /** Workspace users the pickers offer. */
  users: { userId: string; name: string; role: Role }[];
  /** Number of active projects not covered by the load figures (over TEAM_PROJECT_LIMIT). */
  projectsOmitted: number;
  canViewScores: boolean;
  /** Workspace-local date the loads are computed as of (end of day); null with no active projects. */
  asOf: string | null;
  /** Gini of workspace load (MATH_SPEC 20.1). */
  balance: WorkloadBalanceDTO;
}

const BALANCE_WORD = { even: "even", uneven: "uneven", concentrated: "concentrated" } as const;

/**
 * Active = a workspace member other than a guest, or anyone on an active project (owner, lead, member or assignee).
 * Pure over the team rows so tests can compare it with the engine.
 */
export function balanceInput(rows: readonly TeamPersonDTO[]): { person_id: string; load_days: string | null }[] {
  return rows
    .filter((p) => (p.role !== null && p.role !== "guest") || p.projects.length > 0)
    .map((p) => ({ person_id: p.personId, load_days: p.load.days }));
}

export function workloadBalanceDTO(r: WorkloadBalanceResult, names: ReadonlyMap<string, string>): WorkloadBalanceDTO {
  const name = (id: string) => names.get(id) ?? "Unknown";
  const n = r.people_counted;
  return {
    specSection: "20.1",
    status: measureStatus(
      r.available,
      r.reason,
      `Needs ${GINI_MIN_PEOPLE} active people whose load has a pace; there ${n === 1 ? "is" : "are"} ${n}.`,
      minimum(GINI_MIN_PEOPLE, n, "people"),
    ),
    peopleCounted: n,
    peopleWithoutPace: r.people_without_pace.map((id) => ({ personId: id, displayName: name(id) })),
    gini: r.gini,
    giniDisplay: r.gini_display,
    maxPossible: r.max_possible,
    meanDays: r.mean_days,
    mostLoaded: r.most_loaded ? { personId: r.most_loaded, displayName: name(r.most_loaded) } : null,
    label: r.label,
    text: r.label && r.most_loaded ? `Work is ${BALANCE_WORD[r.label]} across ${n} people (Gini ${r.gini_display}); ${name(r.most_loaded)} carries the most` : null,
    how: `The Gini coefficient of each person's workspace load in working days: 0 when everyone carries the same, up to (n - 1) / n when one person carries everything. Below 0.2 reads even, below 0.4 uneven, otherwise concentrated. People whose load has no pace are left out.`,
  };
}

export async function getTeamView(tx: Tx, ctx: Ctx, opts: { now?: Date } = {}): Promise<TeamViewDTO> {
  assertCanAssign(ctx);
  await assertPhase2(tx, ctx);
  const ws = ctx.workspaceId;
  const [projectRows, leadRows, memberRows, peopleRows, userRows] = await Promise.all([
    tx
      .select({ id: projects.id, name: projects.name, status: projects.status, ownerUserId: projects.ownerUserId })
      .from(projects)
      .where(and(eq(projects.workspaceId, ws), isNull(projects.archivedAt), inArray(projects.status, [...ACTIVE])))
      .orderBy(asc(projects.name), asc(projects.id)),
    tx.select({ projectId: projectLeads.projectId, userId: projectLeads.userId }).from(projectLeads).where(eq(projectLeads.workspaceId, ws)),
    tx.select({ projectId: projectMembers.projectId, userId: projectMembers.userId, role: projectMembers.role }).from(projectMembers).where(eq(projectMembers.workspaceId, ws)),
    tx
      .select({ id: people.id, userId: people.userId, displayName: people.displayName, email: people.email })
      .from(people)
      .where(eq(people.workspaceId, ws))
      .orderBy(asc(people.displayName), asc(people.id)),
    tx
      .select({ userId: memberships.userId, role: memberships.role, name: user.name, email: user.email })
      .from(memberships)
      .innerJoin(user, eq(user.id, memberships.userId))
      .where(eq(memberships.workspaceId, ws))
      .orderBy(asc(user.name), asc(user.email)),
  ]);

  const leadOf = new Map(leadRows.map((l) => [l.projectId, l.userId]));
  const teamProjects: TeamProjectDTO[] = projectRows.map((p) => ({
    id: p.id,
    name: p.name,
    status: p.status as TeamProjectDTO["status"],
    ownerUserId: p.ownerUserId,
    leadUserId: leadOf.get(p.id) ?? null,
    members: memberRows.filter((m) => m.projectId === p.id).map((m) => ({ userId: m.userId, role: m.role })),
  }));

  // Load per project: B4's contributor definitions (MATH_SPEC 17), straight from getProjectView.
  const shown = teamProjects.slice(0, TEAM_PROJECT_LIMIT);
  const contributors = new Map<string, ContributorDTO[]>();
  let asOf: string | null = null;
  for (const p of shown) {
    const view = await getProjectView(tx, ctx, p.id, { now: opts.now, persist: false, activity: { limit: 1 }, measures: false });
    contributors.set(p.id, view.contributors);
    asOf ??= view.header.asOf;
  }

  const roleOf = new Map(userRows.map((u) => [u.userId, u.role]));
  const personByUser = new Map(peopleRows.filter((p) => p.userId).map((p) => [p.userId as string, p.id]));
  const out: TeamPersonDTO[] = peopleRows.map((p) => ({
    personId: p.id,
    displayName: p.displayName,
    userId: p.userId,
    email: p.email,
    role: p.userId ? (roleOf.get(p.userId) ?? null) : null,
    projects: [],
    openItems: 0,
    load: { days: "0/1", display: 0, text: "No open work", bindingProjectId: null, bindingProjectName: null, projectsWithOpenWork: 0, unpacedProjects: 0 },
  }));
  const byPerson = new Map(out.map((p) => [p.personId, p]));
  const entry = (person: TeamPersonDTO, p: TeamProjectDTO): TeamProjectLoadDTO => {
    let e = person.projects.find((x) => x.projectId === p.id);
    if (!e) {
      const load: ProjectLoad = { project_id: p.id, window_days: 0, open_items: 0, open_c: "0/1", done_c: "0/1", days: "0/1", display: 0, text: "No open work" };
      e = { projectId: p.id, projectName: p.name, relations: [], openItems: 0, openPoints: "0", overdue: 0, loadText: load.text, loadDays: 0, load };
      person.projects.push(e);
    }
    return e;
  };
  for (const p of teamProjects) {
    const rel = (userId: string | null, r: Relation) => {
      const pid = userId ? personByUser.get(userId) : undefined;
      const person = pid ? byPerson.get(pid) : undefined;
      if (person) {
        const e = entry(person, p);
        if (!e.relations.includes(r)) e.relations.push(r);
      }
    };
    rel(p.ownerUserId, "owner");
    rel(p.leadUserId, "lead");
    for (const m of p.members) rel(m.userId, "member");
    for (const c of contributors.get(p.id) ?? []) {
      const person = byPerson.get(c.personId);
      if (!person) continue;
      const e = entry(person, p);
      if (c.assigned > 0 && !e.relations.includes("assigned")) e.relations.push("assigned");
      e.openItems = c.assigned;
      e.openPoints = c.openPoints;
      e.overdue = c.overdue;
      e.loadText = c.load.text;
      e.loadDays = c.load.display;
      e.load = {
        project_id: p.id,
        window_days: c.load.windowDays,
        open_items: c.assigned,
        open_c: c.load.openC,
        done_c: c.load.doneC,
        days: c.load.days,
        display: c.load.display,
        text: c.load.text,
      };
    }
  }
  const nameOf = new Map(teamProjects.map((p) => [p.id, p.name]));
  for (const p of out) {
    p.projects.sort((a, b) => b.openItems - a.openItems || a.projectName.localeCompare(b.projectName));
    p.openItems = p.projects.reduce((a, x) => a + x.openItems, 0);
    // MATH_SPEC 17 workspace load, by the engine, over the projects whose load was computed.
    const w = combineLoads(p.projects.map((x) => x.load));
    p.load = {
      days: w.days,
      display: w.display,
      text: w.text,
      bindingProjectId: w.binding_project_id,
      bindingProjectName: w.binding_project_id ? (nameOf.get(w.binding_project_id) ?? null) : null,
      projectsWithOpenWork: w.projects_with_open_work,
      unpacedProjects: w.unpaced_projects,
    };
  }
  return {
    people: out,
    projects: teamProjects,
    users: userRows.map((u) => ({ userId: u.userId, name: u.name || u.email, role: u.role })),
    projectsOmitted: Math.max(0, teamProjects.length - shown.length),
    canViewScores: can(ctx.role, "score.viewOthers"),
    asOf,
    balance: workloadBalanceDTO(workloadBalance({ people: balanceInput(out) }), new Map(out.map((p) => [p.personId, p.displayName]))),
  };
}

/* ------------------------------------------------------------------ assignment writes */

export const setOwnerInput = z.object({ projectId: z.uuid(), userId: z.uuid().nullable() });
export const setLeadInput = z.object({ projectId: z.uuid(), userId: z.uuid().nullable() });
export const setMemberInput = z.object({ projectId: z.uuid(), userId: z.uuid(), role: z.enum(["viewer", "editor"]) });
export const removeMemberFromProjectInput = z.object({ projectId: z.uuid(), userId: z.uuid() });

async function loadProject(tx: Tx, ctx: Ctx, projectId: string) {
  assertCanAssign(ctx);
  await assertPhase2(tx, ctx);
  const [p] = await tx
    .select({ id: projects.id, name: projects.name, ownerUserId: projects.ownerUserId })
    .from(projects)
    .where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, projectId)));
  if (!p) throw notFound("Project");
  return p;
}

async function assertWorkspaceUser(tx: Tx, ctx: Ctx, userId: string) {
  const [m] = await tx
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.workspaceId, ctx.workspaceId), eq(memberships.userId, userId)));
  if (!m) throw invalid("That person is not in this workspace. Invite them first.");
  return m.role;
}

export async function setProjectOwner(tx: Tx, ctx: Ctx, input: z.infer<typeof setOwnerInput>) {
  const p = await loadProject(tx, ctx, input.projectId);
  if (input.userId) await assertWorkspaceUser(tx, ctx, input.userId);
  await tx.update(projects).set({ ownerUserId: input.userId }).where(and(eq(projects.workspaceId, ctx.workspaceId), eq(projects.id, p.id)));
  await logActivity(tx, ctx, { projectId: p.id, action: "project.owner_assigned", entityType: "project", entityId: p.id, details: { from: p.ownerUserId, to: input.userId } });
  return { projectId: p.id, ownerUserId: input.userId };
}

/** One lead per project. A lead gets the project's editor override so they can run it (never downgrading an editor). */
export async function setProjectLead(tx: Tx, ctx: Ctx, input: z.infer<typeof setLeadInput>) {
  const p = await loadProject(tx, ctx, input.projectId);
  const [cur] = await tx
    .select({ userId: projectLeads.userId })
    .from(projectLeads)
    .where(and(eq(projectLeads.workspaceId, ctx.workspaceId), eq(projectLeads.projectId, p.id)));
  if (input.userId === null) {
    await tx.delete(projectLeads).where(and(eq(projectLeads.workspaceId, ctx.workspaceId), eq(projectLeads.projectId, p.id)));
  } else {
    await assertWorkspaceUser(tx, ctx, input.userId);
    await tx
      .insert(projectLeads)
      .values({ workspaceId: ctx.workspaceId, projectId: p.id, userId: input.userId, assignedByUserId: ctx.userId })
      .onConflictDoUpdate({ target: [projectLeads.workspaceId, projectLeads.projectId], set: { userId: input.userId, assignedByUserId: ctx.userId, createdAt: new Date() } });
    await tx
      .insert(projectMembers)
      .values({ workspaceId: ctx.workspaceId, projectId: p.id, userId: input.userId, role: "editor" })
      .onConflictDoUpdate({ target: [projectMembers.projectId, projectMembers.userId], set: { role: "editor" } });
  }
  await logActivity(tx, ctx, { projectId: p.id, action: "project.lead_assigned", entityType: "project", entityId: p.id, details: { from: cur?.userId ?? null, to: input.userId } });
  return { projectId: p.id, leadUserId: input.userId };
}

export async function setProjectMember(tx: Tx, ctx: Ctx, input: z.infer<typeof setMemberInput>) {
  const p = await loadProject(tx, ctx, input.projectId);
  await assertWorkspaceUser(tx, ctx, input.userId);
  await tx
    .insert(projectMembers)
    .values({ workspaceId: ctx.workspaceId, projectId: p.id, userId: input.userId, role: input.role })
    .onConflictDoUpdate({ target: [projectMembers.projectId, projectMembers.userId], set: { role: input.role } });
  await logActivity(tx, ctx, { projectId: p.id, action: "project.member_assigned", entityType: "project", entityId: p.id, details: { userId: input.userId, role: input.role } });
  return { projectId: p.id, userId: input.userId, role: input.role };
}

export async function removeProjectMember(tx: Tx, ctx: Ctx, input: z.infer<typeof removeMemberFromProjectInput>) {
  const p = await loadProject(tx, ctx, input.projectId);
  const [lead] = await tx
    .select({ userId: projectLeads.userId })
    .from(projectLeads)
    .where(and(eq(projectLeads.workspaceId, ctx.workspaceId), eq(projectLeads.projectId, p.id)));
  if (lead?.userId === input.userId) throw conflict("This person leads the project. Choose another lead first.");
  await tx.delete(projectMembers).where(and(eq(projectMembers.workspaceId, ctx.workspaceId), eq(projectMembers.projectId, p.id), eq(projectMembers.userId, input.userId)));
  await logActivity(tx, ctx, { projectId: p.id, action: "project.member_removed", entityType: "project", entityId: p.id, details: { userId: input.userId } });
  return { projectId: p.id, userId: input.userId };
}
