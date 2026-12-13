import type { NotionPageLike, NotionDataSourceSchema } from "../../src/server/notion/types";

/** IDs are fixed so assertions can name them. */
export const IDS = {
  db: "11111111-1111-4111-8111-111111111111",
  ds: "22222222-2222-4222-8222-222222222222",
  workspace: "ws-notion-0001",
  epicA: "eeeeeeee-0000-4000-8000-00000000000a",
  epicB: "eeeeeeee-0000-4000-8000-00000000000b",
  userAnna: "aaaaaaaa-1234-4abc-8abc-ab12cd34ef56",
  userBen: "bbbbbbbb-1234-4abc-8abc-ab12cd34ef56",
  userNoName: "ab12ffff-1234-4abc-8abc-ab12cd34ef56",
};

export const PROP = {
  title: "title",
  status: "StAt",
  assignee: "AsSg",
  due: "DuE_",
  points: "PtS_",
  epic: "EpIc",
  priority: "PrIo",
  notes: "NoTe",
};

export const schemaFixture: NotionDataSourceSchema = {
  id: IDS.ds,
  title: [{ plain_text: "Tasks" }],
  properties: {
    Name: { id: PROP.title, name: "Name", type: "title" },
    Status: {
      id: PROP.status,
      name: "Status",
      type: "status",
      status: {
        options: [
          { id: "o1", name: "Not started" },
          { id: "o2", name: "In progress" },
          { id: "o3", name: "In review" },
          { id: "o4", name: "Done" },
          { id: "o5", name: "Won't do" },
          { id: "o6", name: "Backlog" },
        ],
        groups: [
          { id: "g1", name: "To-do", option_ids: ["o1", "o6"] },
          { id: "g2", name: "In progress", option_ids: ["o2", "o3"] },
          { id: "g3", name: "Complete", option_ids: ["o4", "o5"] },
        ],
      },
    },
    Assignee: { id: PROP.assignee, name: "Assignee", type: "people" },
    "Due date": { id: PROP.due, name: "Due date", type: "date" },
    "Story points": { id: PROP.points, name: "Story points", type: "number" },
    Epic: { id: PROP.epic, name: "Epic", type: "relation", relation: { data_source_id: "epics-ds" } },
    Priority: {
      id: PROP.priority,
      name: "Priority",
      type: "select",
      select: { options: [{ name: "High" }, { name: "Medium" }, { name: "Low" }] },
    },
    Notes: { id: PROP.notes, name: "Notes", type: "rich_text" },
  },
};

const rt = (s: string) => [{ type: "text", plain_text: s, text: { content: s } }];

export interface PageSpec {
  id: string;
  title: string;
  status?: string | null;
  assignees?: { id: string; name: string | null; email?: string }[];
  due?: string | null;
  points?: number | null;
  epic?: string[];
  priority?: string | null;
  created?: string;
  edited?: string;
  trashed?: boolean;
}

export function makePage(s: PageSpec): NotionPageLike & Record<string, unknown> {
  return {
    object: "page",
    id: s.id,
    url: `https://www.notion.so/${s.id.replace(/-/g, "")}`,
    created_time: s.created ?? "2026-12-01T09:00:00.000Z",
    last_edited_time: s.edited ?? "2026-12-02T09:00:00.000Z",
    in_trash: s.trashed ?? false,
    parent: { type: "data_source_id", data_source_id: IDS.ds, database_id: IDS.db },
    properties: {
      Name: { id: PROP.title, type: "title", title: rt(s.title) },
      Status: { id: PROP.status, type: "status", status: s.status ? { id: "x", name: s.status, color: "default" } : null },
      Assignee: {
        id: PROP.assignee,
        type: "people",
        people: (s.assignees ?? []).map((a) => ({ object: "user", id: a.id, name: a.name, avatar_url: null, type: "person", person: a.email ? { email: a.email } : {} })),
      },
      "Due date": { id: PROP.due, type: "date", date: s.due ? { start: s.due, end: null, time_zone: null } : null },
      "Story points": { id: PROP.points, type: "number", number: s.points ?? null },
      Epic: { id: PROP.epic, type: "relation", relation: (s.epic ?? []).map((id) => ({ id })), has_more: false },
      Priority: { id: PROP.priority, type: "select", select: s.priority ? { id: "p", name: s.priority, color: "red" } : null },
      Notes: { id: PROP.notes, type: "rich_text", rich_text: rt("body text") },
    },
  };
}

export function epicPage(id: string, title: string) {
  return { object: "page", id, url: `https://www.notion.so/${id}`, created_time: "2026-11-01T00:00:00.000Z", last_edited_time: "2026-11-01T00:00:00.000Z", in_trash: false, parent: { type: "data_source_id", data_source_id: "epics-ds" }, properties: { Name: { id: "title", type: "title", title: rt(title) } } };
}

export function standardPages(): (NotionPageLike & Record<string, unknown>)[] {
  return [
    makePage({ id: "p0000001-0000-4000-8000-000000000001", title: "Design schema", status: "Done", assignees: [{ id: IDS.userAnna, name: "Anna Lee", email: "anna@example.test" }], due: "2026-12-10", points: 5, epic: [IDS.epicA], priority: "High", created: "2026-12-01T09:00:00.000Z", edited: "2026-12-05T10:00:00.000Z" }),
    makePage({ id: "p0000001-0000-4000-8000-000000000002", title: "Build importer", status: "In progress", assignees: [{ id: IDS.userBen, name: "Ben Ortiz" }], due: "2026-12-18", points: 8, epic: [IDS.epicA], priority: "Medium", created: "2026-12-01T09:01:00.000Z" }),
    makePage({ id: "p0000001-0000-4000-8000-000000000003", title: "Write docs", status: "Not started", assignees: [{ id: IDS.userNoName, name: null }], due: null, points: 3, epic: [IDS.epicB], priority: "Low", created: "2026-12-01T09:02:00.000Z" }),
    makePage({ id: "p0000001-0000-4000-8000-000000000004", title: "Review PRs", status: "In review", due: "2026-12-12", points: 2, created: "2026-12-01T09:03:00.000Z" }),
    makePage({ id: "p0000001-0000-4000-8000-000000000005", title: "Drop legacy export", status: "Won't do", points: 1, created: "2026-12-01T09:04:00.000Z" }),
    makePage({ id: "p0000001-0000-4000-8000-000000000006", title: "Ideas", status: "Backlog", points: null, created: "2026-12-01T09:05:00.000Z" }),
  ];
}

export interface MockState {
  pages: Map<string, NotionPageLike & Record<string, unknown>>;
  extraPages: Map<string, Record<string, unknown>>;
  schema: NotionDataSourceSchema;
  /** Respond to the next N requests matching `match` with this status. */
  failures: { match: RegExp; status: number; headers?: Record<string, string>; times: number }[];
  /** Every request, for assertions. */
  calls: { method: string; path: string; query: URLSearchParams; body: Record<string, unknown> | null; headers: Headers }[];
  /** When set, queries return this many rows per page. */
  pageSize: number;
  validToken: string;
}

export function createMockNotion(pages = standardPages(), opts: { workspaceId?: string } = {}) {
  const state: MockState = {
    pages: new Map(pages.map((p) => [p.id, p])),
    extraPages: new Map([
      [IDS.epicA, epicPage(IDS.epicA, "Beta launch")],
      [IDS.epicB, epicPage(IDS.epicB, "Docs release")],
    ]),
    schema: structuredClone(schemaFixture),
    failures: [],
    calls: [],
    pageSize: 100,
    validToken: "secret_test_token_123456",
  };

  const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  const err = (status: number, code: string, message: string) => reply(status, { object: "error", status, code, message });

  const withProps = (page: Record<string, unknown>, ids: string[]) => {
    const props = page.properties as Record<string, { id: string; type: string }>;
    const kept: Record<string, unknown> = {};
    for (const [name, p] of Object.entries(props)) {
      // 2026-12-01: only the title unless filter_properties lists the others.
      if (p.type === "title" || ids.includes(p.id)) kept[name] = p;
    }
    return { ...page, properties: kept };
  };

  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : null;
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? req?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers ?? req?.headers);
    const rawBody = init?.body ?? null;
    const body = typeof rawBody === "string" && rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : null;
    state.calls.push({ method, path: url.pathname, query: url.searchParams, body, headers });

    const failure = state.failures.find((f) => f.times > 0 && f.match.test(`${method} ${url.pathname}`));
    if (failure) {
      failure.times -= 1;
      return reply(failure.status, { object: "error", status: failure.status, code: failure.status === 429 ? "rate_limited" : "internal_server_error", message: "mock failure" }, failure.headers);
    }

    if (method === "POST" && url.pathname === "/v1/oauth/token") {
      const basic = `Basic ${Buffer.from("client-id:client-secret").toString("base64")}`;
      if (headers.get("authorization") !== basic) return err(401, "unauthorized", "bad client credentials");
      if (body?.grant_type !== "authorization_code" || body.code !== "good-code") return err(400, "invalid_grant", "bad code");
      return reply(200, { access_token: state.validToken, token_type: "bearer", refresh_token: "refresh_abc_123456", bot_id: "bot-1", workspace_id: opts.workspaceId ?? IDS.workspace, workspace_name: "Acme", workspace_icon: null, owner: { type: "workspace", workspace: true }, duplicated_template_id: null });
    }
    if (headers.get("notion-version") !== "2026-12-01") return err(400, "invalid_request", `wrong Notion-Version ${headers.get("notion-version")}`);
    if (headers.get("authorization") !== `Bearer ${state.validToken}`) return err(401, "unauthorized", "API token is invalid.");

    const p = url.pathname;
    const filterIds = url.searchParams.getAll("filter_properties");

    if (method === "GET" && p === "/v1/users/me") {
      return reply(200, { object: "user", id: "bot-1", type: "bot", name: "Reckon", bot: { workspace_id: opts.workspaceId ?? IDS.workspace, workspace_name: "Acme", owner: { type: "workspace", workspace: true } } });
    }
    let m = p.match(/^\/v1\/databases\/([^/]+)$/);
    if (method === "GET" && m) {
      if (m[1] !== IDS.db) return err(404, "object_not_found", "Could not find database");
      return reply(200, { object: "database", id: IDS.db, title: rt("Project tracker"), in_trash: false, data_sources: [{ id: IDS.ds, name: "Tasks" }] });
    }
    m = p.match(/^\/v1\/data_sources\/([^/]+)$/);
    if (method === "GET" && m) {
      if (m[1] !== IDS.ds) return err(404, "object_not_found", "Could not find data source");
      return reply(200, { object: "data_source", ...state.schema, parent: { type: "database_id", database_id: IDS.db } });
    }
    m = p.match(/^\/v1\/data_sources\/([^/]+)\/query$/);
    if (method === "POST" && m) {
      if (m[1] !== IDS.ds) return err(404, "object_not_found", "Could not find data source");
      let rows = [...state.pages.values()];
      if (body?.archive_status !== "all") rows = rows.filter((r) => !r.in_trash);
      const flt = body?.filter as { timestamp?: string; last_edited_time?: { on_or_after?: string } } | undefined;
      if (flt?.timestamp === "last_edited_time" && flt.last_edited_time?.on_or_after) {
        const from = Date.parse(flt.last_edited_time.on_or_after);
        rows = rows.filter((r) => Date.parse(r.last_edited_time) >= from);
      }
      rows.sort((a, b) => a.created_time.localeCompare(b.created_time) || a.id.localeCompare(b.id));
      const start = Number(body?.start_cursor ?? 0);
      const size = Math.min(Number(body?.page_size ?? 100), state.pageSize);
      const slice = rows.slice(start, start + size);
      const next = start + size < rows.length ? String(start + size) : null;
      return reply(200, { object: "list", results: slice.map((r) => withProps(r, filterIds)), next_cursor: next, has_more: next !== null, type: "page_or_data_source", page_or_data_source: {} });
    }
    m = p.match(/^\/v1\/pages\/([^/]+)$/);
    if (method === "GET" && m) {
      const page = state.pages.get(m[1]) ?? state.extraPages.get(m[1]);
      if (!page) return err(404, "object_not_found", "Could not find page");
      return reply(200, withProps(page, filterIds));
    }
    if (method === "PATCH" && m) {
      const page = state.pages.get(m[1]);
      if (!page) return err(404, "object_not_found", "Could not find page");
      const props = (body?.properties ?? {}) as Record<string, { status?: { name: string }; select?: { name: string } }>;
      for (const [key, value] of Object.entries(props)) {
        const entry = Object.values(page.properties).find((x) => x.id === key);
        if (entry && value.status) entry.status = { id: "x", name: value.status.name, color: "default" };
      }
      page.last_edited_time = "2026-12-20T00:00:00.000Z";
      return reply(200, page);
    }
    m = p.match(/^\/v1\/blocks\/([^/]+)\/children$/);
    if (method === "GET" && m) {
      return reply(200, { object: "list", results: [{ object: "block", id: IDS.db, type: "child_database", child_database: { title: "Project tracker" } }, { object: "block", id: "para-1", type: "paragraph", paragraph: {} }], next_cursor: null, has_more: false });
    }
    if (method === "GET" && p === `/v1/pages/${"page-with-db"}`) return reply(200, {});
    return err(404, "object_not_found", `mock has no route for ${method} ${p}`);
  };

  return { fetch: fetch as typeof globalThis.fetch, state };
}

export type MockNotion = ReturnType<typeof createMockNotion>;
