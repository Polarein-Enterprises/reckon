import { readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";
import * as s from "../../src/db/schema";
import { closeDb } from "./helpers";
import { newFixture, newProject } from "./svc-helpers";

afterAll(closeDb);

it("0019 moves every project to weighted effort (the only method the UI offers)", async () => {
  const f = await newFixture("pm19");
  const ids = await Promise.all((["task_count", "manual", "milestone_weighted"] as const).map(async (m) => (await newProject(f, { progressMethod: m })).id));
  const migration = readFileSync(path.resolve(__dirname, "../../drizzle/0019_progress_method_weighted.sql"), "utf8");
  await f.run((tx) => tx.execute(sql.raw(migration)));
  for (const id of ids) {
    const [p] = await f.run((tx) => tx.select({ m: s.projects.progressMethod }).from(s.projects).where(eq(s.projects.id, id)));
    expect(p.m).toBe("weighted_effort");
  }
});
