import type { ReactNode } from "react";
import { cx } from "./cx";

/**
 * Empty, error and offline states share one shape and no box (DESIGN.md §14): a short heading,
 * one line on what to do, then the actions. An optional icon sits bare beside the heading,
 * never in a tile or illustration. Errors put the icon in the danger colour.
 */
export function EmptyState({
  icon,
  title,
  children,
  action,
  tone = "neutral",
  className,
  compact = false,
}: {
  icon?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  tone?: "neutral" | "error";
  className?: string;
  compact?: boolean;
}) {
  return (
    <div
      role={tone === "error" ? "alert" : undefined}
      className={cx("flex max-w-prose flex-col items-start gap-2", compact ? "py-2" : "py-4", className)}
    >
      <p className="flex items-center gap-2 text-md font-medium text-ink">
        {icon ? (
          <span aria-hidden className={cx("inline-flex shrink-0", tone === "error" ? "text-danger" : "text-ink-3")}>
            {icon}
          </span>
        ) : null}
        {title}
      </p>
      {children ? <div className="text-base text-ink-2">{children}</div> : null}
      {action ? <div className="flex flex-wrap gap-2 pt-2">{action}</div> : null}
    </div>
  );
}
