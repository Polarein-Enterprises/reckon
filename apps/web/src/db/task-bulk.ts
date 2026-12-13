import { sql } from "drizzle-orm";
import type { Tx } from "./rls";

/** The columns a bulk update writes. Every row carries all of them (pass the current value for what did not change). */
export interface TaskRowValues {
  id: string;
  title: string;
  status: string;
  priority: string;
  size: string | null;
  /** numeric(10,2) as text. */
  estimatePoints: string | null;
  dueDate: string | null;
  milestoneId: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
  reopenCount: number;
  deletedAt: Date | null;
  updatedAt: Date;
  /** Omit to keep the current position. */
  position?: number;
  /** Omit (undefined) to keep the current category; null clears it. */
  categoryId?: string | null;
  /** numeric(8,2) as text. Omit (undefined) to keep the current hours; null clears them. */
  estimateHours?: string | null;
  /** Omit (undefined) to keep the current revisions; null clears them. */
  revisions?: number | null;
  /** Omit (undefined) to keep the current AI leverage; null clears it. */
  aiLeverage?: string | null;
}

/**
 * One UPDATE for many tasks (`update ... from (values ...)`). Used by bulk moves and the Notion
 * sync, which would otherwise issue one UPDATE (and its lookups) per task. Rows are matched on
 * (workspace_id, id); a row that does not exist is silently skipped.
 */
export async function bulkUpdateTasks(tx: Tx, workspaceId: string, rows: TaskRowValues[]): Promise<void> {
  if (rows.length === 0) return;
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  const values = sql.join(
    rows.map(
      (r) =>
        sql`(${r.id}::uuid, ${r.title}::text, ${r.status}::task_status, ${r.priority}::task_priority, ${r.size}::task_size, ${r.estimatePoints}::numeric, ${r.dueDate}::date, ${r.milestoneId}::uuid, ${iso(r.startedAt)}::timestamptz, ${iso(r.completedAt)}::timestamptz, ${r.reopenCount}::int, ${iso(r.deletedAt)}::timestamptz, ${iso(r.updatedAt)}::timestamptz, ${r.position ?? null}::int, ${r.categoryId !== undefined}::boolean, ${r.categoryId ?? null}::uuid, ${r.estimateHours !== undefined}::boolean, ${r.estimateHours ?? null}::numeric, ${r.revisions !== undefined}::boolean, ${r.revisions ?? null}::int, ${r.aiLeverage !== undefined}::boolean, ${r.aiLeverage ?? null}::text)`,
    ),
    sql`, `,
  );
  await tx.execute(sql`
    update tasks t set
      title = v.title, status = v.status, priority = v.priority, size = v.size,
      estimate_points = v.estimate_points, due_date = v.due_date, milestone_id = v.milestone_id,
      started_at = v.started_at, completed_at = v.completed_at, reopen_count = v.reopen_count,
      deleted_at = v.deleted_at, updated_at = v.updated_at, position = coalesce(v.position, t.position),
      category_id = case when v.set_category then v.category_id else t.category_id end,
      estimate_hours = case when v.set_hours then v.estimate_hours else t.estimate_hours end,
      revisions = case when v.set_revisions then v.revisions else t.revisions end,
      ai_leverage = case when v.set_ai_leverage then v.ai_leverage else t.ai_leverage end
    from (values ${values}) as v(id, title, status, priority, size, estimate_points, due_date, milestone_id, started_at, completed_at, reopen_count, deleted_at, updated_at, position, set_category, category_id, set_hours, estimate_hours, set_revisions, revisions, set_ai_leverage, ai_leverage)
    where t.workspace_id = ${workspaceId}::uuid and t.id = v.id`);
}
