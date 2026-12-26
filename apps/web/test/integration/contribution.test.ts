import type { BoardResult } from "@reckon/metrics";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { suggestDifficulty, suggestDifficultyBatch, type DifficultySuggestion } from "../../src/server/ai/difficulty";
import { rateLimitHit, setRateLimitClock } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { ServiceError } from "../../src/server/result";
import * as B from "../../src/server/services/boards";
import * as C from "../../src/server/services/contribution";
import * as D from "../../src/server/services/difficulty";
import { measureKey } from "../../src/server/services/measure-cache";
import { buildProjectInput } from "../../src/server/services/metrics-input";
import { engineProjects, loadScoreData } from "../../src/server/services/score-input";
import { addAssignee, createTask, updateTask } from "../../src/server/services/tasks";
import type { Ctx } from "../../src/server/services/types";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

afterAll(closeDb);

/**
 * E5 / E10: contribution and boards from the database, who sees which rows (MATH_SPEC 26.7), cache invalidation, and
 * difficulty suggestions never stored as a lead rating.
 */

const NOW = new Date("2026-12-15T12:00:00Z");
const day = (d: string, hm = "10:00:00") => new Date(`${d}T${hm}Z`);
const LEAD = { scope: 3, novelty: 3, skill: 3, iteration: 3, coordination: 3, risk: 3 };
const noAi = {
  suggest: (i: Parameters<typeof suggestDifficulty>[0]) => suggestDifficulty(i, { apiKey: null }),
  batch: { apiKey: null },
};

let f: Fixture;
let other: Fixture;
let member: Ctx;
let member2: Ctx;
let lead: Ctx;
let admin: Ctx;
let guest: Ctx;
let p1: string;
let p2: string;
let memberPerson: string;
let member2Person: string;
let leadPerson: string;
const memberTasks: string[] = [];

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

async function doneTask(projectId: string, who: Ctx, person: string, title: string, d: string): Promise<string> {
  const t = await f.run((tx, ctx) => createTask(tx, ctx, projectId, { title, dueDate: d }, { at: day("2026-11-20") }), who);
  await f.run((tx, ctx) => addAssignee(tx, ctx, { taskId: t.id, personId: person }, { at: day("2026-11-20", "11:00:00") }), who);
  await f.run((tx, ctx) => updateTask(tx, ctx, { taskId: t.id, status: "in_progress" }, { at: day("2026-12-01", "09:00:00") }), who);
  await f.run((tx, ctx) => updateTask(tx, ctx, { taskId: t.id, status: "done" }, { at: day(d, "16:00:00") }), who);
  return t.id;
}

beforeAll(async () => {
  f = await newFixture("e5-contrib");
  other = await newFixture("e5-other");
  member = await f.addMember("member");
  member2 = await f.addMember("member");
  lead = await f.addMember("member");
  admin = await f.addMember("admin");
  guest = await f.addMember("guest");
  p1 = (await newProject(f, { name: "Contribution main" })).id;
  p2 = (await newProject(f, { name: "Contribution side" })).id;
  memberPerson = await personOf(member.userId);
  member2Person = await personOf(member2.userId);
  leadPerson = await personOf(lead.userId);
  await f.run((tx, ctx) => tx.insert(s.projectLeads).values({ workspaceId: ctx.workspaceId, projectId: p1, userId: lead.userId }));
  await f.run((tx, ctx) => tx.insert(s.projectMembers).values({ workspaceId: ctx.workspaceId, projectId: p1, userId: guest.userId, role: "viewer" }));
  for (let i = 0; i < 3; i++) memberTasks.push(await doneTask(p1, member, memberPerson, `Member task ${i}`, `2026-12-0${2 + i}`));
  await doneTask(p1, member2, member2Person, "Member2 task", "2026-12-08");
  for (const id of memberTasks) await f.run((tx, ctx) => D.confirmDifficulty(tx, ctx, { taskId: id, difficulty: LEAD }));
});

describe("access (MATH_SPEC 26.7, E10)", () => {
  const contrib = (as: Ctx, projectId = p1) => f.run((tx, ctx) => C.getProjectContribution(tx, ctx, projectId, { now: NOW }), as);

  it("founder and the project's lead see every row", async () => {
    for (const as of [f.ctx, lead]) {
      const d = await contrib(as);
      expect(d.access).toBe("all");
      // The lead has nothing assigned: a zero row (people on the project, 26.1).
      expect(d.rows.map((r) => r.personId).sort()).toEqual([memberPerson, member2Person, leadPerson].sort());
      expect(d.rows.find((r) => r.personId === leadPerson)?.earnedCu).toBe(0);
      expect(d.rows.reduce((a, r) => a + (r.percent ?? 0), 0)).toBe(100);
    }
  });

  it("a member gets progress, every name and only their own row", async () => {
    const d = await contrib(member);
    expect(d.access).toBe("own");
    expect(d.rows.map((r) => r.personId)).toEqual([memberPerson]);
    expect(d.rows[0]!.isYou).toBe(true);
    expect(d.members.map((m) => m.personId).sort()).toEqual([memberPerson, member2Person, leadPerson].sort());
    expect(d.progress?.text).toBeTruthy();
    // Nothing else about the other member leaves the service.
    const { members, ...rest } = d;
    expect(JSON.stringify(rest)).not.toContain(member2Person);
    expect(members.length).toBe(3);
  });

  it("an admin is not a lead here: own row only; a guest sees names, no rows; other projects are not found", async () => {
    expect((await contrib(admin)).rows).toEqual([]);
    const g = await contrib(guest);
    expect(g.access).toBe("own");
    expect(g.rows).toEqual([]);
    expect(g.members.length).toBe(3);
    expect(await code(contrib(guest, p2))).toBe("not_found");
    expect(await code(other.run((tx, ctx) => C.getProjectContribution(tx, ctx, p1, { now: NOW })))).toBe("not_found");
  });

  it("my contribution holds only my own tasks, row and standing", async () => {
    const d = await f.run((tx, ctx) => C.getMyContribution(tx, ctx, p1, { now: NOW }), member);
    expect(d.row?.personId).toBe(memberPerson);
    expect(d.tasks.map((t) => t.taskId).sort()).toEqual([...memberTasks].sort());
    expect(d.standing?.row?.tasksCounted).toBe(3);
    expect(d.standing?.row?.rank).toBeNull(); // fewer than 5 eligible: not ranked
    expect(JSON.stringify(d)).not.toContain(member2Person);
    const g = await f.run((tx, ctx) => C.getMyContribution(tx, ctx, p1, { now: NOW }), guest);
    expect(g.standing).toBeNull();
  });

  it("the organisation board is for founders; the project board for founders and the project's lead", async () => {
    const org = (as: Ctx) => f.run((tx, ctx) => B.getOrgBoard(tx, ctx, {}, { now: NOW }), as);
    const pb = (as: Ctx) => f.run((tx, ctx) => B.getProjectBoard(tx, ctx, p1, {}, { now: NOW }), as);
    expect((await org(f.ctx)).rows.length).toBeGreaterThanOrEqual(2);
    expect((await org(f.ctx)).summary).toEqual({ ranked: 0, medianScore: null }); // fewer than 5 eligible: hidden
    const row = (score_display: number | null, eligible = true) => ({ score_display, eligible }) as BoardResult["rows"][number];
    expect(B.boardSummary({ visible: true, rows: [row(90), row(10), row(51), row(50), row(null, false), row(99, false)] })).toEqual({ ranked: 4, medianScore: 50 }); // (50+51)/2 half to even
    expect(B.boardSummary({ visible: false, rows: [row(70)] })).toEqual({ ranked: 0, medianScore: null });
    for (const as of [member, lead, admin, guest]) expect(await code(org(as))).toBe("forbidden");
    expect((await pb(f.ctx)).projectId).toBe(p1);
    expect((await pb(lead)).rows.map((r) => r.personId).sort()).toEqual([memberPerson, member2Person].sort());
    for (const as of [member, admin]) expect(await code(pb(as))).toBe("forbidden");
    expect(await code(pb(guest))).toBe("forbidden");
    expect(await code(other.run((tx, ctx) => B.getProjectBoard(tx, ctx, p1, {}, { now: NOW })))).toBe("not_found");
    const mine = await f.run((tx, ctx) => B.getMyOrgStanding(tx, ctx, {}, { now: NOW }), member);
    expect(mine.row?.deliveredCu).toBeGreaterThan(0);
    expect(JSON.stringify(mine)).not.toContain(member2Person);
    expect(await code(f.run((tx, ctx) => B.getMyOrgStanding(tx, ctx, {}, { now: NOW }), guest))).toBe("forbidden");
  });
});

describe("cache invalidation", () => {
  const mine = () => f.run((tx, ctx) => C.getProjectContribution(tx, ctx, p1, { now: NOW }), member).then((d) => d.rows[0]!);

  it("a changed rating and new GitHub stats change the result; nothing else does", async () => {
    const before = await mine();
    expect(await mine()).toEqual(before);
    // Within the hour the input (hence the cache key) is identical, so the engine is not run again.
    const key = async (at: Date) => measureKey("contribution", C.buildContributionInput(await f.run((tx) => loadScoreData(tx, f.workspaceId)), p1, at));
    expect(await key(NOW)).toBe(await key(new Date(NOW.getTime() + 30 * 60_000)));
    await f.run((tx, ctx) => D.confirmDifficulty(tx, ctx, { taskId: memberTasks[0]!, difficulty: { ...LEAD, scope: 4 } }));
    const rated = await mine();
    expect(rated.earnedCu).toBeGreaterThan(before.earnedCu);
    await f.run(async (tx, ctx) => {
      const [ident] = await tx.insert(s.personIdentities).values({ workspaceId: ctx.workspaceId, kind: "email", value: `dev-${memberPerson}@example.test`, personId: memberPerson }).returning();
      await tx.insert(s.taskCodeStats).values({
        workspaceId: ctx.workspaceId,
        projectId: p1,
        taskId: memberTasks[1]!,
        identityId: ident!.id,
        personId: memberPerson,
        repo: "acme/app",
        additions: 120,
        deletions: 30,
        generatedLines: 400,
        files: 3,
        commits: 2,
        prsMerged: 1,
      });
    });
    const withCode = await mine();
    // Generated lines are kept apart from hand-written lines (MATH_SPEC 25.0): 120 + 400 added, 30 deleted, 400 generated.
    expect(withCode.evidence.code).toMatchObject({ additions: 520, deletions: 30, generated_lines: 400, hand_lines: 150 });
  });
});

describe("difficulty (MATH_SPEC 25.2-25.3)", () => {
  it("a suggestion is stored as ai or rule, never lead, and never over a lead rating", async () => {
    const t = await f.run((tx, ctx) => createTask(tx, ctx, p1, { title: "Write the onboarding guide" }), member);
    const leadish = { ...noAi, suggest: async (i: Parameters<typeof suggestDifficulty>[0]) => ({ ...(await noAi.suggest(i)), source: "lead" }) as unknown as DifficultySuggestion };
    const sug = await D.suggestDifficultyForTask(member, t.id, leadish);
    expect(sug).toMatchObject({ stored: true, source: "rule" });
    const row = async (id: string) => (await f.run((tx) => tx.select().from(s.tasks).where(eq(s.tasks.id, id))))[0]!;
    expect((await row(t.id)).difficultySource).toBe("rule");

    const before = await row(memberTasks[2]!);
    const kept = await D.suggestDifficultyForTask(member, memberTasks[2]!, noAi);
    expect(kept.stored).toBe(false);
    const after = await row(memberTasks[2]!);
    expect(after.difficultySource).toBe("lead");
    expect(after.difficulty).toEqual(before.difficulty);
  });

  it("auto-suggest rates only unrated work items, and is idempotent", async () => {
    const t = await f.run((tx, ctx) => createTask(tx, ctx, p2, { title: "Edit the launch video" }), member);
    const deps = { suggestBatch: (inputs: Parameters<typeof suggestDifficultyBatch>[0]) => suggestDifficultyBatch(inputs, { apiKey: null }) };
    const first = await D.autoSuggestDifficulty(f.workspaceId, p2, deps);
    expect(first.results.map((r) => r.taskId)).toEqual([t.id]);
    expect(first.results[0]!.source).toBe("rule");
    expect((await D.autoSuggestDifficulty(f.workspaceId, p2, deps)).suggested).toBe(0);
  });

  it("R5: auto-suggest skips blank titles and falls back to rules once the workspace's daily AI runs are used", async () => {
    const seen: (string | null | undefined)[] = [];
    const deps = {
      batch: { maxCostUsd: 1 },
      suggestBatch: (inputs: Parameters<typeof suggestDifficultyBatch>[0], opts?: Parameters<typeof suggestDifficultyBatch>[1]) => {
        seen.push(opts?.apiKey);
        return suggestDifficultyBatch(inputs, { apiKey: null });
      },
    };
    await f.run((tx, ctx) => tx.insert(s.tasks).values({ workspaceId: ctx.workspaceId, projectId: p2, title: "  " }));
    await f.run((tx, ctx) => createTask(tx, ctx, p2, { title: "Cut the teaser" }), member);
    const first = await D.autoSuggestDifficulty(f.workspaceId, p2, deps);
    expect(first.results).toHaveLength(1);
    expect(seen.at(-1)).toBeUndefined(); // within the budget: the caller's options (env key) apply
    for (let i = 0; i < D.AUTO_AI_RUNS_PER_DAY; i++) await rateLimitHit(`difficulty-auto:${f.workspaceId}`, D.AUTO_AI_RUNS_PER_DAY, 86_400);
    await f.run((tx, ctx) => createTask(tx, ctx, p2, { title: "Grade the colour" }), member);
    await D.autoSuggestDifficulty(f.workspaceId, p2, deps);
    expect(seen.at(-1)).toBeNull(); // over it: rule path, no Claude call
  });

  it("R5: canConfirmDifficulty (viewer flag on the project page) matches who confirmDifficulty lets through", async () => {
    expect(await f.run((tx, ctx) => D.canConfirmDifficulty(tx, ctx, p1), lead)).toBe(true);
    expect(await f.run((tx, ctx) => D.canConfirmDifficulty(tx, ctx, p1))).toBe(true);
    expect(await f.run((tx, ctx) => D.canConfirmDifficulty(tx, ctx, p1), member)).toBe(false);
    expect(await f.run((tx, ctx) => D.canConfirmDifficulty(tx, ctx, p1), guest)).toBe(false);
  });

  it("R5: a person's suggestion requests are rate limited (each may call Claude)", async () => {
    const at = new Date();
    setRateLimitClock(() => at);
    try {
      for (let i = 0; i < D.SUGGEST_LIMIT.limit; i++) await rateLimitHit(`difficulty:${member2.userId}`, D.SUGGEST_LIMIT.limit, D.SUGGEST_LIMIT.windowSeconds);
      await expect(D.suggestDifficultyForTask(member2, memberTasks[0]!, noAi)).rejects.toThrow(/many suggestions/);
      await expect(D.suggestDifficultyForProject(member2, p1, noAi)).rejects.toThrow(/many suggestions/);
    } finally {
      setRateLimitClock(null);
    }
  });

  it("only a lead confirms; a member or a guest cannot, nor may a guest ask for a suggestion", async () => {
    const t = memberTasks[0]!;
    expect(await code(f.run((tx, ctx) => D.confirmDifficulty(tx, ctx, { taskId: t, difficulty: LEAD }), member))).toBe("forbidden");
    expect(await code(f.run((tx, ctx) => D.confirmDifficulty(tx, ctx, { taskId: t, difficulty: LEAD }), guest))).toBe("forbidden");
    const ok = await f.run((tx, ctx) => D.confirmDifficulty(tx, ctx, { taskId: t, difficulty: LEAD, aiLeverage: "partial" }), lead);
    expect(ok).toMatchObject({ source: "lead", aiLeverage: "partial", setByUserId: lead.userId });
    expect(await code(D.suggestDifficultyForTask(guest, t, noAi))).toBe("forbidden");
  });
});

describe("Phase 2 project leads count as leads for baseline moves", () => {
  it("a lead's due-date move carries a lead role in both engine inputs", async () => {
    // Dated before NOW: the canonical input replays the log as of NOW, so on the real clock these would lie after it.
    const t = await f.run((tx, ctx) => createTask(tx, ctx, p1, { title: "Moved by the lead", dueDate: "2026-12-20" }, { at: day("2026-12-14", "09:00:00") }), member);
    await f.run((tx, ctx) => updateTask(tx, ctx, { taskId: t.id, dueDate: "2026-12-22", baselineReason: "Scope grew" } as never, { at: day("2026-12-14", "10:00:00") }), lead);
    await f.run((tx, ctx) => updateTask(tx, ctx, { taskId: t.id, status: "in_progress" }, { at: day("2026-12-14", "11:00:00") }), member);
    const data = await f.run((tx) => loadScoreData(tx, f.workspaceId));
    const evs = engineProjects(data).eventsByProject.get(p1)!.filter((e) => e.task_id === t.id && (e.type === "due_date" || e.type === "status"));
    expect(evs.map((e) => [e.type, e.actor_role])).toEqual([["due_date", "team_lead"], ["status", "member"]]);
    const built = await f.run((tx) => buildProjectInput(tx, p1, undefined, { now: NOW }));
    const pe = (built.input.events ?? []).filter((e) => e.task_id === t.id && (e.type === "due_date" || e.type === "status"));
    expect(pe.map((e) => [e.type, e.actor_role])).toEqual([["due_date", "team_lead"], ["status", "member"]]);
  });
});
