"use client";

import { cx } from "@/components/ui/cx";

/**
 * On/off switch without a fill: a 1 px track with a dot. Off: hollow dot on the left. On: ink dot on the right.
 */
export function Toggle({
  checked,
  onCheckedChange,
  label,
  disabled,
  id,
  describedBy,
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
  id?: string;
  describedBy?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cx(
        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors disabled:opacity-45",
        checked ? "border-ink" : "border-line-input hover:border-ink-3",
      )}
    >
      <span
        aria-hidden
        className={cx(
          "absolute top-1/2 size-3.5 -translate-y-1/2 rounded-full border transition-[left,background-color,border-color] duration-150",
          checked ? "left-[calc(100%-1.125rem)] border-ink bg-ink" : "left-1 border-ink-3 bg-transparent",
        )}
      />
    </button>
  );
}
