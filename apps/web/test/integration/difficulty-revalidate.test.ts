import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type * as Ai from "../../src/server/ai/difficulty";
import { createTask } from "../../src/server/services/tasks";
import type { Ctx } from "../../src/server/services/types";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

// Rating changes move contribution figures on the project page: every difficulty action must drop `project:<id>`.

let access: Ctx | null = null;
const tags: string[] = [];
vi.mock("../../src/server/session", () => ({ requireWorkspace: async () => access! }));
vi.mock("next/cache", () => ({ updateTag: (t: string) => tags.push(t) }));
vi.mock("../../src/server/ai/difficulty", async (orig) => {
  const m = await orig<typeof Ai>();
  return { ...m, suggestDifficulty: (i: never) => m.suggestDifficulty(i, { apiKey: null }), suggestDifficultyBatch: (l: never) => m.suggestDifficultyBatch(l, { apiKey: null }) };
});
const A = await import("../../src/server/actions/difficulty");

let f: Fixture;
let projectId: string;
let taskId: string;

beforeAll(async () => {
  f = await newFixture("diffrv");
  access = f.ctx;
  projectId = (await newProject(f)).id;
  taskId = (await f.run((tx, ctx) => createTask(tx, ctx, projectId, { title: "Build the export" }))).id;
  await f.run((tx, ctx) => createTask(tx, ctx, projectId, { title: "Write the guide" }));
});
afterAll(closeDb);

it("suggest (task and project) and confirm revalidate the project's cache tag", async () => {
  const runs = [
    () => A.suggestTaskDifficulty({ taskId }),
    () => A.suggestProjectDifficulty({ projectId }),
    () => A.confirmTaskDifficulty({ taskId, difficulty: { scope: 3, novelty: 3, skill: 3, iteration: 3, coordination: 3, risk: 3 } }),
  ];
  for (const run of runs) {
    tags.length = 0;
    const r = await run();
    expect(r.ok).toBe(true);
    expect(tags).toContain(`project:${projectId}`);
  }
});
