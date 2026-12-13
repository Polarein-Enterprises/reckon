"use client";

/*
 * The dial: Reckon's signature component. Geometry and states: DESIGN.md §11.
 * Animated values: arc length (stroke-dashoffset) and the centre number, both read from one
 * motion value on springs.dial (springs.ticker has the same stiffness and damping, and its 0.05%
 * rest threshold equals the dial's 0.0005 of a sweep, so arc and digits land together). Nothing
 * else moves.
 */
import { animate, motion, useInView, useMotionValue, useTransform } from "motion/react";
import { useEffect, useRef } from "react";
import { useMotionTokens } from "@/lib/motion";
import { HEALTH, type Health } from "@/components/ui/health";
import { IconCheck, IconPencil } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";

export type DialSize = "card" | "header" | "share";

export interface DialMilestone {
  /** Start of the milestone's slice of total scope, 0–100. */
  start: number;
  /** End of the slice, 0–100. */
  end: number;
  name?: string;
}

export interface DialProps {
  /**
   * The centre number exactly as the metrics engine formats it (`progress.text`: "62%", "<1%",
   * "99%", or "62" without the sign). Shown verbatim at rest; a trailing "%" is drawn as the
   * smaller unit. The dial never rounds or formats progress itself.
   */
  text?: string;
  /** Actual progress in basis points, 0–10000 (engine `progress.bp`). Sets the arc length. */
  bp?: number | null;
  /**
   * The project is done (engine `health.level === "done"`). The only source of the done state:
   * 10000 bp with an open zero-point item is not done.
   */
  done?: boolean;
  /**
   * Legacy / design-lab input: progress 0–100 as a float. Used for the arc only when `bp` is
   * absent, and for the centre only when `text` is absent. Never makes the dial "done".
   */
  value?: number;
  /** Planned progress for today, 0–100. Draws the lubber-line tick. */
  planned?: number;
  health: Health;
  /** Optional milestone segments on the outer ring. */
  milestones?: DialMilestone[];
  size: DialSize;
  /** Override the pixel size, keeping the size's proportions (e.g. 72 for the phone list row). */
  px?: number;
  /** Screen-reader text. Defaults to a sentence built from value, planned and health. */
  label?: string;
  /** Progress was set by hand in a status update. */
  manual?: boolean;
  /** Adds the dashed stale ring (nothing changed for N days). */
  stale?: boolean;
  /** Shows the loading state: track only, breathing. */
  loading?: boolean;
  /** Shared-element id (Motion layoutId) for same-page moves; the dashboard → detail move uses a view transition (DialTransition.tsx). */
  layoutId?: string;
  /** Where the arc starts on mount: "zero" sweeps 0 → value (default); "value" starts at rest (handed-over dial). */
  from?: "zero" | "value";
  /** Arc colour for a ring that is not project health (e.g. a contribution share, `var(--series-1)`). */
  arcColor?: string;
  /** False: the centre shows the final text from the first frame and only the arc sweeps (no count-up). */
  countUp?: boolean;
  /** Ring only, no centre number (table rows, where the percentage sits in its own column). */
  bare?: boolean;
  className?: string;
}

interface Geometry {
  size: number;
  /** arc stroke, about 3% of the diameter */
  w: number;
  /** milestone / stale ring stroke (hairline) */
  m: number;
  /** gap between the arc and the milestone ring */
  gap: number;
  tickW: number;
  /** how far the planned tick extends past each edge of the ring */
  tickExt: number;
  num: number;
  sub: number;
}

/* DESIGN.md §11: a thin arc (~3% of the diameter) over a 1 px hairline track. No graduations. */
const GEOMETRY: Record<DialSize, Geometry> = {
  card: { size: 120, w: 4, m: 1, gap: 4, tickW: 1, tickExt: 3, num: 28, sub: 0 },
  header: { size: 200, w: 6, m: 1, gap: 6, tickW: 1, tickExt: 4, num: 46, sub: 13 },
  share: { size: 280, w: 8, m: 1.25, gap: 7, tickW: 1.25, tickExt: 5, num: 64, sub: 15 },
};

const clamp = (v: number) => (Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 0);

/**
 * Rounding for the design lab and for the in-between frames of the count-up animation only:
 * floor, so it never shows more than the engine's number; "<1" for any progress under 1%.
 * Real screens pass the engine's `text`, which the dial shows as given.
 */
export function formatDialValue(v: number): string {
  const x = clamp(v);
  if (x >= 100) return "100";
  if (x > 0 && x < 1) return "<1";
  return String(Math.floor(x));
}

/** Actual progress as a 0–100 float for geometry: from `bp` when given, else `value`. */
function actualPct(bp: number | null | undefined, value: number | undefined): number {
  if (typeof bp === "number" && Number.isFinite(bp)) return clamp(bp / 100);
  return clamp(value ?? 0);
}

/** Splits the engine's text into the numeral and whether it carries a percent sign. */
function splitText(t: string): { num: string; pct: boolean } {
  const s = t.trim();
  if (s.endsWith("%")) return { num: s.slice(0, -1), pct: true };
  // Bare numerals ("62", "<1") are percentages too; anything else ("—") is shown without a unit.
  return { num: s, pct: /^<?\d+$/.test(s) };
}

/** Screen-reader sentence, e.g. "62 percent done, 8 percentage points behind plan. At risk." */
export function describeDial({
  text,
  bp,
  done = false,
  value,
  planned,
  health,
  manual,
  stale,
}: Pick<DialProps, "text" | "bp" | "done" | "value" | "planned" | "health" | "manual" | "stale">): string {
  if (health === "none") return "No progress data yet.";
  const actual = actualPct(bp, value);
  const n = splitText(text ?? formatDialValue(actual)).num.replace("<1", "less than 1");
  const parts: string[] = [];
  if (done) {
    parts.push(`Done, ${n} percent`);
  } else {
    let s = `${n} percent done`;
    if (typeof planned === "number") {
      const diff = clamp(planned) - actual;
      const pts = Math.round(Math.abs(diff));
      if (Math.abs(diff) < 0.5) s += ", on plan";
      else s += `, ${pts} percentage ${pts === 1 ? "point" : "points"} ${diff > 0 ? "behind" : "ahead of"} plan`;
    }
    parts.push(s);
    parts.push(HEALTH[health].label);
  }
  if (stale) parts.push("No recent change");
  if (manual) parts.push("Progress set by hand");
  return parts.join(". ") + ".";
}

function polar(c: number, r: number, pct: number): [number, number] {
  const a = (pct / 100) * Math.PI * 2 - Math.PI / 2;
  return [c + r * Math.cos(a), c + r * Math.sin(a)];
}

function arcPath(c: number, r: number, from: number, to: number): string {
  const [x1, y1] = polar(c, r, from);
  const [x2, y2] = polar(c, r, to);
  const large = to - from > 50 ? 1 : 0;
  // SVG geometry only (not a displayed number): trim to 0.001 px to keep the path short.
  const q = (n: number) => Math.round(n * 1000) / 1000;
  return `M ${q(x1)} ${q(y1)} A ${r} ${r} 0 ${large} 1 ${q(x2)} ${q(y2)}`;
}

export function Dial({
  text,
  bp,
  done = false,
  value,
  planned,
  health,
  milestones,
  size,
  px,
  label,
  manual = false,
  stale = false,
  loading = false,
  layoutId,
  from = "zero",
  arcColor,
  countUp = true,
  bare = false,
  className,
}: DialProps) {
  const base = GEOMETRY[size];
  const k = px ? px / base.size : 1;
  const g: Geometry = {
    size: base.size * k,
    w: Math.max(2.5, base.w * k),
    m: Math.max(1, base.m * k),
    gap: base.gap * k,
    tickW: Math.max(1, base.tickW * k),
    tickExt: base.tickExt * k,
    num: base.num * k,
    sub: base.sub * k,
  };
  const c = g.size / 2;
  const r = c - g.m - g.gap - g.w / 2;
  const rOuter = c - g.m / 2;
  const C = 2 * Math.PI * r;

  const v = actualPct(bp, value);
  const noData = health === "none";
  // The centre at rest: the engine's text when given (shown as is), else the lab's float.
  const rest = splitText(text ?? formatDialValue(v));
  const restText = rest.num;
  const arcColour = arcColor ?? (done ? HEALTH["on-track"].arc : HEALTH[health].arc);

  // Motion (MOTION_SPEC §5.2): one motion value, the arc fraction, on springs.dial. The arc and
  // the centre number both derive from it through useTransform, so React never re-renders per
  // frame. 0 → value on first view, old → new on update (interruptible: Motion keeps velocity).
  // `from="value"` starts at rest on the value (the dial handed over from the dashboard row).
  const t = useMotionTokens();
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, amount: 0.4 });
  const frac = useMotionValue(from === "value" ? v / 100 : 0);
  // Reduced motion: values are set at once and cross-fade in over 200 ms instead of sweeping.
  const fade = useMotionValue(1);
  const dashoffset = useTransform(frac, (f) => C * (1 - f));
  // While counting up, in-between frames use floor (never above the final number); once the
  // arc reaches the target the centre shows the engine's text exactly.
  const shown = useTransform(frac, (f) => {
    const p = f * 100;
    return !countUp || p >= v - 1e-6 ? restText : formatDialValue(Math.min(p, v));
  });

  useEffect(() => {
    if (!inView || loading || noData) return;
    if (t.reduced) {
      if (Math.abs(frac.get() - v / 100) < 1e-9) return;
      frac.set(v / 100);
      fade.set(0);
      const f = animate(fade, 1, t.fade.dial);
      return () => f.stop();
    }
    const a = animate(frac, v / 100, t.move.dial);
    return () => a.stop();
  }, [inView, v, loading, noData, t.reduced, t.move.dial, t.fade.dial, frac, fade]);

  const aria = loading
    ? "Loading progress"
    : (label ?? describeDial({ text, bp, done, value, planned, health, manual, stale }));

  // Milestone segments, split at the current value so finished parts read darker.
  const gapPct = (1 / (2 * Math.PI * rOuter)) * 100 * Math.max(1, k * 1.2);
  const segments: { d: string; done: boolean; key: string }[] = [];
  if (milestones && !stale && !loading) {
    milestones.forEach((ms, i) => {
      const s = clamp(Math.min(ms.start, ms.end)) + gapPct;
      const e = clamp(Math.max(ms.start, ms.end)) - gapPct;
      if (e <= s) return;
      const split = Math.min(Math.max(v, s), e);
      if (split > s) segments.push({ d: arcPath(c, rOuter, s, split), done: true, key: `${i}a` });
      if (split < e) segments.push({ d: arcPath(c, rOuter, split, e), done: false, key: `${i}b` });
    });
  }

  const showTick = typeof planned === "number" && !done && !noData && !loading;
  const [tx1, ty1] = polar(c, r - g.w / 2 - g.tickExt, clamp(planned ?? 0));
  const [tx2, ty2] = polar(c, r + g.w / 2 + g.tickExt, clamp(planned ?? 0));

  return (
    <motion.div
      ref={ref}
      layoutId={layoutId}
      role="img"
      aria-label={aria}
      className={cx("relative inline-grid shrink-0 place-items-center", className)}
      style={{ width: g.size, height: g.size }}
    >
      <svg
        width={g.size}
        height={g.size}
        viewBox={`0 0 ${g.size} ${g.size}`}
        className="absolute inset-0 overflow-visible"
        aria-hidden
      >
        {/* 1. Track: a 1 px hairline circle; dashed when there is no data */}
        <circle
          cx={c}
          cy={c}
          r={r}
          fill="none"
          stroke="var(--line-strong)"
          strokeWidth={1}
          strokeDasharray={noData && !loading ? `${2 * Math.max(1, k)} ${4 * Math.max(1, k)}` : undefined}
          className={loading ? "animate-breathe" : undefined}
        />

        {/* 3. Actual progress arc: butt caps so the arc length is exact */}
        {!noData && !loading ? (
          <motion.circle
            cx={c}
            cy={c}
            r={r}
            fill="none"
            stroke={arcColour}
            strokeWidth={g.w}
            strokeLinecap="butt"
            strokeDasharray={`${C} ${C}`}
            transform={`rotate(-90 ${c} ${c})`}
            style={{ strokeDashoffset: dashoffset, opacity: fade }}
          />
        ) : null}

        {/* 4. Milestone ring (hairline segments), or the dashed stale ring */}
        {segments.length > 0 ? (
          <g fill="none" strokeWidth={g.m} strokeLinecap="butt">
            {segments.map((s) => (
              <path key={s.key} d={s.d} stroke={s.done ? "var(--ink-3)" : "var(--line-strong)"} />
            ))}
          </g>
        ) : null}
        {stale && !loading ? (
          <circle
            cx={c}
            cy={c}
            r={rOuter}
            fill="none"
            stroke="var(--health-stale)"
            strokeWidth={g.m}
            strokeDasharray={`${3 * Math.max(1, k)} ${3 * Math.max(1, k)}`}
          />
        ) : null}

        {/* 5. Planned tick: a short 1 px ink mark across the arc, with a canvas halo so it reads over it */}
        {showTick ? (
          <g strokeLinecap="butt">
            <line
              x1={tx1}
              y1={ty1}
              x2={tx2}
              y2={ty2}
              stroke="var(--dial-halo, var(--canvas))"
              strokeWidth={g.tickW + 2}
            />
            <line x1={tx1} y1={ty1} x2={tx2} y2={ty2} stroke="var(--ink)" strokeWidth={g.tickW} />
          </g>
        ) : null}
      </svg>

      {/* 6. Centre */}
      {bare ? null : (
      <div aria-hidden className="relative flex flex-col items-center justify-center leading-none">
        {loading ? (
          <span
            className="block animate-breathe rounded-xs border border-line-strong"
            style={{ width: r * 0.8, height: g.num * 0.7 }}
          />
        ) : noData ? (
          <>
            <span className="font-display font-normal text-ink-3" style={{ fontSize: g.num * 0.8 }}>
              —
            </span>
            {g.sub ? (
              <span className="mt-2 text-ink-3" style={{ fontSize: g.sub }}>
                No tasks yet
              </span>
            ) : null}
          </>
        ) : (
          <>
            <span
              className="num flex items-baseline font-display font-medium text-ink"
              style={{ fontSize: g.num, letterSpacing: "-0.03em" }}
            >
              <motion.span style={{ opacity: fade }}>{shown}</motion.span>
              {rest.pct ? (
                <span
                  className="ml-[0.06em] font-normal text-ink-3"
                  style={{ fontSize: Math.max(9, g.num * 0.4), letterSpacing: 0 }}
                >
                  %
                </span>
              ) : null}
            </span>
            {done && g.sub ? (
              <span className="mt-2 inline-flex items-center gap-1 font-medium text-on-track-ink" style={{ fontSize: g.sub }}>
                <IconCheck size={g.sub + 2} strokeWidth={1.8} />
                Done
              </span>
            ) : g.sub ? (
              <span className="mt-1.5 text-ink-2" style={{ fontSize: g.sub }}>
                done
              </span>
            ) : null}
            {manual ? (
              g.sub ? (
                <span
                  className="mt-2 inline-flex items-center gap-1 font-medium text-ink-2"
                  style={{ fontSize: Math.max(11, g.sub - 2) }}
                >
                  <IconPencil size={Math.max(11, g.sub - 2)} />
                  Manual
                </span>
              ) : (
                <IconPencil size={Math.max(10, g.num * 0.38)} className="mt-1 text-ink-2" />
              )
            ) : null}
          </>
        )}
      </div>
      )}
    </motion.div>
  );
}
