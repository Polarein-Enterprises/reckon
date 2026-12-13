import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withWorkspace } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import type { RecomputePayload } from "../../src/server/jobs/queues";
import { runSyncDetached } from "../../src/server/notion/sync";
import { createMockNotion, type MockNotion } from "../support/notion-mock";
import { clientFor, connectAndImport } from "../support/notion-harness";
import { closeDb, seedWorkspace, type Seeded } from "./helpers";

/**
 * RV5: a Notion sync that changed tasks schedules `project.recompute` for the project, after its
 * writes are committed (the same path as an action's `after().recompute`), so the day's snapshot and
 * health notifications do not wait for the next unrelated change.
 */

let A: Seeded;
let mock: MockNotion;
let connectionId: string;
let projectId: string;
const T0 = () => new Date("2026-12-10T00:00:00.000Z");
const T1 = () => new Date("2026-12-10T12:00:00.000Z");
const PAGE2 = "p0000001-0000-4000-8000-000000000002";

beforeAll(async () => {
  A = await seedWorkspace("notion-rv5");
  mock = createMockNotion();
  const r = await connectAndImport(A, mock, T0);
  connectionId = r.import.connectionId;
  projectId = r.import.projectId;
  // The import runs in the caller's transaction: it names the project but leaves scheduling to the caller.
  expect(r.import.sync.recompute).toEqual({ workspaceId: A.workspaceId, projectId });
});
afterAll(closeDb);

/** A job collector that also records what a fresh transaction sees when the job is handed over. */
function collector() {
  const jobs: { payload: RecomputePayload; statusSeen: string | undefined }[] = [];
  const recompute = async (payload: RecomputePayload) => {
    const [t] = await withWorkspace({ workspaceId: payload.workspaceId, userId: null }, (tx) =>
      tx.select({ status: s.tasks.status }).from(s.tasks).where(eq(s.tasks.externalId, PAGE2)),
    );
    jobs.push({ payload, statusSeen: t?.status });
  };
  return { jobs, recompute };
}

describe("RV5: a Notion sync schedules project.recompute after commit", () => {
  it("a run that changes nothing schedules nothing", async () => {
    const c = collector();
    const r = await runSyncDetached(A.workspaceId, connectionId, { trigger: "manual", full: true, client: clientFor(mock), now: T1, recompute: c.recompute });
    expect(r.created + r.updated + r.deleted).toBe(0);
    expect(r.recompute).toBeNull();
    expect(c.jobs).toEqual([]);
  });

  it("a run that changes a task schedules one recompute for its project, which sees the committed change", async () => {
    const page = mock.state.pages.get(PAGE2)!;
    (page.properties.Status as unknown as { status: { name: string } }).status.name = "Done";
    page.last_edited_time = "2026-12-11T08:00:00.000Z";
    const c = collector();
    const r = await runSyncDetached(A.workspaceId, connectionId, { trigger: "webhook", pageIds: [PAGE2], client: clientFor(mock), now: T1, recompute: c.recompute });
    expect(r.updated).toBe(1);
    expect(c.jobs).toEqual([{ payload: { workspaceId: A.workspaceId, projectId }, statusSeen: "done" }]);
  });
});
