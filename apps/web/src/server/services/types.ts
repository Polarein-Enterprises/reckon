import type { Role } from "../auth/permissions";

/** Who is acting, inside which workspace. Built by requireWorkspace() or by the worker. */
export interface Ctx {
  userId: string;
  workspaceId: string;
  role: Role;
}

export type EventSource = "manual" | "notion" | "prd" | "system" | "import";

/** Internal options. Never exposed through Server Actions (the seed and importers set them). */
export interface ServiceOpts {
  /** Backdates timestamps (task events, started_at, completed_at). Defaults to now. */
  at?: Date;
  source?: EventSource;
}

export const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
