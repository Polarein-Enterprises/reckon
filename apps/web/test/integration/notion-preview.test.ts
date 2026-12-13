import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectWithToken } from "../../src/server/notion/connect";
import { previewMappingFor } from "../../src/server/notion/import";
import { createMockNotion, IDS, PROP, type MockNotion } from "../support/notion-mock";
import { clientFor, dbUrl, inWorkspace } from "../support/notion-harness";
import { closeDb, seedWorkspace, type Seeded } from "./helpers";

// N2: the mapping screen asks for a preview with the user's mapping. When the user picks another
// status property, the preview must say which options that property has and suggest a status for each.

let A: Seeded;
let mock: MockNotion;
let integrationId: string;

beforeAll(async () => {
  A = await seedWorkspace("notion-preview");
  mock = createMockNotion();
  const c = await inWorkspace(A, (tx) => connectWithToken(tx, { workspaceId: A.workspaceId, userId: A.userId, token: mock.state.validToken, url: dbUrl, client: clientFor(mock) }));
  integrationId = c.integrationId;
});

afterAll(async () => {
  await closeDb();
});

describe("previewMappingFor", () => {
  it("returns the detected status property's options with suggestions", async () => {
    const p = await inWorkspace(A, (tx) => previewMappingFor(tx, { integrationId, dataSourceId: IDS.ds }, { client: clientFor(mock) }));
    expect(p.statusOptions.map((o) => o.name)).toEqual(["Not started", "In progress", "In review", "Done", "Won't do", "Backlog"]);
    expect(p.suggestedStatusMapping).toMatchObject({ Done: "done", "Won't do": "cancelled", "Not started": "todo" });
    expect(p.statusMapping).toEqual(p.suggestedStatusMapping);
    expect(p.preview).toHaveLength(6);
  });

  it("follows the user's status property, not the detected one", async () => {
    const detected = await inWorkspace(A, (tx) => previewMappingFor(tx, { integrationId, dataSourceId: IDS.ds }, { client: clientFor(mock) }));
    const mapping = { ...detected.mapping!, status: { id: PROP.priority, name: "Priority", type: "select" as const } };
    const p = await inWorkspace(A, (tx) => previewMappingFor(tx, { integrationId, dataSourceId: IDS.ds, mapping }, { client: clientFor(mock) }));
    expect(p.statusOptions.map((o) => o.name)).toEqual(["High", "Medium", "Low"]);
    expect(Object.keys(p.suggestedStatusMapping)).toEqual(["High", "Medium", "Low"]);
    expect(p.preview[0].statusName).toBe("High");
  });

  it("has no status options when the status field is not mapped", async () => {
    const detected = await inWorkspace(A, (tx) => previewMappingFor(tx, { integrationId, dataSourceId: IDS.ds }, { client: clientFor(mock) }));
    const { status: _drop, ...mapping } = detected.mapping!;
    const p = await inWorkspace(A, (tx) => previewMappingFor(tx, { integrationId, dataSourceId: IDS.ds, mapping }, { client: clientFor(mock) }));
    expect(p.statusOptions).toEqual([]);
    expect(p.suggestedStatusMapping).toEqual({});
    expect(p.preview[0].statusName).toBeNull();
  });
});
