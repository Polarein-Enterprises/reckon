"use client";

import { Tooltip as RT } from "radix-ui";
import { motion } from "motion/react";
import type { ReactNode } from "react";
import { useMotionTokens } from "@/lib/motion";
import { Kbd } from "./Kbd";
import { cx } from "./cx";

export interface TooltipProps {
  /** What the control does, in a few words. */
  content: ReactNode;
  /** Keyboard shortcut shown at the end, e.g. "C" or "⌘K". */
  shortcut?: string;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  children: ReactNode;
  /** Delay in ms before showing; Radix default is too slow for a dense UI. */
  delay?: number;
}

/** Wrap the app (or a page) once; Tooltip also works without it. */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <RT.Provider delayDuration={350} skipDelayDuration={200}>
      {children}
    </RT.Provider>
  );
}

export function Tooltip({ content, shortcut, side = "top", align = "center", children, delay }: TooltipProps) {
  const t = useMotionTokens();
  return (
    <RT.Provider delayDuration={delay ?? 350} skipDelayDuration={200}>
      <RT.Root>
        <RT.Trigger asChild>{children}</RT.Trigger>
        <RT.Portal>
          <RT.Content side={side} align={align} sideOffset={6} collisionPadding={8} asChild>
            <motion.div
              initial={t.presets.popover.initial}
              animate={t.presets.popover.animate}
              transition={t.transition.popover}
              className={cx(
                "z-50 flex max-w-72 items-center gap-2 rounded-sm border border-line bg-canvas px-2.5 py-1.5 text-sm text-ink shadow-2",
                "origin-(--radix-tooltip-content-transform-origin)",
              )}
            >
              <span>{content}</span>
              {shortcut ? (
                <Kbd>{shortcut}</Kbd>
              ) : null}
            </motion.div>
          </RT.Content>
        </RT.Portal>
      </RT.Root>
    </RT.Provider>
  );
}
