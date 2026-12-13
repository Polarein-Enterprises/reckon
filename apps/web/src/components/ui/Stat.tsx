import Link from "next/link";
import type { ReactNode } from "react";
import { cx } from "./cx";

/**
 * Stat tile (UI1): label (with its (?) popover) over one value, an optional quiet line under it.
 * No box: tiles sit in a row with hairlines between them (`StatRow`). Values are display strings;
 * `forecast` sets the value in italic (DESIGN.md §5). With `subHref` the quiet line is a link; it is not truncated,
 * so its 44 px touch area (globals.css) is not clipped.
 */
export function Stat({
  label,
  value,
  unit,
  sub,
  subHref,
  explain,
  forecast,
  tone,
  testId,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  sub?: ReactNode;
  subHref?: string;
  explain?: ReactNode;
  forecast?: boolean;
  /** Colour for the value when it carries a state (health ink). */
  tone?: string;
  testId?: string;
  className?: string;
}) {
  return (
    <div data-testid={testId} className={cx("flex min-w-0 flex-col gap-1 py-3 pr-4", className)}>
      <span className="flex h-5 items-center gap-1 text-xs text-ink-3">
        {label}
        {explain}
      </span>
      <span className="num flex min-w-0 items-baseline gap-1 text-xl font-medium text-ink" style={tone ? { color: tone } : undefined}>
        <span className={cx("truncate", forecast && "forecast")}>{value}</span>
        {unit ? <span className="truncate text-sm font-normal text-ink-2">{unit}</span> : null}
      </span>
      {sub && subHref ? (
        <Link href={subHref} className="num self-start text-xs text-ink-2 underline decoration-line-strong underline-offset-4 hover:text-ink hover:decoration-ink">
          {sub}
        </Link>
      ) : sub ? (
        <span className="num truncate text-xs text-ink-3">{sub}</span>
      ) : null}
    </div>
  );
}

/**
 * A grid of stat tiles separated by hairlines. `cols` fixes the column count from 768 px (two on phones);
 * without it `stat-grid` (globals.css) picks the count from the number of tiles.
 * Every tile draws its own left and top hairline and the wrapper clips the outer left ones, so the
 * separators stay right wherever the grid wraps.
 */
export function StatRow({ children, className, cols }: { children: ReactNode; className?: string; cols?: 2 | 3 | 4 | 5 }) {
  const template = cols
    ? cx("grid-cols-2", { 2: "min-[768px]:grid-cols-2", 3: "min-[768px]:grid-cols-3", 4: "min-[768px]:grid-cols-4", 5: "min-[768px]:grid-cols-5" }[cols])
    : "stat-grid";
  return (
    // Clipped sideways only (the outer hairlines), so a sub link's touch area may reach below the last row.
    <div className={cx("overflow-x-clip border-y border-line", className)}>
      <div className={cx("-mt-px -ml-[17px] grid [&>*]:border-t [&>*]:border-l [&>*]:border-line [&>*]:pl-4", template)}>{children}</div>
    </div>
  );
}

/** Section heading row: title, optional count and as-of, actions on the right. */
export function SectionHead({ title, count, meta, actions, id, as: H = "h2" }: { title: ReactNode; count?: number; meta?: ReactNode; actions?: ReactNode; id?: string; as?: "h2" | "h3" }) {
  return (
    <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2 pb-2">
      <div className="flex min-w-0 items-baseline gap-2">
        <H id={id} className="text-md font-semibold text-ink">
          {title}
        </H>
        {typeof count === "number" ? <span className="num text-sm text-ink-3">{count}</span> : null}
        {meta ? <span className="num text-xs text-ink-3">{meta}</span> : null}
      </div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}
