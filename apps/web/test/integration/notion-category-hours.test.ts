import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as s from "../../src/db/schema";
import { connectWithToken } from "../../src/server/notion/connect";
import { importFromNotion, previewMappingFor } from "../../src/server/notion/import";
import { detectMapping } from "../../src/server/notion/mapping";
import { runSync } from "../../src/server/notion/sync";
import { createMockNotion, IDS, makePage, type MockNotion } from "../support/notion-mock";
import { clientFor, dbUrl, inWorkspace } from "../support/notion-harness";
import { closeDb, seedWorkspace, type Seeded } from "./helpers";

/**
 * A5-SVC: a Notion select mapped to category (MATH_SPEC 21) and a number mapped to hours. Option names match the
 * workspace's categories without regard to case; unknown ones become categories, like milestones. Notion owns both
 * fields only while they are mapped.
 */

const CAT_PROP = "CaTg";
const HRS_PROP = "HoUr";
const id = (n: number) => `d0000001-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const T0 = () => new Date("2026-12-10T00:00:00.000Z");
const T1 = () => new Date("2026-12-10T12:00:00.000Z");

type Page = ReturnType<typeof makePage>;
function page(n: number, title: string, category: string | null, hours: number | null): Page {
  const p = makePage({ id: id(n), title, status: "In progress", created: `2026-12-01T09:${String(n).padStart(2, "0")}:00.000Z` });
  p.properties["Work type"] = { id: CAT_PROP, type: "select", select: category ? { id: `o${n}`, name: category, color: "blue" } : null };
  p.properties["Hours"] = { id: HRS_PROP, type: "number", number: hours };
  return p;
}

let A: Seeded;
let mock: MockNotion;
let connectionId: string;
let projectId: string;

const task = async (n: number) => (await inWorkspace(A, (tx) => tx.select().from(s.tasks).where(eq(s.tasks.projectId, projectId)))).find((t) => t.externalId === id(n))!;
const categories = () => inWorkspace(A, (tx) => tx.select().from(s.taskCategories).where(eq(s.taskCategories.workspaceId, A.workspaceId)));
const catId = async (name: string) => (await categories()).find((c) => c.name === name)?.id;
const sync = () => inWorkspace(A, (tx) => runSync(tx, connectionId, { client: clientFor(mock), now: T1, trigger: "manual", full: true }));

beforeAll(async () => {
  A = await seedWorkspace("notion-a5");
  mock = createMockNotion([page(1, "Landing page", "build", 4), page(2, "Fix login", "Fix", 1.5), page(3, "Vendor call", "Sales calls", null), page(4, "Loose", null, null)]);
  mock.state.schema.properties["Work type"] = {
    id: CAT_PROP,
    name: "Work type",
    type: "select",
    select: { options: [{ name: "build" }, { name: "Fix" }, { name: "Sales calls" }] },
  };
  mock.state.schema.properties["Hours"] = { id: HRS_PROP, name: "Hours", type: "number" };
  const client = clientFor(mock);
  const detected = detectMapping(mock.state.schema);
  const imported = await inWorkspace(A, async (tx) => {
    const c = await connectWithToken(tx, { workspaceId: A.workspaceId, userId: A.userId, token: mock.state.validToken, url: dbUrl, client });
    const preview = await previewMappingFor(tx, { integrationId: c.integrationId, dataSourceId: IDS.ds }, { client });
    expect(preview.mapping?.category).toEqual({ id: CAT_PROP, name: "Work type" });
    expect(preview.mapping?.hours).toEqual({ id: HRS_PROP, name: "Hours" });
    // "Story points" stays the points property.
    expect(preview.mapping?.points?.name).toBe("Story points");
    const rows = Object.fromEntries(preview.preview.map((r) => [r.title, r]));
    expect(rows["Fix login"]).toMatchObject({ category: "Fix", hours: "1.50" });
    return importFromNotion(
      tx,
      { workspaceId: A.workspaceId, userId: A.userId },
      { integrationId: c.integrationId, dataSourceId: IDS.ds, projectName: "Notion kinds", mapping: detected.mapping!, statusMapping: detected.statusMapping },
      { client, now: T0 },
    );
  });
  connectionId = imported.connectionId;
  projectId = imported.projectId;
});
afterAll(closeDb);

describe("Notion category and hours mapping", () => {
  it("imports option names as categories (case-insensitive; unknown ones created) and hours as numeric", async () => {
    expect(await task(1)).toMatchObject({ categoryId: await catId("Build"), estimateHours: "4.00" });
    expect(await task(2)).toMatchObject({ categoryId: await catId("Fix"), estimateHours: "1.50" });
    expect((await task(3)).categoryId).toBe(await catId("Sales calls"));
    expect(await task(4)).toMatchObject({ categoryId: null, estimateHours: null });
    expect((await categories()).filter((c) => c.name.toLowerCase() === "build")).toHaveLength(1);
  });

  it("a second full sync changes nothing", async () => {
    expect(await sync()).toMatchObject({ created: 0, updated: 0, deleted: 0, errors: [] });
  });

  it("follows changes from Notion, and clears them when emptied", async () => {
    const p1 = mock.state.pages.get(id(1))!;
    p1.properties["Work type"] = { id: CAT_PROP, type: "select", select: { id: "x", name: "Fix", color: "red" } };
    p1.properties["Hours"] = { id: HRS_PROP, type: "number", number: 6 };
    p1.last_edited_time = "2026-12-11T08:00:00.000Z";
    const p2 = mock.state.pages.get(id(2))!;
    p2.properties["Work type"] = { id: CAT_PROP, type: "select", select: null };
    p2.properties["Hours"] = { id: HRS_PROP, type: "number", number: null };
    p2.last_edited_time = "2026-12-11T08:00:00.000Z";
    const r = await sync();
    expect(r).toMatchObject({ updated: 2, errors: [] });
    expect(await task(1)).toMatchObject({ categoryId: await catId("Fix"), estimateHours: "6.00" });
    expect(await task(2)).toMatchObject({ categoryId: null, estimateHours: null });
  });

  it("an unmapped category keeps what was set in Reckon", async () => {
    const t4 = await task(4);
    const research = await catId("Research");
    await inWorkspace(A, (tx) => tx.update(s.tasks).set({ categoryId: research }).where(eq(s.tasks.id, t4.id)));
    const [conn] = await inWorkspace(A, (tx) => tx.select().from(s.notionConnections).where(eq(s.notionConnections.id, connectionId)));
    const mapping = { ...(conn!.propertyMapping as Record<string, unknown>) };
    delete mapping.category;
    await inWorkspace(A, (tx) => tx.update(s.notionConnections).set({ propertyMapping: mapping }).where(eq(s.notionConnections.id, connectionId)));
    const p4 = mock.state.pages.get(id(4))!;
    p4.properties["Hours"] = { id: HRS_PROP, type: "number", number: 2 };
    p4.last_edited_time = "2026-12-12T08:00:00.000Z";
    await sync();
    expect(await task(4)).toMatchObject({ categoryId: research, estimateHours: "2.00" });
  });
});
