/**
 * Change-point detection on daily throughput now lives in the engine (@reckon/metrics, MATH_SPEC.md section 19.5:
 * PELT with a quasi-Poisson cost, bit-identical to math-ref/changepoint.py). Re-exported here so existing imports keep
 * working.
 */
export {
  PENALTY_FACTOR,
  changePoints,
  detectChangePoints,
  detectThroughputShift,
  estimateDispersion,
  naiveDropRule,
  segmentsFrom,
} from "@reckon/metrics";
export type { ChangePointOptions, Segment, ThroughputShift, ThroughputSignal } from "@reckon/metrics";
