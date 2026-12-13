import type { ReactNode } from "react";
import { IconActivity, IconProjects, IconScore, IconSliders, IconUsers, type IconProps } from "@/components/ui/icons";
import { can, type Role } from "@/server/auth/permissions";
import type { ShortcutId } from "@/lib/shortcuts";

/* Two icons the shared set does not have yet, drawn on the same 20 px grid and stroke. */
function Svg({ size = 16, children, ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

/** Portfolio: bars on a shared time axis, each with a forecast mark. */
export const IconPortfolio = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3 3.5v13M3 16.5h14" />
    <path d="M6 6.5h6M6 10.5h8M6 14h4.5" />
    <path d="M14.2 5.3l1.2 1.2-1.2 1.2-1.2-1.2z" />
  </Svg>
);

/** Workload: three people, unequal columns. */
export const IconWorkload = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4.5 16.5V11M10 16.5V4.5M15.5 16.5v-8" />
    <path d="M2.8 16.5h14.4" />
  </Svg>
);

/** Leaderboard: a hairline with a single marker on it (a position, not a podium). */
export const IconLeaderboard = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3 10h14" />
    <circle cx="12.5" cy="10" r="2.6" />
    <path d="M3 5.5h14M3 14.5h14" opacity="0.45" />
  </Svg>
);

export interface NavItem {
  href: string;
  label: string;
  icon: (p: IconProps) => ReactNode;
  shortcut?: ShortcutId;
}

export const MAIN_NAV: NavItem[] = [
  { href: "/projects", label: "Projects", icon: IconProjects, shortcut: "go-projects" },
  { href: "/score", label: "My score", icon: IconScore, shortcut: "go-score" },
  { href: "/portfolio", label: "Portfolio", icon: IconPortfolio, shortcut: "go-portfolio" },
  { href: "/workload", label: "Workload", icon: IconWorkload, shortcut: "go-workload" },
  { href: "/activity", label: "Activity", icon: IconActivity, shortcut: "go-activity" },
];

/**
 * Phase 2 pages. Shown only when `account.workspace.phase2` is true (FEATURE_PHASE2 and the workspace
 * setting), and only to roles that may open them. The routes answer "not found" otherwise.
 */
export function phase2Nav(role: string): NavItem[] {
  const r = role as Role;
  const items: NavItem[] = [];
  if (r === "founder" && can(r, "leaderboard.view")) items.push({ href: "/leaderboard", label: "Leaderboard", icon: IconLeaderboard, shortcut: "go-leaderboard" });
  if (can(r, "project.edit")) items.push({ href: "/team", label: "Team", icon: IconUsers, shortcut: "go-team" });
  return items;
}

export const SETTINGS_NAV: NavItem = { href: "/settings", label: "Settings", icon: IconSliders, shortcut: "go-settings" };

export function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}
