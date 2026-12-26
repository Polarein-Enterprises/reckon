/** Dates and axes for the report's charts. Pure: dates are read as calendar days in UTC, so no time zone moves them. */

const DAY = 86_400_000;

/** "2027-03-04" or an instant -> whole days since 1970; null when it is not a date. */
export function dayOf(x: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(x);
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  return Number.isNaN(t) ? null : Math.round(t / DAY);
}

export const dateText = (day: number, locale: string, year = false) =>
  new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" }).format(new Date(day * DAY));

/** Round tick values from 0 (or the lowest value) up to at least `max`; `whole`: never a part of a task. */
export function niceTicks(min: number, max: number, count = 4, whole = false): number[] {
  const lo = Math.min(0, min);
  const hi = Math.max(max, lo + 1);
  const raw = (hi - lo) / Math.max(1, count);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const nice = [1, 2, 5, 10].map((k) => k * pow).find((s) => s >= raw * 0.999) ?? 10 * pow;
  const step = whole ? Math.max(1, nice) : nice;
  const from = Math.floor(lo / step);
  const to = Math.ceil(hi / step - 1e-9);
  return Array.from({ length: to - from + 1 }, (_, i) => Number(((from + i) * step).toPrecision(12)));
}

/** Days to name on a date axis: every n days or weeks up to half a year, else the first of every n months. At most `most` of them. */
export function dateTicks(from: number, to: number, most: number): number[] {
  const span = Math.max(1, to - from);
  const every = (span < 190 ? [1, 2, 7, 14, 28, 56] : []).find((n) => span / n <= most);
  if (every) {
    const out: number[] = [];
    for (let d = from; d <= to; d += every) out.push(d);
    return out;
  }
  const a = new Date(from * DAY);
  const months = [1, 2, 3, 6, 12, 24, 60, 120].find((n) => span / 30.4 / n <= most) ?? 120;
  const out: number[] = [];
  for (let m = Math.ceil((a.getUTCFullYear() * 12 + a.getUTCMonth()) / months) * months; ; m += months) {
    const d = Date.UTC(Math.floor(m / 12), m % 12, 1) / DAY;
    if (d > to) return out.length > 1 ? out : [from, to]; // one name says nothing about the scale
    if (d >= from) out.push(d);
  }
}

export const linear = (d0: number, d1: number, r0: number, r1: number) => (v: number) => (d1 === d0 ? (r0 + r1) / 2 : r0 + ((v - d0) / (d1 - d0)) * (r1 - r0));

/** An SVG path through the points, broken where a value is missing. */
export function linePath(points: { x: number; y: number | null }[]): string {
  let pen = false;
  let d = "";
  for (const p of points) {
    if (p.y === null) {
      pen = false;
      continue;
    }
    d += `${pen ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
    pen = true;
  }
  return d;
}
