import type { ReactNode } from "react";
import { cx } from "@/components/ui/cx";

/**
 * Empty, error and not-found states: no box, no illustration. A title, one sentence on what to do,
 * then the actions, set left-aligned on the canvas (DESIGN.md §14 copy rules still apply).
 */
export function Empty({
  title,
  children,
  action,
  tone = "neutral",
  titleAs: Title = "p",
  className,
}: {
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  tone?: "neutral" | "error";
  /** "h1" when the empty state is the whole page (forbidden, not found), so the page keeps one heading. */
  titleAs?: "p" | "h1" | "h2";
  className?: string;
}) {
  return (
    <div role={tone === "error" ? "alert" : undefined} className={cx("flex max-w-prose flex-col gap-2 py-4", className)}>
      <Title className="text-lg font-semibold text-ink">{title}</Title>
      {children ? <div className="text-base text-ink-2">{children}</div> : null}
      {action ? <div className="flex flex-wrap gap-2 pt-3">{action}</div> : null}
    </div>
  );
}
