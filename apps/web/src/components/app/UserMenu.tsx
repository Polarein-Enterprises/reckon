"use client";

import { Popover as RP } from "radix-ui";
import { motion } from "motion/react";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { useMotionTokens } from "@/lib/motion";
import { useSignOut } from "@/hooks/useSignOut";
import { useAccount } from "./account";
import { cx } from "@/components/ui/cx";

/**
 * Avatar button that opens the account popover: name, email, sign out.
 * `showName` adds the name beside the avatar (full sidebar).
 */
export function UserMenu({ showName = false, side = "top" }: { showName?: boolean; side?: "top" | "bottom" | "right" }) {
  const account = useAccount();
  const t = useMotionTokens();
  const signOut = useSignOut();
  if (!account) return null;
  const { name, email } = account.user;
  const display = name.trim() || email;
  return (
    <RP.Root>
      <RP.Trigger asChild>
        <button
          type="button"
          // With the name shown, the button is named by its text (WCAG 2.5.3); the avatar is decoration.
          aria-label={showName ? undefined : `Account menu for ${display}`}
          className={cx(
            "flex min-h-9 items-center gap-2.5 p-1 text-left hover:text-accent",
            showName ? "w-full" : "justify-center",
          )}
        >
          {showName ? (
            <span aria-hidden>
              <Avatar name={display} size="md" className="ring-0" />
            </span>
          ) : (
            <Avatar name={display} size="md" className="ring-0" />
          )}
          {showName ? (
            <span className="min-w-0 flex-1">
              <span className="sr-only">Account menu for </span>
              <span className="block truncate text-sm font-semibold text-ink">{display}</span>
              {name.trim() ? <span className="block truncate text-xs text-ink-3">{email}</span> : null}
            </span>
          ) : null}
        </button>
      </RP.Trigger>
      <RP.Portal>
        <RP.Content side={side} align="start" sideOffset={8} collisionPadding={12} asChild>
          <motion.div
            initial={t.presets.popover.initial}
            animate={t.presets.popover.animate}
            transition={t.transition.popover}
            className="z-50 flex w-72 max-w-[calc(100vw-24px)] origin-(--radix-popover-content-transform-origin) flex-col gap-3 rounded-md border border-line bg-canvas p-3 text-ink shadow-2"
          >
            <div className="min-w-0 px-1">
              <p className="truncate text-base font-semibold">{display}</p>
              {name.trim() ? <p className="truncate text-sm text-ink-2">{email}</p> : null}
            </div>
            <Button variant="secondary" size="md" onClick={() => void signOut()} className="w-full">
              Sign out
            </Button>
          </motion.div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}
