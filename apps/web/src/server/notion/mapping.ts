import type { Client } from "@notionhq/client";
import { blockedReasonText, extractTaskFields, type ExtractedTask } from "./extract";
import { suggestStatusOption } from "./mapping-values";
export { mapPriorityOption, mapStatusOption, suggestStatusOption } from "./mapping-values";
import {
  parseQueryPage,
  type MappingField,
  type NotionDataSourceSchema,
  type NotionPageLike,
  type PropertyMapping,
  type SchemaProperty,
  type StatusMapping,
  type TaskStatus,
} from "./types";

export interface FieldGuess {
  field: MappingField;
  property: { id: string; name: string; type: string } | null;
  /** 0 to 1. Above 0.8 is a confident guess; below 0.5 the user should check it. */
  confidence: number;
  reason: string;
}

export interface DetectedMapping {
  mapping: PropertyMapping | null;
  fields: FieldGuess[];
  statusOptions: { name: string; group: string | null }[];
  statusMapping: StatusMapping;
  /** Properties that were not used, for the "map manually" dropdowns. */
  unmapped: { id: string; name: string; type: string }[];
}

const SIZE_RE = /^(xxs|xs|s|m|l|xl|xxl)$/i;
const matches = (name: string, re: RegExp) => re.test(name.trim());

/** Statuses for every option of a status/select property. */
export function buildStatusMapping(prop: SchemaProperty): {
  options: { name: string; group: string | null }[];
  mapping: StatusMapping;
} {
  const options = (prop.type === "status" ? prop.status?.options : prop.select?.options) ?? [];
  const groups = prop.type === "status" ? (prop.status?.groups ?? []) : [];
  const groupOf = (id?: string) => (id ? (groups.find((g) => g.option_ids.includes(id))?.name ?? null) : null);
  const out: { name: string; group: string | null }[] = [];
  const mapping: StatusMapping = {};
  for (const o of options) {
    const group = groupOf(o.id);
    out.push({ name: o.name, group });
    mapping[o.name] = suggestStatusOption(o.name, group);
  }
  return { options: out, mapping };
}

/* --------------------------------------------------------- field detection */

type Candidate = { prop: SchemaProperty; confidence: number; reason: string };

function pick(cands: Candidate[], used: Set<string>): Candidate | null {
  const free = cands.filter((c) => !used.has(c.prop.id)).sort((a, b) => b.confidence - a.confidence);
  return free[0] ?? null;
}

function looksLikeSizes(prop: SchemaProperty): boolean {
  const opts = prop.select?.options ?? [];
  return opts.filter((o) => SIZE_RE.test(o.name.trim())).length >= 3;
}

const optionalRef = <K extends string>(key: K, p: { id: string; name: string } | null) =>
  p ? ({ [key]: { id: p.id, name: p.name } } as Record<K, { id: string; name: string }>) : {};

export function detectMapping(schema: NotionDataSourceSchema): DetectedMapping {
  const props = Object.values(schema.properties).map((p) => ({ ...p, name: p.name ?? "" }));
  const used = new Set<string>();
  const fields: FieldGuess[] = [];
  const guess = (field: MappingField, c: Candidate | null, miss: string) => {
    if (c) used.add(c.prop.id);
    fields.push({
      field,
      property: c ? { id: c.prop.id, name: c.prop.name, type: c.prop.type } : null,
      confidence: c ? c.confidence : 0,
      reason: c ? c.reason : miss,
    });
    return c;
  };

  const title = props.find((p) => p.type === "title") ?? null;
  guess("title", title ? { prop: title, confidence: 1, reason: "The title property" } : null, "No title property found");

  // status
  const status = guess(
    "status",
    pick(
      props.flatMap<Candidate>((p) => {
        if (p.type === "status") return [{ prop: p, confidence: matches(p.name, /status|state|stage/i) ? 0.98 : 0.9, reason: "Notion status property" }];
        if (p.type === "select" && matches(p.name, /status|state|stage|progress/i))
          return [{ prop: p, confidence: 0.8, reason: `Select named "${p.name}"` }];
        return [];
      }),
      used,
    ),
    "No status or state property found; every task will start as To do",
  );

  guess(
    "assignee",
    pick(
      props.flatMap<Candidate>((p) => {
        if (p.type !== "people") return [];
        return matches(p.name, /assign|owner|responsible|dri|lead|who/i)
          ? [{ prop: p, confidence: 0.95, reason: `People property named "${p.name}"` }]
          : [{ prop: p, confidence: 0.7, reason: "Only a people property; named differently" }];
      }),
      used,
    ),
    "No people property found; tasks will be unassigned",
  );

  guess(
    "due",
    pick(
      props.flatMap<Candidate>((p) => {
        if (p.type !== "date") return [];
        if (matches(p.name, /due|deadline|target|finish|\bend\b/i)) return [{ prop: p, confidence: 0.95, reason: `Date named "${p.name}"` }];
        if (matches(p.name, /^date$/i)) return [{ prop: p, confidence: 0.7, reason: 'Date named "Date"' }];
        if (matches(p.name, /start|created|begin/i)) return [];
        return [{ prop: p, confidence: 0.45, reason: "A date property; name does not say due" }];
      }),
      used,
    ),
    "No date property found; tasks will have no due date",
  );

  // Hours before points, so a number named "Hours" is not taken for points.
  guess(
    "hours",
    pick(
      props.flatMap<Candidate>((p) => {
        if (p.type !== "number") return [];
        if (matches(p.name, /hour|\bhrs?\b|time estimate/i)) return [{ prop: p, confidence: 0.92, reason: `Number named "${p.name}"` }];
        return [];
      }),
      used,
    ),
    "No hours property found; effort comes from points or sizes",
  );

  guess(
    "points",
    pick(
      props.flatMap<Candidate>((p) => {
        const named = matches(p.name, /point|estimate|\bsp\b|story|effort|size|complexity|weight|t-?shirt/i);
        if (p.type === "number") {
          return [{ prop: p, confidence: named ? 0.92 : 0.4, reason: named ? `Number named "${p.name}"` : "Only a number property; name does not say points" }];
        }
        if (p.type === "select" && looksLikeSizes(p)) return [{ prop: p, confidence: named ? 0.95 : 0.85, reason: "Select with XS to XL options" }];
        if (p.type === "select" && named) return [{ prop: p, confidence: 0.6, reason: `Select named "${p.name}"` }];
        return [];
      }),
      used,
    ),
    "No points, estimate or size property found; tasks will be unsized",
  );

  // Parent before milestone, so Notion's "Parent item" (a relation to this same table) is never
  // taken for a milestone. Sub-item (the reverse relation) is skipped: it points at children.
  const selfRelation = (p: SchemaProperty) => p.type === "relation" && p.relation?.data_source_id === schema.id;
  guess(
    "parent",
    pick(
      props.flatMap<Candidate>((p) => {
        if (p.type !== "relation" || matches(p.name, /sub|child/i)) return [];
        const self = selfRelation(p);
        const named = matches(p.name, /parent/i);
        if (self && named) return [{ prop: p, confidence: 0.95, reason: `Relation to this table named "${p.name}"` }];
        if (self) return [{ prop: p, confidence: 0.6, reason: "A relation to this same table" }];
        if (named && !p.relation?.data_source_id) return [{ prop: p, confidence: 0.5, reason: `Relation named "${p.name}"` }];
        return [];
      }),
      used,
    ),
    "No parent relation found; every task is top level",
  );

  guess(
    "milestone",
    pick(
      props.flatMap<Candidate>((p) => {
        const named = matches(p.name, /milestone|epic|phase|sprint|release|iteration|project/i);
        if (selfRelation(p)) return [];
        if (p.type === "relation") return [{ prop: p, confidence: named ? 0.92 : 0.5, reason: named ? `Relation named "${p.name}"` : "A relation property; name does not say milestone" }];
        if (p.type === "select" && named && !looksLikeSizes(p)) return [{ prop: p, confidence: 0.8, reason: `Select named "${p.name}"` }];
        return [];
      }),
      used,
    ),
    "No milestone, epic or phase property found; tasks will have no milestone",
  );

  guess(
    "priority",
    pick(
      props.flatMap<Candidate>((p) => {
        if (p.type !== "select") return [];
        if (matches(p.name, /priority|urgency|importance|severity/i)) return [{ prop: p, confidence: 0.92, reason: `Select named "${p.name}"` }];
        const opts = (p.select?.options ?? []).map((o) => o.name);
        if (opts.some((o) => /^p[0-4]$/i.test(o) || /^(high|medium|low)$/i.test(o))) return [{ prop: p, confidence: 0.55, reason: "Select with high/medium/low options" }];
        return [];
      }),
      used,
    ),
    "No priority property found",
  );

  guess(
    "category",
    pick(
      props.flatMap<Candidate>((p) => {
        if (p.type !== "select" || looksLikeSizes(p)) return [];
        if (matches(p.name, /categor|kind of work|work type|type of work|task type/i)) return [{ prop: p, confidence: 0.92, reason: `Select named "${p.name}"` }];
        if (matches(p.name, /^(type|kind|area|discipline)$/i)) return [{ prop: p, confidence: 0.6, reason: `Select named "${p.name}"` }];
        return [];
      }),
      used,
    ),
    "No category property found; tasks will be uncategorised",
  );

  guess(
    "blockedReason",
    pick(
      props.flatMap<Candidate>((p) => {
        if (p.type !== "rich_text" && p.type !== "select") return [];
        if (matches(p.name, /block|imped|waiting on|waiting for|reason/i)) return [{ prop: p, confidence: p.type === "rich_text" ? 0.85 : 0.6, reason: `${p.type === "rich_text" ? "Text" : "Select"} named "${p.name}"` }];
        return [];
      }),
      used,
    ),
    "No blocker or reason property found; blocked tasks get a short default reason",
  );

  const statusProp = status ? status.prop : null;
  const sm = statusProp ? buildStatusMapping(statusProp) : { options: [], mapping: {} as StatusMapping };

  const get = (f: MappingField) => fields.find((x) => x.field === f)?.property ?? null;
  const st = get("status");
  const pt = get("points");
  const ms = get("milestone");
  const cat = get("category");
  const hrs = get("hours");
  const mapping: PropertyMapping | null = title
    ? {
        title: { id: title.id, name: title.name },
        ...(st && { status: { id: st.id, name: st.name, type: st.type === "select" ? ("select" as const) : ("status" as const) } }),
        ...optionalRef("assignee", get("assignee")),
        ...optionalRef("due", get("due")),
        ...(pt && { points: { id: pt.id, name: pt.name, type: pt.type === "select" ? ("select" as const) : ("number" as const) } }),
        ...(ms && { milestone: { id: ms.id, name: ms.name, type: ms.type === "select" ? ("select" as const) : ("relation" as const) } }),
        ...optionalRef("priority", get("priority")),
        ...optionalRef("parent", get("parent")),
        ...optionalRef("blockedReason", get("blockedReason")),
        ...optionalRef("category", cat),
        ...optionalRef("hours", hrs),
      }
    : null;

  const usedIds = new Set(fields.flatMap((f) => (f.property ? [f.property.id] : [])));
  return {
    mapping,
    fields,
    statusOptions: sm.options,
    statusMapping: sm.mapping,
    unmapped: props.filter((p) => !usedIds.has(p.id)).map((p) => ({ id: p.id, name: p.name, type: p.type })),
  };
}

/** Names of mapped properties that no longer exist in the schema (renames keep the id, so they are fine). */
export function missingMappedProperties(schema: NotionDataSourceSchema, mapping: PropertyMapping): string[] {
  const ids = new Set(Object.values(schema.properties).map((p) => p.id));
  return (Object.entries(mapping) as [string, { id: string; name: string } | undefined][]).flatMap(([field, ref]) =>
    ref && !ids.has(ref.id) ? [`${field} (${ref.name})`] : [],
  );
}

/** Property ids to request with `filter_properties`: without them 2026-12-01 returns only the title. */
export function filterPropertyIds(mapping: PropertyMapping): string[] {
  const ids = new Set<string>([mapping.title.id]);
  for (const k of ["status", "assignee", "due", "points", "milestone", "priority", "parent", "blockedReason", "category", "hours", "revisions", "aiLeverage"] as const) {
    const ref = mapping[k];
    if (ref) ids.add(ref.id);
  }
  return [...ids];
}

/* ----------------------------------------------------------------- preview */

export interface PreviewRow {
  pageId: string;
  title: string;
  status: TaskStatus;
  statusName: string | null;
  assignees: string[];
  dueDate: string | null;
  points: string | null;
  size: string | null;
  milestone: string | null;
  priority: string;
  /** The reason a row would be blocked with, when its status option maps to Blocked. */
  blockedReason: string | null;
  /** The text of the mapped reason property, so the preview can show it when a status is re-mapped to Blocked. */
  blockedReasonText: string | null;
  parentPageId: string | null;
  /** The parent's title when the parent is among the previewed rows; null otherwise. */
  parentTitle: string | null;
  category: string | null;
  hours: string | null;
}

export function previewRowFor(page: NotionPageLike, mapping: PropertyMapping, statusMapping: StatusMapping): PreviewRow {
  const t: ExtractedTask = extractTaskFields(page, mapping, statusMapping);
  return {
    pageId: page.id,
    title: t.title,
    status: t.status,
    statusName: t.statusName,
    assignees: t.assignees.map((a) => a.name),
    dueDate: t.dueDate,
    points: t.estimatePoints,
    size: t.size,
    milestone: t.milestone ? (t.milestone.kind === "name" ? t.milestone.name : `${t.milestone.ids.length} linked page(s)`) : null,
    priority: t.priority,
    blockedReason: t.blockedReason,
    blockedReasonText: blockedReasonText(page, mapping),
    parentPageId: t.parentPageId,
    parentTitle: null,
    category: t.categoryName,
    hours: t.estimateHours,
  };
}

/** First 10 rows through the mapping. One request. */
export async function previewRows(
  client: Pick<Client, "dataSources">,
  dataSourceId: string,
  mapping: PropertyMapping,
  statusMapping: StatusMapping,
  limit = 10,
): Promise<PreviewRow[]> {
  const res = await client.dataSources.query({
    data_source_id: dataSourceId,
    page_size: limit,
    filter_properties: filterPropertyIds(mapping),
    sorts: [{ timestamp: "created_time", direction: "ascending" }],
  } as never);
  return parseQueryPage(res)
    .pages.slice(0, limit)
    .map((p) => previewRowFor(p, mapping, statusMapping))
    .map((r, _i, all) => ({ ...r, parentTitle: r.parentPageId ? (all.find((x) => x.pageId === r.parentPageId)?.title ?? null) : null }));
}
