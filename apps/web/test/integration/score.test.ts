import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { estimationBias, flowEfficiency, personThroughput, scoreInterval, scorePerson } from "@reckon/metrics";
import { withWorkspace, type Tx } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { ServiceError } from "../../src/server/result";
import * as SC from "../../src/server/services/score";
import { biasDTO, flowDTO, intervalDTO, personTasksInput, throughputInput, throughputPoint, xmrDTO } from "../../src/server/services/person-signals";
import { buildScoreInput, loadScoreData, monthPeriod } from "../../src/server/services/score-input";
import type { Ctx } from "../../src/server/services/types";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

vi.hoisted(() => {
  process.env.FEATURE_PHASE2 = "true";
});
afterAll(closeDb);

/** After the November close plus the 24 h stay-done window. */
const NOW = new Date("2026-12-15T12:00:00Z");
const NOV = monthPeriod("2026-11");
const at = (d: string, hm = "10:00:00") => new Date(`2026-11-${d}T${hm}Z`);

interface TaskSpec {
  key: string;
  assignee: string | null;
  created: Date;
  started?: Date;
  done?: Date;
  due: string | null;
  /** Extra events, in order. */
  events?: { kind: (typeof s.taskEvents.$inferInsert)["kind"]; from?: unknown; to?: unknown; at: Date; actor: string | null }[];
  status?: (typeof s.tasks.$inferInsert)["status"];
  reopenCount?: number;
}

async function insertTasks(f: Fixture, projectId: string, personIds: Record<string, string>, specs: TaskSpec[]) {
  const ids: Record<string, string> = {};
  await f.run(async (tx: Tx) => {
    for (const t of specs) {
      const id = randomUUID();
      ids[t.key] = id;
      await tx.insert(s.tasks).values({
        workspaceId: f.workspaceId,
        id,
        projectId,
        title: t.key,
        status: t.status ?? (t.done ? "done" : t.started ? "in_progress" : "todo"),
        size: "M",
        startedAt: t.started ?? null,
        completedAt: t.done ?? null,
        dueDate: t.due,
        createdAt: t.created,
        reopenCount: t.reopenCount ?? 0,
      });
      if (t.assignee) await tx.insert(s.taskAssignees).values({ workspaceId: f.workspaceId, taskId: id, personId: personIds[t.assignee]! });
      await tx.insert(s.taskEvents).values({ workspaceId: f.workspaceId, projectId, taskId: id, kind: "created", source: "system", occurredAt: t.created });
      for (const e of t.events ?? []) {
        await tx.insert(s.taskEvents).values({
          workspaceId: f.workspaceId,
          projectId,
          taskId: id,
          kind: e.kind,
          fromValue: e.from ?? null,
          toValue: e.to ?? null,
          actorUserId: e.actor,
          occurredAt: e.at,
        });
      }
    }
  });
  return ids;
}

const st = (from: string | null, to: string, when: Date, actor: string | null) => ({ kind: "status_changed" as const, from, to, at: when, actor });

/**
 * HAND-BUILT DATASET (November 2026, UTC, Mon-Fri, default weights 40/25/10/15/10, every task size M, so every
 * task is 3.00 effort units = 300 cu; the project median is M, so no rescaling). Person P has six tasks:
 *
 *  T1 on time        started Mon 2, done Wed 4, due Fri 6                          cycle 3 working days
 *  T2 late           started Mon 9, done Thu 12, due Mon 9                          cycle 4  -> finished_after_due
 *  T3 reopened       started Tue 3, done Thu 5, reopened Fri 6, done Tue 10, due Thu 12  cycle 3..10 = 6
 *  T4 closed in 30s  created and done Mon 9 09:00:00 / 09:00:30, due Fri 20, no start date -> held 24 h, earns by 15 Dec
 *  T5 lead moved due original due Tue 10, founder moved it to Mon 16 on Mon 9 (before it passed); done Fri 13; cycle 4
 *  T6 on time        started Mon 16, done Wed 18, due Fri 20                        cycle 3
 *  T7 (Q's task)     started Wed 11, in review Mon 16, P moves it to done Tue 17    cycle 5 (counts only for "typical")
 *
 * A = D = 6 x 300 = 1800 cu. T = 1800 (all due in November and done). On time: all but T2 -> 1500.
 *  Delivery    = 100 x 1800/1800                = 100
 *  Reliability = 100 x 1500/1800                = 250/3  = 83.33
 *  Quality     = never reopened 1500 of 1800    = 250/3  = 83.33   (T3 was reopened)
 *  Typical M cycle = median of cycle times of started, done M tasks [T1 3, T2 4, T3 6, T5 4, T6 3, T7 5] = (4+4)/2 = 4
 *  Estimate accuracy = mean of min/max over D items with a start date (T4 has none):
 *     T1 3/4, T2 4/4, T3 4/6, T5 4/4, T6 3/4  -> (3/4 + 1 + 2/3 + 1 + 3/4)/5 = 5/6 = 83.33
 *  Collaboration: help = 1 review (T7) + 0 blockers = 1 -> 1/4. Check-ins: P's first start is Nov 2, so the span
 *     Nov 2-30 is 29 days = 5 windows of 5 days; P checked in on Nov 4, 12 and 20 (windows 1, 3, 4) -> 3/5.
 *     100 x (1/4 + 3/5)/2 = 42.5
 *  Score = (40x100 + 25x250/3 + 10x250/3 + 15x250/3 + 10x42.5)/100 = 1031/12 = 85.9167 -> 86
 */
async function buildDataset(label: string, reverse = false) {
  const f = await newFixture(label);
  const p = await f.addMember("member");
  const q = await f.addMember("member");
  const project = await newProject(f);
  const people = await f.run(async (tx) => tx.select().from(s.people).where(eq(s.people.workspaceId, f.workspaceId)));
  const pid = (u: string) => people.find((x) => x.userId === u)!.id;
  const personIds = { P: pid(p.userId), Q: pid(q.userId) };
  const lead = f.ctx.userId;

  const specs: TaskSpec[] = [
    { key: "T1", assignee: "P", created: at("02", "09:00:00"), started: at("02"), done: at("04", "15:00:00"), due: "2026-11-06", events: [st("todo", "in_progress", at("02"), p.userId), st("in_progress", "done", at("04", "15:00:00"), p.userId)] },
    { key: "T2", assignee: "P", created: at("05", "09:00:00"), started: at("09"), done: at("12", "15:00:00"), due: "2026-11-09", events: [st("todo", "in_progress", at("09"), p.userId), st("in_progress", "done", at("12", "15:00:00"), p.userId)] },
    {
      key: "T3",
      assignee: "P",
      created: at("02", "09:00:00"),
      started: at("03"),
      done: at("10", "14:00:00"),
      due: "2026-11-12",
      reopenCount: 1,
      events: [
        st("todo", "in_progress", at("03"), p.userId),
        st("in_progress", "done", at("05", "12:00:00"), p.userId),
        st("done", "in_progress", at("06"), p.userId),
        st("in_progress", "done", at("10", "14:00:00"), p.userId),
      ],
    },
    { key: "T4", assignee: "P", created: at("09", "09:00:00"), done: at("09", "09:00:30"), due: "2026-11-20", events: [st("todo", "done", at("09", "09:00:30"), p.userId)] },
    {
      key: "T5",
      assignee: "P",
      created: at("02", "09:00:00"),
      started: at("10"),
      done: at("13", "15:00:00"),
      due: "2026-11-16",
      events: [
        { kind: "due_changed", from: "2026-11-10", to: "2026-11-16", at: at("09", "11:00:00"), actor: lead },
        st("todo", "in_progress", at("10"), p.userId),
        st("in_progress", "done", at("13", "15:00:00"), p.userId),
      ],
    },
    { key: "T6", assignee: "P", created: at("10", "09:00:00"), started: at("16"), done: at("18", "15:00:00"), due: "2026-11-20", events: [st("todo", "in_progress", at("16"), p.userId), st("in_progress", "done", at("18", "15:00:00"), p.userId)] },
    {
      key: "T7",
      assignee: "Q",
      created: at("10", "09:00:00"),
      started: at("11"),
      done: at("17", "11:00:00"),
      due: "2026-11-18",
      events: [st("todo", "in_progress", at("11"), q.userId), st("in_progress", "in_review", at("16"), q.userId), st("in_review", "done", at("17", "11:00:00"), p.userId)],
    },
  ];
  const ids = await insertTasks(f, project.id, personIds, reverse ? [...specs].reverse() : specs);
  await f.run(async (tx) => {
    for (const d of ["04", "12", "20"]) {
      await tx.insert(s.statusUpdates).values({ workspaceId: f.workspaceId, projectId: project.id, authorUserId: p.userId, note: "check-in", createdAt: at(d, "17:00:00") });
    }
  });
  return { f, p, q, lead: f.ctx, project, ids, personIds };
}

describe("getMyScore: hand-computed November", () => {
  it("matches the hand values and the engine output", async () => {
    const d = await buildDataset("sc-hand");
    const my = await d.f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }), d.p);

    const val = (k: string) => my.components.find((c) => c.key === k)!;
    expect(my.tasksCounted).toBe(6);
    expect(my.confidence).toBe("normal");
    expect(my.confidenceNote).toBeNull();
    expect(val("delivery").value).toBe(100);
    expect(val("reliability").value).toBeCloseTo(83.3, 1);
    expect(val("quality").value).toBeCloseTo(83.3, 1);
    expect(val("estimate_accuracy").value).toBeCloseTo(83.3, 1);
    expect(val("collaboration").value).toBe(42.5);
    expect(my.collaboration).toEqual({ reviews: 1, blockersCleared: 0, checkinsExpected: 5, checkinsOnTime: 3 });
    expect(my.score).toBe(86);
    expect(my.units).toEqual({ assigned: 18, delivered: 18, due: 18, onTime: 15 });
    // contributions: 40 + 25*(250/3)/100 ... sum to the unrounded score 85.9
    const sum = my.components.reduce((a, c) => a + (c.contribution ?? 0), 0);
    expect(sum).toBeCloseTo(85.9, 0);

    // late task with its reason, reopened flag, lead-moved due date
    expect(my.lateTasks.map((t) => t.title)).toEqual(["T2"]);
    expect(my.lateTasks[0]!.lateReason).toContain("3 days after its due date");
    expect(my.tasks.find((t) => t.title === "T3")!.reopened).toBe(true);
    expect(my.tasks.find((t) => t.title === "T5")!.dueMovedByLead).toEqual({ from: "2026-11-10", to: "2026-11-16" });
    expect(my.tasks.find((t) => t.title === "T5")!.outcome).toBe("on_time");
    expect(my.tasks.find((t) => t.title === "T4")!.delivered).toBe(true); // closed in 30 s, earned after 24 h
    expect(my.byProject).toHaveLength(1);
    expect(my.byProject[0]).toMatchObject({ tasks: 6, units: 18, deliveredUnits: 18, lateTasks: 1 });

    // same numbers straight from the engine
    const data = await d.f.run((tx) => loadScoreData(tx, d.f.workspaceId));
    const res = scorePerson(buildScoreInput(data, d.personIds.P, NOV, NOW).input);
    expect(res.score).toBe("1031/12");
    expect(res.score_display).toBe(my.score);
    expect(res.components_display.collaboration).toBe(42); // 42.5 rounds half to even
    expect(res.components.reliability).toBe("250/3");
    expect(res.components.estimate_accuracy).toBe("250/3");
    expect(res.late.map((l) => l.reason)).toEqual(["finished_after_due"]);
  });

  it("holds the closed-in-30-seconds task until it has stayed done for 24 hours", async () => {
    const d = await buildDataset("sc-24h");
    const early = new Date("2026-11-09T20:00:00Z");
    const data = await d.f.run((tx) => loadScoreData(tx, d.f.workspaceId));
    const res = scorePerson(buildScoreInput(data, d.personIds.P, monthPeriod("2026-11"), early).input);
    const t4 = res.tasks.find((t) => t.task_id === d.ids.T4)!;
    expect(t4.delivered).toBe(false);
    expect(res.waiting_24h).toContain(d.ids.T4);
  });

  it("is the same whatever order the tasks were inserted in", async () => {
    const a = await buildDataset("sc-order-a");
    const b = await buildDataset("sc-order-b", true);
    const [ra, rb] = await Promise.all([
      a.f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }), a.p),
      b.f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }), b.p),
    ]);
    expect(rb.score).toBe(ra.score);
    expect(rb.components).toEqual(ra.components);
    expect(rb.units).toEqual(ra.units);
    expect(rb.tasks.map((t) => [t.title, t.units, t.outcome])).toEqual(ra.tasks.map((t) => [t.title, t.units, t.outcome]));
  });

  it("adds a six-month trend and the biggest movers against October", async () => {
    const d = await buildDataset("sc-trend");
    // October: two tasks due and finished, one of them late -> reliability 50
    await insertTasks(d.f, d.project.id, d.personIds, [
      { key: "O1", assignee: "P", created: new Date("2026-10-01T09:00:00Z"), started: new Date("2026-10-05T10:00:00Z"), done: new Date("2026-10-07T10:00:00Z"), due: "2026-10-09" },
      { key: "O2", assignee: "P", created: new Date("2026-10-01T09:00:00Z"), started: new Date("2026-10-12T10:00:00Z"), done: new Date("2026-10-20T10:00:00Z"), due: "2026-10-15" },
    ]);
    const my = await d.f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }), d.p);
    expect(my.trend.map((t) => t.month)).toEqual(["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]);
    // October's earlier starts stretch the check-in span to all of November (6 windows, 3 met): collaboration 37.5, score 85.4
    expect(my.trend[5]!.score).toBe(85);
    expect(my.trend[4]!.tasksCounted).toBe(2);
    expect(my.trend[4]!.confidence).toBe("low");
    expect(my.trend[0]!.score).toBeNull();
    const rel = my.movers.find((m) => m.component === "reliability")!;
    expect(rel).toMatchObject({ direction: "up", delta: 33 }); // 50 -> 83
    expect(rel.text).toBe("Reliability rose 33 points: 1 of 6 tasks due was finished after the due date or not finished.");
    expect(my.movers.length).toBeLessThanOrEqual(3);
  });

  it("says so plainly when data is thin, and returns no score with no tasks", async () => {
    const f = await newFixture("sc-thin");
    const m = await f.addMember("member");
    const project = await newProject(f);
    const people = await f.run((tx) => tx.select().from(s.people).where(eq(s.people.workspaceId, f.workspaceId)));
    const personIds = { P: people.find((x) => x.userId === m.userId)!.id };
    const empty = await f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }), m);
    expect(empty.score).toBeNull();
    expect(empty.tasksCounted).toBe(0);
    await insertTasks(f, project.id, personIds, [
      { key: "A", assignee: "P", created: at("02", "09:00:00"), started: at("02"), done: at("04"), due: "2026-11-06" },
      { key: "B", assignee: "P", created: at("02", "09:00:00"), started: at("03"), done: at("05"), due: "2026-11-09" },
    ]);
    const thin = await f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }), m);
    expect(thin.tasksCounted).toBe(2);
    expect(thin.confidence).toBe("low");
    expect(thin.confidenceNote).toBe("Based on 2 tasks. Treat this as a rough signal; it can swing a lot with few tasks.");
    expect(thin.score).not.toBeNull();
  });

  it("accepts a custom range", async () => {
    const d = await buildDataset("sc-range");
    const my = await d.f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { start: "2026-11-01", end: "2026-11-10" } }, { now: NOW }), d.p);
    expect(my.period).toEqual({ start: "2026-11-01", end: "2026-11-10" });
    expect(my.tasksCounted).toBeGreaterThan(0);
    await expect(d.f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { start: "2026-11-10", end: "2026-11-01" } }, { now: NOW }), d.p)).rejects.toBeInstanceOf(ServiceError);
  });
});

describe("getMyScore: a month still in progress (MATH_SPEC 11.1)", () => {
  /** Fri 11 Dec 2026, midday UTC. */
  const DEC_NOW = new Date("2026-12-11T12:00:00Z");
  const dec = (d: string, hm = "10:00:00") => new Date(`2026-12-${d}T${hm}Z`);

  it("does not penalise tasks not yet due, lists them in flight, and withholds the number until 5 tasks count", async () => {
    const f = await newFixture("sc-so-far");
    const m = await f.addMember("member");
    const project = await newProject(f);
    const people = await f.run((tx) => tx.select().from(s.people).where(eq(s.people.workspaceId, f.workspaceId)));
    const personIds = { P: people.find((x) => x.userId === m.userId)!.id };
    // D1 is one day overdue and open; D2 is due today and D3 on Monday: both in flight.
    await insertTasks(f, project.id, personIds, [
      { key: "D1", assignee: "P", created: dec("01", "09:00:00"), started: dec("01"), due: "2026-12-10" },
      { key: "D2", assignee: "P", created: dec("01", "09:00:00"), started: dec("07"), due: "2026-12-11" },
      { key: "D3", assignee: "P", created: dec("01", "09:00:00"), due: "2026-12-14" },
    ]);
    const early = await f.run((tx, ctx) => SC.getMyScore(tx, ctx, {}, { now: DEC_NOW }), m);
    expect(early.period).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(early.periodState).toMatchObject({ state: "in_progress", label: "so far", countsThrough: "2026-12-10", headline: "too_early", provisionalScore: 0, inFlightUnits: 6 });
    expect(early.score).toBeNull();
    expect(early.confidenceNote).toBeNull();
    expect(early.periodState.note).toBe("Too early for a score: 1 task due or finished so far, 2 more due later this period. A score appears once 5 tasks count.");
    expect(early.periodState.inFlight.map((t) => [t.title, t.due, t.outcome])).toEqual([
      ["D2", "2026-12-11", "open"],
      ["D3", "2026-12-14", "open"],
    ]);
    expect(early.tasksCounted).toBe(1);
    expect(early.units).toEqual({ assigned: 3, delivered: 0, due: 3, onTime: 0 });
    expect(early.lateTasks.map((t) => [t.title, t.outcome])).toEqual([["D1", "not_finished_by_due"]]);
    expect(early.dueTasks).toBe(1);
    expect(early.trend.at(-1)).toMatchObject({ month: "2026-12", score: null, tasksCounted: 1 });

    // Five tasks finished on time earlier this month: six count, so the number is shown, still labelled "so far".
    await insertTasks(
      f,
      project.id,
      personIds,
      ["E1", "E2", "E3", "E4", "E5"].map((key) => ({ key, assignee: "P", created: dec("01", "09:00:00"), started: dec("01"), done: dec("03", "15:00:00"), due: "2026-12-04" })),
    );
    const later = await f.run((tx, ctx) => SC.getMyScore(tx, ctx, {}, { now: DEC_NOW }), m);
    expect(later.periodState).toMatchObject({ state: "in_progress", label: "so far", headline: "shown", note: null, inFlightUnits: 6 });
    expect(later.tasksCounted).toBe(6);
    expect(later.confidence).toBe("normal");
    expect(later.units).toEqual({ assigned: 18, delivered: 15, due: 18, onTime: 15 });
    // Delivery 1500/1800, Reliability 1500/1800, Quality 100, Estimate accuracy 100 (every cycle equals the typical 3 days),
    // Collaboration 0 (no help, 0 of 2 check-in windows): (40 + 25) x 250/3 + 10 x 100 + 15 x 100 = 7916.7 / 100 -> 79
    expect(later.score).toBe(79);
    expect(later.score).toBe(later.periodState.provisionalScore);
  });

  it("on the period's last day equals the closed score when nothing changes afterward", async () => {
    const d = await buildDataset("sc-last-day");
    const lastDay = await d.f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: new Date("2026-11-30T18:00:00Z") }), d.p);
    const closed = await d.f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }), d.p);
    expect(lastDay.periodState.state).toBe("closed");
    expect(lastDay.periodState.label).toBeNull();
    expect(lastDay.score).toBe(86);
    expect(lastDay.score).toBe(closed.score);
    expect(lastDay.components).toEqual(closed.components);
    expect(lastDay.units).toEqual(closed.units);
    expect(lastDay.tasks).toEqual(closed.tasks);
    // The day before, the same month is still in progress and the late task's due date (9 Nov) already counts.
    const dayBefore = await d.f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: new Date("2026-11-29T18:00:00Z") }), d.p);
    expect(dayBefore.periodState).toMatchObject({ state: "in_progress", label: "so far", countsThrough: "2026-11-28", headline: "shown" });
    expect(dayBefore.tasksCounted).toBe(6);
  });
});

describe("recordScorePeriod", () => {
  it("freezes a closed month, never overwrites, and reads back from the frozen entry", async () => {
    const d = await buildDataset("sc-freeze");
    const early = await d.f.run((tx) => SC.recordScorePeriod(tx, d.f.workspaceId, "2026-12", { now: NOW }));
    expect(early.status).toBe("not_closed");

    const r1 = await d.f.run((tx) => SC.recordScorePeriod(tx, d.f.workspaceId, "2026-11", { now: NOW }));
    expect(r1).toMatchObject({ status: "recorded", entries: 2, version: 1 }); // P (6 tasks) and Q (the reviewed task);
    const again = await d.f.run((tx) => SC.recordScorePeriod(tx, d.f.workspaceId, "2026-11", { now: NOW }));
    expect(again.status).toBe("already_frozen");
    const r2 = await d.f.run((tx) => SC.recordScorePeriod(tx, d.f.workspaceId, "2026-11", { now: NOW, recompute: true }));
    expect(r2).toMatchObject({ status: "recorded", version: 2 });

    const entries = await d.f.run((tx) => tx.select().from(s.scoreEntries).where(eq(s.scoreEntries.workspaceId, d.f.workspaceId)));
    expect(entries.map((e) => e.version).sort()).toEqual([1, 1, 2, 2]);
    expect(entries.filter((e) => e.personId === d.personIds.P).map((e) => Number(e.score))).toEqual([85.92, 85.92]);

    // later edits do not move a frozen month
    await d.f.run((tx) => tx.update(s.tasks).set({ status: "todo", completedAt: null }).where(eq(s.tasks.id, d.ids.T1!)));
    const my = await d.f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }), d.p);
    expect(my.frozen).toBe(true);
    expect(my.score).toBe(86);
  });
});

describe("person signals (MATH_SPEC 18) on the score DTO", () => {
  it("each sub-object equals the engine on the score input built from the database, live and frozen", async () => {
    const d = await buildDataset("sc-signals");
    const my = await d.f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }), d.p);
    const sig = my.signals!;
    expect(sig).not.toBeNull();

    const data = await d.f.run((tx) => loadScoreData(tx, d.f.workspaceId));
    const { input } = buildScoreInput(data, d.personIds.P, NOV, NOW);
    const person = data.people.find((x) => x.id === d.personIds.P)!;

    // 18.1: shown with the headline (6 tasks, closed month), the engine's own range and text.
    const iv = scoreInterval(input);
    expect(iv.available).toBe(true);
    expect(sig.interval).toEqual(intervalDTO(iv, { headlineShown: true, adjusted: false, source: "live", tasksCounted: 6 }));
    expect(sig.interval).toMatchObject({ shown: true, lo: iv.lo, hi: iv.hi, seed: iv.seed, draws: iv.draws, text: iv.text, source: "live" });
    expect(sig.interval.loDisplay!).toBeLessThanOrEqual(86);
    expect(sig.interval.hiDisplay!).toBeGreaterThanOrEqual(86);

    // 18.3 and 18.4 on the same tasks.
    const pt = personTasksInput(input);
    expect(sig.bias).toEqual(biasDTO(estimationBias(pt)));
    expect(sig.flow).toEqual(flowDTO(flowEfficiency(pt)));
    expect(sig.flow!.caveat).toMatch(/blocked/i);

    // 18.6: own trend only, P's status moves counted (the app's user id is P's person id here).
    const tp = personThroughput(throughputInput(input, person));
    expect(tp.active_days).toBeGreaterThan(0);
    expect(sig.throughput!.current).toEqual(throughputPoint(tp, null));
    expect(sig.throughput!.comparableAcrossPeople).toBe(false);
    expect(sig.throughput!.trend.map((t) => t.month)).toEqual(["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]);
    expect(sig.throughput!.trend.at(-1)).toEqual(throughputPoint(tp, "2026-11"));

    // 18.5: no frozen month yet, so the check says not enough history.
    expect(sig.trend.verdict).toBe("not_enough_history");
    expect(sig.trend.status.minimum).toMatchObject({ met: false, unit: "months" });

    // Frozen: the range is stored with the entry and read back unchanged.
    await d.f.run((tx) => SC.recordScorePeriod(tx, d.f.workspaceId, "2026-11", { now: NOW }));
    const frozen = await d.f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }), d.p);
    expect(frozen.frozen).toBe(true);
    expect(frozen.signals!.interval).toEqual({ ...sig.interval, source: "frozen" });
    // One frozen month is a point on the XmR chart: the engine on the frozen scores.
    const points = frozen.signals!.trend.points;
    expect(points.at(-1)!.month).toBe("2026-11");
    // The score the person sees (after any adjustment), as on their trend line.
    expect(points.at(-1)!.value).toBe(frozen.score);
    expect(frozen.signals!.trend).toEqual(xmrDTO(points));
  });

  it("hides bias, flow and throughput when the person may not see their own breakdown", async () => {
    const d = await buildDataset("sc-signals-hidden");
    await d.f.run((tx) => tx.update(s.workspaces).set({ settings: { showOwnBreakdown: false } }).where(eq(s.workspaces.id, d.f.workspaceId)));
    const my = await d.f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }), d.p);
    expect(my.signals).toMatchObject({ bias: null, flow: null, throughput: null });
  });
});

describe("adjustScore", () => {
  it("needs a reason and a founder (not an admin), applies on top, and is audited", async () => {
    const d = await buildDataset("sc-adjust");
    const asMember = d.f.run((tx, ctx) => SC.adjustScore(tx, ctx, d.personIds.P, NOV, -5, "Worked on an unplanned outage"), d.p);
    await expect(asMember).rejects.toMatchObject({ code: "forbidden" });
    // Adjusting needs score.viewOthers, which is founder only: an admin cannot see the score, so cannot change it.
    const admin = await d.f.addMember("admin");
    const asAdmin = d.f.run((tx, ctx) => SC.adjustScore(tx, ctx, d.personIds.P, NOV, -5, "Counted a task twice"), admin);
    await expect(asAdmin).rejects.toMatchObject({ code: "forbidden" });
    await expect(d.f.run((tx, ctx) => SC.adjustScore(tx, ctx, d.personIds.P, NOV, -5, "   "))).rejects.toMatchObject({ code: "validation" });
    await expect(d.f.run((tx, ctx) => SC.adjustScore(tx, ctx, d.personIds.P, NOV, 0, "no change"))).rejects.toMatchObject({ code: "validation" });
    // d.f.ctx is the workspace founder.
    const a = await d.f.run((tx, ctx) => SC.adjustScore(tx, ctx, d.personIds.P, NOV, -5, "Counted a task twice"));
    expect(a.delta).toBe(-5);

    const my = await d.f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }), d.p);
    expect(my.scoreBeforeAdjustments).toBe(86);
    expect(my.score).toBe(81);
    expect(my.adjustments).toHaveLength(1);
    expect(my.adjustments[0]!.reason).toBe("Counted a task twice");

    const log = await d.f.run((tx) => tx.select().from(s.activityLog).where(and(eq(s.activityLog.workspaceId, d.f.workspaceId), eq(s.activityLog.action, "score.adjusted"))));
    expect(log).toHaveLength(1);
    expect(log[0]!.details).toMatchObject({ delta: -5, reason: "Counted a task twice" });
  });
});

describe("Phase 2 groundwork", () => {
  async function leaderboardWorkspace() {
    const f = await newFixture("sc-lb");
    const project = await newProject(f);
    await f.run((tx) => tx.update(s.workspaces).set({ settings: { phase2Enabled: true } }).where(eq(s.workspaces.id, f.workspaceId)));
    const members: Ctx[] = [];
    for (let i = 0; i < 6; i++) members.push(await f.addMember("member"));
    const thin = await f.addMember("member");
    const people = await f.run((tx) => tx.select().from(s.people).where(eq(s.people.workspaceId, f.workspaceId)));
    const personIds: Record<string, string> = {};
    members.forEach((m, i) => (personIds[`M${i}`] = people.find((x) => x.userId === m.userId)!.id));
    personIds.THIN = people.find((x) => x.userId === thin.userId)!.id;
    const specs: TaskSpec[] = [];
    // member i finishes 6 tasks, i of them late: a clear ordering M0 > M1 > ... > M5
    members.forEach((_, i) => {
      for (let k = 0; k < 6; k++) {
        const late = k < i;
        specs.push({
          key: `M${i}-${k}`,
          assignee: `M${i}`,
          created: at("02", "09:00:00"),
          started: at("03"),
          done: at(late ? "26" : "10", "15:00:00"),
          due: "2026-11-12",
        });
      }
    });
    for (let k = 0; k < 2; k++) specs.push({ key: `THIN-${k}`, assignee: "THIN", created: at("02", "09:00:00"), started: at("03"), done: at("10", "15:00:00"), due: "2026-11-12" });
    await insertTasks(f, project.id, personIds, specs);
    return { f, members, thin, personIds };
  }

  it("is off unless the env flag and the workspace setting are both on", async () => {
    const d = await buildDataset("sc-off");
    await expect(d.f.run((tx, ctx) => SC.getWorkspaceScores(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }))).rejects.toMatchObject({ code: "not_found" });
  });

  it("freezes a leaderboard that ranks only people with enough data", async () => {
    const d = await leaderboardWorkspace();
    const frozen = await d.f.run((tx) => SC.freezeLeaderboard(tx, d.f.workspaceId, "2026-11", { now: NOW }));
    expect(frozen.created).toBe(true);
    expect(frozen.entries.map((e) => e.personId)).not.toContain(d.personIds.THIN);
    expect(frozen.entries).toHaveLength(6);
    const ranks = frozen.entries.map((e) => e.rank);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(frozen.entries[0]!.personId).toBe(d.personIds.M0);
    expect(frozen.entries[0]!.rank).toBe(1);

    // frozen once: a second call returns the same snapshot
    const second = await d.f.run((tx) => SC.freezeLeaderboard(tx, d.f.workspaceId, "2026-11", { now: NOW }));
    expect(second.created).toBe(false);
    expect(second.snapshotId).toBe(frozen.snapshotId);

    // a member sees rows; the thin person sees why they are not ranked
    const board = await d.f.run((tx, ctx) => SC.getLeaderboard(tx, ctx, "2026-11"), d.members[2]!);
    expect(board.visible).toBe(true);
    expect(board.rows).toHaveLength(6);
    expect(board.rows.filter((r) => r.isYou)).toHaveLength(1);
    const thinBoard = await d.f.run((tx, ctx) => SC.getLeaderboard(tx, ctx, "2026-11"), d.thin);
    expect(thinBoard.you.ranked).toBe(false);
    expect(thinBoard.you.message).toContain("not enough data");
    expect(thinBoard.rows.some((r) => r.personId === d.personIds.THIN)).toBe(false);

    // founders see everyone's score; members cannot
    const all = await d.f.run((tx, ctx) => SC.getWorkspaceScores(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }));
    expect(all.rows.length).toBeGreaterThanOrEqual(7);
    await expect(d.f.run((tx, ctx) => SC.getWorkspaceScores(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }), d.members[0]!)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("hides the score number from members when 'see own breakdown' is off, and hides the board below five people", async () => {
    const d = await leaderboardWorkspace();
    await d.f.run((tx) => SC.freezeLeaderboard(tx, d.f.workspaceId, "2026-11", { now: NOW }));
    await d.f.run((tx) => tx.update(s.workspaces).set({ settings: { phase2Enabled: true, showOwnBreakdown: false } }).where(eq(s.workspaces.id, d.f.workspaceId)));
    const board = await d.f.run((tx, ctx) => SC.getLeaderboard(tx, ctx, "2026-11"), d.members[0]!);
    expect(board.rows.every((r) => Number.isNaN(r.score))).toBe(true);
    expect(board.rows[0]!.rank).toBe(1);
    const mine = await d.f.run((tx, ctx) => SC.getMyScore(tx, ctx, { period: { month: "2026-11" } }, { now: NOW }), d.members[0]!);
    expect(mine.breakdownHidden).toBe(true);
    expect(mine.tasks).toHaveLength(0);

    const small = await newFixture("sc-lb-small");
    const sp = await newProject(small);
    await small.run((tx) => tx.update(s.workspaces).set({ settings: { phase2Enabled: true } }).where(eq(s.workspaces.id, small.workspaceId)));
    const m = await small.addMember("member");
    const ppl = await small.run((tx) => tx.select().from(s.people).where(eq(s.people.workspaceId, small.workspaceId)));
    const specs: TaskSpec[] = Array.from({ length: 6 }, (_, k) => ({ key: `S${k}`, assignee: "S", created: at("02", "09:00:00"), started: at("03"), done: at("10", "15:00:00"), due: "2026-11-12" }));
    await insertTasks(small, sp.id, { S: ppl.find((x) => x.userId === m.userId)!.id }, specs);
    await small.run((tx) => SC.freezeLeaderboard(tx, small.workspaceId, "2026-11", { now: NOW }));
    const hidden = await small.run((tx, ctx) => SC.getLeaderboard(tx, ctx, "2026-11"), m);
    expect(hidden.available).toBe(true);
    expect(hidden.visible).toBe(false);
    expect(hidden.rows).toHaveLength(0);
  });
});

describe("RLS", () => {
  it("another workspace's data never enters a score", async () => {
    const a = await buildDataset("sc-rls-a");
    const other = await newFixture("sc-rls-b");
    const mine = await withWorkspace({ workspaceId: other.workspaceId, userId: other.ctx.userId }, (tx) => loadScoreData(tx, other.workspaceId));
    expect(mine.tasks).toHaveLength(0);
    expect(a.project.id).toBeTruthy();
  });
});
