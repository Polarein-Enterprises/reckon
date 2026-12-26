/**
 * The tree walk of 27.2.2 and 27.2.5, laid out for speed. Same sum, bit for bit, as walking the LightGBM arrays one
 * node at a time (math-ref/learned.py, `gbm_centre`; test/trees.test.ts compares the two):
 *
 * - each input is replaced by its rank among the thresholds its feature is split on, so a split compares two integers;
 * - the direction is computed, not branched on, and four trees are walked side by side (random branches cost most of
 *   the time); a leaf points at itself;
 * - leaf values are still added in tree order;
 * - tasks whose inputs have the same ranks reach the same leaves, so the sum is remembered per rank vector.
 */
export interface RawTree {
  f: number[];
  t: number[];
  l: number[];
  r: number[];
  m: number[];
  v: number[];
}

export interface Forest {
  /** Per feature: its thresholds, ascending. */
  cuts: Float64Array[];
  /** 4 numbers per node: input slot, rank of the threshold, left node, right node (as offsets in this array). */
  nodes: Int32Array;
  /** Leaf value per node. */
  values: Float64Array;
  roots: Int32Array;
  /** Input slots of the row being walked, three per feature (see `ranks`). */
  slots: Int32Array;
  seen: Map<string, number>;
}

const GRID = 1048576; // 2^20
const NAN_RIGHT = 65535;
/** Rank vectors remembered per forest; the memory is emptied when full. */
const SEEN_MAX = 20000;

/** Position of the first cut >= v. */
function rank(cuts: Float64Array, v: number): number {
  let lo = 0;
  let hi = cuts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((cuts[mid] as number) < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function plant(trees: readonly RawTree[], features: number): Forest {
  const sets = Array.from({ length: features }, () => new Set<number>());
  let size = 0;
  for (const t of trees) {
    size += t.f.length + t.v.length;
    for (let i = 0; i < t.f.length; i++) (sets[t.f[i] as number] as Set<number>).add(t.t[i] as number);
  }
  const cuts = sets.map((s) => Float64Array.from(s).sort());
  if (cuts.some((c) => c.length >= NAN_RIGHT)) throw new RangeError("too many thresholds");
  const nodes = new Int32Array(size * 4);
  const values = new Float64Array(size);
  const roots = new Int32Array(trees.length);
  let p = 0;
  trees.forEach((t, k) => {
    const first = p;
    const at = (j: number): number => 4 * (j >= 0 ? first + j : first + t.f.length + ~j);
    roots[k] = 4 * first;
    for (let i = 0; i < t.f.length; i++, p++) {
      const f = t.f[i] as number;
      const missing = (t.m[i] as number) >> 1; // LightGBM: 0 = a missing input reads as 0, 2 = it takes the default side
      if (missing === 1) throw new RangeError("zero-as-missing splits are not supported");
      nodes[4 * p] = 3 * f + (missing === 2 ? (t.m[i] as number) & 1 : 2);
      nodes[4 * p + 1] = rank(cuts[f] as Float64Array, t.t[i] as number);
      nodes[4 * p + 2] = at(t.l[i] as number);
      nodes[4 * p + 3] = at(t.r[i] as number);
    }
    for (const v of t.v) {
      nodes[4 * p + 2] = nodes[4 * p + 3] = 4 * p;
      values[p++] = v;
    }
  });
  return { cuts, nodes, values, roots, slots: new Int32Array(3 * features), seen: new Map() };
}

/**
 * Fills `slots`: per feature the rank for splits that send a missing input right, left, or read it as 0. An input goes
 * left when its rank is at most the threshold's. Returns the key of the rank vector.
 *
 * Inputs are snapped to multiples of 2^-20 (exact in binary): Python's and JavaScript's log differ in the last bit now
 * and then, and a split is a step, so without the snap such a bit could move a task to the other side. Then rounded to
 * single precision, as LightGBM saw them in training.
 */
function ranks(fo: Forest, x: readonly number[]): string {
  const s = fo.slots;
  const key = new Array<number>(fo.cuts.length);
  for (let f = 0; f < fo.cuts.length; f++) {
    const v = x[f] as number;
    const nan = Number.isNaN(v);
    const r = rank(fo.cuts[f] as Float64Array, nan ? 0 : Math.fround(Math.floor(v * GRID + 0.5) / GRID));
    s[3 * f] = nan ? NAN_RIGHT : r;
    s[3 * f + 1] = nan ? -1 : r;
    s[3 * f + 2] = r;
    key[f] = nan ? NAN_RIGHT : r;
  }
  return String.fromCharCode(...key);
}

/** Sum of the trees' leaf values, trees in order. */
export function walk(fo: Forest, x: readonly number[]): number {
  const key = ranks(fo, x);
  const hit = fo.seen.get(key);
  if (hit !== undefined) return hit;
  const { nodes: N, values: V, roots, slots: s } = fo;
  const n = roots.length;
  // Next node: offset 2 (left) while the input's rank is at most the threshold's, else 3 (the sign bit of the difference).
  const next = (i: number): number => N[i + 2 + (((N[i + 1] as number) - (s[N[i] as number] as number)) >>> 31)] as number;
  let sum = 0;
  let k = 0;
  for (; k + 4 <= n; k += 4) {
    let a = roots[k] as number;
    let b = roots[k + 1] as number;
    let c = roots[k + 2] as number;
    let d = roots[k + 3] as number;
    for (;;) {
      const a2 = next(a);
      const b2 = next(b);
      const c2 = next(c);
      const d2 = next(d);
      if (((a2 ^ a) | (b2 ^ b) | (c2 ^ c) | (d2 ^ d)) === 0) break;
      a = a2;
      b = b2;
      c = c2;
      d = d2;
    }
    sum += V[a >> 2] as number;
    sum += V[b >> 2] as number;
    sum += V[c >> 2] as number;
    sum += V[d >> 2] as number;
  }
  for (; k < n; k++) {
    let a = roots[k] as number;
    for (let a2 = next(a); a2 !== a; a2 = next(a)) a = a2;
    sum += V[a >> 2] as number;
  }
  if (fo.seen.size >= SEEN_MAX) fo.seen.clear();
  fo.seen.set(key, sum);
  return sum;
}
