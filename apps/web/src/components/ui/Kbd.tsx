import type { HTMLAttributes } from "react";
import { cx } from "./cx";

/**
 * A key or shortcut, e.g. <Kbd>⌘K</Kbd>. Text face with tabular figures; no monospace, no fill:
 * a 1 px hairline outline and muted text. `tone` is kept for old call sites; both tones look the same.
 */
export function Kbd({
  tone: _tone = "default",
  className,
  ...rest
}: HTMLAttributes<HTMLElement> & { tone?: "default" | "inverse" }) {
  void _tone;
  return (
    <kbd
      className={cx(
        "num inline-flex h-5 min-w-5 items-center justify-center rounded-xs border border-line-strong px-1 font-sans text-xs font-medium text-ink-3",
        className,
      )}
      {...rest}
    />
  );
}
