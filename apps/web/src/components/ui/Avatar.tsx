import type { HTMLAttributes } from "react";
import { Tooltip } from "./Tooltip";
import { cx } from "./cx";

/** Initials from a display name: first letter of the first and last word. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = words[0].charAt(0);
  const last = words.length > 1 ? words[words.length - 1].charAt(0) : "";
  return (first + last).toUpperCase();
}

const sizes = { sm: "size-6 text-[10px]", md: "size-8 text-xs", lg: "size-10 text-sm" } as const;
const overlap = { sm: "-ml-1", md: "-ml-1.5", lg: "-ml-2" } as const;

/**
 * Initials only; no external images, no colour fill. A 1 px hairline circle on the canvas; the
 * canvas-coloured ring keeps overlapping avatars in a stack apart. `name` is the accessible name.
 */
export function Avatar({
  name,
  size = "md",
  className,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & { name: string; size?: keyof typeof sizes }) {
  return (
    <span
      role="img"
      aria-label={name}
      className={cx(
        "inline-flex shrink-0 select-none items-center justify-center rounded-full border border-line-strong bg-canvas font-medium text-ink-2 ring-2 ring-canvas",
        sizes[size],
        className,
      )}
      {...rest}
    >
      <span aria-hidden>{initials(name)}</span>
    </span>
  );
}

/** Overlapping avatars; past `max` shows "+N" with the hidden names in a tooltip. */
export function AvatarStack({
  names,
  max = 3,
  size = "md",
  className,
}: {
  names: string[];
  max?: number;
  size?: keyof typeof sizes;
  className?: string;
}) {
  const shown = names.slice(0, max);
  const hidden = names.slice(max);
  return (
    <div className={cx("flex items-center", className)} aria-label={`${names.length} contributors`} role="group">
      {shown.map((n, i) => (
        <Avatar key={`${n}-${i}`} name={n} size={size} className={i > 0 ? overlap[size] : undefined} />
      ))}
      {hidden.length > 0 ? (
        <Tooltip content={hidden.join(", ")}>
          <button
            type="button"
            className={cx(
              overlap[size],
              "num inline-flex items-center justify-center rounded-full border border-line-strong bg-canvas font-medium text-ink-3 ring-2 ring-canvas hover:text-ink",
              sizes[size],
            )}
            aria-label={`${hidden.length} more: ${hidden.join(", ")}`}
          >
            +{hidden.length}
          </button>
        </Tooltip>
      ) : null}
    </div>
  );
}
