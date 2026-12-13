"use client";

import { MotionConfig, preloadFeatures } from "motion/react";
import { useEffect, type ReactNode } from "react";
import { ToastProvider } from "@/components/ui/Toast";
import { TooltipProvider } from "@/components/ui/Tooltip";
import { markHydrated } from "@/hooks/useFirstLoad";

/**
 * Client providers for the whole app (mounted in the root layout):
 * - MotionConfig reducedMotion="user": positional and layout animation become instant for people who ask for less motion
 *   (opacity still animates; see MOTION_SPEC.md §4)
 * - Tooltip delays shared across the app
 * - Toasts (`useToast`)
 * Motion's async features (layout, drag) are preloaded after first paint so the first dial -> detail
 * transition is not lost while they load (MOTION_SPEC.md §5.4).
 * After the first commit it marks the app hydrated: entrances play on navigation, not on a full load.
 */
export function Providers({ children }: { children: ReactNode }) {
  useEffect(() => {
    markHydrated();
    void preloadFeatures();
  }, []);
  return (
    <MotionConfig reducedMotion="user">
      <TooltipProvider>
        <ToastProvider>{children}</ToastProvider>
      </TooltipProvider>
    </MotionConfig>
  );
}
