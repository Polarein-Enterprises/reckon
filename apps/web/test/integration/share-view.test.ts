import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getProjectMetrics } from "../../src/server/services/forecast";
import { createMilestone } from "../../src/server/services/milestones";
import { getSharedProjectMetrics } from "../../src/server/services/public-share";
import { createProject } from "../../src/server/services/projects";
import { taskDraft } from "../../src/server/services/schemas";
import { createShareLink, revokeShareLink } from "../../src/server/services/sharing";
import { addAssignee, createTask, updateTask } from "../../src/server/services/tasks";
import { closeDb } from "./helpers";
import { newFixture, type Fixture } from "./svc-helpers";

const PEOPLE = ["Priya Quillfeather", "Marcus Zanzibar"];
const TITLES = ["Zebra checkout flow", "Quokka payment retries", "Narwhal email receipts", "Walrus audit trail"];
const MILESTONE = "Phase Mango";
const PROJECT = "Project Starfruit";
const BLOCK = "Waiting on Jorvik keys";

let f: Fixture;
let projectId: string;
const day = (n: number) => new Date(Date.now() - n * 86_400_000);

beforeAll(async () => {
  f = await newFixture("shv");
  await f.run(async (tx, ctx) => {
    const { project } = await createProject(
      tx,
      ctx,
      { name: PROJECT, progressMethod: "weighted_effort", startDate: "2026-11-02", targetDate: "2026-12-31" } as never,
      { at: day(40) },
    );
    projectId = project.id;
    const ms = await createMilestone(tx, ctx, { projectId, name: MILESTONE } as never);
    for (const [i, title] of TITLES.entries()) {
      const t = await createTask(tx, ctx, projectId, taskDraft.parse({ title, estimatePoints: 3, milestoneId: ms.id }), { at: day(39) });
      if (i < 2) {
        await updateTask(tx, ctx, { taskId: t.id, status: "in_progress" }, { at: day(10 - i) });
        await updateTask(tx, ctx, { taskId: t.id, status: "done" }, { at: day(9 - i) });
      }
      if (i === 2) await updateTask(tx, ctx, { taskId: t.id, blockedReason: BLOCK }, { at: day(1) });
      await addAssignee(tx, ctx, { taskId: t.id, name: PEOPLE[i % 2] as string }, { at: day(30) });
    }
  });
}, 60_000);
afterAll(closeDb);

async function link(opts: { hideNames?: boolean; hideTaskDetails?: boolean; dialAndMilestonesOnly?: boolean }) {
  const created = await f.run((tx, ctx) => createShareLink(tx, ctx, projectId, opts));
  return created;
}

describe("getSharedProjectMetrics", () => {
  it("gives the engine's numbers for exactly the shared project", async () => {
    const { token } = await link({});
    const r = await getSharedProjectMetrics(token);
    if (r.status !== "ok") throw new Error(r.status);
    const engine = await f.run((tx) => getProjectMetrics(tx, projectId, { persist: false }));
    expect(r.data.dial.text).toBe(engine.metrics.progress.text);
    expect(r.data.dial.bp).toBe(engine.metrics.progress.bp);
    expect(r.data.dial.done).toBe(engine.metrics.health.level === "done");
    expect(r.data.project.name).toBe(PROJECT);
    expect(r.data.burnUp?.points.length).toBeGreaterThan(0);
    expect(r.data.milestones[0]?.name).toBe(MILESTONE);
    expect(r.data.tasks?.map((t) => t.title).sort()).toEqual([...TITLES].sort());
  });

  const combos = [
    { hideNames: true },
    { hideTaskDetails: true },
    { hideNames: true, hideTaskDetails: true },
    { dialAndMilestonesOnly: true },
    { hideNames: true, hideTaskDetails: true, dialAndMilestonesOnly: true },
  ];
  for (const opts of combos) {
    it(`never serializes redacted text: ${JSON.stringify(opts)}`, async () => {
      const { token } = await link(opts);
      const r = await getSharedProjectMetrics(token);
      if (r.status !== "ok") throw new Error(r.status);
      const json = JSON.stringify(r.data);
      // The blocker reason and ids of tasks/people never appear in any mode.
      expect(json).not.toContain(BLOCK);
      expect(json).not.toContain("blocker");
      // The project id never appears.
      expect(json).not.toContain(projectId);
      if (opts.hideNames || opts.dialAndMilestonesOnly) for (const n of PEOPLE) expect(json).not.toContain(n.split(" ")[0] as string);
      if (opts.hideTaskDetails || opts.dialAndMilestonesOnly) for (const t of TITLES) expect(json).not.toContain(t.split(" ")[0] as string);
      if (opts.hideNames && !opts.dialAndMilestonesOnly) expect(json).toContain("Contributor 1");
      if (opts.dialAndMilestonesOnly) {
        expect(r.data.tasks).toBeUndefined();
        expect(r.data.burnUp).toBeUndefined();
      }
      // Milestones are shown in every mode.
      expect(json).toContain(MILESTONE);
    });
  }

  it("answers not_found for a revoked link", async () => {
    const { token, link: l } = await link({});
    await f.run((tx, ctx) => revokeShareLink(tx, ctx, l.id));
    expect((await getSharedProjectMetrics(token)).status).toBe("not_found");
  });
});
