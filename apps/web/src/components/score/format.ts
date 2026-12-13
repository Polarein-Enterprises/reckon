const UTC = { timeZone: "UTC" } as const;

/** "November 2026" from "2026-11". */
export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", ...UTC }).format(new Date(Date.UTC(y, m - 1, 1)));
}

export function monthShort(month: string, withYear = false): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Intl.DateTimeFormat("en-GB", { month: "short", ...(withYear ? { year: "2-digit" as const } : {}), ...UTC }).format(new Date(Date.UTC(y, m - 1, 1)));
}

/** "11 Dec" (or "11 Dec 2026"). */
export function dayLabel(date: string, withYear = false): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", ...(withYear ? { year: "numeric" as const } : {}), ...UTC }).format(new Date(Date.UTC(y, m - 1, d)));
}

export function rangeLabel(start: string, end: string): string {
  const s = new Date(`${start}T00:00:00Z`);
  const e = new Date(`${end}T00:00:00Z`);
  const month = s.getUTCFullYear() === e.getUTCFullYear() && s.getUTCMonth() === e.getUTCMonth() && s.getUTCDate() === 1 && e.getTime() === Date.UTC(e.getUTCFullYear(), e.getUTCMonth() + 1, 0);
  if (month) return monthLabel(start.slice(0, 7));
  return `${dayLabel(start, s.getUTCFullYear() !== e.getUTCFullYear())} to ${dayLabel(end, true)}`;
}

export const fmtUnits = (u: number) => String(Math.round(u * 10) / 10);
export const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "0");
