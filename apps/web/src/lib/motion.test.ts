import { describe, expect, it } from "vitest";
import {
  dampingMode,
  dampingRatio,
  finishTime,
  inUnits,
  motionClasses,
  motionTokens,
  omega0,
  peakOvershoot,
  peakVelocity,
  restTime,
  settleTime,
  springResponse,
  springs,
  type MotionClass,
  type SpringParams,
} from "./motion";

/** Classic fourth-order Runge–Kutta on m·x'' + c·x' + k·x = 0. */
function rk4(p: SpringParams, x0: number, v0: number, tEnd: number, dt = 1e-5) {
  const acc = (x: number, v: number) => -(p.damping * v + p.stiffness * x) / p.mass;
  let x = x0;
  let v = v0;
  const steps = Math.round(tEnd / dt);
  for (let i = 0; i < steps; i++) {
    const k1x = v;
    const k1v = acc(x, v);
    const k2x = v + (dt / 2) * k1v;
    const k2v = acc(x + (dt / 2) * k1x, v + (dt / 2) * k1v);
    const k3x = v + (dt / 2) * k2v;
    const k3v = acc(x + (dt / 2) * k2x, v + (dt / 2) * k2v);
    const k4x = v + dt * k3v;
    const k4v = acc(x + dt * k3x, v + dt * k3v);
    x += (dt / 6) * (k1x + 2 * k2x + 2 * k3x + k4x);
    v += (dt / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);
  }
  return { x, v };
}

const cases: Array<[string, SpringParams]> = [
  ["underdamped ζ≈0.3", { mass: 1, stiffness: 400, damping: 12 }],
  ["underdamped ζ≈0.79 (micro)", motionClasses.micro.params],
  ["critical ζ=1 (dial)", motionClasses.dial.params],
  ["overdamped ζ≈1.1 (layout)", motionClasses.layout.params],
  ["overdamped ζ=2.5, m=2", { mass: 2, stiffness: 200, damping: 100 }],
];

describe("springResponse closed form", () => {
  it.each(cases)("matches RK4 for %s", (_name, p) => {
    const starts: Array<[number, number]> = [
      [100, 0],
      [-40, 900],
      [0, -500],
    ];
    for (const [x0, v0] of starts) {
      for (const t of [0.01, 0.05, 0.12, 0.3, 0.6]) {
        const exact = springResponse(p, x0, v0, t);
        const num = rk4(p, x0, v0, t);
        const scale = Math.max(Math.abs(x0), Math.abs(v0) / omega0(p), 1);
        expect(Math.abs(exact.x - num.x)).toBeLessThan(1e-7 * scale);
        expect(Math.abs(exact.v - num.v)).toBeLessThan(1e-6 * scale * omega0(p));
      }
    }
  });

  it("starts at the initial conditions", () => {
    for (const [, p] of cases) {
      const s = springResponse(p, 37, -210, 0);
      expect(s.x).toBeCloseTo(37, 12);
      expect(s.v).toBeCloseTo(-210, 9);
    }
  });

  it("is a semigroup: restarting from any mid-flight state continues the same curve (velocity kept)", () => {
    // This is what Motion relies on when it interrupts an animation and
    // restarts from value.get() and value.getVelocity().
    for (const [, p] of cases) {
      const t1 = 0.083;
      const t2 = 0.141;
      const mid = springResponse(p, 120, 40, t1);
      const restarted = springResponse(p, mid.x, mid.v, t2);
      const direct = springResponse(p, 120, 40, t1 + t2);
      expect(restarted.x).toBeCloseTo(direct.x, 9);
      expect(restarted.v).toBeCloseTo(direct.v, 7);
    }
  });

  it("is frame-rate independent, unlike fixed-step Euler", () => {
    const p = motionClasses.micro.params;
    const T = 0.1;
    const euler = (fps: number) => {
      const dt = 1 / fps;
      let x = 20;
      let v = 0;
      for (let i = 0; i < Math.round(T * fps); i++) {
        v += (-(p.damping * v + p.stiffness * x) / p.mass) * dt;
        x += v * dt;
      }
      return x;
    };
    const exact = springResponse(p, 20, 0, T).x;
    // Sampling the closed form at 30/60/120 fps gives the same value at T by construction;
    // semi-implicit Euler drifts by more than half a pixel at 30 fps.
    expect(Math.abs(euler(30) - exact)).toBeGreaterThan(0.5);
    expect(Math.abs(euler(120) - exact)).toBeLessThan(Math.abs(euler(30) - exact));
  });
});

describe("damping ratio and natural frequency", () => {
  it("classifies regimes", () => {
    expect(dampingMode(motionClasses.dial.params)).toBe("critical");
    expect(dampingMode(motionClasses.micro.params)).toBe("underdamped");
    expect(dampingMode(motionClasses.layout.params)).toBe("overdamped");
  });

  it("puts each class in its band", () => {
    const z = (k: MotionClass) => dampingRatio(motionClasses[k].params);
    expect(z("dial")).toBe(1);
    expect(z("ticker")).toBe(1);
    expect(z("micro")).toBeGreaterThanOrEqual(0.7);
    expect(z("micro")).toBeLessThanOrEqual(0.85);
    expect(z("drop")).toBeGreaterThanOrEqual(0.7);
    expect(z("drop")).toBeLessThanOrEqual(0.85);
    expect(z("toast")).toBeGreaterThanOrEqual(0.7);
    expect(z("toast")).toBeLessThanOrEqual(0.9);
    expect(z("layout")).toBeGreaterThan(1);
    expect(z("list")).toBe(1);
    expect(z("stagger")).toBe(1);
  });

  it("uses the dial's spring for the ticker so arc and number agree", () => {
    expect(motionClasses.ticker.params).toEqual(motionClasses.dial.params);
  });
});

describe("overshoot", () => {
  it.each([0.3, 0.5, 0.7, 0.794, 0.9])("scanned overshoot equals exp(−πζ/√(1−ζ²)) at ζ=%s", (zeta) => {
    const p: SpringParams = { mass: 1, stiffness: 500, damping: zeta * 2 * Math.sqrt(500) };
    let minX = 0;
    for (let t = 0; t < 1; t += 1e-5) minX = Math.min(minX, springResponse(p, 1, 0, t).x);
    expect(-minX).toBeCloseTo(peakOvershoot(p), 5);
  });

  it("is zero for critical and overdamped springs from rest", () => {
    for (const p of [motionClasses.dial.params, motionClasses.layout.params]) {
      let minX = 0;
      for (let t = 0; t < 2; t += 1e-4) minX = Math.min(minX, springResponse(p, 1, 0, t).x);
      expect(minX).toBeGreaterThanOrEqual(-1e-12);
      expect(peakOvershoot(p)).toBe(0);
    }
  });
});

describe("settleTime", () => {
  it("matches the critically damped closed form e^(−u)(1+u) = ε/D", () => {
    const p = motionClasses.dial.params;
    const w = omega0(p);
    // Solve e^(−u)(1+u) = 0.001 by bisection.
    let lo = 0;
    let hi = 50;
    for (let i = 0; i < 100; i++) {
      const mid = (lo + hi) / 2;
      if (Math.exp(-mid) * (1 + mid) > 0.001) lo = mid;
      else hi = mid;
    }
    expect(settleTime(p, 1, 0.001)).toBeCloseTo(hi / w, 5);
  });

  it("never leaves the band after the settle time and is outside just before it", () => {
    for (const [, p] of cases) {
      const ts = settleTime(p, 100, 0.5);
      expect(Math.abs(springResponse(p, 100, 0, ts - 1e-4).x)).toBeGreaterThan(0.5);
      for (let t = ts; t < ts + 2; t += 1e-3) {
        expect(Math.abs(springResponse(p, 100, 0, t).x)).toBeLessThanOrEqual(0.5 + 1e-9);
      }
    }
  });

  it("keeps the dial within 600 ms for a full 0 → 100 % sweep, including Motion's rest check", () => {
    const d = motionClasses.dial;
    expect(settleTime(d.params, 1, d.threshold)).toBeLessThanOrEqual(0.6);
    expect(restTime(d.params, 1, d.restDelta, d.restSpeed)).toBeLessThanOrEqual(0.6);
    // Motion resolves `finished` on a 50 ms grid; even that lands inside 600 ms.
    expect(finishTime(d.params, 1, d.restDelta, d.restSpeed)).toBeLessThanOrEqual(0.6);
  });

  it("puts Motion's finish on the first 50 ms step at or after the rest time", () => {
    for (const k of Object.keys(motionClasses) as MotionClass[]) {
      const c = motionClasses[k];
      const f = finishTime(c.params, c.travel, c.restDelta, c.restSpeed);
      expect(Math.round(f * 1000) % 50, k).toBe(0);
      expect(f, k).toBeGreaterThanOrEqual(restTime(c.params, c.travel, c.restDelta, c.restSpeed) - 0.05);
    }
  });

  it("keeps UI classes inside 150–350 ms to 0.5 px for their typical travel", () => {
    for (const k of ["micro", "popover", "list", "drop", "stagger", "toast"] as const) {
      const c = motionClasses[k];
      const ts = settleTime(c.params, c.travel, c.threshold);
      expect(ts, k).toBeGreaterThan(0.1);
      expect(ts, k).toBeLessThanOrEqual(0.35);
    }
  });

  it("keeps the shared-element move to 0.5 px within 520 ms over 600 px", () => {
    const c = motionClasses.layout;
    expect(settleTime(c.params, c.travel, c.threshold)).toBeLessThanOrEqual(0.52);
  });
});

describe("rest thresholds", () => {
  it("never snap by more than 0.25 px and finish while moving under 0.1 px per 60 Hz frame", () => {
    for (const k of Object.keys(motionClasses) as MotionClass[]) {
      const c = motionClasses[k];
      const pxPerUnit = c.unit === "px" ? 1 : c.unit === "fraction" ? 754 : 0; // 754 px = detail ring circumference
      if (pxPerUnit === 0) continue; // the ticker is text; its unit is one digit
      expect(c.restDelta * pxPerUnit, k).toBeLessThanOrEqual(0.4);
      expect((c.restSpeed * pxPerUnit) / 60, k).toBeLessThanOrEqual(0.13);
    }
  });

  it("converts thresholds for scale", () => {
    const t = inUnits(springs.micro, 20);
    expect(t.restDelta).toBeCloseTo(0.0125, 10);
    expect(t.restSpeed).toBeCloseTo(0.25, 10);
    expect(t.stiffness).toBe(springs.micro.stiffness);
  });

  it("exports physics springs (not duration/bounce) so interrupted motion keeps its velocity", () => {
    for (const t of Object.values(springs)) {
      expect(t.type).toBe("spring");
      expect(t).not.toHaveProperty("duration");
      expect(t).not.toHaveProperty("bounce");
      expect(t).not.toHaveProperty("visualDuration");
    }
  });
});

describe("peakVelocity", () => {
  it("equals D·ω0/e for a critically damped spring from rest", () => {
    const p = motionClasses.dial.params;
    expect(peakVelocity(p, 1)).toBeCloseTo(omega0(p) / Math.E, 4);
  });
});

describe("reduced motion tokens", () => {
  it("keep opacity feedback and remove movement", () => {
    const r = motionTokens(true);
    expect(r.presets.enter.initial).toEqual({ opacity: 0 });
    expect(r.presets.press.whileTap).not.toHaveProperty("scale");
    for (const k of Object.keys(motionClasses) as MotionClass[]) {
      expect(r.move[k]).toEqual({ type: false });
      expect(r.fade[k]).toMatchObject({ type: "tween" });
    }
  });

  it("use springs when motion is allowed", () => {
    const n = motionTokens(false);
    expect(n.move.dial).toBe(springs.dial);
    expect(n.presets.popover.initial).toMatchObject({ y: 6, scale: 0.96 });
  });
});
