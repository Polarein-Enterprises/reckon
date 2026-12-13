import { mapAiLeverageOption, mapPriorityOption, mapStatusOption } from "./mapping-values";
import type {
  NotionPageLike,
  NotionProperty,
  PropertyMapping,
  StatusMapping,
  TaskPriority,
  TaskSize,
  TaskStatus,
} from "./types";
import { BLOCKED_REASON_MAX, defaultBlockedReason, taskStatusOf } from "./types";

export interface NotionPerson {
  id: string;
  name: string;
  email: string | null;
  avatarUrl: string | null;
  /** True when Notion sent no name and we invented "Notion user ab12". */
  nameIsFallback: boolean;
}

export type MilestoneRef = { kind: "name"; name: string } | { kind: "relation"; ids: string[] };

export interface ExtractedTask {
  title: string;
  statusName: string | null;
  status: TaskStatus;
  assignees: NotionPerson[];
  dueDate: string | null;
  /** numeric(10,2) string, e.g. "5.00" */
  estimatePoints: string | null;
  size: TaskSize | null;
  milestone: MilestoneRef | null;
  priority: TaskPriority;
  /** Set when the status option maps to Blocked: the reason property's text, or a default. */
  blockedReason: string | null;
  /** The Notion page id the parent relation points at (its first entry), when parent is mapped. */
  parentPageId: string | null;
  /** The category select's option name, whitespace folded; null when empty or unmapped. */
  categoryName: string | null;
  /** numeric(8,2) string of the hours property, e.g. "2.50"; null when empty, out of range or unmapped. */
  estimateHours: string | null;
  /** Whole revision rounds from the mapped number (0 to 1000); null when empty, not a whole number or unmapped. */
  revisions: number | null;
  /** From the mapped select's option name; null when empty, unrecognised or unmapped. */
  aiLeverage: "none" | "partial" | "heavy" | null;
}

/** Notion user id → "Notion user ab12" (2026-12-01 can send `name: null`). */
export function fallbackPersonName(id: string): string {
  return `Notion user ${id.replace(/-/g, "").slice(0, 4).toLowerCase()}`;
}

const plain = (rt: unknown): string =>
  Array.isArray(rt) ? rt.map((r: { plain_text?: string }) => r?.plain_text ?? "").join("") : "";

function findProp(page: NotionPageLike, ref: { id: string; name: string } | undefined): NotionProperty | undefined {
  if (!ref) return undefined;
  const props = Object.values(page.properties ?? {});
  return props.find((p) => p.id === ref.id) ?? page.properties?.[ref.name];
}

const SIZE_MAP: Record<string, TaskSize> = { XXS: "XS", XS: "XS", S: "S", M: "M", L: "L", XL: "XL", XXL: "XL" };

export function extractTaskFields(
  page: NotionPageLike,
  mapping: PropertyMapping,
  statusMapping: StatusMapping,
): ExtractedTask {
  const titleProp = findProp(page, mapping.title);
  const title = plain(titleProp?.title).trim() || "Untitled";

  let statusName: string | null = null;
  const sp = findProp(page, mapping.status);
  if (sp) {
    const v = (sp.type === "status" ? sp.status : sp.select) as { name?: string } | null | undefined;
    statusName = v?.name ?? null;
  }
  const mapped = statusName ? (statusMapping[statusName] ?? mapStatusOption(statusName)) : "todo";
  const status: TaskStatus = taskStatusOf(mapped);
  let blockedReason: string | null = null;
  if (mapped === "blocked" && statusName) blockedReason = blockedReasonText(page, mapping) ?? defaultBlockedReason(statusName);

  const assignees: NotionPerson[] = [];
  const ap = findProp(page, mapping.assignee);
  if (ap && Array.isArray(ap.people)) {
    for (const u of ap.people as {
      id?: string;
      name?: string | null;
      avatar_url?: string | null;
      person?: { email?: string | null };
    }[]) {
      if (!u?.id) continue;
      const name = u.name?.trim() || null;
      assignees.push({
        id: u.id,
        name: name ?? u.person?.email ?? fallbackPersonName(u.id),
        email: u.person?.email ?? null,
        avatarUrl: u.avatar_url ?? null,
        nameIsFallback: !name,
      });
    }
  }
  assignees.sort((a, b) => a.id.localeCompare(b.id));

  let dueDate: string | null = null;
  const dp = findProp(page, mapping.due);
  const date = dp?.date as { start?: string; end?: string | null } | null | undefined;
  if (date) {
    const raw = date.end ?? date.start;
    if (raw) dueDate = raw.slice(0, 10);
  }

  let estimatePoints: string | null = null;
  let size: TaskSize | null = null;
  const pp = findProp(page, mapping.points);
  if (pp) {
    if (pp.type === "number" && typeof pp.number === "number" && pp.number >= 0) {
      estimatePoints = numeric2(pp.number);
    } else if (pp.type === "select") {
      const name = (pp.select as { name?: string } | null)?.name?.trim();
      if (name) {
        const upper = name.toUpperCase();
        if (SIZE_MAP[upper]) size = SIZE_MAP[upper];
        else if (/^\d+(\.\d+)?$/.test(name)) estimatePoints = numeric2(Number(name));
      }
    }
  }

  let milestone: MilestoneRef | null = null;
  const mp = findProp(page, mapping.milestone);
  if (mp) {
    if (mp.type === "relation" && Array.isArray(mp.relation)) {
      const ids = (mp.relation as { id: string }[]).map((r) => r.id).sort();
      if (ids.length) milestone = { kind: "relation", ids };
    } else if (mp.type === "select") {
      const name = (mp.select as { name?: string } | null)?.name;
      if (name) milestone = { kind: "name", name };
    }
  }

  const prp = findProp(page, mapping.priority);
  const priority = mapPriorityOption((prp?.select as { name?: string } | null | undefined)?.name);

  let parentPageId: string | null = null;
  const parentProp = findProp(page, mapping.parent);
  if (parentProp?.type === "relation" && Array.isArray(parentProp.relation)) {
    const first = (parentProp.relation as { id?: string }[]).find((r) => typeof r?.id === "string" && r.id !== page.id);
    parentPageId = first?.id ?? null;
  }

  const cp = findProp(page, mapping.category);
  const categoryName = ((cp?.select as { name?: string } | null | undefined)?.name ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || null;

  let estimateHours: string | null = null;
  const hp = findProp(page, mapping.hours);
  if (hp?.type === "number" && typeof hp.number === "number" && hp.number >= 0 && hp.number <= 10000) estimateHours = numeric2(hp.number);

  const rv = findProp(page, mapping.revisions);
  const revisions = rv?.type === "number" && Number.isInteger(rv.number) && (rv.number as number) >= 0 && (rv.number as number) <= 1000 ? (rv.number as number) : null;
  const aiLeverage = mapAiLeverageOption((findProp(page, mapping.aiLeverage)?.select as { name?: string } | null | undefined)?.name);

  return { title, statusName, status, assignees, dueDate, estimatePoints, size, milestone, priority, blockedReason, parentPageId, categoryName, estimateHours, revisions, aiLeverage };
}

/** The mapped reason property's text (a select's option name), whitespace folded; null when empty or unmapped. */
export function blockedReasonText(page: NotionPageLike, mapping: PropertyMapping): string | null {
  const rp = findProp(page, mapping.blockedReason);
  if (!rp) return null;
  const text = rp.type === "select" ? ((rp.select as { name?: string } | null)?.name ?? "") : plain(rp.rich_text ?? rp.title);
  const clean = text.replace(/\s+/g, " ").trim();
  return clean ? clean.slice(0, BLOCKED_REASON_MAX) : null;
}

/** numeric(10,2) text without toFixed (binary-float rounding): 5 -> "5.00". */
export function numeric2(n: number): string {
  const cents = Math.round(Math.abs(n) * 100);
  const s = String(cents).padStart(3, "0");
  return `${n < 0 ? "-" : ""}${s.slice(0, -2)}.${s.slice(-2)}`;
}

export function isTrashed(page: NotionPageLike): boolean {
  return Boolean(page.in_trash ?? page.is_archived ?? page.archived);
}
