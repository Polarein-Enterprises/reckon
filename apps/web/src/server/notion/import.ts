import "server-only";
import type { Client } from "@notionhq/client";
import { and, eq, isNull, ne } from "drizzle-orm";
import type { Tx } from "../../db/rls";
import { activityLog, milestones, notionConnections, projectBaselines, projects, tasks } from "../../db/schema";
import { numeric2 } from "./extract";
import { clientForIntegration, NotionConnectError } from "./connect";
import { buildStatusMapping, detectMapping, missingMappedProperties, previewRows, type DetectedMapping, type PreviewRow } from "./mapping";
import { runSync, type SyncResult } from "./sync";
import {
  parseDataSource,
  propertyMappingSchema,
  statusMappingSchema,
  type NotionDataSourceSchema,
  type PropertyMapping,
  type StatusMapping,
} from "./types";

export interface MappingPreview {
  detected: DetectedMapping;
  /** The mapping the preview rows were built with: the user's, or the detected one. */
  mapping: PropertyMapping | null;
  statusMapping: StatusMapping;
  /** Options of the status property in `mapping` (which may not be the detected one), with Notion's group. */
  statusOptions: { name: string; group: string | null }[];
  /** Suggested Reckon status for each of those options, before the user's choices. */
  suggestedStatusMapping: StatusMapping;
  preview: PreviewRow[];
}

async function loadSchema(client: Client, dataSourceId: string): Promise<NotionDataSourceSchema> {
  return parseDataSource(await client.dataSources.retrieve({ data_source_id: dataSourceId }));
}

/** Schema → auto-detected mapping with confidence, plus the first 10 rows through it. Writes nothing. */
export async function previewMappingFor(
  tx: Tx,
  input: { integrationId: string; dataSourceId: string; mapping?: PropertyMapping; statusMapping?: StatusMapping },
  deps: { client?: Client } = {},
): Promise<MappingPreview> {
  const { client } = await clientForIntegration(tx, input.integrationId, { client: deps.client });
  const schema = await loadSchema(client, input.dataSourceId);
  const detected = detectMapping(schema);
  const mapping = input.mapping ?? detected.mapping;
  const statusProp = mapping?.status ? Object.values(schema.properties).find((p) => p.id === mapping.status?.id) : undefined;
  const status = statusProp ? buildStatusMapping(statusProp) : { options: [], mapping: {} as StatusMapping };
  const statusMapping = input.statusMapping ?? status.mapping;
  const preview = mapping ? await previewRows(client, input.dataSourceId, mapping, statusMapping) : [];
  return { detected, mapping, statusMapping, statusOptions: status.options, suggestedStatusMapping: status.mapping, preview };
}

export interface ImportInput {
  integrationId: string;
  dataSourceId: string;
  projectName: string;
  mapping: PropertyMapping;
  statusMapping: StatusMapping;
  writeBack?: boolean;
}

export interface ImportResult {
  projectId: string;
  connectionId: string;
  sync: SyncResult;
  baselineVersion: 1;
  taskCount: number;
}

/**
 * Creates the project (source `notion`), the connection, runs the initial sync and freezes
 * baseline v1, all in the caller's transaction: if the import fails nothing is left behind.
 */
export async function importFromNotion(
  tx: Tx,
  ctx: { workspaceId: string; userId: string },
  rawInput: ImportInput,
  deps: { client?: Client; now?: () => Date } = {},
): Promise<ImportResult> {
  const mapping = propertyMappingSchema.parse(rawInput.mapping);
  const statusMapping = statusMappingSchema.parse(rawInput.statusMapping);
  const { client, integration } = await clientForIntegration(tx, rawInput.integrationId, { client: deps.client });

  const schema = await loadSchema(client, rawInput.dataSourceId);
  const missing = missingMappedProperties(schema, mapping);
  if (missing.length) throw new NotionConnectError(`These properties do not exist in the Notion database: ${missing.join(", ")}.`, "config");

  const cfg = integration.config as { sourceUrl?: string; dataSources?: { id: string; databaseId?: string | null }[] };
  const known = cfg.dataSources?.find((d) => d.id === rawInput.dataSourceId);

  const [project] = await tx
    .insert(projects)
    .values({
      workspaceId: ctx.workspaceId,
      name: rawInput.projectName.trim() || "Notion project",
      source: "notion",
      ownerUserId: ctx.userId,
      createdByUserId: ctx.userId,
    })
    .returning({ id: projects.id });

  const [conn] = await tx
    .insert(notionConnections)
    .values({
      workspaceId: ctx.workspaceId,
      projectId: project.id,
      integrationId: integration.id,
      sourceUrl: cfg.sourceUrl ?? "",
      databaseId: known?.databaseId ?? null,
      dataSourceId: rawInput.dataSourceId,
      propertyMapping: mapping,
      statusMapping,
      writeBack: rawInput.writeBack ?? false,
    })
    .returning({ id: notionConnections.id });

  const sync = await runSync(tx, conn.id, { trigger: "initial", client, now: deps.now });
  if (sync.status === "failed") throw new NotionConnectError(sync.errors[0] ?? "The first import failed.", "config");

  // Baseline v1: the plan as imported. Later changes are re-baselined with a reason.
  const live = await tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.projectId, project.id), isNull(tasks.deletedAt), ne(tasks.status, "cancelled")));
  const ms = await tx.select().from(milestones).where(eq(milestones.projectId, project.id));
  const totalPoints = live.reduce((sum, t) => sum + (t.estimatePoints ? Number(t.estimatePoints) : 0), 0);
  const dues = live.map((t) => t.dueDate).filter((d): d is string => Boolean(d)).sort();
  const today = (deps.now?.() ?? new Date()).toISOString().slice(0, 10);
  await tx.insert(projectBaselines).values({
    workspaceId: ctx.workspaceId,
    projectId: project.id,
    version: 1,
    plannedStart: today,
    plannedEnd: dues.length ? dues[dues.length - 1] : null,
    totalPoints: numeric2(totalPoints),
    taskCount: live.length,
    scope: {
      source: "notion",
      tasks: live.map((t) => ({ taskId: t.id, points: t.estimatePoints, size: t.size, dueDate: t.dueDate, milestoneId: t.milestoneId })),
      milestones: ms.map((m) => ({ id: m.id, dueDate: m.dueDate, weight: m.weight })),
    },
    createdByUserId: ctx.userId,
  });

  await tx.insert(activityLog).values({
    workspaceId: ctx.workspaceId,
    projectId: project.id,
    actorUserId: ctx.userId,
    action: "notion.imported",
    entityType: "project",
    entityId: project.id,
    details: { created: sync.created, updated: sync.updated, partialErrors: sync.errors.length },
  });

  return { projectId: project.id, connectionId: conn.id, sync, baselineVersion: 1, taskCount: live.length };
}
