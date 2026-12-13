/**
 * Property tests for MATH_SPEC.md sections 25-26: effort value, project contribution and the leaderboards.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { permute } from "./arbitraries";
import { Rational, addCalendarDays, effortValue, orgLeaderboard, projectContribution } from "../src/index";
import type { CodeStats, Difficulty, EffortContext, TaskEvent, TaskInput } from "../src/index";

const RUNS = { numRuns: 150 };
const EVERY_DAY = { working_weekdays: [1, 2, 3, 4, 5, 6, 7], holidays: [] };
const S0 = "2026-03-02";
const FACTORS = ["scope", "novelty", "skill", "iteration", "coordination", "risk"] as const;
const PEOPLE = ["u1", "u2", "u3", "u4"];

const level = fc.integer({ min: 1, max: 5 });
const difArb: fc.Arbitrary<Difficulty> = fc.record({
  scope: level,
  novelty: level,
  skill: level,
  iteration: level,
  coordination: level,
  risk: level,
});
const codeArb: fc.Arbitrary<CodeStats> = fc.record({
  additions: fc.nat({ max: 20000 }),
  deletions: fc.nat({ max: 5000 }),
  generated_lines: fc.nat({ max: 3000 }),
});

interface Spec {
  dif: Difficulty | null;
  source: "lead" | "ai" | "rule";
  ai: "none" | "partial" | "heavy";
  start: number;
  days: number;
  done: boolean;
  who: number[];
  code: CodeStats | null;
}

const specArb: fc.Arbitrary<Spec> = fc.record({
  dif: fc.option(difArb, { freq: 5, nil: null }),
  source: fc.constantFrom("lead", "ai", "rule"),
  ai: fc.constantFrom("none", "partial", "heavy"),
  start: fc.integer({ min: 0, max: 20 }),
  days: fc.integer({ min: 1, max: 9 }),
  done: fc.boolean(),
  who: fc.uniqueArray(fc.integer({ min: 0, max: 3 }), { maxLength: 3 }),
  code: fc.option(codeArb, { freq: 2, nil: null }),
});

function task(i: number, s: Spec, scale: Record<string, number> = {}): TaskInput {
  const who = s.who.map((k) => PEOPLE[k] as string);
  const k = who.length === 1 ? (scale[who[0] as string] ?? 1) : 1;
  const start = addCalendarDays(S0, s.start);
  return {
    id: `t${String(i).padStart(3, "0")}`,
    status: s.done ? "done" : "in_progress",
    created_at: "2026-03-01T09:00:00Z",
    created_date: "2026-03-01",
    started_at: `${start}T10:00:00Z`,
    started_date: start,
    completed_at: s.done ? `${addCalendarDays(start, k * s.days - 1)}T16:00:00Z` : null,
    completed_date: s.done ? addCalendarDays(start, k * s.days - 1) : null,
    due_date: addCalendarDays(start, s.days),
    assignees: who,
    category: i % 2 ? "build" : "design",
    difficulty: s.dif,
    difficulty_source: s.dif ? s.source : null,
    ai_leverage: s.ai,
    code: s.code && who.length ? { [who[0] as string]: s.code } : null,
  };
}

function contribution(tasks: TaskInput[], events: TaskEvent[] = []) {
  return projectContribution({
    project: { id: "p1", tasks, events },
    as_of: "2026-04-30",
    as_of_at: "2026-04-30T12:00:00Z",
    calendar: EVERY_DAY,
  });
}

const ctxArb: fc.Arbitrary<EffortContext> = fc.record({
  calendar: fc.constant(EVERY_DAY),
  person_pace: fc.option(fc.tuple(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 1, max: 10 })).map(([a, b]) => `${a}/${b}`), { nil: null }),
  code_baseline: fc.option(fc.integer({ min: 1, max: 2000 }).map(String), { nil: null }),
});

describe("effort value (25)", () => {
  it("never decreases when any one factor goes up (lead and suggested ratings)", () => {
    fc.assert(
      fc.property(specArb, difArb, fc.constantFrom(...FACTORS), ctxArb, (s, dif, f, ctx) => {
        if (dif[f] === 5) return;
        const t = task(0, { ...s, dif, who: [0] });
        const up = { ...t, difficulty: { ...dif, [f]: dif[f] + 1 } };
        const a = effortValue(t, ctx);
        const b = effortValue(up, ctx);
        expect(Rational.from(b.effort).ge(Rational.from(a.effort))).toBe(true);
        expect(b.effort_cu).toBeGreaterThanOrEqual(a.effort_cu);
      }),
      RUNS,
    );
  });

  it("does not lose code credit when scope rises against a bounded prior (regression, seed -951496473)", () => {
    const dif = { scope: 4, novelty: 2, skill: 5, iteration: 4, coordination: 3, risk: 4 };
    const code = { additions: 0, deletions: 3, generated_lines: 0 };
    const spec: Spec = { dif, source: "rule", ai: "none", start: 0, days: 1, done: false, who: [0], code };
    const ctx: EffortContext = { calendar: EVERY_DAY, person_pace: null, code_baseline: "1" };
    const t = task(0, spec);
    const a = effortValue(t, ctx);
    const b = effortValue({ ...t, difficulty: { ...dif, scope: 5 } }, ctx);
    expect(a.prior).toBe("4/1");
    expect(b.prior).toBe("4/1");
    expect(Rational.from(b.effort).ge(Rational.from(a.effort))).toBe(true);
  });

  it("keeps the evidence factor within (1 + w)^-1 and (1 + w) x 9/8", () => {
    fc.assert(
      fc.property(specArb, difArb, ctxArb, (s, dif, ctx) => {
        const v = effortValue(task(0, { ...s, dif }), ctx);
        const w = Rational.from(v.evidence?.time_weight as string);
        const e = Rational.from(v.evidence_factor as string);
        expect(e.ge(Rational.ONE.div(w.add(1)))).toBe(true);
        expect(e.le(w.add(1).mul(Rational.of(9, 8)))).toBe(true);
      }),
      RUNS,
    );
  });

  it("moves effort by at most 9/8 through code, and never down", () => {
    fc.assert(
      fc.property(specArb, difArb, codeArb, ctxArb, (s, dif, code, ctx) => {
        const t = task(0, { ...s, dif, who: [0], code: null });
        const without = Rational.from(effortValue(t, ctx).effort);
        const withCode = Rational.from(effortValue({ ...t, code: { u1: code } }, ctx).effort);
        expect(withCode.ge(without)).toBe(true);
        expect(withCode.le(without.mul(Rational.of(9, 8)))).toBe(true);
      }),
      RUNS,
    );
  });

  it("bounds a suggested prior to [1/4, 4] typical tasks", () => {
    fc.assert(
      fc.property(specArb, difArb, fc.constantFrom("ai", "rule") as fc.Arbitrary<"ai" | "rule">, (s, dif, source) => {
        const v = effortValue(task(0, { ...s, dif, source }));
        const p = Rational.from(v.prior as string);
        expect(p.ge(Rational.of(1, 4)) && p.le(4)).toBe(true);
      }),
      RUNS,
    );
  });
});

describe("project contribution (26.1)", () => {
  it("shares sum to exactly 1 and percents to 100; expected shares too", () => {
    fc.assert(
      fc.property(fc.array(specArb, { minLength: 1, maxLength: 25 }), (specs) => {
        const res = contribution(specs.map((s, i) => task(i, s)));
        let share = Rational.ZERO;
        let pct = 0;
        let exp = Rational.ZERO;
        let epct = 0;
        for (const p of res.people) {
          if (p.share !== null) share = share.add(Rational.from(p.share));
          pct += p.percent ?? 0;
          if (p.expected_share !== null) exp = exp.add(Rational.from(p.expected_share));
          epct += p.expected_percent ?? 0;
        }
        if (res.available) {
          expect(share.eq(1)).toBe(true);
          expect(pct).toBe(100);
        }
        if (res.totals.planned_cu > 0) {
          expect(exp.eq(1)).toBe(true);
          expect(epct).toBe(100);
        }
      }),
      RUNS,
    );
  });

  it("is invariant to the order of tasks and events", () => {
    fc.assert(
      fc.property(fc.array(specArb, { minLength: 1, maxLength: 20 }), fc.array(fc.nat(), { minLength: 1 }), (specs, keys) => {
        const tasks = specs.map((s, i) => task(i, s));
        const events: TaskEvent[] = tasks.map((t) => ({
          task_id: t.id,
          type: "status",
          from: "in_review",
          to: "in_progress",
          at: "2026-03-03T10:00:00Z",
          date: "2026-03-03",
          actor_id: "lead",
        }));
        const a = contribution(tasks, events);
        const b = contribution(permute(tasks, keys), permute(events, keys));
        expect(b).toStrictEqual(a);
      }),
      RUNS,
    );
  });

  it("does not reward a person for being uniformly slower (their own pace absorbs it)", () => {
    fc.assert(
      fc.property(fc.array(specArb, { minLength: 1, maxLength: 20 }), fc.array(difArb, { minLength: 5, maxLength: 8 }), fc.integer({ min: 2, max: 3 }), (specs, difs, k) => {
        // u1 always has at least 5 solo, rated, finished tasks, so u1 has a pace and time is used.
        const all = [...difs.map((dif, i): Spec => ({ ...(specs[i % specs.length] as Spec), dif, who: [0], done: true })), ...specs];
        const tasks = all.map((s, i) => task(i, s));
        const slow = all.map((s, i) => task(i, s, { u1: k }));
        const a = contribution(tasks).people.find((p) => p.person_id === "u1");
        const b = contribution(slow).people.find((p) => p.person_id === "u1");
        expect(b?.earned_cu).toBe(a?.earned_cu);
      }),
      RUNS,
    );
  });

  it("gives an unlinked-code bonus of at most 1/16 of what the person earned", () => {
    fc.assert(
      fc.property(fc.array(specArb, { minLength: 5, maxLength: 20 }), codeArb, (specs, code) => {
        const tasks = specs.map((s, i) => task(i, s));
        const res = projectContribution({
          project: { id: "p1", tasks, events: [], code_unlinked: { u1: code, u9: code } },
          as_of: "2026-04-30",
          as_of_at: "2026-04-30T12:00:00Z",
          calendar: EVERY_DAY,
        });
        for (const p of res.people) {
          const base = p.earned_cu - p.unlinked_code_bonus_cu;
          expect(16 * p.unlinked_code_bonus_cu).toBeLessThanOrEqual(base + 8);
          if (base === 0) expect(p.unlinked_code_bonus_cu).toBe(0);
        }
      }),
      RUNS,
    );
  });
});

describe("organisation board (26.4)", () => {
  it("keeps scores, components and intervals in range and ranks consistent with scores", () => {
    fc.assert(
      fc.property(fc.array(specArb, { minLength: 10, maxLength: 40 }), fc.array(fc.nat(), { minLength: 1 }), (specs, keys) => {
        const tasks = specs.map((s, i) => ({ ...task(i, s), due_date: addCalendarDays(S0, (i * 7) % 28) }));
        const inp = {
          period: { start: "2026-03-01", end: "2026-03-31" },
          as_of: "2026-04-02",
          as_of_at: "2026-04-02T12:00:00Z",
          calendar: EVERY_DAY,
          projects: [{ id: "p1", tasks, events: [] }],
          people: PEOPLE.map((id) => ({ id })),
          category_families: { build: "engineering", design: "design" },
          min_tasks: 2,
          draws: 20,
        };
        const res = orgLeaderboard(inp);
        const again = orgLeaderboard({ ...inp, people: permute(inp.people, keys), projects: [{ id: "p1", tasks: permute(tasks, keys), events: [] }] });
        expect(again).toStrictEqual(res);
        for (const row of res.rows) {
          if (!row.eligible) continue;
          const s = Rational.from(row.score_0_100 as string);
          expect(s.ge(0) && s.le(100)).toBe(true);
          for (const v of Object.values(row.components)) if (v !== null) expect(Rational.from(v).le(100)).toBe(true);
          expect((row.interval_80.lo_display as number) <= (row.score_display as number)).toBe(true);
          expect((row.interval_80.hi_display as number) >= (row.score_display as number)).toBe(true);
          const higher = res.rows.filter((q) => q.eligible && Rational.from(q.score_0_100 as string).gt(s)).length;
          expect(row.rank).toBe(1 + higher);
        }
      }),
      { numRuns: 40 },
    );
  });
});
