const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * "12 Dec", or "12 Dec 2027" when the date is in another year than `ref` (an ISO date) and more than
 * six months from it: the same rule as the app's `formatDay`. Input is an ISO date or instant.
 */
export function shortDate(iso: string | null | undefined, ref?: string): string {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number) as [number, number, number];
  let showYear = false;
  if (ref && ref.slice(0, 4) !== String(y)) {
    const [ry, rm, rd] = ref.slice(0, 10).split("-").map(Number) as [number, number, number];
    showYear = Math.abs(Date.UTC(y, m - 1, d) - Date.UTC(ry, rm - 1, rd)) > 183 * 86_400_000;
  }
  return `${d} ${MONTHS[m - 1]}${showYear ? ` ${y}` : ""}`;
}

/** Engine sentences carry ISO dates ("past the target (2027-01-04)"); show them as "4 Jan". */
export function humanizeDates(text: string, ref?: string): string {
  return text.replace(/\b(\d{4}-\d{2}-\d{2})\b/g, (m) => shortDate(m, ref));
}

/** "11 Dec 2026, 09:40 UTC" from an ISO instant. */
export function asOfStamp(iso: string): string {
  const d = new Date(iso);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hh}:${mm} UTC`;
}

/** ISO date -> UTC midnight ms. */
export const dayMs = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
};

/** "12–24 Dec" / "28 Dec–3 Jan" for a date range: an en dash, no spaces (DESIGN.md §5). */
export function dateRange(a: string, b: string, ref?: string): string {
  if (a === b) return shortDate(a, ref);
  const [, am] = a.split("-");
  const [, bm] = b.split("-");
  if (a.slice(0, 4) === b.slice(0, 4) && am === bm) return `${Number(a.slice(8, 10))}–${shortDate(b, ref)}`;
  return `${shortDate(a, ref)}–${shortDate(b, ref)}`;
}
