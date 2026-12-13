import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as s from "../../src/db/schema";
import { connectWithToken } from "../../src/server/notion/connect";
import { importFromNotion, previewMappingFor } from "../../src/server/notion/import";
import { detectMapping } from "../../src/server/notion/mapping";
import { runSync } from "../../src/server/notion/sync";
import { createMockNotion, IDS, makePage, type MockNotion } from "../support/notion-mock";
import { clientFor, connectAndImport, dbUrl, inWorkspace } from "../support/notion-harness";
import { closeDb, seedWorkspace, type Seeded } from "./helpers";

/**
 * NPAR: a Notion "Parent item" relation makes Reckon subtasks, and a status option mapped to
 * Blocked stores the task in progress with a blocked reason (from a mapped text property, or a
 * default). A parent synced after its child is still linked when it arrives.
 */

const PARENT_PROP = "PaRe";
const SUB_PROP = "SuBi";
const BLOCKER_PROP = "BlKr";
const id = (n: number) => `c0000001-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const T0 = () => new Date("2026-12-10T00:00:00.000Z");
const T1 = () => new Date("2026-12-10T12:00:00.000Z");
const rt = (v: string) => (v ? [{ type: "text", plain_text: v, text: { content: v } }] : []);

type Page = ReturnType<typeof makePage>;
function page(n: number, title: string, status: string, opts: { parent?: number; blocker?: string; created?: string } = {}): Page {
  const p = makePage({ id: id(n), title, status, created: opts.created ?? `2026-12-01T09:${String(n).padStart(2, "0")}:00.000Z` });
  p.properties["Parent item"] = { id: PARENT_PROP, type: "relation", relation: opts.parent ? [{ id: id(opts.parent) }] : [], has_more: false };
  p.properties["Sub-item"] = { id: SUB_PROP, type: "relation", relation: [], has_more: false };
  p.properties.Blocker = { id: BLOCKER_PROP, type: "rich_text", rich_text: rt(opts.blocker ?? "") };
  return p;
}

let A: Seeded;
let mock: MockNotion;
let connectionId: string;
let projectId: string;

const tasks = () => inWorkspace(A, (tx) => tx.select().from(s.tasks).where(eq(s.tasks.projectId, projectId)));
const task = async (n: number) => (await tasks()).find((t) => t.externalId === id(n));
const sync = (opts: Parameters<typeof runSync>[2]) => inWorkspace(A, (tx) => runSync(tx, connectionId, { client: clientFor(mock), now: T1, ...opts }));
const edit = (n: number, fn: (p: Page) => void, edited: string) => {
  const p = mock.state.pages.get(id(n));
  if (!p) throw new Error(`no page ${n}`);
  fn(p);
  p.last_edited_time = edited;
};
const setParent = (n: number, parent: number | null) => (p: Page) => {
  p.properties["Parent item"] = { id: PARENT_PROP, type: "relation", relation: parent ? [{ id: id(parent) }] : [], has_more: false };
  void n;
};
const setStatus = (name: string) => (p: Page) => {
  (p.properties.Status as unknown as { status: { name: string } }).status = { name } as never;
};

beforeAll(async () => {
  A = await seedWorkspace("notion-npar");
  // Children are created before their parents, so the import reads each child before its parent.
  mock = createMockNotion([
    page(1, "Checkout: card form", "In progress", { parent: 5 }),
    page(2, "Checkout: receipts", "Blocked", { parent: 5, blocker: "  Waiting for\nthe payments sandbox key " }),
    page(3, "Docs pass", "Blocked"),
    page(4, "Loose task", "Not started"),
    page(5, "Checkout", "In progress"),
  ]);
  const status = mock.state.schema.properties.Status.status;
  status?.options?.push({ id: "o7", name: "Blocked" });
  status?.groups?.find((g) => g.name === "In progress")?.option_ids.push("o7");
  mock.state.schema.properties["Parent item"] = { id: PARENT_PROP, name: "Parent item", type: "relation", relation: { data_source_id: IDS.ds } };
  mock.state.schema.properties["Sub-item"] = { id: SUB_PROP, name: "Sub-item", type: "relation", relation: { data_source_id: IDS.ds } };
  mock.state.schema.properties.Blocker = { id: BLOCKER_PROP, name: "Blocker", type: "rich_text" };

  const client = clientFor(mock);
  const detected = detectMapping(mock.state.schema);
  const imported = await inWorkspace(A, async (tx) => {
    const c = await connectWithToken(tx, { workspaceId: A.workspaceId, userId: A.userId, token: mock.state.validToken, url: dbUrl, client });
    const preview = await previewMappingFor(tx, { integrationId: c.integrationId, dataSourceId: IDS.ds }, { client });
    // The preview offers the two new options with the detected mapping.
    expect(preview.mapping?.parent).toEqual({ id: PARENT_PROP, name: "Parent item" });
    expect(preview.mapping?.blockedReason).toEqual({ id: BLOCKER_PROP, name: "Blocker" });
    expect(preview.suggestedStatusMapping.Blocked).toBe("blocked");
    const rows = Object.fromEntries(preview.preview.map((r) => [r.title, r]));
    expect(rows["Checkout: receipts"]).toMatchObject({ status: "in_progress", blockedReason: "Waiting for the payments sandbox key", parentPageId: id(5), parentTitle: "Checkout" });
    expect(rows["Docs pass"]).toMatchObject({ blockedReason: "Marked Blocked in Notion", blockedReasonText: null, parentPageId: null });
    mock.state.pageSize = 2;
    return importFromNotion(
      tx,
      { workspaceId: A.workspaceId, userId: A.userId },
      { integrationId: c.integrationId, dataSourceId: IDS.ds, projectName: "NPAR", mapping: detected.mapping!, statusMapping: detected.statusMapping },
      { client, now: T0 },
    );
  });
  connectionId = imported.connectionId;
  projectId = imported.projectId;
});
afterAll(closeDb);

describe("NPAR: parent relation", () => {
  it("links children to a parent read after them, and leaves the rest top level", async () => {
    const parent = await task(5);
    expect((await task(1))?.parentId).toBe(parent?.id);
    expect((await task(2))?.parentId).toBe(parent?.id);
    expect((await task(3))?.parentId).toBeNull();
    expect(parent?.parentId).toBeNull();
    const [link] = await inWorkspace(A, (tx) => tx.select().from(s.syncMappings).where(and(eq(s.syncMappings.connectionId, connectionId), eq(s.syncMappings.externalId, id(1)))));
    expect(link.externalParentId).toBe(id(5));
  });

  it("a second full sync changes nothing", async () => {
    const r = await sync({ trigger: "manual", full: true });
    expect(r).toMatchObject({ created: 0, updated: 0, deleted: 0, errors: [] });
  });

  it("follows a re-parent and an un-parent from Notion", async () => {
    edit(1, setParent(1, 4), "2026-12-11T08:00:00.000Z");
    edit(2, setParent(2, null), "2026-12-11T08:00:00.000Z");
    const r = await sync({ trigger: "webhook", pageIds: [id(1), id(2)] });
    expect(r.updated).toBe(2);
    expect((await task(1))?.parentId).toBe((await task(4))?.id);
    expect((await task(2))?.parentId).toBeNull();
  });

  it("a child synced before its parent exists is linked when the parent arrives", async () => {
    mock.state.pages.set(id(7), page(7, "Child of a new page", "Not started", { parent: 8, created: "2026-12-11T09:00:00.000Z" }));
    await sync({ trigger: "webhook", pageIds: [id(7)] });
    expect((await task(7))?.parentId).toBeNull();
    mock.state.pages.set(id(8), page(8, "New parent", "Not started", { created: "2026-12-11T09:05:00.000Z" }));
    const r = await sync({ trigger: "webhook", pageIds: [id(8)] });
    expect(r.created).toBe(1);
    expect((await task(7))?.parentId).toBe((await task(8))?.id);
  });

  it("never stores a loop: a pair that name each other keeps only the first link", async () => {
    edit(4, setParent(4, 1), "2026-12-11T10:00:00.000Z"); // 1 is already a child of 4
    const r = await sync({ trigger: "webhook", pageIds: [id(4)] });
    expect(r.errors).toEqual([]);
    expect((await task(1))?.parentId).toBe((await task(4))?.id);
    expect((await task(4))?.parentId).toBeNull();
  });
});

describe("NPAR: blocked status", () => {
  it("imports a Blocked row as in progress with the reason from the mapped property, or a default", async () => {
    const receipts = await task(2);
    expect(receipts).toMatchObject({ status: "in_progress", blockedReason: "Waiting for the payments sandbox key" });
    expect(await task(3)).toMatchObject({ status: "in_progress", blockedReason: "Marked Blocked in Notion" });
    expect((await task(1))?.blockedReason).toBeNull();
    const ev = await inWorkspace(A, (tx) => tx.select().from(s.taskEvents).where(and(eq(s.taskEvents.taskId, receipts!.id), eq(s.taskEvents.kind, "blocked"))));
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ source: "notion", toValue: "Waiting for the payments sandbox key" });
  });

  it("a new reason, then a move out of Blocked, update and clear the reason with events", async () => {
    edit(3, (p) => (p.properties.Blocker = { id: BLOCKER_PROP, type: "rich_text", rich_text: rt("Legal review") }), "2026-12-12T08:00:00.000Z");
    expect((await sync({ trigger: "webhook", pageIds: [id(3)] })).updated).toBe(1);
    expect((await task(3))?.blockedReason).toBe("Legal review");

    edit(3, setStatus("Done"), "2026-12-12T09:00:00.000Z");
    expect((await sync({ trigger: "webhook", pageIds: [id(3)] })).updated).toBe(1);
    const t = await task(3);
    expect(t).toMatchObject({ status: "done", blockedReason: null });
    const kinds = (await inWorkspace(A, (tx) => tx.select().from(s.taskEvents).where(eq(s.taskEvents.taskId, t!.id)))).map((e) => e.kind).sort();
    expect(kinds).toEqual(["blocked", "blocked", "created", "status_changed", "unblocked"]);
  });
});

describe("NPAR: without a Blocked option", () => {
  it("a blocked reason set in Reckon survives a sync (Notion does not own it)", async () => {
    const B = await seedWorkspace("notion-npar-b");
    const mockB = createMockNotion();
    const r = await connectAndImport(B, mockB, T0);
    const pageId = "p0000001-0000-4000-8000-000000000002";
    await inWorkspace(B, (tx) => tx.update(s.tasks).set({ blockedReason: "Waiting on design" }).where(eq(s.tasks.externalId, pageId)));
    const p = mockB.state.pages.get(pageId)!;
    (p.properties.Name as unknown as { title: unknown }).title = rt("Build importer v2");
    p.last_edited_time = "2026-12-11T08:00:00.000Z";
    await inWorkspace(B, (tx) => runSync(tx, r.import.connectionId, { trigger: "webhook", pageIds: [pageId], client: clientFor(mockB), now: T1 }));
    const [t] = await inWorkspace(B, (tx) => tx.select().from(s.tasks).where(eq(s.tasks.externalId, pageId)));
    expect(t).toMatchObject({ title: "Build importer v2", blockedReason: "Waiting on design", parentId: null });
  });
});
