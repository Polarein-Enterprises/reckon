import { HEALTH, type Health } from "./health";
import { cx } from "./cx";

/**
 * Thin progress line for lists and milestones (DESIGN.md §13). Drawn as SVG strokes, like the dial:
 * a 1 px hairline track and a 2 px value line in the health colour (or ink). No fills.
 * The value uses the exact number; the label and value sit outside the line.
 */
export function Progress({
  value,
  max = 100,
  health,
  label,
  valueText,
  size = "md",
  className,
}: {
  value: number;
  max?: number;
  /** Colours the value line; omit for ink. */
  health?: Health;
  /** Visible label on the left; also the accessible name. */
  label?: string;
  /** Visible value on the right, e.g. "62%" or "34 of 55 points". */
  valueText?: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const stroke = health ? HEALTH[health].arc : "var(--ink-2)";
  const w = size === "sm" ? 1.5 : 2;
  return (
    <div className={cx("flex flex-col gap-1.5", className)}>
      {label || valueText ? (
        <div className="flex items-baseline justify-between gap-3 text-sm">
          {label ? <span className="text-ink-2">{label}</span> : <span />}
          {valueText ? <span className="num font-medium text-ink">{valueText}</span> : null}
        </div>
      ) : null}
      <svg
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={valueText}
        className="block h-0.5 w-full overflow-visible"
        preserveAspectRatio="none"
        viewBox="0 0 100 2"
      >
        <line x1="0" y1="1" x2="100" y2="1" stroke="var(--line-strong)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        {pct > 0 ? (
          <line x1="0" y1="1" x2={pct} y2="1" stroke={stroke} strokeWidth={w} vectorEffect="non-scaling-stroke" />
        ) : null}
      </svg>
    </div>
  );
}
