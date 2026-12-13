import { z } from "zod";

/** Reckon's task enums, mirrored here so this folder has no runtime dependency on the schema. */
export const TASK_STATUSES = ["backlog", "todo", "in_progress", "in_review", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_PRIORITIES = ["none", "low", "medium", "high", "urgent"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export const TASK_SIZES = ["XS", "S", "M", "L", "XL"] as const;
export type TaskSize = (typeof TASK_SIZES)[number];

/** The parts of a Notion page we read. Property values keep Notion's own shape. */
export interface NotionProperty {
  id: string;
  type: string;
  [key: string]: unknown;
}

export interface NotionPageLike {
  id: string;
  created_time: string;
  last_edited_time: string;
  in_trash?: boolean;
  archived?: boolean;
  is_archived?: boolean;
  parent?: { type?: string; data_source_id?: string; database_id?: string; page_id?: string };
  properties: Record<string, NotionProperty>;
}

export interface SchemaOption {
  id?: string;
  name: string;
  color?: string;
}

export interface SchemaProperty {
  id: string;
  name: string;
  type: string;
  select?: { options?: SchemaOption[] };
  status?: { options?: SchemaOption[]; groups?: { id?: string; name: string; option_ids: string[] }[] };
  relation?: { data_source_id?: string };
  [key: string]: unknown;
}

export interface NotionDataSourceSchema {
  id: string;
  title?: { plain_text?: string }[] | string;
  properties: Record<string, SchemaProperty>;
}

const propRef = z.object({ id: z.string().min(1), name: z.string() });

/** Which Notion property feeds which Reckon field. Properties are referenced by id (names can be renamed). */
export const propertyMappingSchema = z.object({
  title: propRef,
  status: propRef.extend({ type: z.enum(["status", "select"]) }).optional(),
  assignee: propRef.optional(),
  due: propRef.optional(),
  points: propRef.extend({ type: z.enum(["number", "select"]) }).optional(),
  milestone: propRef.extend({ type: z.enum(["relation", "select"]) }).optional(),
  priority: propRef.optional(),
  /** A relation to a row of the same table (Notion's "Parent item"): that row's task becomes the parent (NPAR). */
  parent: propRef.optional(),
  /** Text (or a select) with the reason, read for rows whose status option maps to "blocked". */
  blockedReason: propRef.optional(),
  /** A select whose option names are task categories (MATH_SPEC 21); unknown names create a category. */
  category: propRef.optional(),
  /** A number of estimated hours (MATH_SPEC 21.2). */
  hours: propRef.optional(),
  /** A number of revision rounds (Slice 13 `revisions`). */
  revisions: propRef.optional(),
  /** A select whose options say how much AI/tooling shortened the work: none, partial or heavy (Slice 13 `ai_leverage`). */
  aiLeverage: propRef.optional(),
});
export type PropertyMapping = z.infer<typeof propertyMappingSchema>;

/**
 * What a Notion status option can mean: a task status, or "blocked". Blocked is not a task status
 * in Reckon (a task is blocked while tasks.blocked_reason is set), so a blocked row is stored as
 * in progress with a reason (NPAR).
 */
export const MAPPED_STATUSES = [...TASK_STATUSES, "blocked"] as const;
export type MappedStatus = (typeof MAPPED_STATUSES)[number];

export const statusMappingSchema = z.record(z.string(), z.enum(MAPPED_STATUSES));
export type StatusMapping = z.infer<typeof statusMappingSchema>;

/** The task status a mapped option is stored as. */
export const taskStatusOf = (s: MappedStatus): TaskStatus => (s === "blocked" ? "in_progress" : s);

/** True when the mapping has a Blocked option, so Notion owns the tasks' blocked reasons. */
export const mapsBlocked = (statusMapping: StatusMapping): boolean => Object.values(statusMapping).includes("blocked");

/** tasks.blocked_reason is capped at 1000 characters by the task forms (services/schemas.ts). */
export const BLOCKED_REASON_MAX = 1000;

/** The reason stored when the row gives none. */
export const defaultBlockedReason = (statusName: string): string => `Marked ${statusName} in Notion`.slice(0, BLOCKED_REASON_MAX);

export type MappingField = "title" | "status" | "assignee" | "due" | "points" | "milestone" | "priority" | "parent" | "blockedReason" | "category" | "hours" | "revisions" | "aiLeverage";

/* ------------------------------------------------- Notion API responses (RF8) */
// Tolerant on purpose: only the fields we read are required, everything else passes through, so a
// field Notion adds never breaks a sync. A response that lacks what we need fails loudly here,
// with a message that names the call, instead of as `undefined` three functions later.

export class NotionResponseError extends Error {
  constructor(what: string, issues: string) {
    super(`Unexpected response from Notion (${what}): ${issues}`);
    this.name = "NotionResponseError";
  }
}

function parseWith<S extends z.ZodType>(schema: S, raw: unknown, what: string): z.output<S> {
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new NotionResponseError(what, r.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "));
  }
  return r.data;
}

const notionProperty = z.object({ id: z.string(), type: z.string() }).passthrough();
const pageParent = z
  .object({ type: z.string().optional(), data_source_id: z.string().optional(), database_id: z.string().optional(), page_id: z.string().optional() })
  .passthrough();

export const notionPageSchema = z
  .object({
    object: z.string().optional(),
    id: z.string().min(1),
    created_time: z.string().min(1),
    last_edited_time: z.string().min(1),
    in_trash: z.boolean().optional(),
    archived: z.boolean().optional(),
    is_archived: z.boolean().optional(),
    parent: pageParent.nullish(),
    properties: z.record(z.string(), notionProperty).default({}),
  })
  .passthrough();

/** A page as Notion returns it (pages.retrieve, dataSources.query rows). */
export function parseNotionPage(raw: unknown, what = "page"): NotionPageLike & { object?: string } {
  const p = parseWith(notionPageSchema, raw, what);
  return { ...p, parent: p.parent ?? undefined } as NotionPageLike & { object?: string };
}

const schemaOption = z.object({ id: z.string().optional(), name: z.string(), color: z.string().optional() }).passthrough();
const schemaProperty = z
  .object({
    id: z.string().min(1),
    name: z.string(),
    type: z.string(),
    select: z.object({ options: z.array(schemaOption).optional() }).passthrough().nullish(),
    status: z
      .object({
        options: z.array(schemaOption).optional(),
        groups: z.array(z.object({ id: z.string().optional(), name: z.string(), option_ids: z.array(z.string()) }).passthrough()).optional(),
      })
      .passthrough()
      .nullish(),
    relation: z.object({ data_source_id: z.string().optional() }).passthrough().nullish(),
  })
  .passthrough();

const richTitle = z.union([z.string(), z.array(z.object({ plain_text: z.string().optional() }).passthrough())]);

export const notionDataSourceSchema = z
  .object({
    id: z.string().min(1),
    title: richTitle.optional(),
    parent: z.object({ database_id: z.string().optional() }).passthrough().nullish(),
    properties: z.record(z.string(), schemaProperty),
  })
  .passthrough();

/** dataSources.retrieve. */
export function parseDataSource(raw: unknown): NotionDataSourceSchema & { parent?: { database_id?: string } | null } {
  return parseWith(notionDataSourceSchema, raw, "data source") as unknown as NotionDataSourceSchema & { parent?: { database_id?: string } | null };
}

export const notionDatabaseSchema = z
  .object({
    id: z.string().optional(),
    title: richTitle.optional(),
    data_sources: z.array(z.object({ id: z.string().min(1), name: z.string().optional() }).passthrough()).default([]),
  })
  .passthrough();

/** databases.retrieve. */
export const parseDatabase = (raw: unknown) => parseWith(notionDatabaseSchema, raw, "database");

const queryList = z.object({ results: z.array(z.unknown()), next_cursor: z.string().nullish(), has_more: z.boolean().optional() }).passthrough();

/** dataSources.query: validates the envelope, then each row that claims to be a page. Other object types are dropped. */
export function parseQueryPage(raw: unknown): { pages: (NotionPageLike & { object?: string })[]; nextCursor: string | null } {
  const list = parseWith(queryList, raw, "data source query");
  const pages: (NotionPageLike & { object?: string })[] = [];
  for (const row of list.results) {
    const obj = row && typeof row === "object" ? (row as { object?: unknown }).object : undefined;
    if (obj !== undefined && obj !== "page") continue;
    pages.push(parseNotionPage(row, "query row"));
  }
  return { pages, nextCursor: list.next_cursor ?? null };
}

const meSchema = z.object({ bot: z.object({ workspace_id: z.string().optional(), workspace_name: z.string().nullish() }).passthrough().nullish() }).passthrough();
/** users.me. */
export const parseMe = (raw: unknown) => parseWith(meSchema, raw, "bot user");

const blockList = z
  .object({
    results: z.array(z.object({ id: z.string(), type: z.string().optional(), child_database: z.object({ title: z.string().optional() }).passthrough().nullish() }).passthrough()),
    next_cursor: z.string().nullish(),
  })
  .passthrough();
/** blocks.children.list. */
export const parseBlockList = (raw: unknown) => parseWith(blockList, raw, "block children");

const oauthTokenSchema = z.object({ access_token: z.string().min(1), refresh_token: z.string().nullish() }).passthrough();
/** oauth.token. */
export const parseOauthToken = (raw: unknown) => parseWith(oauthTokenSchema, raw, "oauth token");

/** The signed OAuth state, after its HMAC checked out. */
export const oauthStateSchema = z.object({
  w: z.uuid(),
  u: z.uuid(),
  url: z.string().min(1).max(2000),
  n: z.string().min(1),
  exp: z.number(),
});
export type OAuthState = z.infer<typeof oauthStateSchema>;
