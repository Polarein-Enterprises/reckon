import { foreignKey, index, primaryKey, pgTable, uuid } from "drizzle-orm/pg-core";
import { createdAt, user, workspaceId } from "./base";
import { projects } from "./projects";

/** Phase 2: one lead per project. The owner is projects.owner_user_id; access overrides are project_members. */
export const projectLeads = pgTable(
  "project_leads",
  {
    workspaceId: workspaceId(),
    projectId: uuid("project_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    assignedByUserId: uuid("assigned_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "project_leads_pk", columns: [t.workspaceId, t.projectId] }),
    foreignKey({
      name: "project_leads_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    index("project_leads_user_idx").on(t.userId),
  ],
);
