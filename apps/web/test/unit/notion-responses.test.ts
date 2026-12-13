import { describe, expect, it } from "vitest";
import { makePage, schemaFixture } from "../support/notion-mock";
import {
  NotionResponseError,
  oauthStateSchema,
  parseBlockList,
  parseDataSource,
  parseDatabase,
  parseMe,
  parseNotionPage,
  parseOauthToken,
  parseQueryPage,
} from "../../src/server/notion/types";

// RF8: what we read from Notion is validated, but only the fields we use; new fields pass through.

describe("pages", () => {
  const page = () => makePage({ id: "p1", title: "A task", status: "Done" });

  it("accepts a normal page and keeps unknown fields (Notion adds some every release)", () => {
    const p = parseNotionPage({ ...page(), brand_new_field: { x: 1 }, properties: { ...page().properties, New: { id: "n", type: "something_new", something_new: [1, 2] } } });
    expect(p.id).toBe("p1");
    expect((p as unknown as Record<string, unknown>).brand_new_field).toEqual({ x: 1 });
    expect(p.properties.New.type).toBe("something_new");
  });

  it("treats a null parent as no parent, and a missing properties object as empty", () => {
    expect(parseNotionPage({ ...page(), parent: null }).parent).toBeUndefined();
    const { properties: _p, ...rest } = page();
    void _p;
    expect(parseNotionPage(rest).properties).toEqual({});
  });

  it("fails loudly, naming the call, when a field we need is missing or the wrong type", () => {
    expect(() => parseNotionPage({ ...page(), last_edited_time: undefined }, "page")).toThrow(NotionResponseError);
    expect(() => parseNotionPage({ ...page(), id: 7 })).toThrow(/Unexpected response from Notion \(page\)/);
    expect(() => parseNotionPage({ ...page(), properties: { Name: { type: "title" } } })).toThrow(/properties\.Name\.id/);
    expect(() => parseNotionPage(null)).toThrow(NotionResponseError);
  });
});

describe("query results", () => {
  it("returns the pages and the cursor, and drops rows that are not pages", () => {
    const out = parseQueryPage({
      object: "list",
      results: [makePage({ id: "a", title: "A" }), { object: "data_source", id: "ds" }, makePage({ id: "b", title: "B" })],
      next_cursor: "c2",
      has_more: true,
      type: "page_or_data_source",
    });
    expect(out.pages.map((p) => p.id)).toEqual(["a", "b"]);
    expect(out.nextCursor).toBe("c2");
    expect(parseQueryPage({ results: [], next_cursor: null }).nextCursor).toBeNull();
  });

  it("rejects an envelope without results and a page row that is malformed", () => {
    expect(() => parseQueryPage({ object: "list" })).toThrow(/data source query/);
    expect(() => parseQueryPage({ results: [{ object: "page", id: "x" }] })).toThrow(/query row/);
  });
});

describe("data source, database, me, blocks, oauth", () => {
  it("data source: properties with ids and types are required, options and groups are optional", () => {
    const ds = parseDataSource({ object: "data_source", ...schemaFixture, parent: { type: "database_id", database_id: "db1" }, extra: true });
    expect(Object.keys(ds.properties).length).toBeGreaterThan(3);
    expect(ds.properties.Status.status?.options?.length).toBeGreaterThan(0);
    expect(() => parseDataSource({ id: "x", properties: { Name: { name: "Name", type: "title" } } })).toThrow(/data source/);
    expect(() => parseDataSource({ properties: {} })).toThrow(NotionResponseError);
  });

  it("database: data sources default to none", () => {
    expect(parseDatabase({ id: "d", title: [{ plain_text: "T" }] }).data_sources).toEqual([]);
    expect(parseDatabase({ data_sources: [{ id: "s1", name: "Tasks" }] }).data_sources[0].id).toBe("s1");
    expect(() => parseDatabase({ data_sources: [{ name: "no id" }] })).toThrow(/database/);
  });

  it("bot user, child blocks, oauth token", () => {
    expect(parseMe({ bot: { workspace_id: "w", workspace_name: null } }).bot?.workspace_id).toBe("w");
    expect(parseMe({}).bot).toBeUndefined();
    expect(parseBlockList({ results: [{ id: "b", type: "child_database", child_database: { title: "T" } }], next_cursor: null }).results[0].child_database?.title).toBe("T");
    expect(() => parseBlockList({ results: [{ type: "x" }] })).toThrow(/block children/);
    expect(parseOauthToken({ access_token: "a", refresh_token: null, bot_id: "b" }).access_token).toBe("a");
    expect(() => parseOauthToken({ refresh_token: "r" })).toThrow(/oauth token/);
  });
});

describe("OAuth state (after the HMAC check)", () => {
  const ok = { w: "3f0b0b5e-6d6a-4c46-8a43-0d1a4b8a9f10", u: "7a0b0b5e-6d6a-4c46-8a43-0d1a4b8a9f11", url: "https://www.notion.so/x", n: "nonce", exp: 1 };
  it("accepts the shape we sign and rejects anything else", () => {
    expect(oauthStateSchema.parse(ok)).toEqual(ok);
    expect(oauthStateSchema.safeParse({ ...ok, w: "not-a-uuid" }).success).toBe(false);
    expect(oauthStateSchema.safeParse({ ...ok, exp: "soon" }).success).toBe(false);
    expect(oauthStateSchema.safeParse({ ...ok, url: undefined }).success).toBe(false);
  });
});
