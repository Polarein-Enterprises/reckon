"use client";

import { Dialog as RD } from "radix-ui";
import { motion } from "motion/react";
import type { ReactNode } from "react";
import { useMotionTokens } from "@/lib/motion";
import { IconClose } from "./icons";
import { cx } from "./cx";

interface BaseProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Element that opens the dialog. Omit for controlled use. */
  trigger?: ReactNode;
  title: ReactNode;
  /** One sentence under the title; also the accessible description. */
  description?: ReactNode;
  children?: ReactNode;
  /** Buttons, right-aligned, primary last. */
  footer?: ReactNode;
}

function Header({ title, description }: { title: ReactNode; description?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex flex-col gap-1">
        <RD.Title className="text-md font-semibold text-ink">{title}</RD.Title>
        {description ? (
          <RD.Description className="text-sm text-ink-2">{description}</RD.Description>
        ) : null}
      </div>
      <RD.Close
        aria-label="Close"
        className="-mt-1 -mr-2 inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-ink-3 hover:text-ink"
      >
        <IconClose size={16} />
      </RD.Close>
    </div>
  );
}

/** The page behind fades toward the canvas colour (white or black veil); never a tinted scrim. */
function Overlay() {
  const t = useMotionTokens();
  return (
    <RD.Overlay asChild>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={t.fade.popover}
        className="fixed inset-0 z-40 bg-canvas/85"
      />
    </RD.Overlay>
  );
}

/** Centred dialog for confirmations and short forms: canvas, 1 px hairline, soft shadow in light only. */
export function Dialog({ open, onOpenChange, trigger, title, description, children, footer }: BaseProps) {
  const t = useMotionTokens();
  return (
    <RD.Root open={open} onOpenChange={onOpenChange}>
      {trigger ? <RD.Trigger asChild>{trigger}</RD.Trigger> : null}
      <RD.Portal>
        <Overlay />
        <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center p-4">
          <RD.Content asChild {...(description ? {} : { "aria-describedby": undefined })}>
            <motion.div
              initial={t.presets.popover.initial}
              animate={t.presets.popover.animate}
              transition={t.transition.popover}
              className="pointer-events-auto flex max-h-[85dvh] w-full max-w-lg flex-col gap-4 overflow-auto rounded-lg border border-line bg-canvas p-5 shadow-3"
            >
              <Header title={title} description={description} />
              {children}
              {footer ? <div className="flex flex-wrap justify-end gap-2 pt-1">{footer}</div> : null}
            </motion.div>
          </RD.Content>
        </div>
      </RD.Portal>
    </RD.Root>
  );
}

/**
 * Sheet: slides from the right on desktop and from the bottom on phones.
 * Used for check-ins and task detail.
 */
export function Sheet({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  children,
  footer,
  className,
}: BaseProps & { className?: string }) {
  const t = useMotionTokens();
  return (
    <RD.Root open={open} onOpenChange={onOpenChange}>
      {trigger ? <RD.Trigger asChild>{trigger}</RD.Trigger> : null}
      <RD.Portal>
        <Overlay />
        <RD.Content asChild {...(description ? {} : { "aria-describedby": undefined })}>
          <motion.div
            initial={t.reduced ? { opacity: 0 } : { opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={t.transition.layout}
            className={cx(
              "fixed z-50 flex flex-col gap-5 overflow-auto border-line bg-canvas p-5 shadow-3",
              "inset-x-0 bottom-0 max-h-[90dvh] rounded-t-lg border-t pb-[max(20px,env(safe-area-inset-bottom))]",
              "sm:inset-y-0 sm:right-0 sm:left-auto sm:max-h-none sm:w-[440px] sm:rounded-none sm:rounded-l-lg sm:border-t-0 sm:border-l sm:p-6",
              className,
            )}
          >
            <Header title={title} description={description} />
            <div className="flex-1">{children}</div>
            {footer ? <div className="flex flex-wrap justify-end gap-2">{footer}</div> : null}
          </motion.div>
        </RD.Content>
      </RD.Portal>
    </RD.Root>
  );
}

export const DialogClose = RD.Close;
