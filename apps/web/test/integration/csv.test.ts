import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as s from "../../src/db/schema";
import { ServiceError } from "../../src/server/result";
import { commitTaskCsv, previewTaskCsv } from "../../src/server/services/csv";
import { exportMilestonesIcs, exportProjectCsv, exportProjectJson } from "../../src/server/services/export";
import { createMilestone } from "../../src/server/services/milestones";
import { loadTaskDtos } from "../../src/server/services/tasks";
import { closeDb } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

let f: Fixture;
let projectId: string;
afterAll(closeDb);
beforeAll(async () => {
  f = await newFixture("csv");
  projectId = (await newProject(f)).id;
  await f.run((tx, ctx) => createMilestone(tx, ctx, { projectId, name: "Launch", weight: 1, dueDate: "2027-01-10" }));
});

const CSV = [
  "title,status,points,size,assignee,due,milestone",
  "Write copy,in progress,3,M,Asha;Ben,2026-12-24,Launch",
  "Build nav,todo,5,L,Asha,2026-12-30,Design",
  ",todo,,,,,",
  "Bad row,wat,x,XXL,,31/12/2026,",
  "=HYPERLINK(\"http://evil\"),done,1,,,,",
].join("\n");

describe("CSV import", () => {
  it("previews rows, errors, new milestones and new people without changing anything", async () => {
    const before = await f.run((tx, ctx) => loadTaskDtos(tx, ctx, { projectId }));
    const p = await f.run((tx, ctx) => previewTaskCsv(tx, ctx, { projectId, csv: CSV }));
    expect(p).toMatchObject({ hasHeader: true, totalRows: 5, validRows: 3, errorRows: 2 });
    expect(p.newMilestones).toEqual(["Design"]); // "Launch" exists
    expect(p.newPeople.sort()).toEqual(["Asha", "Ben"]);
    expect(p.errors.map((e) => e.rowNumber)).toEqual([4, 5]);
    expect(p.errors[1].errors.length).toBeGreaterThanOrEqual(3);
    expect(await f.run((tx, ctx) => loadTaskDtos(tx, ctx, { projectId }))).toEqual(before);
  });

  it("abort mode imports nothing when any row is bad", async () => {
    await expect(f.run((tx, ctx) => commitTaskCsv(tx, ctx, { projectId, csv: CSV, onError: "abort" }))).rejects.toBeInstanceOf(ServiceError);
    expect(await f.run((tx, ctx) => loadTaskDtos(tx, ctx, { projectId }))).toHaveLength(0);
  });

  it("skip mode imports the valid rows with events (source import), milestones and assignees", async () => {
    const r = await f.run((tx, ctx) => commitTaskCsv(tx, ctx, { projectId, csv: CSV, onError: "skip" }));
    expect(r).toMatchObject({ imported: 3, skipped: 2, createdMilestones: 1, createdPeople: 2 });
    const tasks = await f.run((tx, ctx) => loadTaskDtos(tx, ctx, { projectId }));
    const copy = tasks.find((t) => t.title === "Write copy")!;
    expect(copy).toMatchObject({ status: "in_progress", estimatePoints: "3.00", size: "M", dueDate: "2026-12-24" });
    expect(copy.assignees.map((a) => a.displayName).sort()).toEqual(["Asha", "Ben"]);
    expect(copy.startedAt).not.toBeNull();
    const ms = await f.run((tx) => tx.select().from(s.milestones).where(eq(s.milestones.projectId, projectId)));
    expect(ms.map((m) => m.name).sort()).toEqual(["Design", "Launch"]);
    expect(copy.milestoneId).toBe(ms.find((m) => m.name === "Launch")?.id);
    const ev = await f.run((tx) => tx.select().from(s.taskEvents).where(eq(s.taskEvents.taskId, copy.id)));
    expect(ev.every((e) => e.source === "import")).toBe(true);
    expect(ev.map((e) => e.kind).sort()).toEqual(["assignee_added", "assignee_added", "created", "status_changed"]);
  });
});

describe("exports", () => {
  it("CSV export round-trips the import columns and neutralises spreadsheet formulas", async () => {
    const { csv, filename } = await f.run((tx, ctx) => exportProjectCsv(tx, ctx, projectId));
    expect(filename).toMatch(/\.csv$/);
    const lines = csv.split("\r\n");
    expect(lines[0].startsWith("title,status,points,size,assignee,due,milestone,")).toBe(true);
    expect(csv).toContain("Write copy,in_progress,3.00,M,Asha; Ben,2026-12-24,Launch");
    expect(csv).not.toMatch(/(^|,|\r\n)=HYPERLINK/); // escaped with a leading apostrophe
    expect(csv).toContain("'=HYPERLINK");
    // and it re-imports cleanly (ids/extra columns are ignored)
    const again = await f.run((tx, ctx) => previewTaskCsv(tx, ctx, { projectId, csv }));
    expect(again.fileErrors).toEqual([]);
    expect(again.ignoredColumns).toContain("priority");
  });

  it("JSON export has the whole project and no secrets or share-link hashes", async () => {
    const { body } = await f.run((tx, ctx) => exportProjectJson(tx, ctx, projectId));
    expect(body.format).toBe("reckon.project.v1");
    expect(body.tasks.length).toBe(3);
    expect(body.taskEvents.length).toBeGreaterThan(3);
    const text = JSON.stringify(body);
    expect(text).not.toMatch(/token_?hash|password|encrypted/i);
  });

  it("ICS export lists milestones with due dates", async () => {
    const { ics } = await f.run((tx, ctx) => exportMilestonesIcs(tx, ctx, projectId));
    expect(ics).toContain("BEGIN:VEVENT");
    expect(ics).toContain("DTSTART;VALUE=DATE:20270110");
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(1); // "Design" has no date
  });
});
