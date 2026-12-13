import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { withWorkspace, type Tx } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { runJob } from "../../src/server/jobs/handlers";
import { runMonthlyScores } from "../../src/server/jobs/score-jobs";
import { ServiceError } from "../../src/server/result";
import * as A from "../../src/server/services/assignments";
import { getLeaderboardView } from "../../src/server/services/leaderboard-view";
import { adjustScore, getMyScore, getPersonScore, leaderboardInput } from "../../src/server/services/score";
import { loadScoreData, monthPeriod } from "../../src/server/services/score-input";
import { getTeamPersonScore, getTeamScores } from "../../src/server/services/team-scores";
import type { Ctx } from "../../src/server/services/types";
import * as W from "../../src/server/services/workspace";
import { combineLoads, leaderboard, personLoad, projectLoad, SPEC_VERSION, workloadBalance } from "@reckon/metrics";
import { buildProjectInput } from "../../src/server/services/metrics-input";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

vi.hoisted(() => {
  process.env.FEATURE_PHASE2 = "true";
});
afterAll(closeDb);

const NOW = new Date("2026-12-01T02:00:00Z");

async function code<T>(p: Promise<T>): Promise<string> {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof ServiceError ? e.code : `throw:${String(e)}`;
  }
}

const enable = (f: Fixture) => f.run((tx, ctx) => W.updateWorkspaceSettings(tx, ctx, { phase2Enabled: true }));

/** n people; person k has 5 done tasks in November, the first `late[k]` of them finished after the due date. */
async function seedBoard(f: Fixture, projectId: string, taskCounts: number[]) {
  const ids: string[] = [];
  await f.run(async (tx: Tx) => {
    for (let k = 0; k < taskCounts.length; k++) {
      const [p] = await tx.insert(s.people).values({ workspaceId: f.workspaceId, displayName: `Demo: Person ${k + 1}` }).returning();
      ids.push(p!.id);
      for (let t = 0; t < taskCounts[k]!; t++) {
        const id = randomUUID();
        const lateTask = t < k;
        const created = new Date(`2026-11-02T09:00:00Z`);
        const started = new Date(`2026-11-03T09:00:00Z`);
        const done = new Date(`2026-11-${lateTask ? "12" : "05"}T15:00:00Z`);
        await tx.insert(s.tasks).values({ workspaceId: f.workspaceId, id, projectId, title: `T${k}-${t}`, status: "done", size: "M", startedAt: started, completedAt: done, dueDate: "2026-11-09", createdAt: created });
        await tx.insert(s.taskAssignees).values({ workspaceId: f.workspaceId, taskId: id, personId: p!.id });
        await tx.insert(s.taskEvents).values({ workspaceId: f.workspaceId, projectId, taskId: id, kind: "created", source: "system", occurredAt: created });
        await tx.insert(s.taskEvents).values({ workspaceId: f.workspaceId, projectId, taskId: id, kind: "status_changed", fromValue: "todo", toValue: "in_progress", occurredAt: started });
        await tx.insert(s.taskEvents).values({ workspaceId: f.workspaceId, projectId, taskId: id, kind: "status_changed", fromValue: "in_progress", toValue: "done", occurredAt: done });
      }
    }
  });
  return ids;
}

describe("settings", () => {
  it("weights must add up to 100", async () => {
    expect(W.scoreWeightsInput.safeParse({ delivery: 40, reliability: 25, estimateAccuracy: 10, quality: 15, collaboration: 10 }).success).toBe(true);
    const bad = W.scoreWeightsInput.safeParse({ delivery: 40, reliability: 25, estimateAccuracy: 10, quality: 15, collaboration: 9 });
    expect(bad.success).toBe(false);
    expect(W.scoreWeightsInput.safeParse({ delivery: 50.5, reliability: 24.5, estimateAccuracy: 10, quality: 15, collaboration: 0 }).success).toBe(false);
    expect(W.settingsPatchInput.safeParse({ scoreWeights: { delivery: 100, reliability: 1, estimateAccuracy: 0, quality: 0, collaboration: 0 } }).success).toBe(false);
    expect(W.settingsPatchInput.safeParse({}).success).toBe(false);
    expect(W.settingsPatchInput.safeParse({ unknownKey: 1 }).success).toBe(false);
  });

  it("saves, merges with what is stored, and logs", async () => {
    const f = await newFixture("ph2-settings");
    const v = await f.run((tx, ctx) => W.updateWorkspaceSettings(tx, ctx, { staleDays: 9, scoreWeights: { delivery: 30, reliability: 30, estimateAccuracy: 10, quality: 20, collaboration: 10 }, name: "Renamed" }));
    expect(v.settings.staleDays).toBe(9);
    expect(v.name).toBe("Renamed");
    const v2 = await f.run((tx, ctx) => W.updateWorkspaceSettings(tx, ctx, { retentionMonths: 12 }));
    expect(v2.settings.staleDays).toBe(9);
    expect(v2.settings.scoreWeights.delivery).toBe(30);
    expect(v2.settings.retentionMonths).toBe(12);
    const log = await f.run((tx) => tx.select().from(s.activityLog).where(eq(s.activityLog.action, "workspace.settings_changed")));
    expect(log.length).toBeGreaterThanOrEqual(2);
  });

  it("only founders and admins save; only a founder switches Phase 2", async () => {
    const f = await newFixture("ph2-roles");
    const member = await f.addMember("member");
    const lead = await f.addMember("team_lead");
    const admin = await f.addMember("admin");
    expect(await code(f.run((tx, ctx) => W.updateWorkspaceSettings(tx, ctx, { staleDays: 3 }), member))).toBe("forbidden");
    expect(await code(f.run((tx, ctx) => W.updateWorkspaceSettings(tx, ctx, { staleDays: 3 }), lead))).toBe("forbidden");
    expect(await code(f.run((tx, ctx) => W.updateWorkspaceSettings(tx, ctx, { staleDays: 3 }), admin))).toBe("ok");
    expect(await code(f.run((tx, ctx) => W.updateWorkspaceSettings(tx, ctx, { phase2Enabled: true }), admin))).toBe("forbidden");
    expect(await code(f.run((tx, ctx) => W.updateWorkspaceSettings(tx, ctx, { phase2Enabled: true })))).toBe("ok");
    const view = await f.run((tx, ctx) => W.getWorkspaceSettingsView(tx, ctx));
    expect(view).toMatchObject({ phase2Available: true, phase2Active: true, canTogglePhase2: true });
    const memberView = await f.run((tx, ctx) => W.getWorkspaceSettingsView(tx, ctx), member);
    expect(memberView).toMatchObject({ canEdit: false, members: null, canTogglePhase2: false });
  });

  it("holidays: add, duplicate, remove", async () => {
    const f = await newFixture("ph2-holidays");
    await f.run((tx, ctx) => W.addHoliday(tx, ctx, { date: "2026-12-25", name: "Christmas" }));
    expect(await code(f.run((tx, ctx) => W.addHoliday(tx, ctx, { date: "2026-12-25", name: "Again" })))).toBe("conflict");
    expect((await f.run((tx, ctx) => W.getWorkspaceSettingsView(tx, ctx))).holidays).toEqual([{ date: "2026-12-25", name: "Christmas" }]);
    await f.run((tx, ctx) => W.removeHoliday(tx, ctx, "2026-12-25"));
    expect((await f.run((tx, ctx) => W.getWorkspaceSettingsView(tx, ctx))).holidays).toEqual([]);
  });
});

describe("members and roles", () => {
  it("the last founder cannot be demoted or removed", async () => {
    const f = await newFixture("ph2-founder");
    expect(await code(f.run((tx, ctx) => W.changeMemberRole(tx, ctx, { userId: ctx.userId, role: "admin" })))).toBe("conflict");
    expect(await code(f.run((tx, ctx) => W.removeMember(tx, ctx, { userId: ctx.userId })))).toBe("conflict");
    // with a second founder the first may step down
    const other = await f.addMember("member");
    await f.run((tx, ctx) => W.changeMemberRole(tx, ctx, { userId: other.userId, role: "founder" }));
    expect(await code(f.run((tx, ctx) => W.changeMemberRole(tx, ctx, { userId: ctx.userId, role: "admin" })))).toBe("ok");
    // the remaining founder is now the last one
    const asOther: Ctx = { ...other, role: "founder" };
    expect(await code(f.run((tx, ctx) => W.changeMemberRole(tx, ctx, { userId: other.userId, role: "member" }), asOther))).toBe("conflict");
    expect(await code(f.run((tx, ctx) => W.removeMember(tx, ctx, { userId: other.userId }), asOther))).toBe("conflict");
  });

  it("an admin changes roles but cannot give or take the founder role", async () => {
    const f = await newFixture("ph2-admin");
    const admin = await f.addMember("admin");
    const member = await f.addMember("member");
    expect(await code(f.run((tx, ctx) => W.changeMemberRole(tx, ctx, { userId: member.userId, role: "team_lead" }), admin))).toBe("ok");
    expect(await code(f.run((tx, ctx) => W.changeMemberRole(tx, ctx, { userId: member.userId, role: "founder" }), admin))).toBe("forbidden");
    expect(await code(f.run((tx, ctx) => W.changeMemberRole(tx, ctx, { userId: f.ctx.userId, role: "member" }), admin))).toBe("forbidden");
    expect(await code(f.run((tx, ctx) => W.removeMember(tx, ctx, { userId: f.ctx.userId }), admin))).toBe("forbidden");
    expect(await code(f.run((tx, ctx) => W.changeMemberRole(tx, ctx, { userId: admin.userId, role: "member" }), member))).toBe("forbidden");
  });

  it("removing a member drops their project access", async () => {
    const f = await newFixture("ph2-remove");
    await enable(f);
    const member = await f.addMember("member");
    const project = await newProject(f);
    await f.run((tx, ctx) => A.setProjectLead(tx, ctx, { projectId: project.id, userId: member.userId }));
    await f.run((tx, ctx) => W.removeMember(tx, ctx, { userId: member.userId }));
    const rows = await f.run((tx) => tx.select().from(s.projectLeads));
    expect(rows).toHaveLength(0);
    const pm = await f.run((tx) => tx.select().from(s.projectMembers).where(eq(s.projectMembers.userId, member.userId)));
    expect(pm).toHaveLength(0);
  });
});

describe("phase 2 gate and permissions", () => {
  it("every Phase 2 read is not found until the workspace setting is on", async () => {
    const f = await newFixture("ph2-gate");
    expect(await code(f.run((tx, ctx) => A.getTeamView(tx, ctx, { now: NOW })))).toBe("not_found");
    expect(await code(f.run((tx, ctx) => getTeamScores(tx, ctx, {}, { now: NOW })))).toBe("not_found");
    expect(await code(f.run((tx, ctx) => getLeaderboardView(tx, ctx, {}, { now: NOW })))).toBe("not_found");
    expect(await code(f.run((tx, ctx) => A.setProjectOwner(tx, ctx, { projectId: randomUUID(), userId: null })))).toBe("not_found");
    await enable(f);
    expect(await code(f.run((tx, ctx) => A.getTeamView(tx, ctx, { now: NOW })))).toBe("ok");
    expect(await code(f.run((tx, ctx) => getTeamScores(tx, ctx, {}, { now: NOW })))).toBe("ok");
    expect(await code(f.run((tx, ctx) => getLeaderboardView(tx, ctx, {}, { now: NOW })))).toBe("ok");
  });

  it("member: leaderboard yes, team and team scores forbidden; lead and admin: team yes, scores no; founder: all", async () => {
    const f = await newFixture("ph2-matrix");
    await enable(f);
    const member = await f.addMember("member");
    const viewer = await f.addMember("viewer");
    const lead = await f.addMember("team_lead");
    const guest = await f.addMember("guest");
    expect(await code(f.run((tx, ctx) => getLeaderboardView(tx, ctx, {}, { now: NOW }), member))).toBe("ok");
    expect(await code(f.run((tx, ctx) => getLeaderboardView(tx, ctx, {}, { now: NOW }), viewer))).toBe("ok");
    expect(await code(f.run((tx, ctx) => getLeaderboardView(tx, ctx, {}, { now: NOW }), guest))).toBe("forbidden");
    expect(await code(f.run((tx, ctx) => A.getTeamView(tx, ctx, { now: NOW }), member))).toBe("forbidden");
    expect(await code(f.run((tx, ctx) => getTeamScores(tx, ctx, {}, { now: NOW }), member))).toBe("forbidden");
    expect(await code(f.run((tx, ctx) => getTeamScores(tx, ctx, {}, { now: NOW }), viewer))).toBe("forbidden");
    expect(await code(f.run((tx, ctx) => A.getTeamView(tx, ctx, { now: NOW }), lead))).toBe("ok");
    expect(await code(f.run((tx, ctx) => A.getTeamView(tx, ctx, { now: NOW })))).toBe("ok");
    expect(await code(f.run((tx, ctx) => getTeamScores(tx, ctx, {}, { now: NOW })))).toBe("ok");

    // PERM: score.viewOthers is founder only. Team leads and admins keep /team but not other people's scores.
    const admin = await f.addMember("admin");
    const someone = await f.run(async (tx) => (await tx.insert(s.people).values({ workspaceId: f.workspaceId, displayName: "Demo: Someone" }).returning())[0]!.id);
    for (const who of [lead, admin, member, viewer, guest]) {
      expect(await code(f.run((tx, ctx) => getTeamScores(tx, ctx, {}, { now: NOW }), who))).toBe("forbidden");
      expect(await code(f.run((tx, ctx) => getTeamPersonScore(tx, ctx, someone, {}, { now: NOW }), who))).toBe("forbidden");
    }
    expect(await code(f.run((tx, ctx) => A.getTeamView(tx, ctx, { now: NOW }), admin))).toBe("ok");
    // the "Everyone's scores" link on /team follows the same permission
    expect((await f.run((tx, ctx) => A.getTeamView(tx, ctx, { now: NOW }), lead)).canViewScores).toBe(false);
    expect((await f.run((tx, ctx) => A.getTeamView(tx, ctx, { now: NOW }), admin)).canViewScores).toBe(false);
    expect((await f.run((tx, ctx) => A.getTeamView(tx, ctx, { now: NOW }))).canViewScores).toBe(true);
    expect(await code(f.run((tx, ctx) => getTeamPersonScore(tx, ctx, someone, {}, { now: NOW })))).toBe("ok");
  });
});

describe("assignments", () => {
  it("owner, lead and members; load per project", async () => {
    const f = await newFixture("ph2-assign");
    await enable(f);
    const member = await f.addMember("member");
    const lead = await f.addMember("team_lead");
    const project = await newProject(f);
    expect(await code(f.run((tx, ctx) => A.setProjectOwner(tx, ctx, { projectId: project.id, userId: member.userId }), member))).toBe("forbidden");
    await f.run((tx, ctx) => A.setProjectOwner(tx, ctx, { projectId: project.id, userId: member.userId }), lead);
    await f.run((tx, ctx) => A.setProjectLead(tx, ctx, { projectId: project.id, userId: lead.userId }));
    await f.run((tx, ctx) => A.setProjectMember(tx, ctx, { projectId: project.id, userId: member.userId, role: "viewer" }));
    expect(await code(f.run((tx, ctx) => A.setProjectMember(tx, ctx, { projectId: project.id, userId: randomUUID(), role: "editor" })))).toBe("validation");
    expect(await code(f.run((tx, ctx) => A.removeProjectMember(tx, ctx, { projectId: project.id, userId: lead.userId })))).toBe("conflict");

    const view = await f.run((tx, ctx) => A.getTeamView(tx, ctx, { now: NOW }));
    const p = view.projects.find((x) => x.id === project.id)!;
    expect(p.ownerUserId).toBe(member.userId);
    expect(p.leadUserId).toBe(lead.userId);
    expect(p.members.map((m) => m.role).sort()).toEqual(["editor", "viewer"]);
    const leadPerson = view.people.find((x) => x.userId === lead.userId)!;
    expect(leadPerson.projects[0]).toMatchObject({ projectId: project.id, relations: ["lead", "member"], openItems: 0, loadText: "No open work" });
    expect(view.people.find((x) => x.userId === member.userId)!.projects[0]!.relations).toEqual(["owner", "member"]);

    await f.run((tx, ctx) => A.setProjectLead(tx, ctx, { projectId: project.id, userId: null }));
    expect((await f.run((tx) => tx.select().from(s.projectLeads))).length).toBe(0);
  });

  it("LOAD: workspace load on /team is the engine's personLoad over the active projects (MATH_SPEC 17)", async () => {
    const f = await newFixture("ph2-load");
    await enable(f);
    const p1 = await newProject(f, { name: "Load A" } as never);
    const p2 = await newProject(f, { name: "Load B" } as never);
    const p3 = await newProject(f, { name: "Load C" } as never);
    const done = await newProject(f, { name: "Load finished" } as never);
    const [asha, ravi] = await f.run(async (tx) => {
      const rows = await tx.insert(s.people).values([{ workspaceId: f.workspaceId, displayName: "Demo: Asha" }, { workspaceId: f.workspaceId, displayName: "Demo: Ravi" }]).returning();
      return rows.map((r) => r.id);
    });
    await f.run(async (tx) => {
      for (const p of [p1, p2, p3, done]) await tx.update(s.projects).set({ startDate: "2026-09-01" }).where(eq(s.projects.id, p.id));
      await tx.update(s.projects).set({ status: "done" }).where(eq(s.projects.id, done.id));
      // [project, points, status, completed (UTC noon) or null, assignees]
      const rows: [string, string, "todo" | "in_progress" | "done", string | null, string[]][] = [
        // Load A: Asha open 5 + 3/2, finished 15 points in the window -> 13 working days (the spec example)
        [p1.id, "5", "todo", null, [asha!]],
        [p1.id, "3", "in_progress", null, [asha!, ravi!]],
        [p1.id, "5", "done", "2026-11-10", [asha!]],
        [p1.id, "5", "done", "2026-11-20", [asha!]],
        [p1.id, "5", "done", "2026-11-27", [asha!]],
        // Load B: Asha open 2, finished 10 -> 6 working days
        [p2.id, "2", "todo", null, [asha!]],
        [p2.id, "10", "done", "2026-11-25", [asha!]],
        // Load C: open, nothing finished -> no pace
        [p3.id, "8", "todo", null, [asha!]],
        // finished project: open work there is not counted (not an active project)
        [done.id, "40", "todo", null, [asha!]],
      ];
      let k = 0;
      for (const [projectId, pts, status, completed, who] of rows) {
        const id = randomUUID();
        const created = new Date("2026-09-15T09:00:00Z");
        const at = completed ? new Date(`${completed}T12:00:00Z`) : null;
        await tx.insert(s.tasks).values({ workspaceId: f.workspaceId, id, projectId, title: `L${k++}`, status, estimatePoints: pts, startedAt: status === "todo" ? null : created, completedAt: at, createdAt: created });
        for (const personId of who) await tx.insert(s.taskAssignees).values({ workspaceId: f.workspaceId, taskId: id, personId });
        await tx.insert(s.taskEvents).values({ workspaceId: f.workspaceId, projectId, taskId: id, kind: "created", source: "system", occurredAt: created });
        if (at) await tx.insert(s.taskEvents).values({ workspaceId: f.workspaceId, projectId, taskId: id, kind: "status_changed", fromValue: "in_progress", toValue: "done", occurredAt: at });
      }
    });

    const view = await f.run((tx, ctx) => A.getTeamView(tx, ctx, { now: NOW }));
    expect(view.asOf).toBe("2026-12-01");
    const a = view.people.find((x) => x.personId === asha)!;
    expect(a.load).toMatchObject({
      days: "13/1",
      display: 13,
      text: "About 13 working days of work, plus 1 project with no recent completions",
      bindingProjectId: p1.id,
      bindingProjectName: "Load A",
      projectsWithOpenWork: 3,
      unpacedProjects: 1,
    });
    expect(a.projects.find((x) => x.projectId === p2.id)!.loadDays).toBe(6);
    expect(a.projects.some((x) => x.projectId === done.id)).toBe(false);
    const r = view.people.find((x) => x.personId === ravi)!;
    expect(r.load).toMatchObject({ days: null, display: null, text: "No completions in the last 30 working days", unpacedProjects: 1 });

    // Exactly the engine on the same canonical inputs the project pages use.
    const inputs = await f.run(async (tx) => Promise.all(view.projects.map(async (p) => (await buildProjectInput(tx, p.id, undefined, { now: NOW })).input)));
    expect(inputs).toHaveLength(3);
    for (const person of view.people) {
      const engine = personLoad({ person_id: person.personId, projects: inputs });
      expect({ days: person.load.days, display: person.load.display, text: person.load.text, bindingProjectId: person.load.bindingProjectId, projectsWithOpenWork: person.load.projectsWithOpenWork, unpacedProjects: person.load.unpacedProjects }).toEqual({
        days: engine.days,
        display: engine.display,
        text: engine.text,
        bindingProjectId: engine.binding_project_id,
        projectsWithOpenWork: engine.projects_with_open_work,
        unpacedProjects: engine.unpaced_projects,
      });
      for (const x of person.projects) {
        const input = inputs.find((i) => i.project.id === x.projectId)!;
        const engine1 = projectLoad(input, person.personId);
        // An owner/lead/member row with no tasks has no window of its own; every number still matches.
        if (x.load.open_items === 0 && x.load.done_c === "0/1") expect({ ...x.load, window_days: engine1.window_days }).toEqual(engine1);
        else expect(x.load).toEqual(engine1);
      }
      expect(combineLoads(person.projects.map((x) => x.load)).days).toBe(engine.days);
    }

    // GINI (20.1): the engine on the active people's workspace loads (Ravi has no pace, so he is left out).
    const active = view.people.filter((p) => (p.role !== null && p.role !== "guest") || p.projects.length > 0);
    const gini = workloadBalance({ people: active.map((p) => ({ person_id: p.personId, load_days: personLoad({ person_id: p.personId, projects: inputs }).days })) });
    expect(view.balance).toEqual(A.workloadBalanceDTO(gini, new Map(view.people.map((p) => [p.personId, p.displayName]))));
    expect(view.balance.peopleWithoutPace.map((p) => p.personId)).toContain(ravi);
    expect(view.balance.status.minimum).toMatchObject({ need: 3, unit: "people" });
  });

  it("cannot reach another workspace's project", async () => {
    const a = await newFixture("ph2-iso-a");
    const b = await newFixture("ph2-iso-b");
    await enable(a);
    await enable(b);
    const project = await newProject(b);
    expect(await code(a.run((tx, ctx) => A.setProjectOwner(tx, ctx, { projectId: project.id, userId: null })))).toBe("not_found");
  });
});

describe("monthly job, leaderboard and team scores", () => {
  it("freezes scores and the leaderboard once; a second run changes nothing", async () => {
    const f = await newFixture("ph2-job");
    await enable(f);
    const project = await newProject(f);
    const ids = await seedBoard(f, project.id, [5, 5, 5, 5, 5, 5, 3]); // six ranked, one with 3 tasks
    const member = await f.addMember("member");

    const first = await runMonthlyScores({ now: NOW, workspaceId: f.workspaceId });
    expect(first).toMatchObject({ workspaces: 1, recorded: 1, leaderboards: 1, failures: 0 });
    const count = async () => ({
      entries: (await f.run((tx) => tx.select().from(s.scoreEntries))).length,
      snapshots: (await f.run((tx) => tx.select().from(s.leaderboardSnapshots))).length,
    });
    const after1 = await count();
    expect(after1).toEqual({ entries: 7, snapshots: 1 });

    const second = await runMonthlyScores({ now: new Date("2026-12-02T02:00:00Z"), workspaceId: f.workspaceId });
    expect(second).toMatchObject({ recorded: 0, alreadyFrozen: 1, leaderboards: 0, failures: 0 });
    expect(await count()).toEqual(after1);
    // the cron entry point does the same
    expect(await runJob("scores.monthly", { workspaceId: f.workspaceId, month: "2026-11" })).toMatchObject({ failures: 0, leaderboards: 0 });
    expect(await count()).toEqual(after1);

    // as a founder: ranked people with bands; the 3-task person listed without a rank
    const full = await f.run((tx, ctx) => getLeaderboardView(tx, ctx, { month: "2026-11" }, { now: NOW }));
    expect(full).toMatchObject({ available: true, visible: true, eligible: 6 });
    expect(full.rows).toHaveLength(6);
    expect(full.rows.map((r) => r.rank)[0]).toBe(1);
    expect(full.rows.every((r) => ["top_10", "top_25", "top_50", "bottom_50"].includes(r.band))).toBe(true);
    expect(full.notRanked.map((p) => p.personId)).toContain(ids[6]);
    expect(full.notRanked.map((p) => p.personId)).not.toContain(ids[0]);
    // as a member: board-level counts and only their own standing, nobody else's (MATH_SPEC 26.7)
    const lb = await f.run((tx, ctx) => getLeaderboardView(tx, ctx, { month: "2026-11" }, { now: NOW }), member);
    expect(lb).toMatchObject({ available: true, visible: true, eligible: 6 });
    expect(lb.rows).toEqual([]);
    expect(lb.notRanked.every((p) => p.isYou)).toBe(true);
    for (const id of ids) expect(JSON.stringify(lb)).not.toContain(id);
    expect(lb.showScores).toBe(true);

    // "people see their own breakdown" off: members lose the score number, founders keep it
    await f.run((tx, ctx) => W.updateWorkspaceSettings(tx, ctx, { showOwnBreakdown: false }));
    const hidden = await f.run((tx, ctx) => getLeaderboardView(tx, ctx, { month: "2026-11" }, { now: NOW }), member);
    expect(hidden.showScores).toBe(false);
    const asFounder = await f.run((tx, ctx) => getLeaderboardView(tx, ctx, { month: "2026-11" }, { now: NOW }));
    expect(asFounder.showScores).toBe(true);
  });

  it("SHRINK: the frozen board ranks on shrunk rates (12.1) exactly as the engine does, records the spec version, and an older board stays as stored", async () => {
    const f = await newFixture("ph2-shrink");
    await enable(f);
    const project = await newProject(f);
    // Uneven evidence: 5 to 9 tasks per person, so shrinkage moves rates by different amounts.
    const ids = await seedBoard(f, project.id, [9, 5, 7, 5, 8, 6]);
    await runMonthlyScores({ now: NOW, workspaceId: f.workspaceId });

    const [snap] = await f.run((tx) => tx.select().from(s.leaderboardSnapshots));
    expect(snap!.specVersion).toBe(SPEC_VERSION);
    const data = await f.run((tx) => loadScoreData(tx, f.workspaceId));
    const input = leaderboardInput(data, monthPeriod("2026-11"), NOW);
    expect(input.shrinkage).toBe(true);
    // Unit-weighted rates go in for Delivery, Reliability and Quality, consistent with the components.
    const p0 = input.people.find((p) => p.id === ids[0])!;
    expect(p0.rates!.reliability).toEqual({ num_cu: 300 * 9 - 300 * 0, den_cu: 300 * 9 });
    const lb = leaderboard(input);
    expect(snap!.shrinkage).toEqual(JSON.parse(JSON.stringify(lb.shrinkage)));
    expect((snap!.entries as { personId: string; rank: number; band: string }[]).map((e) => [e.personId, e.rank, e.band])).toEqual(lb.rows.map((r) => [r.person_id, r.rank, r.band]));

    const view = await f.run((tx, ctx) => getLeaderboardView(tx, ctx, { month: "2026-11" }, { now: NOW }));
    expect(view.method!.specVersion).toBe(SPEC_VERSION);
    expect(view.method!.shrinkage!.map((x) => x.component).sort()).toEqual(["delivery", "quality", "reliability"]);
    expect(view.method!.text).not.toMatch(/^Frozen before/);

    // A board frozen before 1.3.0 has neither field: shown exactly as stored, with a note.
    const stored = snap!.entries;
    await f.run((tx) => tx.update(s.leaderboardSnapshots).set({ specVersion: null, shrinkage: null }).where(eq(s.leaderboardSnapshots.id, snap!.id)));
    const old = await f.run((tx, ctx) => getLeaderboardView(tx, ctx, { month: "2026-11" }, { now: NOW }));
    expect(old.method).toEqual({ specVersion: null, shrinkage: null, text: "Frozen before rates were adjusted for the amount of evidence: ranked on each person's raw component values." });
    expect(old.rows.map((r) => ({ personId: r.personId, score: r.score, percentile: r.percentile, rank: r.rank, band: r.band }))).toEqual(stored);
  });

  it("with fewer than five ranked people the board is not shown", async () => {
    const f = await newFixture("ph2-small");
    await enable(f);
    const project = await newProject(f);
    await seedBoard(f, project.id, [5, 5, 5]);
    await runMonthlyScores({ now: NOW, workspaceId: f.workspaceId });
    const lb = await f.run((tx, ctx) => getLeaderboardView(tx, ctx, { month: "2026-11" }, { now: NOW }));
    expect(lb).toMatchObject({ available: true, visible: false, eligible: 3, rows: [], notRanked: [] });
  });

  it("does not freeze the leaderboard while Phase 2 is off, but still records scores; a month still open is skipped", async () => {
    const f = await newFixture("ph2-off");
    const project = await newProject(f);
    await seedBoard(f, project.id, [5, 5, 5, 5, 5]);
    expect(await runMonthlyScores({ now: NOW, workspaceId: f.workspaceId })).toMatchObject({ recorded: 1, leaderboards: 0 });
    expect(await f.run((tx) => tx.select().from(s.leaderboardSnapshots))).toHaveLength(0);
    expect(await runMonthlyScores({ now: new Date("2026-11-30T12:00:00Z"), workspaceId: f.workspaceId, month: "2026-11" })).toMatchObject({ notClosed: 1 });
  });

  it("team scores: per person, history, filters data, one person's breakdown and an audited adjustment", async () => {
    const f = await newFixture("ph2-scores");
    await enable(f);
    const project = await newProject(f);
    const ids = await seedBoard(f, project.id, [5, 5, 5, 5, 5]);
    const lead = await f.addMember("team_lead");
    await f.run((tx, ctx) => A.setProjectLead(tx, ctx, { projectId: project.id, userId: lead.userId }));
    await runMonthlyScores({ now: NOW, workspaceId: f.workspaceId });

    const t = await f.run((tx, ctx) => getTeamScores(tx, ctx, { month: "2026-11" }, { now: NOW }));
    expect(t.rows).toHaveLength(5 + 2); // five demo people, founder and lead
    const top = t.rows[0]!;
    expect(top.score).not.toBeNull();
    expect(top.trend).toHaveLength(6);
    expect(top.trend.at(-1)!.month).toBe("2026-11");
    expect(top.trend.at(-1)!.score).toBe(top.score);
    expect(top.projectIds).toEqual([project.id]);
    expect(t.teams).toEqual([{ leadUserId: lead.userId, name: expect.any(String), projectIds: [project.id] }]);
    // people with no counted tasks are listed with no score, not zero
    expect(t.rows.filter((r) => r.score === null)).toHaveLength(2);

    const before = await f.run((tx, ctx) => getTeamPersonScore(tx, ctx, ids[0]!, { period: { month: "2026-11" } }, { now: NOW }));
    expect(before.score).not.toBeNull();
    expect(await code(f.run((tx, ctx) => adjustScore(tx, ctx, ids[0]!, monthPeriod("2026-11"), -5, "  "), f.ctx))).toBe("validation");
    expect(await code(f.run((tx, ctx) => adjustScore(tx, ctx, ids[0]!, monthPeriod("2026-11"), -5, "Task T0-0 was cancelled by the client."), lead))).toBe("forbidden");
    const admin = await f.addMember("admin");
    expect(await code(f.run((tx, ctx) => adjustScore(tx, ctx, ids[0]!, monthPeriod("2026-11"), -5, "Task T0-0 was cancelled by the client."), admin))).toBe("forbidden");
    await f.run((tx, ctx) => adjustScore(tx, ctx, ids[0]!, monthPeriod("2026-11"), -5, "Task T0-0 was cancelled by the client."));
    const after = await f.run((tx, ctx) => getTeamPersonScore(tx, ctx, ids[0]!, { period: { month: "2026-11" } }, { now: NOW }));
    expect(after.score).toBe(Math.max(0, Math.round((before.scoreBeforeAdjustments ?? 0) - 5)));
    expect(after.adjustments).toHaveLength(1);
    const row = (await f.run((tx, ctx) => getTeamScores(tx, ctx, { month: "2026-11" }, { now: NOW }))).rows.find((r) => r.personId === ids[0])!;
    expect(row.adjusted).toBe(true);
    expect(row.score).toBe(after.score);
    // unknown person
    expect(await code(f.run((tx, ctx) => getTeamPersonScore(tx, ctx, randomUUID(), {}, { now: NOW })))).toBe("not_found");
    // a member cannot read someone else's breakdown
    const member = await f.addMember("member");
    expect(await code(f.run((tx, ctx) => getTeamPersonScore(tx, ctx, ids[0]!, {}, { now: NOW }), member))).toBe("forbidden");
    // a custom range reads the same way as on /score; a bad range is a validation error
    const range = await f.run((tx, ctx) => getTeamPersonScore(tx, ctx, ids[0]!, { period: { start: "2026-11-01", end: "2026-11-10" } }, { now: NOW }));
    expect(range.period).toEqual({ start: "2026-11-01", end: "2026-11-10" });
    expect(range.frozen).toBe(false);
    expect(await code(f.run((tx, ctx) => getTeamPersonScore(tx, ctx, ids[0]!, { period: { start: "2026-11-10", end: "2026-11-01" } }, { now: NOW })))).toBe("validation");
  });

  it("SCX: the founders' view shows exactly what the person sees on /score (frozen, live, adjusted, custom range)", async () => {
    const f = await newFixture("ph2-same");
    await enable(f);
    const project = await newProject(f);
    const ids = await seedBoard(f, project.id, [5, 5, 3]);
    // a signed-in member who is also a person with tasks: link one seeded person to their account
    const member = await f.addMember("member");
    const memberPerson = await f.run(async (tx) => (await tx.select().from(s.people).where(eq(s.people.userId, member.userId)))[0]!.id);
    await f.run(async (tx) => {
      await tx.update(s.taskAssignees).set({ personId: memberPerson }).where(eq(s.taskAssignees.personId, ids[1]!));
    });
    await runMonthlyScores({ now: NOW, workspaceId: f.workspaceId }); // freezes November
    await f.run((tx, ctx) => adjustScore(tx, ctx, memberPerson, monthPeriod("2026-11"), 3, "Covered support for two weeks."));
    const DEC = new Date("2026-12-11T12:00:00Z");
    // December: live and still in progress; one task due later in December stays in flight
    await f.run(async (tx) => {
      const id = randomUUID();
      await tx.insert(s.tasks).values({ workspaceId: f.workspaceId, id, projectId: project.id, title: "Dec task", status: "todo", size: "M", dueDate: "2026-12-20", createdAt: new Date("2026-12-01T09:00:00Z") });
      await tx.insert(s.taskAssignees).values({ workspaceId: f.workspaceId, taskId: id, personId: memberPerson });
    });

    const strip = <T extends object>(x: T) => {
      const { person: _p, breakdownHidden: _b, ...rest } = x as T & { person: unknown; breakdownHidden: unknown };
      return rest;
    };
    for (const period of [{ month: "2026-11" }, { month: "2026-12" }, { month: "2026-10" }, { start: "2026-11-03", end: "2026-12-10" }]) {
      const mine = await f.run((tx, ctx) => getMyScore(tx, ctx, { period }, { now: DEC }), member);
      const theirs = await f.run((tx, ctx) => getTeamPersonScore(tx, ctx, memberPerson, { period }, { now: DEC }));
      expect(strip(theirs)).toEqual(strip(mine));
      expect(theirs.person).toEqual(mine.person);
      const direct = await f.run((tx) => getPersonScore(tx, f.workspaceId, memberPerson, mine.period, { now: DEC }));
      expect(direct.score).toBe(mine.score);
      expect(direct.trend).toEqual(mine.trend);
    }
    const nov = await f.run((tx, ctx) => getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: DEC }), member);
    expect(nov.frozen).toBe(true);
    expect(nov.adjustments).toHaveLength(1);
    expect(nov.score).toBe(Math.min(100, (nov.scoreBeforeAdjustments ?? 0) + 3));

    // every row of the team table equals that person's own score and trend
    for (const month of ["2026-11", "2026-12"]) {
      const team = await f.run((tx, ctx) => getTeamScores(tx, ctx, { month }, { now: DEC }));
      for (const row of team.rows) {
        const one = await f.run((tx) => getPersonScore(tx, f.workspaceId, row.personId, monthPeriod(month), { now: DEC }));
        expect({ score: row.score, tasksCounted: row.tasksCounted, confidence: row.confidence, frozen: row.frozen, adjusted: row.adjusted, trend: row.trend }).toEqual({
          score: one.score,
          tasksCounted: one.tasksCounted,
          confidence: one.confidence,
          frozen: one.frozen,
          adjusted: one.adjustments.length > 0,
          trend: one.trend,
        });
      }
      const row = team.rows.find((r) => r.personId === memberPerson)!;
      const mine = await f.run((tx, ctx) => getMyScore(tx, ctx, { period: { month } }, { now: DEC }), member);
      expect(row.score).toBe(mine.score);
      expect(row.trend).toEqual(mine.trend);
    }
  });
});

describe("rls", () => {
  it("project_leads is isolated per workspace", async () => {
    const a = await newFixture("ph2-rls-a");
    const b = await newFixture("ph2-rls-b");
    await enable(a);
    const pa = await newProject(a);
    await a.run((tx, ctx) => A.setProjectLead(tx, ctx, { projectId: pa.id, userId: ctx.userId }));
    const seenByB = await withWorkspace({ workspaceId: b.workspaceId, userId: b.ctx.userId }, (tx) => tx.select().from(s.projectLeads));
    expect(seenByB).toHaveLength(0);
    const ctx: Ctx = a.ctx;
    expect(ctx.workspaceId).toBe(a.workspaceId);
  });
});
