"use client";

import { Slot } from "radix-ui";
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Kbd } from "./Kbd";
import { Tooltip } from "./Tooltip";
import { cx } from "./cx";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

/*
 * No button has a fill (DESIGN.md §13). Variants differ by border and text only; hover answers
 * through colour, a press through `press` (scale 0.97, back on the micro spring), never a background.
 */
const base =
  "inline-flex shrink-0 select-none items-center justify-center gap-2 whitespace-nowrap rounded-sm border bg-transparent font-medium press disabled:opacity-45 disabled:pointer-events-none";

const variants: Record<ButtonVariant, string> = {
  /* 1 px ink border, ink text. Hover: the label gains a hairline underline. */
  primary:
    "border-ink text-ink hover:underline hover:decoration-1 hover:underline-offset-[5px] hover:decoration-ink-3",
  /* Hairline border, muted text; hover brings both up to ink. */
  secondary: "border-line-strong text-ink-2 hover:border-ink-3 hover:text-ink",
  /* Text only. */
  ghost: "border-transparent text-ink-2 hover:text-ink",
  /* Danger text and border. */
  danger:
    "border-danger text-danger hover:border-danger-hover hover:text-danger-hover hover:underline hover:decoration-1 hover:underline-offset-[5px]",
};

const sizes: Record<ButtonSize, string> = {
  sm: "h-7 gap-1.5 px-2.5 text-sm",
  md: "h-8 px-3 text-base",
  lg: "h-10 px-4 text-base",
};

const iconSizes: Record<ButtonSize, string> = {
  sm: "size-7",
  md: "size-8",
  lg: "size-10",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Icon before the label. */
  icon?: ReactNode;
  /** Shortcut shown inside the button, e.g. "C". */
  shortcut?: string;
  /** Render as the child element (e.g. a Next <Link>). */
  asChild?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", icon, shortcut, asChild, className, children, type, ...rest },
  ref,
) {
  const classes = cx(base, variants[variant], sizes[size], className);
  if (asChild) {
    return (
      <Slot.Root ref={ref} className={classes} {...rest}>
        {children}
      </Slot.Root>
    );
  }
  return (
    <button ref={ref} type={type ?? "button"} className={classes} {...rest}>
      {icon}
      {children}
      {shortcut ? (
        // A keyboard hint: hidden on phones and touch screens, and from the button's name.
        <Kbd aria-hidden className="-mr-1 ml-1 max-[767px]:hidden pointer-coarse:hidden">
          {shortcut}
        </Kbd>
      ) : null}
    </button>
  );
});

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  /** Required: becomes aria-label and the tooltip text. */
  label: string;
  icon: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  shortcut?: string;
  /** Hide the tooltip (e.g. inside a toolbar that already labels it). */
  noTooltip?: boolean;
  tooltipSide?: "top" | "right" | "bottom" | "left";
}

/** Square button with an icon. Always has an accessible name and a tooltip with its shortcut. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, variant = "ghost", size = "md", shortcut, noTooltip, tooltipSide, className, type, ...rest },
  ref,
) {
  const button = (
    <button
      ref={ref}
      type={type ?? "button"}
      aria-label={label}
      className={cx(base, variants[variant], iconSizes[size], "px-0", className)}
      {...rest}
    >
      {icon}
    </button>
  );
  if (noTooltip) return button;
  return (
    <Tooltip content={label} shortcut={shortcut} side={tooltipSide}>
      {button}
    </Tooltip>
  );
});
