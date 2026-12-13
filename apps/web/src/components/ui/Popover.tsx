"use client";

import { Popover as RP } from "radix-ui";
import { motion } from "motion/react";
import type { ReactNode } from "react";
import { useMotionTokens } from "@/lib/motion";
import { IconClose, IconQuestion } from "./icons";
import { cx } from "./cx";

export interface PopoverProps {
  trigger: ReactNode;
  children: ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  className?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** `trigger` is only a position anchor (the popover is opened from elsewhere, e.g. a menu), not a button. */
  anchorOnly?: boolean;
}

export function Popover({ trigger, children, side = "bottom", align = "start", className, anchorOnly, ...root }: PopoverProps) {
  const t = useMotionTokens();
  return (
    <RP.Root {...root}>
      {anchorOnly ? <RP.Anchor asChild>{trigger}</RP.Anchor> : <RP.Trigger asChild>{trigger}</RP.Trigger>}
      <RP.Portal>
        <RP.Content side={side} align={align} sideOffset={6} collisionPadding={12} asChild>
          <motion.div
            initial={t.presets.popover.initial}
            animate={t.presets.popover.animate}
            transition={t.transition.popover}
            className={cx(
              "z-50 w-80 max-w-[calc(100vw-24px)] origin-(--radix-popover-content-transform-origin) rounded-md border border-line bg-canvas p-4 text-sm text-ink shadow-2",
              className,
            )}
          >
            {children}
          </motion.div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

export interface CalcStep {
  label: ReactNode;
  value: ReactNode;
}

/**
 * "How is this calculated?" The (?) trigger and a panel that shows the formula,
 * the inputs with their values, the method and the as-of time.
 */
export function HowCalculated({
  title,
  formula,
  steps,
  method,
  asOf,
  footnote,
  triggerLabel = "How is this calculated?",
}: {
  title: ReactNode;
  formula?: ReactNode;
  steps?: CalcStep[];
  method?: ReactNode;
  asOf?: ReactNode;
  footnote?: ReactNode;
  triggerLabel?: string;
}) {
  return (
    <Popover
      trigger={
        // On touch screens the button itself is 44 × 44 with a negative margin, so it takes the same 24 px in the
        // layout. A box (not the global ::after area) is not clipped by a sideways-scrolling table, and
        // scrollIntoView brings all of it into view.
        <button
          type="button"
          aria-label={triggerLabel}
          className="no-tap-area relative inline-flex size-6 shrink-0 items-center justify-center rounded-full text-ink-3 hover:text-ink pointer-coarse:-m-2.5 pointer-coarse:size-11"
        >
          <IconQuestion size={15} />
        </button>
      }
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-base font-medium">{title}</p>
        <RP.Close
          aria-label="Close"
          className="-mt-1 -mr-1 inline-flex size-7 items-center justify-center rounded-sm text-ink-3 hover:text-ink"
        >
          <IconClose size={14} />
        </RP.Close>
      </div>
      {formula ? (
        <p className="mt-2 border-l border-line-strong pl-3 text-sm text-ink">{formula}</p>
      ) : null}
      {steps?.length ? (
        <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5">
          {steps.map((s, i) => (
            <div key={i} className="contents">
              <dt className="text-ink-2">{s.label}</dt>
              <dd className="num text-right font-medium text-ink">{s.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {method || asOf ? (
        <p className="mt-3 border-t border-line pt-2.5 text-xs text-ink-3">
          {method}
          {method && asOf ? ". " : null}
          {asOf ? <>As of {asOf}</> : null}
        </p>
      ) : null}
      {footnote ? <p className="mt-2 text-xs text-ink-3">{footnote}</p> : null}
    </Popover>
  );
}
