import type { TaskStatus } from "./model";

/**
 * Monochrome status marks, stroke only (no fills): a dashed ring for backlog, a ring for to do,
 * a ring with a half or three-quarter inner arc for in progress and in review, a tick for done,
 * a cross for cancelled. The word is always next to it or in its accessible name.
 */
export function StatusGlyph({ status, size = 16, className }: { status: TaskStatus; size?: number; className?: string }) {
  const c = 8;
  const r = 6.25;
  const inner = 3.2;
  const arc = (frac: number) => {
    const a = frac * 2 * Math.PI;
    const x = c + inner * Math.sin(a);
    const y = c - inner * Math.cos(a);
    return `M ${c} ${c - inner} A ${inner} ${inner} 0 ${frac > 0.5 ? 1 : 0} 1 ${x} ${y}`;
  };
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.3} aria-hidden className={className}>
      {status === "backlog" ? <circle cx={c} cy={c} r={r} strokeDasharray="2.2 2" /> : <circle cx={c} cy={c} r={r} />}
      {status === "in_progress" ? <path d={arc(0.5)} strokeWidth={2.4} /> : null}
      {status === "in_review" ? <path d={arc(0.75)} strokeWidth={2.4} /> : null}
      {status === "done" ? <path d="M5.2 8.2l1.9 1.9 3.8-4.1" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" /> : null}
      {status === "cancelled" ? <path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" strokeLinecap="round" /> : null}
    </svg>
  );
}
