import { readFileSync } from "node:fs";
import path from "node:path";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as s from "../../src/db/schema";
import { DEFAULT_TASK_CATEGORIES, listTaskCategories } from "../../src/server/services/categories";
import type { ReviewDraft } from "../../src/server/prd/draft";
import { AI_OFF_NOTICE } from "../../src/server/prd/pipeline";
import { ServiceError } from "../../src/server/result";
import * as PI from "../../src/server/services/prd-import";
import { createProject } from "../../src/server/services/projects";
import type { Ctx } from "../../src/server/services/types";
import { closeDb } from "./helpers";
import { newFixture, type Fixture } from "./svc-helpers";

// Route handlers read the session from request headers; here the session is whatever `access` says.
let access: Ctx | null = null;
vi.mock("../../src/server/session", () => ({ getWorkspaceAccess: async () => access }));

const { POST: upload } = await import("../../src/app/api/prd/upload/route");
const { POST: plan } = await import("../../src/app/api/prd/[docId]/plan/route");
const { PUT: putDraft } = await import("../../src/app/api/prd/[docId]/draft/route");

const PANTRY = readFileSync(path.resolve(__dirname, "../../../../eval/pantry.md"), "utf8");

function uploadRequest(form: FormData, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/prd/upload", { method: "POST", body: form, headers });
}

async function planRequest(docId: string, body: unknown = { mode: "rules" }) {
  return plan(new Request(`http://localhost/api/prd/${docId}/plan`, { method: "POST", body: JSON.stringify(body) }), {
    params: Promise.resolve({ docId }),
  } as never);
}

async function draftRequest(docId: string, body: unknown) {
  return putDraft(new Request(`http://localhost/api/prd/${docId}/draft`, { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body) }), {
    params: Promise.resolve({ docId }),
  } as never);
}

async function readLines(res: Response): Promise<Array<Record<string, unknown>>> {
  const text = await res.text();
  return text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

let f: Fixture;
afterAll(closeDb);
beforeAll(async () => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_AUTH_TOKEN;
  f = await newFixture("prd");
  access = f.ctx;
});

describe("PRD import end to end (rule-based)", () => {
  let docId = "";
  let draft: ReviewDraft;
  let projectId = "";

  it("upload: stores the document and its section tree", async () => {
    const form = new FormData();
    form.set("file", new File([PANTRY], "pantry.md", { type: "text/markdown" }));
    form.set("targetDate", "2027-06-30");
    form.set("team", "Asha, Ben");
    form.set("taskList", "- Scan a barcode to add an item [3]\n- Translate the app into Welsh (S)");
    const res = await upload(uploadRequest(form));
    expect(res.status).toBe(201);
    const body = (await res.json()) as PI.PrdUploadResult;
    docId = body.documentId;
    expect(body.title).toBe("pantry");
    expect(body.sections.length).toBeGreaterThan(5);
    const headings = body.sections.map((x) => x.heading);
    expect(headings).toContain("Adding stuff");
    expect(headings).toContain("What v1 needs to do");

    const rows = await f.run((tx) => tx.select().from(s.prdSections).where(eq(s.prdSections.prdDocumentId, docId)));
    expect(rows).toHaveLength(body.sections.length);
    const [doc] = await f.run((tx) => tx.select().from(s.prdDocuments).where(eq(s.prdDocuments.id, docId)));
    expect(doc.contentText).toBe(PANTRY);
    expect(doc.fileName).toBe("pantry.md");
    expect(doc.mimeType).toBe("text/markdown");
    expect(doc.contentHash).toMatch(/^fnv1a:/);
    // Offsets point into the stored text; the heading is where the section says it is.
    const adding = rows.find((r) => r.heading === "Adding stuff")!;
    expect(PANTRY.slice(adding.startOffset, adding.bodyStart)).toContain("Adding stuff");
    expect(adding.stableId).toMatch(/^sec_/);
    expect(adding.parentId).not.toBeNull();
    expect((doc.context as PI.PrdUploadContext).team).toEqual(["Asha", "Ben"]);
    expect((doc.context as PI.PrdUploadContext).userTasks).toHaveLength(2);
  });

  it("plan (rules): streams progress and saves a draft on the document", async () => {
    const res = await planRequest(docId);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/ndjson/);
    const lines = await readLines(res);
    expect(lines[0]).toMatchObject({ type: "stage", stage: "reading" });
    expect(lines.some((l) => l.type === "notice" && l.message === AI_OFF_NOTICE)).toBe(true);
    expect(lines.some((l) => l.type === "stage" && l.stage === "verifying")).toBe(true);
    const d = lines.find((l) => l.type === "draft") as { draft: ReviewDraft };
    expect(lines.at(-1)).toMatchObject({ type: "saved" });
    draft = d.draft;
    expect(draft.generator).toBe("rules");
    expect(draft.notice).toBe(AI_OFF_NOTICE);
    expect(draft.tasks.filter((t) => t.origin === "prd").length).toBeGreaterThan(15);
    // Every planner task quotes the PRD word for word.
    for (const t of draft.tasks.filter((x) => x.origin === "prd")) {
      expect(PANTRY.slice(t.quoteStart!, t.quoteEnd!)).toBe(t.quote);
    }
    // User tasks: one matches the barcode section and duplicates a planner task; one is not in the PRD.
    const scan = draft.tasks.find((t) => t.title === "Scan a barcode to add an item")!;
    expect(scan.origin).toBe("user");
    expect(scan.points).toBe(3);
    expect(scan.match?.score).toBeGreaterThan(0.16);
    expect(scan.duplicateOf).not.toBeNull();
    expect(scan.accepted).toBe(false);
    const crash = draft.tasks.find((t) => t.title === "Translate the app into Welsh")!;
    expect(crash.size).toBe("S");
    expect(crash.reasons).toContain("not_in_prd");
    // Every task carries a suggested category (MATH_SPEC 21), a default category name.
    const names = new Set<string>(DEFAULT_TASK_CATEGORIES.map((c) => c.name));
    for (const t of draft.tasks) expect(names.has(t.category ?? ""), t.title).toBe(true);
    expect(crash.category).toBe("Write");
    expect(draft.questions.length).toBeGreaterThan(3);

    const review = await f.run((tx, ctx) => PI.getPrdReview(tx, ctx, docId));
    expect(review.draft?.tasks).toHaveLength(draft.tasks.length);
    expect(review.sections.length).toBeGreaterThan(5);
    expect(review.sections[0].id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("saves edits to the draft", async () => {
    const edited: ReviewDraft = structuredClone(draft);
    edited.tasks[0].title = "Scan barcodes with the camera";
    edited.tasks[1].accepted = false;
    edited.questions.push({ key: "q_user", question: "Who owns the Open Food Facts integration?", reason: "Added in review", sectionId: null, quote: null, quoteStart: null, quoteEnd: null, origin: "user" });
    const res = await draftRequest(docId, { draft: edited });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { savedAt: string }).savedAt).toMatch(/^\d{4}-/);
    const review = await f.run((tx, ctx) => PI.getPrdReview(tx, ctx, docId));
    expect(review.draft?.tasks[0].title).toBe("Scan barcodes with the camera");
    expect(review.draftUpdatedAt).not.toBeNull();
    draft = review.draft!;
  });

  it("commit: creates a project with linked tasks, questions and baseline v1", async () => {
    const accepted = draft.tasks.filter((t) => t.accepted);
    const result = await f.run((tx, ctx) =>
      PI.commitPrdImport(tx, ctx, { documentId: docId, name: "Shelf v1", startDate: "2027-01-04", targetDate: "2027-06-30", draft }),
    );
    projectId = result.projectId;
    expect(result.taskCount).toBe(accepted.length);
    expect(result.baselineVersion).toBe(1);
    expect(result.questionCount).toBe(draft.questions.length);

    const [project] = await f.run((tx) => tx.select().from(s.projects).where(eq(s.projects.id, projectId)));
    expect(project.source).toBe("prd");
    const taskRows = await f.run((tx) => tx.select().from(s.tasks).where(eq(s.tasks.projectId, projectId)));
    expect(taskRows).toHaveLength(accepted.length);
    expect(taskRows.find((t) => t.title === "Scan barcodes with the camera")).toBeTruthy();
    expect(taskRows.find((t) => t.title === draft.tasks[1].title && t.position === 1)).toBeFalsy();
    const fromPrd = taskRows.filter((t) => t.prdQuote !== null);
    expect(fromPrd.length).toBe(accepted.filter((t) => t.origin === "prd").length);
    for (const t of fromPrd) {
      expect(t.prdSectionId).not.toBeNull();
      expect(PANTRY.includes(t.prdQuote!)).toBe(true);
    }
    // The user task that matched no section has neither.
    const crash = taskRows.find((t) => t.title === "Translate the app into Welsh")!;
    // Suggested categories become the workspace's categories.
    const cats = await f.run((tx, ctx) => listTaskCategories(tx, ctx));
    expect(crash.categoryId).toBe(cats.find((c) => c.name === "Write")!.id);
    expect(taskRows.every((t) => t.categoryId !== null)).toBe(true);
    expect(crash.prdSectionId).toBeNull();
    expect(crash.prdQuote).toBeNull();

    const baselines = await f.run((tx) => tx.select().from(s.projectBaselines).where(eq(s.projectBaselines.projectId, projectId)));
    expect(baselines).toHaveLength(1);
    expect(baselines[0].taskCount).toBe(accepted.length);
    const qs = await f.run((tx) => tx.select().from(s.prdQuestions).where(eq(s.prdQuestions.prdDocumentId, docId)));
    expect(qs).toHaveLength(draft.questions.length);
    expect(qs.some((q) => q.question === "Who owns the Open Food Facts integration?")).toBe(true);
    expect(qs.filter((q) => q.prdSectionId !== null).length).toBeGreaterThan(0);
    const [doc] = await f.run((tx) => tx.select().from(s.prdDocuments).where(eq(s.prdDocuments.id, docId)));
    expect(doc.projectId).toBe(projectId);
  });

  it("refuses to commit or edit the same PRD twice", async () => {
    const again = f.run((tx, ctx) => PI.commitPrdImport(tx, ctx, { documentId: docId, name: "Again", draft }));
    await expect(again).rejects.toBeInstanceOf(ServiceError);
    await expect(f.run((tx, ctx) => PI.savePrdDraft(tx, ctx, docId, draft))).rejects.toMatchObject({ code: "conflict" });
    expect((await planRequest(docId)).status).toBe(409);
    expect((await draftRequest(docId, { draft })).status).toBe(409);
  });

  it("coverage: sections with task counts and done share, uncovered sections, open questions", async () => {
    // Finish one linked task.
    const [linked] = await f.run((tx) => tx.select().from(s.tasks).where(and(eq(s.tasks.projectId, projectId), isNotNull(s.tasks.prdSectionId))).limit(1));
    await f.run((tx) => tx.update(s.tasks).set({ status: "done", completedAt: new Date() }).where(eq(s.tasks.id, linked.id)));

    const cov = await f.run((tx) => PI.getPrdCoverage(tx, projectId));
    expect(cov.document?.id).toBe(docId);
    expect(cov.sections.length).toBeGreaterThan(5);
    const own = cov.sections.find((x) => x.id === linked.prdSectionId)!;
    expect(own.taskCount).toBeGreaterThan(0);
    expect(own.doneCount).toBe(1);
    expect(own.doneShare).toBeCloseTo(1 / own.taskCount);
    const parent = cov.sections.find((x) => x.id === own.parentId)!;
    expect(parent.rollupTaskCount).toBeGreaterThanOrEqual(own.taskCount);
    expect(parent.rollupDoneCount).toBe(1);
    expect(cov.totals.tasksLinkedDone).toBe(1);
    expect(cov.totals.tasks).toBe(cov.totals.tasksLinked + cov.totals.tasksUnlinked);
    expect(cov.openQuestions.length).toBe(draft.questions.length);
    for (const u of cov.uncoveredSections) expect(cov.sections.find((x) => x.id === u.id)?.rollupTaskCount).toBe(0);
    // Non-work sections never count as uncovered.
    expect(cov.sections.filter((x) => x.role !== "work").every((x) => !x.uncovered)).toBe(true);

    // A project without a PRD gets an empty DTO.
    const plain = await f.run((tx, ctx) => createProject(tx, ctx, { name: "No PRD", progressMethod: "manual" }));
    const none = await f.run((tx) => PI.getPrdCoverage(tx, plain.project.id));
    expect(none.document).toBeNull();
    expect(none.sections).toEqual([]);
  });

  it("another workspace cannot read the PRD", async () => {
    const other = await newFixture("prd-other");
    await expect(other.run((tx, ctx) => PI.getPrdDocument(tx, ctx, docId))).rejects.toMatchObject({ code: "not_found" });
    const cov = await other.run((tx) => PI.getPrdCoverage(tx, projectId));
    expect(cov.document).toBeNull();
  });
});

describe("POST /api/prd/upload validation", () => {
  it("401 without a session", async () => {
    access = null;
    const form = new FormData();
    form.set("text", "# PRD\n\n- one");
    expect((await upload(uploadRequest(form))).status).toBe(401);
    expect((await planRequest("00000000-0000-4000-8000-000000000000")).status).toBe(401);
    expect((await draftRequest("00000000-0000-4000-8000-000000000000", {})).status).toBe(401);
    access = f.ctx;
  });

  it("415 for a file type that is not a PRD", async () => {
    const form = new FormData();
    form.set("file", new File(["MZ..."], "setup.exe", { type: "application/x-msdownload" }));
    expect((await upload(uploadRequest(form))).status).toBe(415);
    const lying = new FormData();
    lying.set("file", new File(["hello"], "notes.md", { type: "image/png" }));
    expect((await upload(uploadRequest(lying))).status).toBe(415);
  });

  it("413 over 10 MB, by header or by body", async () => {
    const big = new FormData();
    big.set("file", new File([new Uint8Array(10 * 1024 * 1024 + 1).fill(65)], "big.txt", { type: "text/plain" }));
    expect((await upload(uploadRequest(big))).status).toBe(413);
    const form = new FormData();
    form.set("text", "# small");
    expect((await upload(uploadRequest(form, { "content-length": String(50 * 1024 * 1024) }))).status).toBe(413);
  });

  it("400 for missing content or bad fields", async () => {
    const empty = new FormData();
    expect((await upload(uploadRequest(empty))).status).toBe(400);
    const badDate = new FormData();
    badDate.set("text", "# PRD\n\n- one");
    badDate.set("targetDate", "2027-02-30");
    const res = await upload(uploadRequest(badDate));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/targetDate/);
    const json = await upload(new Request("http://localhost/api/prd/upload", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }));
    expect(json.status).toBe(415);
  });

  it("accepts pasted text and 404s an unknown document on plan", async () => {
    const form = new FormData();
    form.set("text", "# Checkout\n\n## Payments\n\n- Store the card token\n- Delete a saved card");
    const res = await upload(uploadRequest(form));
    expect(res.status).toBe(201);
    const body = (await res.json()) as PI.PrdUploadResult;
    expect(body.title).toBe("Checkout");
    expect((await planRequest("00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await planRequest(body.documentId, { mode: "magic" })).status).toBe(400);
    // The draft route checks the body and the document the same way.
    expect((await draftRequest(body.documentId, "not json")).status).toBe(400);
    expect((await draftRequest(body.documentId, { draft: { version: 2 } })).status).toBe(400);
  });
});

describe("workspace pace", () => {
  it("says there is no pace without history, never a guessed number", async () => {
    const g = await newFixture("pace-none");
    const { pace } = await g.run((tx, ctx) => PI.getWorkspacePace(tx, ctx, new Date("2026-12-11T12:00:00Z")));
    expect(pace).toEqual({ kind: "none", reason: "No pace history yet; can't tell if it fits." });
  });

  it("median completed points per working day over the window, across projects", async () => {
    const g = await newFixture("pace");
    const now = new Date("2026-12-11T12:00:00Z"); // a Friday
    const a = await g.run((tx, ctx) => createProject(tx, ctx, { name: "A", progressMethod: "weighted_effort", tasks: Array.from({ length: 30 }, (_, i) => ({ title: `a${i}`, estimatePoints: 2 })) }));
    const b = await g.run((tx, ctx) => createProject(tx, ctx, { name: "B", progressMethod: "weighted_effort", tasks: [{ title: "b1", estimatePoints: 5 }] }));
    // 30 tasks of 2 points, one finished on each of the last 30 working days -> median 2 per day
    // over a 30-working-day history (the first completion starts the history).
    const ids = await g.run((tx) => tx.select({ id: s.tasks.id }).from(s.tasks).where(eq(s.tasks.projectId, a.project.id)));
    let day = new Date("2026-12-11T10:00:00Z");
    for (const { id } of ids) {
      while ([0, 6].includes(day.getUTCDay())) day = new Date(day.getTime() - 86_400_000);
      await g.run((tx) => tx.update(s.tasks).set({ status: "done", completedAt: day }).where(eq(s.tasks.id, id)));
      day = new Date(day.getTime() - 86_400_000);
    }
    await g.run((tx) => tx.update(s.tasks).set({ status: "done", completedAt: new Date("2026-12-10T10:00:00Z") }).where(eq(s.tasks.projectId, b.project.id)));
    const { pace, calendar } = await g.run((tx, ctx) => PI.getWorkspacePace(tx, ctx, now));
    expect(calendar.today).toBe("2026-12-11");
    expect(pace).toMatchObject({ kind: "history", medianPointsPerDay: 2, windowDays: 30, windowEnd: "2026-12-11", completedTasks: 31 });
    const count = await g.run((tx) => tx.execute(sql`select count(*)::int as n from tasks where status = 'done'`));
    expect(Array.from(count as Iterable<{ n: number }>)[0].n).toBe(31);
  });
});
