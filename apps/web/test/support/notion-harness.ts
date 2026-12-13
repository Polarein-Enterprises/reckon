import { withWorkspace, type Tx } from "../../src/db/rls";
import { createNotionClient, RequestQueue } from "../../src/server/notion/client";
import { connectWithToken } from "../../src/server/notion/connect";
import { importFromNotion, type ImportResult } from "../../src/server/notion/import";
import { detectMapping } from "../../src/server/notion/mapping";
import { IDS, schemaFixture, type MockNotion } from "./notion-mock";
import type { Seeded } from "../integration/helpers";

export const dbUrl = `https://www.notion.so/acme/Project-tracker-${IDS.db.replace(/-/g, "")}`;

export function clientFor(mock: MockNotion) {
  return createNotionClient({ token: mock.state.validToken, fetch: mock.fetch, queue: new RequestQueue({ minIntervalMs: 0 }), retry: false });
}

export function inWorkspace<T>(s: Seeded, fn: (tx: Tx) => Promise<T>) {
  return withWorkspace({ workspaceId: s.workspaceId, userId: s.userId }, fn);
}

/** Connect + import with the auto-detected mapping. */
export async function connectAndImport(s: Seeded, mock: MockNotion, now: () => Date): Promise<{ integrationId: string; import: ImportResult }> {
  const client = clientFor(mock);
  const detected = detectMapping(schemaFixture);
  return inWorkspace(s, async (tx) => {
    const c = await connectWithToken(tx, { workspaceId: s.workspaceId, userId: s.userId, token: mock.state.validToken, url: dbUrl, client });
    const imported = await importFromNotion(
      tx,
      { workspaceId: s.workspaceId, userId: s.userId },
      { integrationId: c.integrationId, dataSourceId: IDS.ds, projectName: "Notion tracker", mapping: detected.mapping!, statusMapping: detected.statusMapping },
      { client, now },
    );
    return { integrationId: c.integrationId, import: imported };
  });
}
