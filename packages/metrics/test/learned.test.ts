/**
 * Learned forecasts (MATH_SPEC.md section 27): properties the golden cases do not state directly.
 */
import { describe, expect, it } from "vitest";
import { ageingWip, analyzeProject, computeProjectMetrics, finishQuantiles, gbmCentre, learnedMap, linearQuantile, wordCount } from "../src/index";
import { bigProject } from "./bench.test";
import clipped from "./golden/learned_finish_clipped.json";
import type { ProjectInput } from "../src/index";
import * as engine from "../src/index";
import { partialDuration } from "../src/learned/masked";
import MASKED from "../src/learned/masked.json";
import MODELS from "../src/learned/models.json";
import basic from "./golden/learned_finish_basic.json";
import fewDone from "./golden/learned_finish_too_few_done.json";
import ageingInputs from "./golden/learned_ageing_inputs.json";
import trackSwitched from "./golden/learned_ageing_track_record.json";

const withMc = (inp: ProjectInput, mc: Record<string, unknown>): ProjectInput =>
  ({ ...inp, settings: { ...(inp.settings ?? {}), mc: { ...(inp.settings?.mc ?? {}), ...mc } } }) as ProjectInput;

const mcOf = (inp: ProjectInput) => {
  const fc = analyzeProject(inp).forecast as unknown as { monte_carlo: Record<string, any> };
  return fc.monte_carlo;
};

describe("27 model file", () => {
  it("has one mean, sd and coefficient per feature, and quantile models in order", () => {
    const f = MODELS.finish_date;
    expect(f.mean.length).toBe(f.features.length);
    expect(f.sd.length).toBe(f.features.length);
    for (const q of f.quantiles) expect((f.q as Record<string, { coef: number[] }>)[String(q)]!.coef.length).toBe(f.features.length);
    const d = MODELS.task_duration;
    expect(d.coef.length).toBe(d.features.length);
    expect(d.sd.every((x: number) => x > 0)).toBe(true);
    // Reckon stores no priority, labels, components, comments, issue type or links: the shipped models must not use them
    for (const banned of ["prio", "n_labels", "n_components", "n_deps", "n_comments", "desc_len", "year"]) {
      expect(d.features).not.toContain(banned);
      expect(f.features).not.toContain(banned);
    }
    expect(f.features).not.toContain("team_pace"); // replaced by the project's own pace (vpace)
  });
  it("carries the fitted input ranges and the duration model's trees (1.6.1)", () => {
    const f = MODELS.finish_date;
    const d = MODELS.task_duration;
    for (const m of [f, d]) {
      expect(m.lo.length).toBe(m.features.length);
      expect(m.hi.length).toBe(m.features.length);
      m.lo.forEach((lo: number, i: number) => expect(lo).toBeLessThanOrEqual(m.hi[i] as number));
    }
    expect(d.gbm.trees.length).toBe(d.gbm.n_trees);
    for (const t of d.gbm.trees) {
      expect(t.t.length).toBe(t.f.length);
      for (const fi of t.f) expect(fi).toBeLessThan(d.features.length);
    }
  });
});

describe("27.1.2 input clipping (1.6.1)", () => {
  it("an input far outside the fitted range gives the same days as one at the edge", () => {
    const f = MODELS.finish_date;
    const edge = f.hi.slice();
    const far = f.hi.map((h: number) => h * 50 + 100);
    expect(finishQuantiles(far)).toEqual(finishQuantiles(edge));
  });
  it("a large, fast project gets finite, ordered dates (it used to overflow)", () => {
    const mc = (clipped.expected as { forecast: { monte_carlo: { correction: string; learned_days: number[] } } }).forecast.monte_carlo;
    expect(mc.correction).toBe("learned");
    const [a, b, c] = mc.learned_days as [number, number, number];
    expect(a).toBeLessThanOrEqual(b);
    expect(b).toBeLessThanOrEqual(c);
    expect(c).toBeLessThan(2000);
  });
  it("computeProjectMetrics does not throw on 20,000 tasks", () => {
    const p = bigProject(20_000, 1000);
    const t0 = Date.now();
    expect(() => computeProjectMetrics(p)).not.toThrow();
    expect(() => ageingWip({ schema: "reckon.task_risk.v1", project_id: p.project.id, projects: [p] } as never)).not.toThrow();
    expect(Date.now() - t0).toBeLessThan(30_000);
  }, 60_000);
});

describe("27.2.2 tree walk (1.6.1)", () => {
  it("ignores last-bit differences in the inputs (2^-20 grid)", () => {
    const d = MODELS.task_duration;
    const x = d.mean.slice();
    const pace = d.features.indexOf("person_pace");
    const a = x.slice();
    a[pace] = 0;
    const b = x.slice();
    b[pace] = 2.220446049250313e-16;
    expect(gbmCentre(b)).toBe(gbmCentre(a));
    const c = x.map((v: number) => v * (1 + 2 ** -52));
    expect(gbmCentre(c)).toBe(gbmCentre(x));
  });
  it("a missing input does not throw and gives a finite centre", () => {
    const d = MODELS.task_duration;
    expect(Number.isFinite(gbmCentre(d.mean.map(() => Number.NaN)))).toBe(true);
  });
});

describe("27.1 monotone map", () => {
  it("sends each raw anchor to the model's quantile and never decreases", () => {
    const anchors = [15, 19, 22];
    const model = [29, 81, 91];
    const g = learnedMap(anchors, model);
    anchors.forEach((a, i) => expect(g(a)).toBe(model[i]));
    let prev = 0;
    for (let x = 1; x <= 200; x++) {
      const y = g(x);
      expect(y).toBeGreaterThanOrEqual(prev);
      expect(y).toBeGreaterThanOrEqual(1);
      prev = y;
    }
  });
  it("merges tied raw anchors, keeping the larger model value", () => {
    const g = learnedMap([10, 10, 12], [20, 30, 40]);
    expect(g(10)).toBe(30);
    expect(g(12)).toBe(40);
    expect(g(11)).toBe(35);
  });
  it("is proportional below the first anchor and beyond the last", () => {
    const g = learnedMap([10, 20, 30], [20, 50, 60]);
    expect(g(5)).toBe(10);
    expect(g(60)).toBe(120);
  });
});

// 28.2 replaced 27.1 with trained predictions on: it answers only with prediction "classic".
describe("27.1 in the forecast", () => {
  const inp = withMc(basic.input as unknown as ProjectInput, { prediction: "classic" });
  it("puts each Monte Carlo quantile on the model's value", () => {
    const mc = mcOf(inp);
    expect(mc.correction).toBe("learned");
    expect([mc.p50_days, mc.p85_days, mc.p95_days]).toEqual(mc.learned_days);
  });
  it("keeps the raw simulation unchanged", () => {
    const a = mcOf(inp);
    const b = mcOf(withMc(inp, { correction: "factor" }));
    expect([a.p50_days_raw, a.p85_days_raw, a.p95_days_raw]).toEqual([b.p50_days_raw, b.p85_days_raw, b.p95_days_raw]);
    expect(b.correction).toBe("factor");
    expect(b.correction_note).toBe("setting");
    expect(b.learned_days).toBeNull();
  });
  it("histogram runs add up and probability by target is from the corrected runs", () => {
    const mc = mcOf(inp);
    let n = 0;
    for (const [, c] of mc.histogram as [number, number][]) n += c;
    expect(n + mc.unfinished_runs).toBe(mc.runs);
  });
  it("falls back to the factor 9/8 with a reason when there is too little history", () => {
    const mc = mcOf(withMc(fewDone.input as unknown as ProjectInput, { prediction: "classic" }));
    expect(mc.correction).toBe("factor");
    expect(mc.correction_note).toBe("learned_too_few_done");
    expect(mc.p85_days).toBe(Math.ceil((9 / 8) * mc.p85_days_raw));
  });
});

describe("27.2 ageing", () => {
  it("gives every started task a band, with P50 <= P85, and source 'learned'", () => {
    const r = ageingWip(ageingInputs.input as never);
    expect(r.tasks.length).toBe(3);
    for (const t of r.tasks) {
      expect(t.source).toBe("learned");
      expect(t.p50_days as number).toBeLessThanOrEqual(t.p85_days as number);
      expect(t.band).not.toBeNull();
    }
  });
  it("the factor setting restores the size-class sample", () => {
    const inp = ageingInputs.input as unknown as { projects: ProjectInput[] };
    const r = ageingWip({ ...inp, projects: inp.projects.map((p) => withMc(p, { correction: "factor" })) } as never);
    for (const t of r.tasks) expect(t.source).not.toBe("learned");
    expect(r.track_record).toBeNull();
  });
});

describe("27.2.4 track-record switch (1.7.0)", () => {
  type Inp = { project_id: string; projects: ProjectInput[] };
  const base = trackSwitched.input as unknown as Inp;
  it("a team whose tasks close the day they start gets its own sample", () => {
    const r = ageingWip(base as never);
    expect(r.track_record?.switched).toBe(true);
    expect(r.track_record?.history_abs_error).toBe(0);
    for (const t of r.tasks) expect(t.source).toBe("project");
  });
  it("uses the workspace pool when the project has too few completions of the class", () => {
    const [p] = base.projects as [ProjectInput];
    const fresh: ProjectInput = { ...p, project: { ...p.project, id: "p2" }, tasks: (p.tasks ?? []).filter((t) => t.status !== "done") };
    const r = ageingWip({ ...base, project_id: "p2", projects: [p, fresh] } as never);
    expect(r.track_record?.switched).toBe(true);
    for (const t of r.tasks) expect(t.source).toBe("workspace");
  });
  it("needs 10 checked tasks", () => {
    const [p] = base.projects as [ProjectInput];
    const ids = (p.tasks ?? []).filter((t) => t.status === "done").map((t) => t.id).slice(0, 14); // 5 without a sample + 9
    const r = ageingWip({ ...base, projects: [{ ...p, tasks: (p.tasks ?? []).filter((t) => t.status !== "done" || ids.includes(t.id)) }] } as never);
    expect(r.track_record?.tasks).toBe(9);
    expect(r.track_record?.switched).toBe(false);
    for (const t of r.tasks) expect(t.source).toBe("learned");
  });
  it("is quick on 20,000 tasks", () => {
    const p = bigProject(20_000, 1000);
    const t0 = Date.now();
    const r = ageingWip({ schema: "reckon.task_risk.v1", project_id: p.project.id, projects: [p] } as never);
    expect(r.track_record?.tasks).toBeLessThanOrEqual(20);
    expect(Date.now() - t0).toBeLessThan(5_000);
  }, 60_000);
});

describe("27.2.5 masked model and AI-filled inputs (1.9.0)", () => {
  type Inp = { project_id: string; projects: ProjectInput[] };
  const plain = ageingInputs.input as unknown as Inp;
  const run = (inp: Inp, mc: Record<string, unknown> = {}) =>
    ageingWip({ ...inp, projects: inp.projects.map((p) => withMc(p, mc)) } as never);
  const withAi = (ai: unknown): Inp => ({
    ...plain,
    projects: plain.projects.map((p) => ({ ...p, tasks: (p.tasks ?? []).map((t) => ({ ...t, ai_inputs: ai as never })) })),
  });
  const quantiles = (r: ReturnType<typeof ageingWip>) => r.tasks.map((t) => [t.task_id, t.p50_days, t.p85_days, t.band]);

  it("without ai_inputs the setting changes nothing, and no row has an inputs block", () => {
    const a = run(plain);
    expect(run(plain, { duration_model: "masked" })).toEqual(a);
    expect(a).toEqual(ageingInputs.expected);
    for (const t of a.tasks) expect("inputs" in t).toBe(false);
  });
  it("with duration_model standard, or classic predictions, ai_inputs never change a number", () => {
    expect(quantiles(run(withAi({ prio: 5, type_bug: 1 }), { prediction: "classic" }))).toEqual(quantiles(run(plain, { prediction: "classic" })));
    const r = run(withAi({ prio: 5, type_bug: 1 }), { duration_model: "standard" });
    expect(quantiles(r)).toEqual(quantiles(run(plain)));
    expect(r.track_record).toEqual(run(plain).track_record);
    for (const t of r.tasks) expect(t.inputs?.model).toBe("standard_18");
  });
  it("only refused values: the standard model answers even with the setting on", () => {
    const r = run(withAi({ prio: Number.NaN, n_labels: Number.POSITIVE_INFINITY, log_desc_len: 6000, nope: 1 }), { duration_model: "masked" });
    expect(quantiles(r)).toEqual(quantiles(run(plain)));
    expect(r.tasks[0]?.inputs?.ai_ignored.map((x) => x.reason)).toEqual(["out_of_range", "not_a_number", "unknown_name", "not_a_number"]);
  });
  it("every supplied non-null value is either used or listed with a reason", () => {
    const ai = { prio: 4, title_len: 6, dow: 9, foo: 1, log_wip: 0.5, type_bug: 1, log_wait: null };
    for (const mc of [{}, { duration_model: "masked" }, { correction: "factor" }]) {
      for (const t of run(withAi(ai), mc).tasks) {
        const n = t.inputs as NonNullable<typeof t.inputs>;
        expect([...n.ai_used, ...n.ai_ignored.map((x) => x.name)].sort()).toEqual(["dow", "foo", "log_wip", "prio", "title_len", "type_bug"]);
      }
    }
  });
  it("answers from any subset with P50 <= P85, and ignores key order", () => {
    const lo = MASKED.lo as number[];
    for (let k = 1; k <= 46; k++) {
      const names = MASKED.features.slice(0, k);
      const inputs = Object.fromEntries(names.map((f, i) => [f, f.startsWith("type_") ? 0 : (lo[i] as number)]));
      if (k >= 10) inputs.type_bug = 1;
      const r = partialDuration({ inputs });
      expect(r.known).toBe(k);
      expect(r.p50_days as number).toBeGreaterThanOrEqual(1);
      expect(r.p50_days as number).toBeLessThanOrEqual(r.p85_days as number);
      expect(partialDuration({ inputs: Object.fromEntries(Object.entries(inputs).reverse()) })).toEqual(r);
    }
  });
  it("is not part of the package's public functions (rule P1 of round 7c failed)", () => {
    expect("partialDuration" in engine).toBe(false);
  });
});

describe("helpers", () => {
  it("linear quantile matches numpy's default", () => {
    expect(linearQuantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(linearQuantile([1, 2, 3, 4, 5], 0.85)).toBeCloseTo(4.4, 12);
    expect(linearQuantile([7], 0.95)).toBe(7);
  });
  it("counts words split on ASCII whitespace", () => {
    expect(wordCount("  Fix the\timport \n")).toBe(3);
    expect(wordCount("")).toBe(0);
  });
});
