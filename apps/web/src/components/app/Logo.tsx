import { cx } from "@/components/ui/cx";

const R = 8.5;
const C = 2 * Math.PI * R;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Point on the ring at `pct` of the way round, clockwise from 12 o'clock, at radius `r`. */
function at(pct: number, r: number) {
  const a = (pct / 100) * 2 * Math.PI;
  return { x: 12 + r * Math.sin(a), y: 12 - r * Math.cos(a) };
}

/**
 * The mark: the dial reduced to a hairline ring, a thin ink arc of progress and the planned tick
 * ahead of it. Same drawing as `app/icon.svg`. Monochrome; colours follow the theme tokens.
 */
export function LogoMark({ size = 28, className }: { size?: number; className?: string }) {
  // The tick ends at the arc's outer edge (R + half the 2.2 stroke), so nothing pokes outside the ring.
  const p1 = at(75, R - 3);
  const p2 = at(75, R + 1.1);
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden className={className}>
      <circle cx="12" cy="12" r={R} stroke="var(--line-strong)" strokeWidth="1" />
      <circle
        cx="12"
        cy="12"
        r={R}
        stroke="var(--ink)"
        strokeWidth="2.2"
        strokeDasharray={`${r2(0.62 * C)} ${r2(C)}`}
        transform="rotate(-90 12 12)"
      />
      <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="var(--ink)" strokeWidth="1.2" />
    </svg>
  );
}

/** Mark plus the wordmark in the display face. */
export function Logo({ className, showWord = true }: { className?: string; showWord?: boolean }) {
  return (
    <span className={cx("inline-flex items-center gap-2.5", className)}>
      <LogoMark />
      {showWord ? <span className="text-display text-lg leading-none font-semibold text-ink">Reckon</span> : null}
    </span>
  );
}
