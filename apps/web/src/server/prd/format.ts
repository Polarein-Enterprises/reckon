import { Rational, fmt1, fmt2 } from "@reckon/metrics/rational";

// Display helpers for scores and points held as JS numbers. They go through
// the @reckon/metrics rounding (half to even) instead of toFixed. Pure, so
// client components can import them. Import only the number helpers: the package
// index would also put the learned model files (over 1 MB) in the browser bundle.

const SCALE = 1_000_000;

function exact(x: number): Rational {
  return Rational.of(Math.round(x * SCALE), SCALE);
}

/** Two decimals: similarity and confidence scores. */
export function dec2(x: number): string {
  return fmt2(exact(x));
}

/** Points: whole numbers as is, otherwise one decimal. */
export function points(x: number): string {
  return Number.isInteger(x) ? String(x) : fmt1(exact(x));
}

/** Megabytes with one decimal, for file sizes. */
export function megabytes(bytes: number): string {
  return `${fmt1(Rational.of(bytes, 1024 * 1024))} MB`;
}
