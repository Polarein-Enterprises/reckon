import { describe, expect, it } from "vitest";
import { createNotionClient } from "../../src/server/notion/client";
import { discoverSource, NotionConnectError, parseNotionUrl } from "../../src/server/notion/connect";
import { createMockNotion, IDS } from "../support/notion-mock";

const compact = IDS.db.replace(/-/g, "");

describe("parseNotionUrl", () => {
  it("reads a database URL with a title slug and a view id", () => {
    expect(parseNotionUrl(`https://www.notion.so/acme/Project-tracker-${compact}?v=33333333333333333333333333333333`).id).toBe(IDS.db);
  });
  it("reads a bare-id path, a notion.site link and a plain id", () => {
    expect(parseNotionUrl(`https://www.notion.so/${compact}`).id).toBe(IDS.db);
    expect(parseNotionUrl(`https://acme.notion.site/Roadmap-${compact}`).id).toBe(IDS.db);
    expect(parseNotionUrl(IDS.db).id).toBe(IDS.db);
    expect(parseNotionUrl(compact).id).toBe(IDS.db);
  });
  it("rejects empty input, other hosts and links without an id", () => {
    expect(() => parseNotionUrl("")).toThrow(NotionConnectError);
    expect(() => parseNotionUrl(`https://example.com/${compact}`)).toThrow(/not from Notion/);
    expect(() => parseNotionUrl("https://www.notion.so/workspace")).toThrow(/Could not find a Notion id/);
  });
});

describe("discoverSource", () => {
  const mk = () => {
    const mock = createMockNotion();
    return { mock, client: createNotionClient({ token: mock.state.validToken, fetch: mock.fetch, queue: undefined, retry: false }) };
  };

  it("finds data sources from a database id", async () => {
    const { client, mock } = mk();
    const r = await discoverSource(client, IDS.db);
    expect(r.kind).toBe("database");
    expect(r.dataSources).toEqual([{ id: IDS.ds, name: "Tasks", databaseId: IDS.db, databaseTitle: "Project tracker" }]);
    expect(mock.state.calls[0].headers.get("notion-version")).toBe("2026-12-01");
  });

  it("accepts a data source id", async () => {
    const { client } = mk();
    const r = await discoverSource(client, IDS.ds);
    expect(r.kind).toBe("data_source");
    expect(r.databaseId).toBe(IDS.db);
    expect(r.dataSources[0].id).toBe(IDS.ds);
  });

  it("lists child databases when the link is a page", async () => {
    const { client, mock } = mk();
    const pageId = "99999999-9999-4999-8999-999999999999";
    mock.state.extraPages.set(pageId, { object: "page", id: pageId, properties: {} });
    const r = await discoverSource(client, pageId);
    expect(r.kind).toBe("page");
    expect(r.dataSources.map((d) => d.id)).toEqual([IDS.ds]);
  });

  it("explains a bad token and an unshared database", async () => {
    const { client, mock } = mk();
    await expect(discoverSource(createNotionClient({ token: "wrong", fetch: mock.fetch, retry: false }), IDS.db)).rejects.toThrow(/rejected the token/);
    await expect(discoverSource(client, "00000000-0000-4000-8000-000000000000")).rejects.toThrow(/not shared with the integration/);
  });
});
