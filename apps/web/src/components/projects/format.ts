/*
 * Display helpers for dates and counts. Dates from the server are ISO calendar dates (YYYY-MM-DD)
 * or ISO timestamps; calendar dates are read as local dates so "12 Dec" never shifts a day.
 */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** Local midnight of an ISO calendar date. */
export function parseDay(iso: string): Date {
  const [y = 1970, m = 1, d = 1] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** Today's date as YYYY-MM-DD in local time. */
export function todayIso(now: Date = new Date()): string {
  return toIso(now);
}

export function toIso(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** True when a date needs its year to be unambiguous: another year and more than 6 months away. */
function needsYear(d: Date, now: Date): boolean {
  if (d.getFullYear() === now.getFullYear()) return false;
  return Math.abs(d.getTime() - now.getTime()) > 183 * 86_400_000;
}

/** "12 Dec"; "12 Dec 2027" when the date is in another year and more than 6 months away. */
export function formatDay(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return "";
  const d = parseDay(iso);
  const s = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return needsYear(d, now) ? `${s} ${d.getFullYear()}` : s;
}

/** A date range with an en dash and no spaces: "18–24 Dec", "29 Jan–11 Feb". */
export function formatRange(a: string, b: string, now: Date = new Date()): string {
  if (a === b) return formatDay(a, now);
  const da = parseDay(a);
  const db = parseDay(b);
  const year = needsYear(db, now) ? ` ${db.getFullYear()}` : "";
  if (da.getFullYear() === db.getFullYear() && da.getMonth() === db.getMonth()) return `${da.getDate()}–${db.getDate()} ${MONTHS[db.getMonth()]}${year}`;
  const left = da.getFullYear() !== db.getFullYear() && needsYear(da, now) ? formatDay(a, now) : `${da.getDate()} ${MONTHS[da.getMonth()]}`;
  return `${left}–${db.getDate()} ${MONTHS[db.getMonth()]}${year}`;
}

/** Engine sentences carry ISO dates ("2027-01-04"); show them the way the rest of the page does. */
export function humanizeDates(text: string, now: Date = new Date()): string {
  return text.replace(/\b(\d{4}-\d{2}-\d{2})\b/g, (m) => formatDay(m, now));
}

/** "6 working days behind" -> "6 working days behind"; "on plan" -> "On plan". */
export function sentenceCase(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** "12 Dec, 09:40" for a timestamp. */
export function formatStamp(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${formatDay(toIso(d), now)}, ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function monthLabel(d: Date): string {
  return MONTHS[d.getMonth()];
}

/** Whole calendar days from a to b (b − a). */
export function daysBetween(aIso: string, bIso: string): number {
  return Math.round((parseDay(bIso).getTime() - parseDay(aIso).getTime()) / 86_400_000);
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Exact decimal string from the server ("3.50") to a short display ("3.5"). */
export function formatPoints(v: string | null | undefined): string {
  if (v == null || v === "") return "";
  const n = Number(v);
  if (!Number.isFinite(n)) return "";
  return String(Math.round(n * 100) / 100);
}
