import type { HTMLAttributes } from "react";
import { cx } from "./cx";

/**
 * Placeholder shaped like the content it stands in for. No fill: a 1 px hairline outline that
 * breathes (opacity only; stops under reduced motion). Add `rounded-full` for a dial placeholder.
 */
export function Skeleton({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden
      className={cx("animate-breathe rounded-xs border border-line-strong", className)}
      {...rest}
    />
  );
}

/** Lines of text-shaped skeletons; the last line is shorter so it reads as a paragraph. */
export function SkeletonText({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <div className={cx("flex flex-col gap-2", className)} aria-hidden>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className={cx("h-2.5", i === lines - 1 ? "w-3/5" : "w-full")} />
      ))}
    </div>
  );
}
