"use client";

import { Select as RS } from "radix-ui";
import type { ReactNode } from "react";
import { IconCheck, IconChevronDown } from "./icons";
import { cx } from "./cx";
import { fieldClass } from "./Input";

export interface SelectOption {
  value: string;
  label: ReactNode;
  /** Shown left of the label, e.g. a health icon. */
  icon?: ReactNode;
  disabled?: boolean;
}

export interface SelectProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  /** Accessible name when there is no visible <label>. */
  "aria-label"?: string;
  id?: string;
  disabled?: boolean;
  size?: "sm" | "md";
  className?: string;
}

export function Select({
  options,
  placeholder = "Choose",
  size = "md",
  className,
  id,
  "aria-label": ariaLabel,
  ...root
}: SelectProps) {
  return (
    <RS.Root {...root}>
      <RS.Trigger
        id={id}
        aria-label={ariaLabel}
        className={cx(
          fieldClass,
          "border-line-input inline-flex items-center justify-between gap-2 text-left data-placeholder:text-ink-3",
          // Phones: 44 px, like Input, so stacked selects never share a touch area.
          size === "sm" ? "h-11 px-2 text-sm min-[768px]:h-7" : "h-11 px-3 text-base min-[768px]:h-8 min-[768px]:px-2.5",
          className,
        )}
      >
        <RS.Value placeholder={placeholder} />
        <RS.Icon className="text-ink-3">
          <IconChevronDown size={14} />
        </RS.Icon>
      </RS.Trigger>
      <RS.Portal>
        <RS.Content
          position="popper"
          sideOffset={4}
          collisionPadding={8}
          className="z-50 max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) overflow-hidden rounded-sm border border-line bg-canvas py-1 shadow-2"
        >
          <RS.Viewport>
            {options.map((o) => (
              <RS.Item
                key={o.value}
                value={o.value}
                disabled={o.disabled}
                className="relative flex h-7 cursor-default select-none items-center gap-2 pr-8 pl-3 text-base text-ink-2 outline-none data-disabled:opacity-50 data-highlighted:text-ink data-highlighted:shadow-[inset_2px_0_0_var(--ink)] data-[state=checked]:text-ink"
              >
                {o.icon}
                <RS.ItemText>{o.label}</RS.ItemText>
                <RS.ItemIndicator className="absolute right-2.5 text-ink">
                  <IconCheck size={14} strokeWidth={2} />
                </RS.ItemIndicator>
              </RS.Item>
            ))}
          </RS.Viewport>
        </RS.Content>
      </RS.Portal>
    </RS.Root>
  );
}
