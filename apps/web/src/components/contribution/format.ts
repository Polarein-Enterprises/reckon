import type { BoardComponent, DifficultyBand } from "@/server/services/contribution-types";

/*
 * Display helpers for Slice 13 (MATH_SPEC 25-26). The engine sends exact rationals ("n/d") and integer hundredths of a
 * unit; these only turn them into text or into SVG geometry. No figure is derived here except the dashboard median,
 * which is an order statistic of numbers the engine already displayed.
 */

function parse(s: string): [bigint, bigint] {
  const [n, d = "1"] = s.split("/");
  let num = BigInt(n as string);
  let den = BigInt(d);
  if (den < 0n) {
    num = -num;
    den = -den;
  }
  return [num, den];
}

/** "n/d" as a float, for arc lengths and bar widths only. */
export function ratio(s: string | null | undefined): number {
  if (!s) return 0;
  const [n, d] = parse(s);
  return Number(n) / Number(d);
}

/** "n/d" to a whole number, half to even (MATH_SPEC 1.1), exact. */
export function wholeHalfEven(s: string): number {
  const [n, d] = parse(s);
  const neg = n < 0n;
  const a = neg ? -n : n;
  let q = a / d;
  const r2 = (a % d) * 2n;
  if (r2 > d || (r2 === d && q % 2n === 1n)) q += 1n;
  return Number(neg ? -q : q);
}

/** Hundredths of a unit as units with two decimals (25.1): 1375 -> "13.75". Exact, no float. */
export function units(cu: number): string {
  const sign = cu < 0 ? "−" : "";
  const a = Math.abs(Math.trunc(cu));
  return `${sign}${Math.floor(a / 100)}.${String(a % 100).padStart(2, "0")}`;
}

/** "13.75 units" / "1.00 unit". */
export const unitsText = (cu: number) => `${units(cu)} ${cu === 100 ? "unit" : "units"}`;

/** Median of whole numbers; an even count takes the mean of the middle two, half to even. Null for none. */
export function medianWhole(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  if (s.length % 2) return s[m] as number;
  return wholeHalfEven(`${(s[m - 1] as number) + (s[m] as number)}/2`);
}

export const BAND_ORDER: readonly DifficultyBand[] = ["very_hard", "hard", "standard", "light", "very_light", "unrated"];

export const BAND_LABEL: Record<DifficultyBand, string> = {
  very_light: "Very light",
  light: "Light",
  standard: "Standard",
  hard: "Hard",
  very_hard: "Very hard",
  unrated: "Not rated",
};

/**
 * Sequential blue for the ordinal bands (one hue, brighter = harder), grey for unrated. Validated with the dataviz
 * script on #000: lightness monotonic, adjacent CVD ΔE ≥ 9.6, every step ≥ 3:1; the legend and the text list carry the values, so colour is never alone.
 */
export const BAND_COLOUR: Record<DifficultyBand, string> = {
  very_light: "oklch(0.5 0.09 252)",
  light: "oklch(0.61 0.12 252)",
  standard: "oklch(0.72 0.12 252)",
  hard: "oklch(0.82 0.09 252)",
  very_hard: "oklch(0.92 0.04 252)",
  unrated: "var(--line-input)",
};

/** Bands with effort, hardest first, as `[band, cu]`. */
export function bandEntries(by: Record<DifficultyBand, number>): [DifficultyBand, number][] {
  return BAND_ORDER.filter((b) => by[b] > 0).map((b) => [b, by[b]]);
}

export const COMPONENT_LABEL: Record<BoardComponent, string> = {
  output: "Output",
  difficulty: "Difficulty",
  reliability: "Reliability",
  quality: "Quality",
  collaboration: "Collaboration",
};

export const COMPONENT_ORDER: readonly BoardComponent[] = ["output", "difficulty", "reliability", "quality", "collaboration"];

export const CONFIDENCE_LABEL = { low: "Low confidence", medium: "Medium confidence", high: "High confidence" } as const;

export const NOT_RANKED: Record<"too_few_tasks" | "too_few_available_days", string> = {
  too_few_tasks: "fewer than 5 counted tasks",
  too_few_available_days: "fewer than 10 available days",
};

/** "December 2026" or "1 Dec to 13 Dec 2026" for a period. */
export function periodMonth(p: { start: string; end: string }): string | null {
  const m = p.start.slice(0, 7);
  const [y, mo] = m.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return p.start === `${m}-01` && p.end === `${m}-${String(last).padStart(2, "0")}` ? m : null;
}

/** "2026-12" plus `k` months. */
export function addMonths(month: string, k: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const i = y * 12 + (m - 1) + k;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
}
