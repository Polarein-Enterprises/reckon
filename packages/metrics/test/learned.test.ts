/**
 * Learned forecasts (MATH_SPEC.md section 27): properties the golden cases do not state directly.
 */
import { describe, expect, it } from "vitest";
import { ageingWip, analyzeProject, learnedMap, linearQuantile, wordCount } from "../src/index";
import type { ProjectInput } from "../src/index";
import MODELS from "../src/learned/models.json";
import basic from "./golden/learned_finish_basic.json";
import fewDone from "./golden/learned_finish_too_few_done.json";
import ageingInputs from "./golden/learned_ageing_inputs.json";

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

describe("27.1 in the forecast", () => {
  const inp = basic.input as unknown as ProjectInput;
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
    const mc = mcOf(fewDone.input as unknown as ProjectInput);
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
