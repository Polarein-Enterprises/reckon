/**
 * Working-day calendar on local ISO dates (MATH_SPEC.md section 2.1).
 *
 * Dates are handled as integer day numbers (days since 1970-01-01) converted with `Date.UTC`, so no time zone can
 * shift a date. The engine never converts instants to dates; the backend supplies `*_date` fields.
 */

export type IsoDate = string; // "YYYY-MM-DD"
export type DayNum = number; // days since 1970-01-01

const MS_PER_DAY = 86_400_000;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A project repeats the same few hundred dates many thousand times, so parsed ones are remembered (emptied when full). */
const PARSED = new Map<IsoDate, DayNum>();
const PARSED_MAX = 20_000;

/** "2026-01-05" -> day number. Throws on malformed or impossible dates. */
export function dayNum(s: IsoDate): DayNum {
  const hit = PARSED.get(s);
  if (hit !== undefined) return hit;
  const n = parseDay(s);
  if (PARSED.size >= PARSED_MAX) PARSED.clear();
  PARSED.set(s, n);
  return n;
}

function parseDay(s: IsoDate): DayNum {
  const m = ISO_RE.exec(s);
  if (!m) throw new RangeError(`not an ISO date: ${s}`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) {
    throw new RangeError(`not a calendar date: ${s}`);
  }
  // Date.UTC maps years 0..99 to 1900..1999; guard against that silently.
  if (y < 100) throw new RangeError(`year out of range: ${s}`);
  return Math.round(ms / MS_PER_DAY);
}

/** Day number -> "YYYY-MM-DD". */
export function isoDate(n: DayNum): IsoDate {
  return new Date(n * MS_PER_DAY).toISOString().slice(0, 10);
}

/** ISO weekday, 1 = Monday .. 7 = Sunday. */
export function isoWeekday(n: DayNum): number {
  // 1970-01-01 (day 0) was a Thursday (ISO 4).
  return ((((n + 3) % 7) + 7) % 7) + 1;
}

/** ISO 8601 week-numbering year and week of a date. */
export function isoWeek(n: DayNum): { year: number; week: number } {
  const wd = isoWeekday(n);
  const thursday = n + (4 - wd); // the Thursday of this ISO week decides the year
  const year = new Date(thursday * MS_PER_DAY).getUTCFullYear();
  const jan1 = Math.round(Date.UTC(year, 0, 1) / MS_PER_DAY);
  const week = Math.floor((thursday - jan1) / 7) + 1;
  return { year, week };
}

/** Add calendar days to an ISO date. */
export function addCalendarDays(s: IsoDate, k: number): IsoDate {
  return isoDate(dayNum(s) + k);
}

export interface CalendarInput {
  working_weekdays?: readonly number[];
  holidays?: readonly IsoDate[];
}

const MONDAY0 = 4; // 1970-01-05 is a Monday

function floorDiv(a: number, b: number): number {
  return Math.floor(a / b);
}

export class Calendar {
  readonly weekdays: ReadonlySet<number>;
  readonly holidays: ReadonlySet<DayNum>;
  /** Holidays that fall on working weekdays, sorted (only these change counts). */
  private readonly effHolidays: readonly DayNum[];
  /** prefix[r] = working weekdays among Mon..(Mon + r), r in 0..6 */
  private readonly prefix: readonly number[];
  private readonly perWeek: number;

  constructor(cal: CalendarInput = {}) {
    const wds = cal.working_weekdays ?? [1, 2, 3, 4, 5];
    for (const w of wds) {
      if (!Number.isInteger(w) || w < 1 || w > 7) throw new RangeError(`bad ISO weekday: ${w}`);
    }
    this.weekdays = new Set(wds);
    if (this.weekdays.size === 0) throw new RangeError("calendar has no working weekdays");
    const hs = new Set<DayNum>();
    for (const h of cal.holidays ?? []) hs.add(dayNum(h));
    this.holidays = hs;
    this.effHolidays = [...hs].filter((h) => this.weekdays.has(isoWeekday(h))).sort((a, b) => a - b);
    const prefix: number[] = [];
    let c = 0;
    for (let r = 0; r < 7; r++) {
      if (this.weekdays.has(r + 1)) c++;
      prefix.push(c);
    }
    this.prefix = prefix;
    this.perWeek = c;
  }

  /** Number of working weekdays per week (for "per week" displays). */
  get workingDaysPerWeek(): number {
    return this.perWeek;
  }

  isWorkingDay(x: DayNum): boolean {
    return this.weekdays.has(isoWeekday(x)) && !this.holidays.has(x);
  }

  /** Working weekdays (ignoring holidays) in (-inf, x], up to a constant. */
  private weekdayCount(x: DayNum): number {
    const o = x - MONDAY0;
    const q = floorDiv(o, 7);
    const r = o - 7 * q;
    return q * this.perWeek + (this.prefix[r] as number);
  }

  /** Effective holidays h with h <= x (count). */
  private holidaysUpTo(x: DayNum): number {
    const a = this.effHolidays;
    let lo = 0;
    let hi = a.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((a[mid] as number) <= x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Working days in the half-open interval (a, b]; 0 if b <= a. */
  between(a: DayNum, b: DayNum): number {
    if (b <= a) return 0;
    return this.weekdayCount(b) - this.weekdayCount(a) - (this.holidaysUpTo(b) - this.holidaysUpTo(a));
  }

  /** Working days in [start, x] (day index of x when start is day 1). */
  index(start: DayNum, x: DayNum): number {
    return this.between(start - 1, x);
  }

  /** The k-th working day after x (k >= 1); k = 0 returns x. */
  add(x: DayNum, k: number): DayNum {
    if (k <= 0) return x;
    // Jump whole weeks first (holidays are then corrected by stepping), then step.
    let cur = x;
    let left = k;
    while (left > 0) {
      if (left > this.perWeek * 2) {
        const weeks = Math.floor(left / this.perWeek) - 1;
        const next = cur + weeks * 7;
        left -= this.between(cur, next);
        cur = next;
        continue;
      }
      cur += 1;
      if (this.isWorkingDay(cur)) left -= 1;
    }
    return cur;
  }

  /** Inverse of `index` for k >= 1. */
  dateOfIndex(start: DayNum, k: number): DayNum {
    return this.add(start - 1, k);
  }

  /** Latest working day <= x. */
  prev(x: DayNum): DayNum {
    let y = x;
    while (!this.isWorkingDay(y)) y -= 1;
    return y;
  }

  /** The n working days ending at prev(end), oldest first. */
  lastN(end: DayNum, n: number): DayNum[] {
    const out: DayNum[] = [];
    let x = this.prev(end);
    while (out.length < n) {
      if (this.isWorkingDay(x)) out.push(x);
      x -= 1;
    }
    return out.reverse();
  }

  // ---- ISO-string conveniences for callers outside the engine

  betweenDates(a: IsoDate, b: IsoDate): number {
    return this.between(dayNum(a), dayNum(b));
  }
  indexDates(start: IsoDate, x: IsoDate): number {
    return this.index(dayNum(start), dayNum(x));
  }
  addDates(x: IsoDate, k: number): IsoDate {
    return isoDate(this.add(dayNum(x), k));
  }
  isWorkingDate(x: IsoDate): boolean {
    return this.isWorkingDay(dayNum(x));
  }
}
