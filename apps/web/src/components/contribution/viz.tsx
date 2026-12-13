"use client";

import { Dial } from "@/components/dial/Dial";
import type { DifficultyBand } from "@/server/services/contribution-types";
import { BAND_COLOUR, BAND_LABEL, BAND_ORDER, bandEntries, ratio, units } from "./format";

/**
 * A member's earned share as a ring: the arc is the earned share (series blue, not a health colour), the tick is the
 * expected share. The arc sweeps 0 -> value once on view on the dial spring (critical damping, no overshoot); the
 * centre shows the engine's percent from the first frame, so no in-between number is ever on screen.
 */
export function ShareRing({ share, percent, expectedShare, label, px = 72 }: { share: string | null; percent: number | null; expectedShare?: string | null; label: string; px?: number }) {
  const has = share !== null && percent !== null;
  return (
    <Dial
      size="card"
      px={px}
      health={has ? "on-track" : "none"}
      arcColor="var(--series-1)"
      countUp={false}
      text={has ? `${percent}%` : undefined}
      value={has ? ratio(share) * 100 : 0}
      planned={expectedShare ? ratio(expectedShare) * 100 : undefined}
      label={label}
    />
  );
}

/** Delivered effort by difficulty band: one thin stacked bar, hardest first, 2 px gaps; text equivalent for readers. */
export function BandBar({ by, className }: { by: Record<DifficultyBand, number>; className?: string }) {
  const parts = bandEntries(by);
  const text = parts.length ? parts.map(([b, cu]) => `${BAND_LABEL[b]} ${units(cu)} units`).join(", ") : "Nothing delivered yet";
  return (
    <div role="img" aria-label={`Difficulty mix: ${text}`} className={`flex h-1.5 w-full gap-0.5 ${className ?? ""}`}>
      {parts.length ? (
        parts.map(([b, cu]) => <span key={b} title={`${BAND_LABEL[b]}: ${units(cu)} units`} className="block h-full min-w-0.5" style={{ flexGrow: cu, flexBasis: 0, background: BAND_COLOUR[b] }} />)
      ) : (
        <span className="block h-px w-full self-center bg-line-strong" />
      )}
    </div>
  );
}

/** One legend for every band bar on the screen. */
export function BandLegend({ only }: { only?: readonly DifficultyBand[] }) {
  const list = only ? BAND_ORDER.filter((b) => only.includes(b)) : BAND_ORDER;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2" aria-label="Difficulty bands">
      {list.map((b) => (
        <li key={b} className="inline-flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-1.5 w-3" style={{ background: BAND_COLOUR[b] }} />
          {BAND_LABEL[b]}
        </li>
      ))}
    </ul>
  );
}

/** A percentile from 0 to 100 as a 1 px track with a 3 px line from zero (same mark as the score page). */
export function PercentBar({ value, label }: { value: number | null; label: string }) {
  return (
    <svg role="img" aria-label={value === null ? `${label}: no value` : `${label}: ${value} of 100`} viewBox="0 0 100 3" preserveAspectRatio="none" className="block h-[3px] w-full overflow-visible">
      <line x1={0} x2={100} y1={1.5} y2={1.5} stroke="var(--line-strong)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      {value !== null && value > 0 ? <line x1={0} x2={Math.min(100, value)} y1={1.5} y2={1.5} stroke="var(--series-1)" strokeWidth={3} vectorEffect="non-scaling-stroke" /> : null}
    </svg>
  );
}
