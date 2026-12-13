/*
 * Words and labels for the Notion screens, in one place so they read the same everywhere.
 * Plain, short sentences (DESIGN.md §2.5). Statuses and fields mirror src/server/notion/types.ts.
 */

/** "blocked" is a mapping choice, not a task status: the task is in progress with a blocked reason. */
export type ReckonStatus = "backlog" | "todo" | "in_progress" | "in_review" | "done" | "cancelled" | "blocked";

export const STATUS_LABEL: Record<ReckonStatus, string> = {
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  blocked: "Blocked",
  in_review: "In review",
  done: "Done",
  cancelled: "Leave out",
};

/** Order in the status menus. */
export const STATUS_ORDER: ReckonStatus[] = ["todo", "in_progress", "blocked", "in_review", "done", "backlog", "cancelled"];

export type MappedField = "status" | "assignee" | "due" | "points" | "milestone" | "priority" | "parent" | "blockedReason" | "category" | "hours";

export interface FieldSpec {
  field: "title" | MappedField;
  label: string;
  /** What the field is for, one line. */
  hint: string;
  /** Notion property types that can feed it. */
  types: string[];
}

export const FIELDS: FieldSpec[] = [
  { field: "title", label: "Title", hint: "The task name.", types: ["title"] },
  { field: "status", label: "Status", hint: "Says which tasks are done. Required.", types: ["status", "select"] },
  { field: "assignee", label: "Assignee", hint: "Who works on it.", types: ["people"] },
  { field: "due", label: "Due date", hint: "For a date range, the end date is used.", types: ["date"] },
  { field: "points", label: "Points or estimate", hint: "A number, or a select with XS to XL.", types: ["number", "select"] },
  { field: "milestone", label: "Milestone", hint: "A relation or a select. Each value becomes a milestone.", types: ["relation", "select"] },
  { field: "priority", label: "Priority", hint: "A select such as High, Medium, Low.", types: ["select"] },
  { field: "parent", label: "Parent task", hint: "A relation to this table, such as Parent item. Rows under a parent become subtasks.", types: ["relation"] },
  { field: "blockedReason", label: "Blocked reason", hint: "Text shown on tasks whose status means Blocked.", types: ["rich_text", "select"] },
  { field: "category", label: "Category", hint: "A select with the kind of work, such as Build or Fix. New options become categories.", types: ["select"] },
  { field: "hours", label: "Estimated hours", hint: "A number of hours.", types: ["number"] },
];

export const TYPE_LABEL: Record<string, string> = {
  title: "title",
  status: "status",
  select: "select",
  people: "person",
  date: "date",
  number: "number",
  relation: "relation",
  rich_text: "text",
};

/** OAuth callback error codes (src/app/api/notion/oauth/callback/route.ts) as sentences. */
export const OAUTH_ERRORS: Record<string, string> = {
  denied: "Notion access was not granted. Choose Connect with Notion again and allow access, or paste a token instead.",
  expired: "The Notion sign-in expired or was already used. Start again.",
  wrong_user: "This Notion sign-in was started by someone else. Start again from your own account.",
  forbidden: "Only workspace founders and admins can connect Notion.",
  no_access: "Notion cannot open that link with the access you granted. Pick the database when Notion asks which pages to share.",
  not_configured: "Connect with Notion is not set up on this server. Paste an internal integration token instead.",
  failed: "Could not finish connecting Notion. Try again, or paste a token instead.",
};

export const TRIGGER_LABEL: Record<string, string> = {
  initial: "First import",
  manual: "Sync now",
  poll: "Scheduled check",
  webhook: "Webhook",
};

/** Events to tick when creating the subscription in Notion (docs/NOTION_SETUP.md §5). */
export const WEBHOOK_EVENTS = [
  "Page created",
  "Page properties updated",
  "Page content updated",
  "Page moved",
  "Page deleted",
  "Page undeleted",
  "Data source schema updated",
];

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
