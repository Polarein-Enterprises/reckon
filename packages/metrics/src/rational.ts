/**
 * Exact rationals on bigint (MATH_SPEC.md section 1).
 *
 * Every displayed ratio is computed with these. Values are immutable and always in lowest terms with a positive
 * denominator, so structural equality is numeric equality and `toString()` is the canonical `"num/den"` form.
 */

function gcd(a: bigint, b: bigint): bigint {
  if (a < 0n) a = -a;
  if (b < 0n) b = -b;
  while (b !== 0n) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}

/** Anything a public function accepts where a rational is expected. */
export type RationalLike = Rational | bigint | number | string;

export class Rational {
  readonly n: bigint;
  readonly d: bigint;

  private constructor(n: bigint, d: bigint) {
    this.n = n;
    this.d = d;
  }

  /** Build n/d and reduce. Throws on a zero denominator. */
  static of(n: bigint | number, d: bigint | number = 1n): Rational {
    let nn = typeof n === "bigint" ? n : toBigInt(n);
    let dd = typeof d === "bigint" ? d : toBigInt(d);
    if (dd === 0n) throw new RangeError("zero denominator");
    if (dd < 0n) {
      nn = -nn;
      dd = -dd;
    }
    if (dd === 1n) return new Rational(nn, 1n);
    const g = gcd(nn, dd);
    return g === 1n ? new Rational(nn, dd) : new Rational(nn / g, dd / g);
  }

  static readonly ZERO = new Rational(0n, 1n);
  static readonly ONE = new Rational(1n, 1n);

  /**
   * Parse `"n/d"`, an integer string, a finite decimal string ("0.95") or a safe integer number.
   * Non-integer JS numbers are rejected: they are not exact.
   */
  static from(x: RationalLike): Rational {
    if (x instanceof Rational) return x;
    if (typeof x === "bigint") return Rational.of(x, 1n);
    if (typeof x === "number") {
      if (!Number.isSafeInteger(x)) throw new RangeError(`not an exact integer: ${x}`);
      return Rational.of(BigInt(x), 1n);
    }
    const s = x.trim();
    const slash = s.indexOf("/");
    if (slash >= 0) {
      return Rational.of(parseBigInt(s.slice(0, slash)), parseBigInt(s.slice(slash + 1)));
    }
    const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(s);
    if (!m || (m[2] === "" && (m[3] ?? "") === "")) throw new RangeError(`not a rational: ${x}`);
    const sign = m[1] === "-" ? -1n : 1n;
    const intPart = m[2] === "" ? 0n : BigInt(m[2] as string);
    const frac = m[3] ?? "";
    const den = 10n ** BigInt(frac.length);
    const num = intPart * den + (frac === "" ? 0n : BigInt(frac));
    return Rational.of(sign * num, den);
  }

  add(o: Rational | bigint | number): Rational {
    const r = lift(o);
    if (this.d === r.d) return Rational.of(this.n + r.n, this.d);
    return Rational.of(this.n * r.d + r.n * this.d, this.d * r.d);
  }

  sub(o: Rational | bigint | number): Rational {
    const r = lift(o);
    if (this.d === r.d) return Rational.of(this.n - r.n, this.d);
    return Rational.of(this.n * r.d - r.n * this.d, this.d * r.d);
  }

  mul(o: Rational | bigint | number): Rational {
    const r = lift(o);
    return Rational.of(this.n * r.n, this.d * r.d);
  }

  div(o: Rational | bigint | number): Rational {
    const r = lift(o);
    if (r.n === 0n) throw new RangeError("division by zero");
    return Rational.of(this.n * r.d, this.d * r.n);
  }

  neg(): Rational {
    return Rational.of(-this.n, this.d);
  }

  cmp(o: Rational | bigint | number): -1 | 0 | 1 {
    const r = lift(o);
    const a = this.n * r.d;
    const b = r.n * this.d;
    return a < b ? -1 : a > b ? 1 : 0;
  }

  eq(o: Rational | bigint | number): boolean {
    return this.cmp(o) === 0;
  }
  lt(o: Rational | bigint | number): boolean {
    return this.cmp(o) < 0;
  }
  le(o: Rational | bigint | number): boolean {
    return this.cmp(o) <= 0;
  }
  gt(o: Rational | bigint | number): boolean {
    return this.cmp(o) > 0;
  }
  ge(o: Rational | bigint | number): boolean {
    return this.cmp(o) >= 0;
  }

  isZero(): boolean {
    return this.n === 0n;
  }

  /** Largest integer <= this. */
  floor(): bigint {
    return floorDiv(this.n, this.d);
  }

  /** Smallest integer >= this. */
  ceil(): bigint {
    return -floorDiv(-this.n, this.d);
  }

  /** Nearest integer, ties to even (Python `round(Fraction)`). */
  roundHalfEven(): bigint {
    const fl = floorDiv(this.n, this.d);
    const rem2 = 2n * (this.n - fl * this.d); // 2 x fractional part x d, in [0, 2d)
    if (rem2 < this.d) return fl;
    if (rem2 > this.d) return fl + 1n;
    return fl % 2n === 0n ? fl : fl + 1n;
  }

  /** Canonical exact serialisation `"num/den"` (section 1). */
  toString(): string {
    return `${this.n}/${this.d}`;
  }

  toJSON(): string {
    return this.toString();
  }

  /** Approximate value, for chart geometry only. Never for displayed numbers. */
  toNumber(): number {
    return Number(this.n) / Number(this.d);
  }
}

function lift(o: Rational | bigint | number): Rational {
  if (o instanceof Rational) return o;
  return Rational.of(typeof o === "bigint" ? o : toBigInt(o), 1n);
}

function toBigInt(x: number): bigint {
  if (!Number.isSafeInteger(x)) throw new RangeError(`not an exact integer: ${x}`);
  return BigInt(x);
}

function parseBigInt(s: string): bigint {
  const t = s.trim();
  if (!/^[+-]?\d+$/.test(t)) throw new RangeError(`not an integer: ${s}`);
  return BigInt(t);
}

function floorDiv(a: bigint, b: bigint): bigint {
  // b > 0 always (denominators are positive).
  const q = a / b;
  return a % b !== 0n && a < 0n ? q - 1n : q;
}

/** Shorthand: `R(3, 4)`, `R("19/20")`, `R(5)`. */
export function R(n: RationalLike, d?: bigint | number): Rational {
  if (d !== undefined) {
    if (n instanceof Rational || typeof n === "string") return Rational.from(n).div(lift(d));
    return Rational.of(n, d);
  }
  return Rational.from(n);
}

/** Canonical output: `"n/d"` or null. */
export function frac(x: Rational | bigint | number | null | undefined): string | null {
  if (x === null || x === undefined) return null;
  return lift(x).toString();
}

/** Integer as a JS number (throws if it does not fit exactly). */
export function int(x: bigint): number {
  const n = Number(x);
  if (!Number.isSafeInteger(n)) throw new RangeError(`integer too large: ${x}`);
  return n;
}

// ------------------------------------------------------------------ display helpers (section 1.1)

export interface PercentDisplay {
  bp: number | null;
  display: number | null;
  text: string;
}

/**
 * Progress-style display: floor to whole percent, `<1%` when 0 < x < 1%, 100% only when x = 1. Also basis points
 * `floor(10000 x)`. With `workRemaining` (some in-scope work item is not done), x = 1 shows 99% and bp 9999, so the
 * dial never reads 100 with work left (spec 1.1, section 1.1).
 */
export function percentDisplay(x: Rational | null, workRemaining = false): PercentDisplay {
  if (x === null) return { bp: null, display: null, text: "—" };
  if (workRemaining && x.eq(1)) return { bp: 9999, display: 99, text: "99%" };
  const bp = int(x.mul(10000).floor());
  const pct = int(x.mul(100).floor());
  const text = x.gt(0) && pct === 0 ? "<1%" : `${pct}%`;
  return { bp, display: pct, text };
}

export interface ProbabilityDisplay {
  exact: string;
  display: number;
  text: string;
}

/** Chance display: whole percent half-even, clamped to 1..99 unless 0 or all runs; `<1%` / `>99%` in those bands. */
export function probabilityDisplay(count: number, n: number, down = false): ProbabilityDisplay {
  const x = Rational.of(count, n);
  let pct = down ? Math.floor((count * 100) / n) : int(x.mul(100).roundHalfEven());
  const partial = count > 0 && count < n;
  if (partial) pct = Math.min(Math.max(pct, 1), 99);
  let text = `${pct}%`;
  if (partial && x.lt(R(1, 100))) text = "<1%";
  if (partial && x.gt(R(99, 100))) text = ">99%";
  return { exact: x.toString(), display: pct, text };
}

function fmtFixed(x: Rational, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  let h = x.mul(scale).roundHalfEven();
  const sign = h < 0n ? "-" : "";
  if (h < 0n) h = -h;
  const whole = h / scale;
  const part = (h % scale).toString().padStart(decimals, "0");
  return `${sign}${whole}.${part}`;
}

/** Two decimals, half to even (SPI, SPI(t)). */
export function fmt2(x: Rational): string {
  return fmtFixed(x, 2);
}

/** One decimal, half to even (throughput per week). */
export function fmt1(x: Rational): string {
  return fmtFixed(x, 1);
}

/** Whole number, half to even, as a JS number (scores, components, percentiles, days ahead). */
export function roundHalfEven(x: Rational): number {
  return int(x.roundHalfEven());
}

/** "9 working days behind" / "1 working day ahead" / "on plan". */
export function daysText(n: number): string {
  if (n === 0) return "on plan";
  const unit = Math.abs(n) === 1 ? "working day" : "working days";
  return `${Math.abs(n)} ${unit} ${n > 0 ? "ahead" : "behind"}`;
}

/** Median of integers; even count -> mean of the middle two rounded half to even (section 3.2). */
export function medianHalfEven(values: readonly number[]): number {
  if (values.length === 0) throw new RangeError("median of empty list");
  const v = [...values].sort((a, b) => a - b);
  const n = v.length;
  if (n % 2 === 1) return v[(n - 1) / 2] as number;
  return roundHalfEven(Rational.of((v[n / 2 - 1] as number) + (v[n / 2] as number), 2));
}

/** Exact median (even count -> mean of the middle two, as a rational). */
export function medianExact(values: readonly number[]): Rational {
  if (values.length === 0) throw new RangeError("median of empty list");
  const v = [...values].sort((a, b) => a - b);
  const n = v.length;
  if (n % 2 === 1) return Rational.of(v[(n - 1) / 2] as number);
  return Rational.of((v[n / 2 - 1] as number) + (v[n / 2] as number), 2);
}

/** Type-1 quantile (inverse empirical CDF): `x_(ceil(p n))`, 1-based (section 7.3). `sorted` ascending. */
export function quantileType1<T>(sorted: ArrayLike<T>, p: Rational): T {
  const n = sorted.length;
  if (n === 0) throw new RangeError("quantile of empty list");
  let k = int(p.mul(n).ceil());
  k = Math.min(Math.max(k, 1), n);
  return sorted[k - 1] as T;
}

/** Integer square root: the largest r with r^2 <= n (n >= 0). */
export function isqrt(n: bigint): bigint {
  if (n < 0n) throw new RangeError("isqrt of a negative number");
  if (n < 2n) return n;
  // Newton's method from an upper bound; converges monotonically from above.
  let x = 1n << BigInt(Math.ceil(n.toString(2).length / 2));
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

export const SQRT_DIGITS = 12;

/**
 * Normative square root (MATH_SPEC.md 1.2): `isqrt(floor(x * 10^24)) / 10^12`, sqrt(x) truncated to 12 decimals.
 * Exact whenever sqrt(x) has at most 12 decimals; otherwise low by less than 1e-12. Integer-only.
 */
export function sqrtFloor(x: Rational, digits = SQRT_DIGITS): Rational {
  if (x.n < 0n) throw new RangeError("sqrt of a negative number");
  const scale = 10n ** BigInt(2 * digits);
  return Rational.of(isqrt(x.mul(scale).floor()), 10n ** BigInt(digits));
}

/** Probability display (1.1) for an exact probability in [0, 1]; the same rule as `probabilityDisplay`. */
export function chanceDisplay(x: Rational): ProbabilityDisplay {
  if (x.lt(0) || x.gt(1)) throw new RangeError("probability out of range");
  let pct = int(x.mul(100).roundHalfEven());
  const partial = x.gt(0) && x.lt(1);
  if (partial) pct = Math.min(Math.max(pct, 1), 99);
  let text = `${pct}%`;
  if (partial && x.lt(R(1, 100))) text = "<1%";
  if (partial && x.gt(R(99, 100))) text = ">99%";
  return { exact: x.toString(), display: pct, text };
}
