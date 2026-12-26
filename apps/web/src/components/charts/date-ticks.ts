/** Space one character of a 12 px axis label takes, rounded up, and the least gap between labels. */
const CHAR = 6.6;
const GAP = 8;

/**
 * The date labels of an axis, as many as fit without touching. `ticksFor(n)` gives about n evenly
 * spaced dates; it is asked for fewer until all their labels fit, so an axis that has room is unchanged.
 */
export function fittingTicks(ticksFor: (count: number) => Date[], most: number, at: (d: Date) => number, label: (d: Date) => string): Date[] {
  const half = (d: Date) => (label(d).length * CHAR) / 2;
  const clear = (a: Date | undefined, b: Date) => a === undefined || at(b) - half(b) - (at(a) + half(a)) >= GAP;
  let ticks: Date[] = [];
  for (let n = most; n >= 1; n--) {
    ticks = ticksFor(n);
    if (ticks.every((d, i) => clear(ticks[i - 1], d))) return ticks;
  }
  return ticks.slice(0, 1);
}
