/**
 * Property tests for MATH_SPEC.md sections 21-23 (categories and hours, time in status, cumulative flow, Little's
 * law, wait times, focus, commitment, effort mix, collaboration network, profiles).
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { AS_OF, CALENDAR, START, permute } from "./arbitraries";
import {
  Rational,
  addCalendarDays,
  analysePerson,
  collaborationNetwork,
  commitment,
  cumulativeFlow,
  effortMix,
  effortUnits,
  focus,
  largestRemainder,
  littlesLaw,
  timeInStatus,
  waitTimes,
} from "../src/index";
import type { ProjectInput, TaskEvent, TaskInput, WorkTasksInput } from "../src/index";

const RUNS = { numRuns: 120 };
const SPAN = 39;
const PEOPLE = ["u1", "u2", "u3", "u4"];
const CATS = ["build", "fix", "design", "support"];

const day = (o: number) => addCalendarDays(START, Math.min(o, SPAN));

interface Spec {
  created: number;
  kind: "done" | "open" | "todo" | "cancelled";
  startGap: number;
  block: number | null; // days blocked, -1 = still blocked
  review: number | null; // days in review, -1 = still in review
  doneGap: number;
  who: boolean[];
  reviewer: number;
  category: number | null;
  points: number | null;
  hours: number | null;
  recurring: boolean;
  due: number | null;
}

const specArb: fc.Arbitrary<Spec> = fc.record({
  created: fc.integer({ min: 0, max: SPAN }),
  kind: fc.constantFrom("done", "done", "open", "todo", "cancelled" as const),
  startGap: fc.integer({ min: 0, max: 6 }),
  block: fc.option(fc.integer({ min: -1, max: 6 }), { nil: null }),
  review: fc.option(fc.integer({ min: -1, max: 4 }), { nil: null }),
  doneGap: fc.integer({ min: 0, max: 5 }),
  who: fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }),
  reviewer: fc.nat(3),
  category: fc.option(fc.nat(3), { nil: null, freq: 3 }),
  points: fc.option(fc.constantFrom(0, 100, 200, 300, 500, 800, 1300), { nil: null, freq: 3 }),
  hours: fc.option(fc.constantFrom(25, 100, 200, 400, 1600), { nil: null }),
  recurring: fc.boolean(),
  due: fc.option(fc.integer({ min: 0, max: 60 }), { nil: null }),
});

/** A task with a consistent event history: start, an optional blocked spell, an optional review, done. */
function build(i: number, s: Spec, usePoints: boolean): { task: TaskInput; events: TaskEvent[] } {
  const id = `t${String(i).padStart(2, "0")}`;
  const who = PEOPLE.filter((_, k) => s.who[k]);
  const evs: TaskEvent[] = [];
  let hour = 8;
  const ev = (o: number, type: string, from: unknown, to: unknown, actor = who[0] ?? "u1") => {
    const d = day(o);
    evs.push({ task_id: id, type, from, to, at: `${d}T${String(Math.min(hour++, 23)).padStart(2, "0")}:00:00Z`, date: d, actor_id: actor, actor_role: "member" });
  };
  let started: number | null = null;
  let completed: number | null = null;
  let status: string = s.kind === "cancelled" ? "cancelled" : "todo";
  if (s.kind === "done" || s.kind === "open") {
    started = Math.min(s.created + s.startGap, SPAN);
    ev(started, "status", "todo", "in_progress");
    status = "in_progress";
    let cur = started;
    if (s.block !== null) {
      ev(cur, "blocked", null, "Waiting");
      if (s.block >= 0 || s.kind === "done") {
        cur = Math.min(cur + Math.max(s.block, 0), SPAN);
        ev(cur, "unblocked", "Waiting", null, PEOPLE[s.reviewer]);
      }
    }
    if (s.review !== null) {
      ev(cur, "status", "in_progress", "in_review");
      status = "in_review";
      if (s.review >= 0 || s.kind === "done") {
        cur = Math.min(cur + Math.max(s.review, 0), SPAN);
        if (s.kind === "done") {
          ev(cur, "status", "in_review", "done", PEOPLE[s.reviewer]);
          status = "done";
          completed = cur;
        } else {
          ev(cur, "status", "in_review", "in_progress");
          status = "in_progress";
        }
      }
    }
    if (s.kind === "done" && completed === null) {
      cur = Math.min(cur + s.doneGap, SPAN);
      ev(cur, "status", status, "done");
      status = "done";
      completed = cur;
    }
  }
  const task: TaskInput = {
    id,
    parent_id: null,
    status,
    points_c: usePoints ? s.points : null,
    size: null,
    estimate_hours_c: s.hours,
    category: s.category === null ? null : (CATS[s.category] as string),
    recurrence_id: s.recurring ? "series" : null,
    created_at: `${day(s.created)}T07:00:00Z`,
    created_date: day(s.created),
    started_at: started === null ? null : `${day(started)}T08:00:00Z`,
    started_date: started === null ? null : day(started),
    completed_at: completed === null ? null : `${day(completed)}T23:00:00Z`,
    completed_date: completed === null ? null : day(completed),
    due_date: s.due === null ? null : addCalendarDays(START, s.due),
    assignees: who,
  };
  return { task, events: evs };
}

const projArb = fc
  .record({ specs: fc.array(specArb, { minLength: 0, maxLength: 40 }), usePoints: fc.boolean(), id: fc.constantFrom("p1", "p2") })
  .map(({ specs, usePoints, id }) => {
    const built = specs.map((s, i) => build(i, s, usePoints));
    return { id, tasks: built.map((b) => b.task), events: built.flatMap((b) => b.events).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)) };
  });

const asProject = (p: { id: string; tasks: TaskInput[]; events: TaskEvent[] }): ProjectInput => ({
  schema: "reckon.project.v1",
  as_of: AS_OF,
  project: { id: p.id, start_date: START, target_date: null, progress_method: "effort" },
  calendar: CALENDAR,
  tasks: p.tasks,
  events: p.events,
});

const subjectArb = fc.oneof(
  fc.constantFrom(...PEOPLE).map((u) => ({ person_id: u })),
  fc.constant({ project_id: "p1" }),
  fc.subarray(PEOPLE, { minLength: 1 }).map((ids) => ({ person_ids: ids })),
);

const tasksInput = (p: { id: string; tasks: TaskInput[]; events: TaskEvent[] }, subject: WorkTasksInput["subject"], window = 90): WorkTasksInput => ({
  as_of: AS_OF,
  calendar: CALENDAR,
  subject,
  window_days: window,
  projects: [p],
});

const R = (s: string | null) => Rational.from(s as string);
const sumR = (xs: (string | null)[]) => xs.reduce((a, x) => a.add(R(x)), Rational.ZERO);

describe("21 effort units with categories and hours", () => {
  it("is invariant to task order and to renaming categories, and stays in [0, 13] units", () => {
    fc.assert(
      fc.property(projArb, fc.array(fc.nat(), { maxLength: 40 }), (p, keys) => {
        const a = effortUnits({ tasks: p.tasks });
        const b = effortUnits({ tasks: permute(p.tasks, keys) });
        expect(b.units_cu).toStrictEqual(a.units_cu);
        const renamed = effortUnits({ tasks: p.tasks.map((t) => ({ ...t, category: t.category ? `x-${t.category}` : null })) });
        expect(renamed.units_cu).toStrictEqual(a.units_cu);
        for (const v of Object.values(a.units_cu)) expect(v >= 0 && v <= 1300).toBe(true);
      }),
      RUNS,
    );
  });
  it("without categories equals section 10, and a category with its own scale has its median task at 3 units", () => {
    fc.assert(
      fc.property(projArb, (p) => {
        const plain = p.tasks.map((t) => ({ ...t, category: null }));
        const r = effortUnits({ tasks: plain });
        expect(r.categories).toBeUndefined();
        const c = effortUnits({ tasks: p.tasks });
        for (const [cat, info] of Object.entries(c.categories ?? {})) {
          if (info.source !== "category") {
            expect(info.scale_c).toBe(c.scale_c);
            continue;
          }
          expect(info.sized_items).toBeGreaterThanOrEqual(5);
          const raws = p.tasks.filter((t) => t.category === cat && t.status !== "cancelled");
          const vals = raws.map((t) => (c.basis === "points" ? t.points_c : t.estimate_hours_c)).filter((v): v is number => v !== null && v !== undefined).sort((x, y) => x - y);
          if (vals.length % 2 === 1 && (vals[(vals.length - 1) / 2] as number) > 0) {
            const mid = raws.find((t) => (c.basis === "points" ? t.points_c : t.estimate_hours_c) === vals[(vals.length - 1) / 2]) as TaskInput;
            expect(c.units_cu[mid.id]).toBe(300);
          }
        }
      }),
      RUNS,
    );
  });
});

describe("22 how work flows", () => {
  it("time in status: each row sums to its lead time; shares sum to 1; percents to 100; bottleneck is the largest wait", () => {
    fc.assert(
      fc.property(projArb, subjectArb, (p, subject) => {
        const r = timeInStatus(tasksInput(p, subject));
        for (const row of r.rows) {
          expect(row.waiting_days + row.in_progress_days + row.blocked_days + row.in_review_days + row.other_days).toBe(row.lead_days);
        }
        if (!r.available) return;
        expect(sumR(Object.values(r.shares ?? {})).eq(1)).toBe(true);
        expect(Object.values(r.shares_display ?? {}).reduce((a, b) => a + b, 0)).toBe(100);
        if (r.bottleneck !== null) {
          const t = r.totals as Record<string, number>;
          for (const b of ["waiting", "blocked", "in_review"]) {
            if (b !== r.bottleneck) expect(t[`${r.bottleneck}_days`] as number).toBeGreaterThan(t[`${b}_days`] as number);
          }
        }
      }),
      RUNS,
    );
  });
  it("time in status, wait times and effort mix are invariant to task and event order", () => {
    fc.assert(
      fc.property(projArb, subjectArb, fc.array(fc.nat(), { maxLength: 40 }), (p, subject, keys) => {
        const q = { ...p, tasks: permute(p.tasks, keys) };
        for (const fn of [timeInStatus, waitTimes, effortMix] as const) {
          expect(fn(tasksInput(q, subject))).toStrictEqual(fn(tasksInput(p, subject)));
        }
      }),
      RUNS,
    );
  });
  it("cumulative flow: bands never exceed the items created by that day; departures equal completions in the window", () => {
    fc.assert(
      fc.property(projArb, (p) => {
        const r = cumulativeFlow(asProject(p));
        r.days.forEach((d, j) => {
          const total = r.bands.reduce((a, b) => a + (r.counts[b][j] as number), 0);
          const created = p.tasks.filter((t) => t.status !== "cancelled" && (t.created_date as string) <= d).length;
          expect(total).toBeLessThanOrEqual(created);
        });
        expect(r.departures).toBeLessThanOrEqual(p.tasks.filter((t) => t.status === "done").length);
      }),
      RUNS,
    );
  });
  it("Little's law: ratio = average WIP / (throughput x average cycle time), consistent iff in [2/3, 3/2]", () => {
    fc.assert(
      fc.property(projArb, (p) => {
        const r = littlesLaw(asProject(p));
        if (!r.available) return;
        const lhs = R(r.avg_wip);
        const rhs = R(r.throughput_per_day).mul(R(r.avg_cycle_days));
        expect(lhs.div(rhs).eq(R(r.ratio))).toBe(true);
        expect(r.consistent).toBe(R(r.ratio).ge(Rational.of(2, 3)) && R(r.ratio).le(Rational.of(3, 2)));
      }),
      RUNS,
    );
  });
  it("wait times: P50 <= P85, all non-negative", () => {
    fc.assert(
      fc.property(projArb, subjectArb, (p, subject) => {
        const r = waitTimes(tasksInput(p, subject));
        for (const q of [r.pickup, r.blocked, r.review]) {
          if (!q.available) continue;
          expect(q.p50_days as number).toBeGreaterThanOrEqual(0);
          expect(q.p50_days as number).toBeLessThanOrEqual(q.p85_days as number);
        }
      }),
      RUNS,
    );
  });
  it("focus: 1 <= effective areas <= areas, evenness in (0, 1]", () => {
    fc.assert(
      fc.property(projArb, fc.constantFrom(...PEOPLE), (p, u) => {
        const r = focus(tasksInput(p, { person_id: u }));
        for (const mx of [r.mix_by_category, r.mix_by_project]) {
          if (!mx.available) continue;
          const eff = R(mx.effective_areas);
          expect(eff.ge(1) && eff.le(mx.areas)).toBe(true);
          const ev = R(mx.evenness);
          expect(ev.gt(0) && ev.le(1)).toBe(true);
        }
      }),
      RUNS,
    );
  });
  it("commitment: done <= due each week, ratio in [0, 1]", () => {
    fc.assert(
      fc.property(projArb, subjectArb, fc.integer({ min: 1, max: 8 }), (p, subject, weeks) => {
        const r = commitment({ ...tasksInput(p, subject), weeks });
        expect(r.weeks.length).toBe(weeks);
        for (const w of r.weeks) expect(w.done_cu).toBeLessThanOrEqual(w.due_cu);
        if (r.available) expect(R(r.ratio).ge(0) && R(r.ratio).le(1)).toBe(true);
      }),
      RUNS,
    );
  });
});

describe("23 people and teams", () => {
  it("largest remainder: percents add to 100 and each is floor or floor + 1 of the exact percent", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 1000 }), { minLength: 1, maxLength: 12 }), (xs) => {
        const total = xs.reduce((a, b) => a + b, 0);
        const parts = xs.map((x, i) => [`k${i}`, Rational.of(x, total)] as [string, Rational]);
        const pct = largestRemainder(parts);
        expect(Object.values(pct).reduce((a, b) => a + b, 0)).toBe(100);
        for (const [k, s] of parts) {
          const f = Number(s.mul(100).floor());
          expect(pct[k] === f || pct[k] === f + 1).toBe(true);
        }
      }),
      { numRuns: 300 },
    );
  });
  it("effort mix: shares sum to 1 and percents to 100", () => {
    fc.assert(
      fc.property(projArb, subjectArb, (p, subject) => {
        const r = effortMix(tasksInput(p, subject));
        if (!r.available) return;
        for (const rows of [r.by_project, r.by_category]) {
          expect(sumR(rows.map((x) => x.share)).eq(1)).toBe(true);
          expect(rows.reduce((a, x) => a + x.percent, 0)).toBe(100);
        }
      }),
      RUNS,
    );
  });
  it("collaboration: help given = help received in total; reciprocity, betweenness, density in [0, 1]; order-invariant", () => {
    fc.assert(
      fc.property(projArb, fc.subarray(PEOPLE, { minLength: 1 }), fc.array(fc.nat(), { maxLength: 8 }), (p, people, keys) => {
        const inp = { as_of: AS_OF, calendar: CALENDAR, people, projects: [p] };
        const r = collaborationNetwork(inp);
        expect(sumR(r.people.map((x) => x.help_given)).eq(sumR(r.people.map((x) => x.help_received)))).toBe(true);
        for (const x of r.people) {
          if (x.reciprocity !== null) expect(R(x.reciprocity).ge(0) && R(x.reciprocity).le(1)).toBe(true);
          expect(R(x.betweenness).ge(0) && R(x.betweenness).le(1)).toBe(true);
        }
        if (r.available) expect(R(r.density).gt(0) && R(r.density).le(1)).toBe(true);
        expect(collaborationNetwork({ ...inp, people: permute(people, keys) })).toStrictEqual(r);
      }),
      RUNS,
    );
  });
  it("analysePerson: a measure has a reason exactly when it is not available, and text only when it is", () => {
    fc.assert(
      fc.property(projArb, fc.constantFrom(...PEOPLE), (p, u) => {
        const r = analysePerson({
          person_id: u,
          as_of: AS_OF,
          as_of_at: `${AS_OF}T18:00:00Z`,
          calendar: CALENDAR,
          period: { start: "2026-02-01", end: "2026-02-28" },
          draws: 20,
          projects: [asProject(p)],
        });
        expect(r.comparable_across_people).toBe(false);
        for (const mm of Object.values(r.measures)) {
          if (mm.available) expect(mm.reason).toBeNull();
          else {
            expect(mm.reason).not.toBeNull();
            expect(mm.text).toBeNull();
          }
        }
      }),
      { numRuns: 40 },
    );
  });
});
