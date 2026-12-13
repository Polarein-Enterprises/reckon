/**
 * Load properties (MATH_SPEC.md section 17). The golden cases `load_*` pin exact values; these check the
 * definition's structure on random input: consistency with the per-project load, max not sum, order invariance,
 * completing work never raises load, and points never compared across projects (scale-free).
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { AS_OF, CALENDAR, START, buildTasks, taskSpec } from "./arbitraries";
import { Rational, combineLoads, personLoad, projectLoad } from "../src/index";
import type { ProjectInput, TaskInput } from "../src/index";

const RUNS = { numRuns: 200 };
const PEOPLE = ["u1", "u2", "u3"] as const;

const projectWithAssignees = (pid: string) =>
  fc
    .record({
      specs: fc.array(taskSpec, { maxLength: 14 }),
      who: fc.array(fc.subarray([...PEOPLE]), { minLength: 14, maxLength: 14 }),
      start: fc.constantFrom<string | null>(START, "2026-01-26", "2026-02-09", null),
    })
    .map(({ specs, who, start }): ProjectInput => ({
      schema: "reckon.project.v1",
      as_of: AS_OF,
      project: { id: pid, start_date: start, target_date: null, progress_method: "effort" },
      calendar: CALENDAR,
      tasks: buildTasks(specs).map((t, i): TaskInput => ({ ...t, assignees: [...(who[i] ?? [])] })),
    }));

const workspaceArb = fc.integer({ min: 1, max: 4 }).chain((n) => fc.tuple(...Array.from({ length: n }, (_, j) => projectWithAssignees(`p${j}`))));
const days = (x: string | null) => (x === null ? null : Rational.from(x));

describe("load (section 17)", () => {
  it("one project: the workspace load is that project's load", () => {
    fc.assert(
      fc.property(projectWithAssignees("p0"), fc.constantFrom(...PEOPLE), (p, u) => {
        const ws = personLoad({ person_id: u, projects: [p] });
        const one = projectLoad(p, u);
        expect([ws.days, ws.display, ws.text]).toEqual([one.days, one.display, one.text]);
      }),
      RUNS,
    );
  });

  it("is the largest paced project load (never a sum) and does not depend on project or task order", () => {
    fc.assert(
      fc.property(workspaceArb, fc.constantFrom(...PEOPLE), (projects, u) => {
        const ws = personLoad({ person_id: u, projects });
        const paced = ws.projects.filter((p) => p.days !== null && Rational.from(p.open_c).gt(0)).map((p) => Rational.from(p.days as string));
        if (paced.length > 0) {
          const max = paced.reduce((a, b) => (b.gt(a) ? b : a));
          expect(days(ws.days)?.eq(max)).toBe(true);
          for (const x of paced) expect(x.le(days(ws.days) as Rational)).toBe(true);
        }
        const reversed = [...projects].reverse().map((p) => ({ ...p, tasks: [...(p.tasks ?? [])].reverse() }));
        expect(personLoad({ person_id: u, projects: reversed })).toEqual(ws);
        const { person_id: _id, ...combined } = ws;
        expect(combineLoads(projects.map((p) => projectLoad(p, u)).reverse())).toEqual(combined);
      }),
      RUNS,
    );
  });

  it("completing an open item in a paced project today never raises that project's or the workspace load", () => {
    fc.assert(
      fc.property(workspaceArb, fc.constantFrom(...PEOPLE), fc.nat(), (projects, u, pick) => {
        const before = personLoad({ person_id: u, projects });
        const paced = projects.filter((p) => {
          const l = projectLoad(p, u);
          return l.days !== null && Rational.from(l.open_c).gt(0);
        });
        if (paced.length === 0) return;
        const target = paced[pick % paced.length] as ProjectInput;
        const t = (target.tasks ?? []).find((x) => (x.parent_id ?? null) === null && x.status !== "done" && x.status !== "cancelled" && (x.assignees ?? []).includes(u));
        if (!t) return;
        const done: ProjectInput = {
          ...target,
          tasks: (target.tasks ?? []).map((x) => (x.id === t.id ? { ...x, status: "done", completed_at: `${AS_OF}T17:00:00Z`, completed_date: AS_OF } : x)),
        };
        const pBefore = projectLoad(target, u);
        const pAfter = projectLoad(done, u);
        expect(pAfter.days).not.toBeNull();
        expect(Rational.from(pAfter.days as string).le(Rational.from(pBefore.days as string))).toBe(true);
        const after = personLoad({ person_id: u, projects: projects.map((p) => (p === target ? done : p)) });
        if (after.days === null) {
          // The finished item was the last paced open work; what is left has no pace, so the load is unknown, not larger.
          expect(Rational.from(pAfter.open_c).isZero()).toBe(true);
          expect(after.unpaced_projects).toBeGreaterThan(0);
          expect(after.projects_with_open_work).toBe(after.unpaced_projects);
        } else {
          expect(Rational.from(after.days).le(Rational.from(before.days as string))).toBe(true);
        }
      }),
      RUNS,
    );
  });

  it("is scale-free: multiplying one project's points by k changes nothing (points are never compared across projects)", () => {
    fc.assert(
      fc.property(workspaceArb, fc.constantFrom(...PEOPLE), fc.integer({ min: 2, max: 9 }), (projects, u, k) => {
        // Estimate everything first, so median imputation (which rounds) is not involved.
        const est = projects.map((p) => ({ ...p, tasks: (p.tasks ?? []).map((t) => ({ ...t, points_c: t.points_c ?? 100 })) }));
        const base = personLoad({ person_id: u, projects: est });
        const scaled = est.map((p, j) => (j === 0 ? { ...p, tasks: (p.tasks ?? []).map((t) => ({ ...t, points_c: (t.points_c as number) * k })) } : p));
        const got = personLoad({ person_id: u, projects: scaled });
        expect([got.days, got.display, got.text, got.binding_project_id]).toEqual([base.days, base.display, base.text, base.binding_project_id]);
      }),
      RUNS,
    );
  });

  it("a project with nothing assigned to the person changes nothing", () => {
    fc.assert(
      fc.property(workspaceArb, fc.constantFrom(...PEOPLE), (projects, u) => {
        const base = personLoad({ person_id: u, projects });
        const empty: ProjectInput = { ...(projects[0] as ProjectInput), project: { id: "p_empty", start_date: START, target_date: null, progress_method: "effort" }, tasks: [] };
        const got = personLoad({ person_id: u, projects: [...projects, empty] });
        expect([got.days, got.display, got.text, got.binding_project_id, got.unpaced_projects]).toEqual([base.days, base.display, base.text, base.binding_project_id, base.unpaced_projects]);
      }),
      RUNS,
    );
  });

  it("rejects duplicate project ids", () => {
    const p: ProjectInput = { schema: "reckon.project.v1", as_of: AS_OF, project: { id: "p1", start_date: START, target_date: null, progress_method: "effort" }, calendar: CALENDAR, tasks: [] };
    expect(() => personLoad({ person_id: "u1", projects: [p, p] })).toThrow(/duplicate/);
  });
});
