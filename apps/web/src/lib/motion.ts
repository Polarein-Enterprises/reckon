/**
 * Motion tokens for Reckon.
 *
 * Every animation is a damped harmonic oscillator
 *
 *     m·x'' + c·x' + k·x = 0,   ζ = c / (2·√(m·k)),   ω0 = √(k/m)
 *
 * where x is the displacement from the target. `motion/react` v15 solves the
 * same equation in closed form (motion-dom/animation/generators/spring.mjs),
 * so the numbers here are exactly what the browser plays. See MOTION_SPEC.md
 * for the derivation, the table of settle times and the measured values.
 *
 * Units: time in seconds, stiffness in N/m-like units of 1/s² (mass 1),
 * damping in 1/s. restDelta / restSpeed are in the animated value's own
 * units (px, or a 0–1 fraction for the dial). They were picked from screen
 * pixels: the final snap is ≤ 0.25 px and the last frame moves ≤ 0.1 px, so
 * nothing jitters or ticks at sub-pixel levels.
 */
import { useSyncExternalStore } from "react";
import type { Transition } from "motion/react";

/* ------------------------------------------------------------------ */
/* Pure physics (no React, used by tests and the motion lab)           */
/* ------------------------------------------------------------------ */

export interface SpringParams {
  mass: number;
  stiffness: number;
  damping: number;
}

export type DampingMode = "underdamped" | "critical" | "overdamped";

export interface SpringState {
  /** Displacement from the target (same units as x0). */
  x: number;
  /** Velocity (units per second). */
  v: number;
}

/** Relative tolerance inside which ζ is treated as exactly 1. */
const CRITICAL_TOLERANCE = 1e-9;

export function omega0({ mass, stiffness }: SpringParams): number {
  return Math.sqrt(stiffness / mass);
}

export function dampingRatio({ mass, stiffness, damping }: SpringParams): number {
  return damping / (2 * Math.sqrt(mass * stiffness));
}

export function dampingMode(p: SpringParams): DampingMode {
  const z = dampingRatio(p);
  if (Math.abs(z - 1) <= CRITICAL_TOLERANCE) return "critical";
  return z < 1 ? "underdamped" : "overdamped";
}

/**
 * Closed-form solution of m·x'' + c·x' + k·x = 0 with x(0) = x0, x'(0) = v0.
 * x is the displacement from the target; t in seconds.
 */
export function springResponse(p: SpringParams, x0: number, v0: number, t: number): SpringState {
  const w = omega0(p);
  const z = dampingRatio(p);
  const mode = dampingMode(p);

  if (mode === "critical") {
    const B = v0 + w * x0;
    const e = Math.exp(-w * t);
    return { x: e * (x0 + B * t), v: e * (v0 - w * B * t) };
  }

  if (mode === "underdamped") {
    const a = z * w;
    const wd = w * Math.sqrt(1 - z * z);
    const e = Math.exp(-a * t);
    const cos = Math.cos(wd * t);
    const sin = Math.sin(wd * t);
    return {
      x: e * (x0 * cos + ((v0 + a * x0) / wd) * sin),
      v: e * (v0 * cos - ((a * v0 + w * w * x0) / wd) * sin),
    };
  }

  // Overdamped: sum of a slow and a fast decaying exponential.
  const s = Math.sqrt(z * z - 1);
  const r1 = -w * (z - s); // slow root
  const r2 = -w * (z + s); // fast root
  const A = (v0 - r2 * x0) / (r1 - r2);
  const B = x0 - A;
  const e1 = Math.exp(r1 * t);
  const e2 = Math.exp(r2 * t);
  return { x: A * e1 + B * e2, v: A * r1 * e1 + B * r2 * e2 };
}

/**
 * An upper bound on |x(t)| that decreases monotonically once t is past the
 * envelope's own peak. Used only to bound the settle-time search.
 */
function envelope(p: SpringParams, x0: number, v0: number, t: number): number {
  const w = omega0(p);
  const z = dampingRatio(p);
  const mode = dampingMode(p);
  if (mode === "critical") {
    return Math.exp(-w * t) * (Math.abs(x0) + Math.abs(v0 + w * x0) * t);
  }
  if (mode === "underdamped") {
    const a = z * w;
    const wd = w * Math.sqrt(1 - z * z);
    const R = Math.hypot(x0, (v0 + a * x0) / wd);
    return R * Math.exp(-a * t);
  }
  const s = Math.sqrt(z * z - 1);
  const r1 = -w * (z - s);
  const r2 = -w * (z + s);
  const A = (v0 - r2 * x0) / (r1 - r2);
  const B = x0 - A;
  return Math.abs(A) * Math.exp(r1 * t) + Math.abs(B) * Math.exp(r2 * t);
}

/**
 * Time (seconds) after which the spring stays within `threshold` of its
 * target for good, starting `distance` away with initial velocity v0
 * (positive v0 points away from the target, same sign convention as x0).
 * Exact to ~1 µs: scans the closed form, then bisects the last crossing.
 */
export function settleTime(p: SpringParams, distance: number, threshold: number, v0 = 0): number {
  if (!(threshold > 0)) throw new Error("threshold must be positive");
  const x0 = distance;
  if (Math.abs(x0) <= threshold && Math.abs(v0) === 0) return 0;

  // Upper bound: double until the envelope is inside the threshold and falling.
  let tMax = 0.05;
  while (
    (envelope(p, x0, v0, tMax) > threshold ||
      envelope(p, x0, v0, tMax * 1.01) > envelope(p, x0, v0, tMax)) &&
    tMax < 600
  ) {
    tMax *= 2;
  }

  // Scan for the last sample outside the threshold.
  const w = omega0(p);
  const z = dampingRatio(p);
  const wd = z < 1 ? w * Math.sqrt(1 - z * z) : w;
  // Resolve each oscillation with ≥ 200 samples, and never coarser than 0.5 ms.
  const dt = Math.min(5e-4, (2 * Math.PI) / wd / 200, tMax / 2000);
  let lastOut = -1;
  for (let t = 0; t <= tMax; t += dt) {
    if (Math.abs(springResponse(p, x0, v0, t).x) > threshold) lastOut = t;
  }
  if (lastOut < 0) return 0;

  // Bisect between the last outside sample and the next one.
  let lo = lastOut;
  let hi = lastOut + dt;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (Math.abs(springResponse(p, x0, v0, mid).x) > threshold) lo = mid;
    else hi = mid;
  }
  return hi;
}

/**
 * Time (seconds) at which Motion reports the spring done: both
 * |x| ≤ restDelta and |v| ≤ restSpeed (motion-dom spring.mjs `next()`).
 * Motion checks this once per frame; this returns the continuous-time value.
 */
export function restTime(
  p: SpringParams,
  distance: number,
  restDelta: number,
  restSpeed: number,
  v0 = 0,
): number {
  const tEnd = settleTime(p, distance, restDelta, v0) + 10;
  const dt = 1e-4;
  for (let t = 0; t <= tEnd; t += dt) {
    const s = springResponse(p, distance, v0, t);
    if (Math.abs(s.x) <= restDelta && Math.abs(s.v) <= restSpeed) return t;
  }
  return Infinity;
}

/**
 * When motion/react v15 resolves the animation's `finished` promise. Motion
 * sizes a spring by stepping its generator in 50 ms steps until the rest
 * check passes (motion-dom calcGeneratorDuration), so the finish is the first
 * multiple of 50 ms at which the rest check holds. Per frame, the value is
 * already snapped to the target from restTime; only the bookkeeping waits.
 */
export function finishTime(
  p: SpringParams,
  distance: number,
  restDelta: number,
  restSpeed: number,
  v0 = 0,
): number {
  for (let i = 0; i <= 400; i++) {
    const t = i * 0.05;
    const s = springResponse(p, distance, v0, t);
    if (Math.abs(s.x) <= restDelta && Math.abs(s.v) <= restSpeed) return t;
  }
  return Infinity;
}

/** Peak overshoot ratio for a start from rest: exp(−πζ/√(1−ζ²)), 0 if ζ ≥ 1. */
export function peakOvershoot(p: SpringParams): number {
  const z = dampingRatio(p);
  if (z >= 1) return 0;
  return Math.exp((-Math.PI * z) / Math.sqrt(1 - z * z));
}

/** Peak |velocity| (units/s) over the response, found by scanning. */
export function peakVelocity(p: SpringParams, distance: number, v0 = 0): number {
  const tEnd = settleTime(p, distance, Math.abs(distance) * 1e-4 || 1e-6, v0);
  let peak = Math.abs(v0);
  const dt = Math.min(1e-4, tEnd / 5000 || 1e-4);
  for (let t = 0; t <= tEnd; t += dt) {
    peak = Math.max(peak, Math.abs(springResponse(p, distance, v0, t).v));
  }
  return peak;
}

/* ------------------------------------------------------------------ */
/* Tokens                                                              */
/* ------------------------------------------------------------------ */

export type SpringTransition = Transition & {
  type: "spring";
  mass: number;
  stiffness: number;
  damping: number;
  restDelta: number;
  restSpeed: number;
};

export type MotionClass =
  | "dial"
  | "ticker"
  | "micro"
  | "popover"
  | "list"
  | "drop"
  | "layout"
  | "stagger"
  | "toast";

export interface MotionClassSpec {
  /** What the token is for. */
  use: string;
  params: SpringParams;
  /** Typical distance travelled, in `unit`. */
  travel: number;
  unit: "px" | "fraction" | "percent";
  /** "Settled" threshold in `unit` (0.5 px, or 0.1 % for normalised values). */
  threshold: number;
  restDelta: number;
  restSpeed: number;
  /** Reduced-motion substitute (an opacity cross-fade), seconds. */
  reducedFade: number;
  /**
   * Pixels the furthest edge moves per unit of scale for the typical element
   * of this class (half its width for a centre origin). Converts the px rest
   * thresholds for `scale`.
   */
  scalePx: number;
}

/**
 * The spec table. Mass is 1 everywhere so stiffness reads directly as ω0².
 * Sources for each number are in MOTION_SPEC.md.
 */
export const motionClasses: Record<MotionClass, MotionClassSpec> = {
  dial: {
    use: "Dial arc fill, 0 → value on first view, old → new on update",
    params: { mass: 1, stiffness: 361, damping: 38 }, // ζ = 1, ω0 = 19
    travel: 1,
    unit: "fraction",
    threshold: 0.001,
    restDelta: 0.0005, // 0.38 px of arc on the 754 px detail ring
    restSpeed: 0.01, // 7.5 px/s of arc → 0.13 px per frame
    reducedFade: 0.2,
    scalePx: 60,
  },
  ticker: {
    use: "Centre number count, same spring as the arc so digits and arc agree",
    params: { mass: 1, stiffness: 361, damping: 38 },
    travel: 62,
    unit: "percent",
    threshold: 0.5, // the displayed integer stops changing
    restDelta: 0.05,
    restSpeed: 1,
    reducedFade: 0.2,
    scalePx: 60,
  },
  micro: {
    use: "Press, toggle thumb, chip select",
    params: { mass: 1, stiffness: 700, damping: 42 }, // ζ ≈ 0.79
    travel: 20,
    unit: "px",
    threshold: 0.5,
    restDelta: 0.25,
    restSpeed: 5,
    reducedFade: 0.12,
    scalePx: 20,
  },
  popover: {
    use: "Popover, tooltip, menu: 6 px rise + scale 0.96 → 1 from the trigger side",
    params: { mass: 1, stiffness: 500, damping: 40 }, // ζ ≈ 0.89
    travel: 8,
    unit: "px",
    threshold: 0.5,
    restDelta: 0.25,
    restSpeed: 5,
    reducedFade: 0.15,
    scalePx: 120,
  },
  list: {
    use: "List row enter/exit and reorder (layout)",
    params: { mass: 1, stiffness: 484, damping: 44 }, // ζ = 1, ω0 = 22
    travel: 96,
    unit: "px",
    threshold: 0.5,
    restDelta: 0.25,
    restSpeed: 5,
    reducedFade: 0.15,
    scalePx: 160,
  },
  drop: {
    use: "Board card released after drag, settles into its slot with the pointer's velocity",
    params: { mass: 1, stiffness: 500, damping: 36 }, // ζ ≈ 0.80
    travel: 120,
    unit: "px",
    threshold: 0.5,
    restDelta: 0.25,
    restSpeed: 5,
    reducedFade: 0.15,
    scalePx: 140,
  },
  layout: {
    use: "Shared element dial → detail header (layoutId), large layout moves",
    params: { mass: 1, stiffness: 576, damping: 53 }, // ζ ≈ 1.10, overdamped, ω0 = 24
    travel: 600,
    unit: "px",
    threshold: 0.5,
    restDelta: 0.25,
    restSpeed: 5,
    reducedFade: 0.2,
    scalePx: 200,
  },
  stagger: {
    use: "Page sections entering after navigation (8–12 px rise, 30 ms apart)",
    params: { mass: 1, stiffness: 324, damping: 36 }, // ζ = 1
    travel: 12,
    unit: "px",
    threshold: 0.5,
    restDelta: 0.25,
    restSpeed: 5,
    reducedFade: 0.15,
    scalePx: 160,
  },
  toast: {
    use: "Toast enters from the bottom edge, exits by fading",
    params: { mass: 1, stiffness: 380, damping: 33 }, // ζ ≈ 0.85
    travel: 64,
    unit: "px",
    threshold: 0.5,
    restDelta: 0.25,
    restSpeed: 5,
    reducedFade: 0.15,
    scalePx: 180,
  },
};

function toTransition(spec: MotionClassSpec): SpringTransition {
  return {
    type: "spring",
    mass: spec.params.mass,
    stiffness: spec.params.stiffness,
    damping: spec.params.damping,
    restDelta: spec.restDelta,
    restSpeed: spec.restSpeed,
  };
}

/**
 * motion/react transitions. Physics-defined (stiffness/damping/mass), never
 * duration/bounce: Motion starts duration-based springs from rest and drops
 * the inherited velocity, which breaks interruption.
 */
export const springs = Object.fromEntries(
  (Object.keys(motionClasses) as MotionClass[]).map((k) => [k, toTransition(motionClasses[k])]),
) as Record<MotionClass, SpringTransition>;

/**
 * Re-express a px-threshold spring for a value in other units, e.g. scale.
 * `pxPerUnit` is how many screen pixels one unit of the value moves the
 * furthest visible edge (for scale about the centre of a 40 px button: 20).
 */
export function inUnits(t: SpringTransition, pxPerUnit: number): SpringTransition {
  return { ...t, restDelta: t.restDelta / pxPerUnit, restSpeed: t.restSpeed / pxPerUnit };
}

/** Stagger rules for page entry: 30 ms apart, capped so the last child starts by 180 ms. */
export const stagger = {
  step: 0.03,
  maxTotal: 0.18,
  delayFor(index: number): number {
    return Math.min(index * this.step, this.maxTotal);
  },
} as const;

/** Reduced-motion substitutes: opacity only, short, ease-out. */
export const fades = {
  fast: { type: "tween", duration: 0.12, ease: "easeOut" },
  base: { type: "tween", duration: 0.15, ease: "easeOut" },
  slow: { type: "tween", duration: 0.2, ease: "easeOut" },
} as const satisfies Record<string, Transition>;

/** A value set straight to its target, without animation. */
export const instant = { type: false } as const satisfies Transition;

const fadeFor = Object.fromEntries(
  (Object.keys(motionClasses) as MotionClass[]).map((k) => [
    k,
    { type: "tween", duration: motionClasses[k].reducedFade, ease: "easeOut" },
  ]),
) as Record<MotionClass, Transition>;

/* ------------------------------------------------------------------ */
/* React helper                                                        */
/* ------------------------------------------------------------------ */

type Target = Record<string, number>;

export interface MotionTokens {
  /** True when the OS asks for reduced motion (live; false while hydrating). */
  reduced: boolean;
  /**
   * For values that move or change shape (x, y, scale, layout, arc length,
   * the ticker number): the spring, or `instant` when reduced.
   */
  move: Record<MotionClass, Transition>;
  /**
   * For opacity: a short ease-out tween in both modes. Never give opacity a
   * px-threshold spring; restDelta 0.25 would end it at once.
   */
  fade: Record<MotionClass, Transition>;
  /**
   * `move` with per-value overrides: opacity gets `fade`, scale gets the
   * spring with its rest thresholds converted from px (see `scalePx`).
   */
  transition: Record<MotionClass, Transition>;
  /** Ready-made targets. Reduced motion keeps the fade and drops the movement. */
  presets: {
    enter: { initial: Target; animate: Target; exit: Target };
    popover: { initial: Target; animate: Target; exit: Target };
    toast: { initial: Target; animate: Target; exit: Target };
    press: { whileTap: Target };
  };
}

export function motionTokens(reduced: boolean): MotionTokens {
  const classes = Object.keys(motionClasses) as MotionClass[];
  const move = Object.fromEntries(
    classes.map((k) => [k, reduced ? instant : springs[k]]),
  ) as Record<MotionClass, Transition>;
  const transition = Object.fromEntries(
    classes.map((k) => [
      k,
      {
        ...move[k],
        opacity: fadeFor[k],
        scale: reduced ? instant : inUnits(springs[k], motionClasses[k].scalePx),
      },
    ]),
  ) as Record<MotionClass, Transition>;

  if (reduced) {
    const fadeIn = { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } };
    return {
      reduced: true,
      move,
      fade: fadeFor,
      transition,
      presets: {
        enter: fadeIn,
        popover: fadeIn,
        toast: fadeIn,
        // Feedback stays, movement goes: a press dims instead of shrinking.
        press: { whileTap: { opacity: 0.7 } },
      },
    };
  }
  return {
    reduced: false,
    move,
    fade: fadeFor,
    transition,
    presets: {
      enter: { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: 0 } },
      popover: {
        initial: { opacity: 0, y: 6, scale: 0.96 },
        animate: { opacity: 1, y: 0, scale: 1 },
        exit: { opacity: 0, y: 0, scale: 0.98 },
      },
      toast: { initial: { opacity: 0, y: 64 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: 0 } },
      press: { whileTap: { scale: 0.97 } },
    },
  };
}

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReduced(onChange: () => void): () => void {
  const mql = window.matchMedia(REDUCED_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

/**
 * prefers-reduced-motion as a live, hydration-safe boolean. Motion's own
 * `useReducedMotion` reads the media query once into useState, so it never
 * updates and, when markup depends on it, mismatches the server render
 * (seen in the motion lab). useSyncExternalStore renders the server value
 * (false) while hydrating, then the real one.
 */
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReduced,
    () => window.matchMedia(REDUCED_QUERY).matches,
    () => false,
  );
}

/**
 * Tokens that respect prefers-reduced-motion. Pair with
 * `<MotionConfig reducedMotion="user">` at the root: during the first client
 * render this hook still reports the server value, and MotionConfig makes any
 * transform or layout animation that starts in that window instant.
 */
export function useMotionTokens(): MotionTokens {
  return motionTokens(usePrefersReducedMotion());
}
