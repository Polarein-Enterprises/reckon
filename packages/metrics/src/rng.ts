/**
 * Seeded PRNG, bit-identical with math-ref/rng.py (MATH_SPEC.md section 2.3).
 *
 * seed string -> UTF-8 -> cyrb128 -> four uint32 -> sfc32, first 12 outputs discarded.
 */

/** UTF-8 bytes of a string (no TextEncoder dependency, so the package runs anywhere). */
export function utf8(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const lo = s.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        c = 0x10000 + ((c - 0xd800) << 10) + (lo - 0xdc00);
        i++;
      } else c = 0xfffd;
    } else if (c >= 0xd800 && c <= 0xdfff) {
      c = 0xfffd; // lone surrogate, as TextEncoder does
    }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

export function cyrb128(seed: string): [number, number, number, number] {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (const k of utf8(seed)) {
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

const TWO_32 = 4294967296;
const MAX_INDEX_N = 1 << 21;

export class Sfc32 {
  static readonly WARMUP = 12;
  private a: number;
  private b: number;
  private c: number;
  private d: number;

  constructor(seed: string) {
    const [a, b, c, d] = cyrb128(seed);
    this.a = a | 0;
    this.b = b | 0;
    this.c = c | 0;
    this.d = d | 0;
    for (let i = 0; i < Sfc32.WARMUP; i++) this.nextU32();
  }

  /** Next uint32. */
  nextU32(): number {
    const a = this.a;
    const b = this.b;
    const c = this.c;
    const d = this.d;
    const t = (((a + b) | 0) + d) | 0;
    this.d = (d + 1) | 0;
    this.a = b ^ (b >>> 9);
    this.b = (c + (c << 3)) | 0;
    const cr = (c << 21) | (c >>> 11);
    this.c = (cr + t) | 0;
    return t >>> 0;
  }

  /** Integer in [0, n): floor(u32 x n / 2^32). Exact in float64 for n <= 2^21. */
  index(n: number): number {
    if (!(n > 0) || n > MAX_INDEX_N || !Number.isInteger(n)) throw new RangeError("n out of range");
    return Math.floor((this.nextU32() * n) / TWO_32);
  }

  /**
   * Days until draws from `days` (one `index` draw a day) add up to at least `left`, or `max` + 1 when they do not within
   * `max` days. The same draws as calling `index` in a loop; this one runs millions of times, so it keeps the state in
   * local variables and, where 32 bits are enough, takes floor(u32 x n / 2^32) in whole numbers (the two halves of u32).
   */
  daysToFinish(left: number, days: Int32Array, max: number): number {
    const n = days.length;
    if (!(n > 0 && n <= 1 << 14 && left <= 0x7fffffff)) {
      for (let k = 1; k <= max; k++) {
        left -= days[this.index(n)] as number;
        if (left <= 0) return k;
      }
      return max + 1;
    }
    let { a, b, c, d } = this;
    let rest = left | 0;
    let k = 0;
    while (k < max) {
      const t = (((a + b) | 0) + d) | 0;
      d = (d + 1) | 0;
      a = b ^ (b >>> 9);
      b = (c + (c << 3)) | 0;
      c = (((c << 21) | (c >>> 11)) + t) | 0;
      rest = (rest - (days[(Math.imul(t >>> 16, n) + (Math.imul(t & 65535, n) >>> 16)) >>> 16] as number)) | 0;
      k = (k + 1) | 0;
      if (rest <= 0) break;
    }
    this.a = a;
    this.b = b;
    this.c = c;
    this.d = d;
    return rest <= 0 ? k : max + 1;
  }
}

/** Monte Carlo seed string (section 2.3): forecast reproducible per project per day. */
export function mcSeed(projectId: string, asOf: string): string {
  return `${projectId}|${asOf}|mc`;
}
