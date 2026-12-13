import { motionClasses, settleTime, springResponse, type MotionClass } from "@/lib/motion";

/**
 * A spring token as a CSS transition (duration + `linear()` easing traced from the closed form),
 * for places that move with CSS transforms instead of Motion, e.g. @dnd-kit's sortable shift.
 * Traced from rest over the token's typical travel; the curve is the same shape for any distance.
 */
export function springAsCss(token: MotionClass, samples = 32): { duration: number; easing: string } {
  const spec = motionClasses[token];
  const travel = spec.travel;
  const seconds = settleTime(spec.params, travel, spec.threshold);
  const points: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = (seconds * i) / samples;
    const progress = 1 - springResponse(spec.params, travel, 0, t).x / travel;
    points.push(String(Math.round(progress * 10_000) / 10_000));
  }
  points[points.length - 1] = "1";
  return { duration: Math.round(seconds * 1000), easing: `linear(${points.join(", ")})` };
}
