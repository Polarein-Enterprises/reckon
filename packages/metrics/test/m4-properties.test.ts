/**
 * Property tests for MATH_SPEC.md sections 12.1 and 18-20 (score interval, shrinkage, person signals, task and
 * milestone forecasts, change points, team distribution).
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { AS_OF, CALENDAR, buildTasks, permute, projectArb, taskSpec } from "./arbitraries";
import {
  Rational,
  changePoints,
  criticalPath,
  flowEfficiency,
  kmConditional,
  leaderboard,
  milestoneForecast,
  scoreControlChart,
  scoreInterval,
  scorePerson,
  workConcentration,
  workloadBalance,
} from "../src/index";
import type { ProjectInput, Size, TaskInput } from "../src/index";
import type { TaskSpec } from "./arbitraries";

const RUNS = { numRuns: 120 };

/** Busier than projectArb: 10-40 top-level tasks, about 60% done with a start date, so history-based rules apply. */
const denseProjectArb = fc
  .record({
    rows: fc.array(fc.record({ spec: taskSpec, done: fc.integer({ min: 0, max: 9 }), start: fc.integer({ min: 0, max: 10 }) }), { minLength: 10, maxLength: 40 }),
    base: projectArb,
  })
  .map(({ rows, base }): ProjectInput => ({
    ...base,
    settings: { mc: { runs: 120 } },
    tasks: buildTasks(
      rows.map((r) => ({
        ...r.spec,
        parent: null,
        status: r.done < 6 ? ("done" as const) : r.spec.status === "done" ? ("in_progress" as const) : r.spec.status,
        started: r.spec.started ?? r.start,
      })),
    ),
  }));
const R = (s: string | null): Rational => Rational.from(s as string);

const scoreTasksArb = fc.array(
  fc.record({ spec: taskSpec, size: fc.constantFrom<Size>("XS", "S", "M", "L", "XL"), two: fc.boolean() }),
  { minLength: 3, maxLength: 30 },
);

function scoreInput(rows: { spec: TaskSpec; size: Size; two: boolean }[]) {
  const tasks = buildTasks(rows.map((r) => ({ ...r.spec, points: null, parent: null }))).map((t, i): TaskInput => ({
    ...t,
    size: (rows[i] as (typeof rows)[number]).size,
    assignees: (rows[i] as (typeof rows)[number]).two ? ["u1", "u2"] : ["u1"],
  }));
  return {
    person_id: "u1",
    period: { start: "2026-01-01", end: "2026-01-31" },
    as_of: AS_OF,
    as_of_at: `${AS_OF}T18:00:00Z`,
    calendar: CALENDAR,
    projects: [{ id: "p1", owner_id: "lead", tasks, events: [] }],
    collaboration: { reviews_for_others: 1, checkins_expected: 2, checkins_on_time: 1 },
  };
}

describe("score interval (18.1)", () => {
  it("never changes the score, contains it, stays in 0..100 and is deterministic", () => {
    fc.assert(
      fc.property(scoreTasksArb, fc.integer({ min: 1, max: 60 }), (rows, draws) => {
        const inp = scoreInput(rows);
        const s = scorePerson(inp);
        const a = scoreInterval({ ...inp, draws });
        expect(a.score).toBe(s.score);
        expect(scoreInterval({ ...inp, draws })).toStrictEqual(a);
        if (!a.available) return;
        const lo = R(a.lo);
        const hi = R(a.hi);
        expect(lo.le(hi) && lo.ge(0) && hi.le(100)).toBe(true);
        expect((a.lo_display as number) <= (a.score_display as number)).toBe(true);
        expect((a.hi_display as number) >= (a.score_display as number)).toBe(true);
      }),
      RUNS,
    );
  });
});

describe("leaderboard shrinkage (12.1)", () => {
  const rateArb = fc.record({ den: fc.integer({ min: 1, max: 4000 }), share: fc.integer({ min: 0, max: 1000 }) });
  const personArb = fc.record({ rates: fc.array(rateArb, { minLength: 3, maxLength: 3 }), ea: fc.integer({ min: 0, max: 100 }) });
  it("each shrunk rate lies between the person's raw rate and the team rate; order does not matter", () => {
    fc.assert(
      fc.property(fc.array(personArb, { minLength: 1, maxLength: 12 }), fc.array(fc.nat(), { minLength: 1, maxLength: 20 }), (ps, keys) => {
        const comps = ["delivery", "reliability", "quality"] as const;
        const people = ps.map((p, i) => {
          const rates: Record<string, { num_cu: number; den_cu: number }> = {};
          const components: Record<string, string | null> = { estimate_accuracy: `${p.ea}/1`, collaboration: "50/1" };
          comps.forEach((c, k) => {
            const r = p.rates[k] as { den: number; share: number };
            const num = Math.floor((r.den * r.share) / 1000);
            rates[c] = { num_cu: num, den_cu: r.den };
            components[c] = `${100 * num}/${r.den}`;
          });
          return { id: `u${String(i).padStart(2, "0")}`, tasks_counted: 6, components, rates };
        });
        const res = leaderboard({ people });
        expect(leaderboard({ people: permute(people, keys) })).toStrictEqual(res);
        const plain = leaderboard({ people, shrinkage: false });
        for (const c of comps) {
          const info = res.shrinkage[c];
          expect(info.applied).toBe(true);
          const team = R(info.team_rate).mul(100);
          for (const row of res.rows) {
            const raw = R((people.find((p) => p.id === row.person_id) as (typeof people)[number]).components[c] as string);
            const shrunk = R(row.component_values[c] as string);
            const lo = raw.lt(team) ? raw : team;
            const hi = raw.lt(team) ? team : raw;
            expect(shrunk.ge(lo) && shrunk.le(hi)).toBe(true);
          }
          expect(R(info.prior_units).ge(3)).toBe(true);
        }
        for (const row of plain.rows) {
          const p = people.find((q) => q.id === row.person_id) as (typeof people)[number];
          for (const c of comps) expect(row.component_values[c]).toBe(R(p.components[c] as string).toString());
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe("flow efficiency (18.4)", () => {
  it("active + blocked + review + other days equal the cycle days, per task and in total", () => {
    const evArb = fc.array(
      fc.record({ day: fc.integer({ min: 0, max: 39 }), to: fc.constantFrom("in_progress", "blocked", "in_review", "todo", "done") }),
      { maxLength: 6 },
    );
    fc.assert(
      fc.property(fc.array(fc.record({ spec: taskSpec, evs: evArb }), { maxLength: 25 }), (rows) => {
        const tasks = buildTasks(rows.map((r) => ({ ...r.spec, status: "done" as const, parent: null }))).map((t) => ({ ...t, assignees: ["u1"] }));
        const events = rows.flatMap((r, i) => {
          const t = tasks[i] as TaskInput;
          const sorted = [...r.evs].sort((a, b) => a.day - b.day);
          let from = "todo";
          return sorted.map((e, k) => {
            const date = new Date(Date.parse("2026-01-05T00:00:00Z") + e.day * 86_400_000).toISOString().slice(0, 10);
            const ev = { task_id: t.id, type: "status" as const, from, to: e.to, at: `${date}T1${k}:00:00Z`, date, actor_id: "u1", actor_role: "member" as const };
            from = e.to;
            return ev;
          });
        });
        events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
        const r = flowEfficiency({
          as_of: AS_OF,
          calendar: CALENDAR,
          subject: { person_id: "u1" },
          projects: [{ id: "p1", tasks, events: events.filter((e) => e.date <= AS_OF) }],
        });
        let total = 0;
        for (const x of r.rows) {
          expect(x.active_days + x.blocked_days + x.review_days + x.other_days).toBe(x.cycle_days);
          total += x.cycle_days;
        }
        expect(r.totals.cycle_days).toBe(total);
        if (r.available) expect(R(r.efficiency).ge(0) && R(r.efficiency).le(1)).toBe(true);
      }),
      RUNS,
    );
  });
});

describe("control chart (18.5)", () => {
  it("adding a constant to every month moves the centre and limits by that constant and keeps the verdict", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 20, max: 60 }), { minLength: 0, maxLength: 30 }), fc.integer({ min: 1, max: 30 }), (vals, c) => {
        const pts = (shift: number) =>
          vals.map((v, i) => ({ period: `${2020 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`, value: `${v + shift}/1` }));
        const a = scoreControlChart({ points: pts(0) });
        const b = scoreControlChart({ points: pts(c) });
        expect(b.verdict).toBe(a.verdict);
        expect(b.direction).toBe(a.direction);
        expect(b.rule_1).toBe(a.rule_1);
        expect(b.rule_4).toBe(a.rule_4);
        if (a.available) {
          expect(R(b.centre).sub(R(a.centre)).eq(c)).toBe(true);
          expect(R(b.upper_limit).sub(R(a.upper_limit)).eq(c)).toBe(true);
          expect(b.mean_moving_range).toBe(a.mean_moving_range);
        }
      }),
      { numRuns: 300 },
    );
  });
});

describe("task chance (19.1)", () => {
  it("the Kaplan-Meier chance is in [0, 1] and never falls as the horizon grows", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 40 }), { minLength: 1, maxLength: 40 }),
        fc.array(fc.integer({ min: 0, max: 40 }), { maxLength: 15 }),
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 0, max: 20 }),
        (done, open, age, h1, extra) => {
          const s = { done, open };
          const a = kmConditional(s, age, h1);
          const b = kmConditional(s, age, h1 + extra);
          expect(a.p.ge(0) && a.p.le(1)).toBe(true);
          expect(b.p.ge(a.p)).toBe(true);
          expect(a.v.ge(0)).toBe(true);
        },
      ),
      { numRuns: 400 },
    );
  });
});

describe("milestone forecast (19.3)", () => {
  it("P50 <= P85 <= P95 per milestone, and P85 = ceil(milestone factor x raw P85)", () => {
    fc.assert(
      fc.property(fc.oneof(projectArb, denseProjectArb), (input) => {
        const r = milestoneForecast({ ...input, settings: { mc: { runs: 120 } } });
        for (const m of r.milestones) {
          if (m.status !== "forecast" || m.p50_days === null) continue;
          expect(m.p50_days <= (m.p85_days ?? Infinity) && (m.p85_days ?? 0) <= (m.p95_days ?? Infinity)).toBe(true);
          if (m.p85_days_raw !== null) {
            expect(m.p85_days).toBe(Number(R(r.calibration_factor as string).mul(m.p85_days_raw).ceil()));
          }
        }
      }),
      { numRuns: 60 },
    );
  });
});

describe("change points (20 via 19.5)", () => {
  it("segments tile the series, respect the minimum length and are deterministic; constant series has none", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 9 }), { maxLength: 80 }), fc.integer({ min: 1, max: 8 }), fc.integer({ min: 0, max: 6 }), (counts, m, k) => {
        const r = changePoints({ counts, min_segment: m });
        expect(changePoints({ counts, min_segment: m })).toStrictEqual(r);
        let at = 0;
        for (const s of r.segments) {
          expect(s.start).toBe(at);
          expect(s.end - s.start >= m || r.segments.length === 1).toBe(true);
          at = s.end;
        }
        expect(at).toBe(counts.length);
        expect(changePoints({ counts: counts.map(() => k), min_segment: m }).change_points).toStrictEqual([]);
      }),
      { numRuns: 300 },
    );
  });
});

describe("workload balance (20.1)", () => {
  it("Gini is in [0, (n-1)/n], 0 for equal loads, and invariant to order and to scaling", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 500 }), { minLength: 3, maxLength: 20 }), fc.integer({ min: 1, max: 9 }), fc.array(fc.nat(), { minLength: 1 }), (xs, s, keys) => {
        const ppl = (k: number) => xs.map((x, i) => ({ person_id: `u${String(i).padStart(2, "0")}`, load_days: `${x * k}/7` }));
        const a = workloadBalance({ people: ppl(1) });
        const g = R(a.gini);
        expect(g.ge(0) && g.le(R(a.max_possible))).toBe(true);
        expect(workloadBalance({ people: permute(ppl(1), keys) })).toStrictEqual(a);
        expect(workloadBalance({ people: ppl(s) }).gini).toBe(a.gini);
        expect(workloadBalance({ people: xs.map((_, i) => ({ person_id: `u${i}`, load_days: "5/1" })) }).gini).toBe("0/1");
      }),
      { numRuns: 300 },
    );
  });
});

describe("work concentration (20.2)", () => {
  it("1/n <= HHI <= 1, shares sum to 1 and 1 <= bus factor <= people", () => {
    const PEOPLE = ["a", "b", "c", "d", "e"];
    fc.assert(
      fc.property(denseProjectArb, fc.array(fc.subarray(PEOPLE, { minLength: 0 }), { minLength: 40, maxLength: 40 }), (input, who) => {
        const tasks = (input.tasks ?? []).map((t, i) => ({ ...t, assignees: who[i] ?? [] }));
        const r = workConcentration({ project: { ...input, tasks } });
        if (r.people.length > 0) {
          let sum = Rational.ZERO;
          for (const p of r.people) sum = sum.add(R(p.share));
          expect(sum.eq(1)).toBe(true);
        }
        if (!r.available) return;
        const h = R(r.hhi);
        expect(h.ge(Rational.of(1, r.people.length)) && h.le(1)).toBe(true);
        expect((r.bus_factor as number) >= 1 && (r.bus_factor as number) <= r.people.length).toBe(true);
      }),
      RUNS,
    );
  });
});

describe("critical path (20.3)", () => {
  it("slack >= 0, critical tasks have zero slack, the chain follows edges and spans the length", () => {
    fc.assert(
      fc.property(denseProjectArb, fc.array(fc.tuple(fc.nat(39), fc.nat(39)), { maxLength: 40 }), (input: ProjectInput, pairs) => {
        const ids = (input.tasks ?? []).map((t) => t.id);
        if (ids.length < 2) return;
        // acyclic: the later id depends on the earlier one
        const deps = pairs
          .map(([a, b]) => [a % ids.length, b % ids.length] as const)
          .filter(([a, b]) => a !== b)
          .map(([a, b]) => ({ task_id: ids[Math.max(a, b)] as string, depends_on_task_id: ids[Math.min(a, b)] as string }));
        const r = criticalPath({ ...input, dependencies: deps });
        expect(r.reason).not.toBe("cycle");
        if (!r.available) return;
        const byId = new Map(r.tasks.map((t) => [t.task_id, t]));
        for (const t of r.tasks) expect(R(t.slack_days).ge(0)).toBe(true);
        for (const id of r.critical_task_ids) expect(R((byId.get(id) as (typeof r.tasks)[number]).slack_days).isZero()).toBe(true);
        let len = Rational.ZERO;
        for (const id of r.chain) len = len.add(R((byId.get(id) as (typeof r.tasks)[number]).duration_days));
        expect(len.eq(R(r.length_days))).toBe(true);
        const edge = new Set(deps.map((e) => `${e.depends_on_task_id}>${e.task_id}`));
        for (let i = 1; i < r.chain.length; i++) expect(edge.has(`${r.chain[i - 1]}>${r.chain[i]}`)).toBe(true);
      }),
      RUNS,
    );
  });
});
