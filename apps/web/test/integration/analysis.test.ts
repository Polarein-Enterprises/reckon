import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { analysePerson, analyseTeam } from "@reckon/metrics";
import * as s from "../../src/db/schema";
import { ServiceError } from "../../src/server/result";
import * as A from "../../src/server/services/analysis";
import { setProjectLead } from "../../src/server/services/assignments";
import { listTaskCategories } from "../../src/server/services/categories";
import { buildProjectInput } from "../../src/server/services/metrics-input";
import { setTaskRecurrence } from "../../src/server/services/recurrences";
import { addAssignee, createTask, updateTask } from "../../src/server/services/tasks";
import type { Ctx } from "../../src/server/services/types";
import * as W from "../../src/server/services/workspace";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

vi.hoisted(() => {
  process.env.FEATURE_PHASE2 = "true";
});
afterAll(closeDb);

/**
 * A5-SVC: the analysis DTOs are the engine's output on inputs built from the database (MATH_SPEC 21-23), the inputs
 * carry the 21.0 fields (category, hours, recurrence, blocked events, person-id actors, project owner), and who may
 * see what follows DECISIONS.md "Work analysis access".
 */

const NOW = new Date("2026-12-15T12:00:00Z");
const day = (d: string, hm = "10:00:00") => new Date(`${d}T${hm}Z`);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

let f: Fixture;
let member: Ctx;
let admin: Ctx;
let lead: Ctx;
let guest: Ctx;
let viewer: Ctx;
let p1: string;
let p2: string;
let founderPerson: string;
let memberPerson: string;
let build: string;
let fix: string;
let blockedTask: string;
let recurringTask: string;

async function code<T>(p: Promise<T>): Promise<string> {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof ServiceError ? e.code : `throw:${String(e)}`;
  }
}

const personOf = (userId: string) =>
  f.run(async (tx) => (await tx.select().from(s.people).where(and(eq(s.people.workspaceId, f.workspaceId), eq(s.people.userId, userId))))[0]!.id);

beforeAll(async () => {
  f = await newFixture("a5-analysis");
  member = await f.addMember("member");
  admin = await f.addMember("admin");
  lead = await f.addMember("team_lead");
  guest = await f.addMember("guest");
  viewer = await f.addMember("viewer");
  p1 = (await newProject(f, { name: "Analysis main" })).id;
  p2 = (await newProject(f, { name: "Analysis side" })).id;
  founderPerson = await personOf(f.ctx.userId);
  memberPerson = await personOf(member.userId);
  const cats = await f.run((tx, ctx) => listTaskCategories(tx, ctx));
  build = cats.find((c) => c.name === "Build")!.id;
  fix = cats.find((c) => c.name === "Fix")!.id;

  // Six finished tasks for the member in p1 (categories, hours), each started, reviewed by the founder and done.
  const run = <T>(fn: Parameters<Fixture["run"]>[0], as?: Ctx) => f.run(fn as never, as) as Promise<T>;
  for (let i = 0; i < 6; i++) {
    const d = String(2 + i * 3).padStart(2, "0");
    const t = await run<{ id: string }>(
      (tx, ctx) =>
        createTask(tx, ctx, p1, { title: `Feature ${i}`, estimatePoints: 3, estimateHours: 2.5, categoryId: i % 3 === 0 ? fix : build, dueDate: `2026-11-${d}` }, { at: day("2026-10-20") }),
      member,
    );
    await run((tx, ctx) => addAssignee(tx, ctx, { taskId: t.id, personId: memberPerson }, { at: day("2026-10-20", "11:00:00") }), member);
    await run((tx, ctx) => updateTask(tx, ctx, { taskId: t.id, status: "in_progress" }, { at: day(`2026-11-${d}`, "09:00:00") }), member);
    await run((tx, ctx) => updateTask(tx, ctx, { taskId: t.id, status: "in_review" }, { at: day(`2026-11-${d}`, "12:00:00") }), member);
    await run((tx, ctx) => updateTask(tx, ctx, { taskId: t.id, status: "done" }, { at: day(`2026-11-${d}`, "16:00:00") }));
  }
  // A task blocked by the member and unblocked by the founder (a cleared blocker, MATH_SPEC 23.2).
  const b = await run<{ id: string }>((tx, ctx) => createTask(tx, ctx, p1, { title: "Waiting task", categoryId: build }, { at: day("2026-12-01") }), member);
  blockedTask = b.id;
  await run((tx, ctx) => addAssignee(tx, ctx, { taskId: b.id, personId: memberPerson }, { at: day("2026-12-01", "11:00:00") }), member);
  await run((tx, ctx) => updateTask(tx, ctx, { taskId: b.id, status: "in_progress" }, { at: day("2026-12-02") }), member);
  await run((tx, ctx) => updateTask(tx, ctx, { taskId: b.id, blockedReason: "Waiting on API" }, { at: day("2026-12-03") }), member);
  await run((tx, ctx) => updateTask(tx, ctx, { taskId: b.id, blockedReason: null }, { at: day("2026-12-07") }));
  // A recurring task in p2.
  const r = await run<{ id: string }>((tx, ctx) => createTask(tx, ctx, p2, { title: "Weekly report", estimateHours: 1, dueDate: "2026-12-18" }, { at: day("2026-12-01") }), member);
  recurringTask = r.id;
  await run((tx, ctx) => addAssignee(tx, ctx, { taskId: r.id, personId: memberPerson }, { at: day("2026-12-01", "11:00:00") }), member);
  await run((tx, ctx) => setTaskRecurrence(tx, ctx, { taskId: r.id, rule: "weekly" }, { at: day("2026-12-01", "12:00:00") }), member);
  // The guest may read p2 only.
  await f.run((tx, ctx) => tx.insert(s.projectMembers).values({ workspaceId: ctx.workspaceId, projectId: p2, userId: guest.userId, role: "viewer" }));
});

describe("engine input built from the database (MATH_SPEC 21.0)", () => {
  it("carries category ids, hours in hundredths, recurrence ids, blocked events, person-id actors and the owner", async () => {
    const src = await f.run((tx) => A.buildPersonAnalysisInput(tx, f.workspaceId, { id: memberPerson, userId: member.userId }, { month: "2026-12" }, NOW));
    expect(src.input.projects.map((p) => p.project.id).sort()).toEqual([p1, p2].sort());
    for (const p of src.input.projects) expect(p.as_of).toBe(src.input.as_of);
    const main = src.input.projects.find((p) => p.project.id === p1)!;
    expect(main.project.owner_id).toBe(founderPerson);
    const feature = main.tasks!.find((t) => t.title === "Feature 0")!;
    expect(feature.category).toBe(fix);
    expect(feature.estimate_hours_c).toBe(250);
    const evs = main.events!.filter((e) => e.task_id === blockedTask && (e.type === "blocked" || e.type === "unblocked"));
    expect(evs.map(({ type, from, to, actor_id }) => ({ type, from, to, actor_id }))).toEqual([
      { type: "blocked", from: null, to: "Waiting on API", actor_id: memberPerson },
      { type: "unblocked", from: "Waiting on API", to: null, actor_id: founderPerson },
    ]);
    // Every actor is a person id, like assignees.
    const people = new Set([founderPerson, memberPerson]);
    for (const e of main.events!) if (e.actor_id) expect(people.has(e.actor_id)).toBe(true);
    const side = src.input.projects.find((p) => p.project.id === p2)!;
    const rec = side.tasks!.find((t) => t.id === recurringTask)!;
    expect(rec.recurrence_id).toMatch(UUID);
    expect(rec.estimate_hours_c).toBe(100);
    expect(src.input.load_project_ids?.sort()).toEqual([p1, p2].sort());
  });
});

describe("DTOs equal the engine on the same input", () => {
  it("person analysis", async () => {
    const dto = await f.run((tx, ctx) => A.getPersonAnalysis(tx, ctx, { period: { month: "2026-12" } }, { now: NOW }), member);
    const src = await f.run((tx) => A.buildPersonAnalysisInput(tx, f.workspaceId, { id: memberPerson, userId: member.userId }, { month: "2026-12" }, NOW));
    const engine = analysePerson(src.input);
    expect(dto.comparableAcrossPeople).toBe(false);
    expect(dto.person).toMatchObject({ id: memberPerson, isSelf: true });
    expect(dto.asOf).toBe("2026-12-15");
    expect(dto.order.sort()).toEqual(Object.keys(engine.measures).sort());
    expect(dto.cache.key).toBe(src.key);
    for (const k of dto.order) {
      const m = dto.measures[k];
      const e = engine.measures[k]!;
      expect(m.result, k).toEqual(e.result);
      expect([m.available, m.reason, m.specSection], k).toEqual([e.available, e.reason, e.section]);
      expect(m.how.length, k).toBeGreaterThan(20);
      if (m.available) expect(m.reasonText, k).toBeNull();
      else expect(m.reasonText, k).toMatch(/\w/);
      if (m.text) expect(m.text, k).not.toMatch(UUID);
    }
    // Delivered work in the window: 6 tasks, all in p1; the engine names the project by id, the DTO by name.
    expect(dto.measures.effort_mix.available).toBe(true);
    expect(dto.measures.effort_mix.text).toContain("Analysis main");
    expect(dto.names.categories[build]).toBe("Build");
    expect(dto.names.categories.uncategorised).toBe("Uncategorised");
    expect(dto.names.people[founderPerson]).toBeDefined();
    // The founder reviewed and cleared a blocker: the member was helped (23.2).
    expect(dto.measures.collaboration.available).toBe(true);
  });

  it("team analysis", async () => {
    const dto = await f.run((tx, ctx) => A.getTeamAnalysis(tx, ctx, { filters: { projectIds: [p1, p2] } }, { now: NOW }));
    const src = await f.run((tx) => A.buildTeamAnalysisInput(tx, f.workspaceId, [p1, p2], undefined, NOW));
    const engine = analyseTeam(src.input);
    expect(dto.personIds).toEqual([memberPerson]);
    expect(dto.scope.kind).toBe("projects");
    expect(dto.cache?.key).toBe(src.key);
    for (const k of dto.order) {
      expect(dto.measures[k].result, k).toEqual(engine.measures[k]!.result);
      expect(dto.measures[k].available, k).toBe(engine.measures[k]!.available);
      expect(dto.measures[k].reason, k).toBe(engine.measures[k]!.reason);
    }
  });

  it("project flow", async () => {
    const dto = await f.run((tx, ctx) => A.getProjectFlow(tx, ctx, p1, { now: NOW }));
    const built = await f.run((tx) => buildProjectInput(tx, p1, undefined, { now: NOW }));
    const engine = A.projectFlowMeasures(built.input);
    expect(dto.projectName).toBe("Analysis main");
    for (const k of dto.order) {
      expect(dto.measures[k].result, k).toEqual(engine[k].result);
      expect(dto.measures[k].available, k).toBe(engine[k].available);
    }
    expect(dto.measures.time_in_status.available).toBe(true);
    // The blocked interval ended: one blocked wait of 2 working days (Thu 3rd to Mon 7th).
    const wt = dto.measures.wait_times.result as { open_blocks: number; blocked: { n: number } };
    expect(wt.open_blocks).toBe(0);
    expect(wt.blocked.n).toBe(1);
  });

  it("a team with nobody assigned says why on every measure", async () => {
    const empty = (await newProject(f, { name: "Analysis empty" })).id;
    const dto = await f.run((tx, ctx) => A.getTeamAnalysis(tx, ctx, { filters: { projectIds: [empty] } }, { now: NOW }));
    expect(dto.personIds).toEqual([]);
    for (const k of dto.order) expect([dto.measures[k].available, dto.measures[k].reason]).toEqual([false, "no_people"]);
  });
});

describe("who may see which analysis", () => {
  const person = (as: Ctx, personId?: string) => code(f.run((tx, ctx) => A.getPersonAnalysis(tx, ctx, { personId }, { now: NOW }), as));
  const team = (as: Ctx, filters?: A.TeamFilters) => code(f.run((tx, ctx) => A.getTeamAnalysis(tx, ctx, { filters }, { now: NOW }), as));
  const flow = (as: Ctx, projectId: string) => code(f.run((tx, ctx) => A.getProjectFlow(tx, ctx, projectId, { now: NOW }), as));

  it("everyone sees their own analysis, guests included", async () => {
    for (const as of [f.ctx, member, admin, lead, guest, viewer]) expect(await person(as)).toBe("ok");
    expect(await person(member, memberPerson)).toBe("ok");
  });

  it("someone else's: founders only, and only with Phase 2 on", async () => {
    expect(await person(f.ctx, memberPerson)).toBe("not_found"); // Phase 2 off
    await f.run((tx, ctx) => W.updateWorkspaceSettings(tx, ctx, { phase2Enabled: true }));
    expect(await person(f.ctx, memberPerson)).toBe("ok");
    for (const as of [admin, lead, member, viewer, guest]) expect(await person(as, founderPerson), as.role).toBe("forbidden");
  });

  it("team: founders and admins any projects; a project lead only the projects they lead; nobody else", async () => {
    expect(await team(f.ctx)).toBe("ok");
    expect(await team(admin)).toBe("ok");
    for (const as of [member, viewer, guest, lead]) expect(await team(as), as.role).toBe("forbidden");
    await f.run((tx, ctx) => setProjectLead(tx, ctx, { projectId: p1, userId: lead.userId }));
    const mine = await f.run((tx, ctx) => A.getTeamAnalysis(tx, ctx, {}, { now: NOW }), lead);
    expect(mine.projectIds).toEqual([p1]);
    expect(mine.scope).toMatchObject({ kind: "lead", leadUserId: lead.userId });
    expect(await team(lead, { projectIds: [p2] })).toBe("not_found");
    expect(await team(lead, { leadUserId: admin.userId })).toBe("forbidden");
    expect(await f.run((tx, ctx) => A.canSeeTeamAnalysis(tx, ctx), lead)).toBe(true);
    expect(await f.run((tx, ctx) => A.canSeeTeamAnalysis(tx, ctx), member)).toBe(false);
    // A founder can pick the lead's team.
    const led = await f.run((tx, ctx) => A.getTeamAnalysis(tx, ctx, { filters: { leadUserId: lead.userId } }, { now: NOW }));
    expect(led.projectIds).toEqual([p1]);
  });

  it("project flow: whoever can read the project", async () => {
    for (const as of [f.ctx, member, viewer, guest]) expect(await flow(as, p2), as.role).toBe("ok");
    expect(await flow(guest, p1)).toBe("not_found");
  });
});
