import "server-only";
import { withWorkspace } from "../db/rls";
import { can } from "./auth/permissions";
import { ServiceError } from "./result";
import { assertCan } from "./services/authz";
import { listPeople } from "./services/people";
import { getProjectSettings, getWorkspaceSettings } from "./services/project-settings";
import * as projects from "./services/projects";
import { getDashboard as dashboardView, getProjectView } from "./services/project-view";
import { canConfirmDifficulty } from "./services/difficulty";
import { getPrdCoverage } from "./services/prd-import";
import { listPendingInvites, listProjectMembers, listShareLinks } from "./services/sharing";
import { isProjectLead } from "./services/tasks";
import { requireWorkspace } from "./session";
import type { TaskDTO } from "./services/dto";
import type { TaskSignalsDTO } from "./services/project-measures";

/** A task on the project page's list with its due-date band and ageing (MATH_SPEC 19.1-19.2); null when not open and started. */
export type TaskListItemDTO = TaskDTO & { signals: TaskSignalsDTO | null };

/**
 * Page reads for the project list and the project page (uncached, like dal.ts). Each derives the
 * workspace and role from the session, so a caller cannot pass someone else's.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Everything the project page needs in one read-only transaction. Null when the project is not visible. */
export async function getProjectPage(projectId: string) {
  if (!UUID_RE.test(projectId)) return null;
  const ctx = await requireWorkspace();
  try {
    return await withWorkspace(
      ctx,
      async (tx) => {
        const detail = await projects.getProjectDetail(tx, ctx, projectId);
        const people = await listPeople(tx, ctx);
        const settings = await getProjectSettings(tx, ctx, projectId);
        // Engine numbers, burn-up, milestones, contributors, risks, activity and calibration (B4).
        // Read-only transaction: a stale cached forecast is recomputed here but not stored.
        const view = await getProjectView(tx, ctx, projectId, { persist: false });
        // PRD coverage (A2); the project read above already checked access.
        const prdCoverage = await getPrdCoverage(tx, projectId);
        // Sharing (SH2) only for people who may share; others get no Share button.
        let sharing: { links: Awaited<ReturnType<typeof listShareLinks>>; members: Awaited<ReturnType<typeof listProjectMembers>>; invites: Awaited<ReturnType<typeof listPendingInvites>> } | null = null;
        try {
          sharing = { links: await listShareLinks(tx, ctx, projectId), members: await listProjectMembers(tx, ctx, projectId), invites: await listPendingInvites(tx, ctx, projectId) };
        } catch (err) {
          if (!(err instanceof ServiceError && err.code === "forbidden")) throw err;
        }
        // Edit controls (status, milestones) follow the same project-level check as the actions.
        let canEdit = true;
        try {
          await assertCan(tx, ctx, "project.edit", projectId);
        } catch (err) {
          if (!(err instanceof ServiceError && err.code === "forbidden")) throw err;
          canEdit = false;
        }
        const tasks: TaskListItemDTO[] = detail.tasks.map((t) => ({ ...t, signals: view.taskSignals[t.id] ?? null }));
        return {
          ...detail,
          tasks,
          view,
          prdCoverage,
          sharing,
          people,
          settings,
          viewer: {
            userId: ctx.userId,
            canDelete: can(ctx.role, "project.delete"),
            canEdit,
            /** May move a task's planned start / end once set (with a reason). Guests never. */
            isLead: ctx.role !== "guest" && (await isProjectLead(tx, ctx, projectId)),
            /** May confirm difficulty ratings (founders, admins, the project's owner and lead). */
            canConfirmDifficulty: await canConfirmDifficulty(tx, ctx, projectId),
          },
        };
      },
      { readOnly: true },
    );
  } catch (err) {
    if (err instanceof ServiceError && err.code === "not_found") return null;
    throw err;
  }
}

export type ProjectPageData = NonNullable<Awaited<ReturnType<typeof getProjectPage>>>;

/** Dashboard cards and summary from the engine (B4 `getDashboard`), the people list and the stale period. */
export async function getDashboard() {
  const ctx = await requireWorkspace();
  return withWorkspace(
    ctx,
    async (tx) => {
      const dashboard = await dashboardView(tx, ctx, { persist: false, sort: "target_date" });
      const people = await listPeople(tx, ctx);
      const ws = await getWorkspaceSettings(tx, ctx);
      return { dashboard, people, staleDays: ws.staleDays, userId: ctx.userId };
    },
    { readOnly: true },
  );
}

export type DashboardData = Awaited<ReturnType<typeof getDashboard>>;
