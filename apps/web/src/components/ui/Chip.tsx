import type { HTMLAttributes, ReactNode } from "react";
import { HEALTH, type Health } from "./health";
import { IconClose } from "./icons";
import { cx } from "./cx";

/**
 * Chip: a small label with a 1 px hairline outline and no fill (DESIGN.md §13).
 * `accent` (a selected filter) uses an ink outline and ink text instead of a colour.
 * `onRemove` adds a 24 px remove target (WCAG 2.5.8).
 */
export function Chip({
  icon,
  onRemove,
  removeLabel,
  tone = "neutral",
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & {
  icon?: ReactNode;
  onRemove?: () => void;
  removeLabel?: string;
  tone?: "neutral" | "accent" | "outline";
}) {
  const tones = {
    neutral: "border-line-strong text-ink-2",
    accent: "border-ink text-ink",
    outline: "border-line-strong text-ink-2",
  };
  return (
    <span
      className={cx(
        "inline-flex h-6 items-center gap-1.5 rounded-xs border text-sm font-medium",
        tones[tone],
        onRemove ? "pr-0.5 pl-2" : "px-2",
        className,
      )}
      {...rest}
    >
      {icon}
      {children}
      {onRemove ? (
        <button
          type="button"
          onClick={onRemove}
          aria-label={removeLabel ?? "Remove"}
          className="-my-0.5 inline-flex size-6 items-center justify-center rounded-xs text-ink-3 hover:text-ink"
        >
          <IconClose size={12} />
        </button>
      ) : null}
    </span>
  );
}

/**
 * Health: icon + word in the health text colour, never a fill and never colour alone (DESIGN.md §8).
 * `detail` adds a short qualifier after the word, e.g. "6 days" for stale.
 */
export function HealthChip({
  health,
  detail,
  size = "md",
  className,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & { health: Health; detail?: ReactNode; size?: "sm" | "md" }) {
  const meta = HEALTH[health];
  const Icon = meta.Icon;
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1.5 font-medium whitespace-nowrap",
        size === "sm" ? "h-5 text-xs" : "h-6 text-sm",
        className,
      )}
      style={{ color: meta.ink }}
      {...rest}
    >
      <Icon size={size === "sm" ? 14 : 16} strokeWidth={1.6} />
      <span>{meta.label}</span>
      {detail ? <span className="font-normal text-ink-2">{detail}</span> : null}
    </span>
  );
}
