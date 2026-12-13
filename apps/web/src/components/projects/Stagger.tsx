import type { CSSProperties, ReactNode } from "react";

/**
 * Page sections entering (MOTION_SPEC §3 `enter`): a 12 px rise, 30 ms apart via `--i`, the last
 * starting by 180 ms; reduced motion is a 150 ms fade. Pure CSS, so the server HTML and the first
 * client render are identical (no hydration mismatch on streamed sections).
 */
export function Stagger({ index, className, children, as: Tag = "div" }: { index: number; className?: string; children: ReactNode; as?: "div" | "section" }) {
  return (
    <Tag className={className ? `enter ${className}` : "enter"} style={{ "--i": index } as CSSProperties}>
      {children}
    </Tag>
  );
}
