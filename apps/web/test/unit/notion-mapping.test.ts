import { describe, expect, it } from "vitest";
import { extractTaskFields, fallbackPersonName } from "../../src/server/notion/extract";
import { detectMapping, filterPropertyIds, mapStatusOption, missingMappedProperties, previewRows } from "../../src/server/notion/mapping";
import { mapPriorityOption } from "../../src/server/notion/mapping-values";
import { createNotionClient } from "../../src/server/notion/client";
import type { NotionDataSourceSchema } from "../../src/server/notion/types";
import { createMockNotion, IDS, makePage, PROP, schemaFixture, standardPages } from "../support/notion-mock";

describe("detectMapping", () => {
  const d = detectMapping(schemaFixture);
  const field = (f: string) => d.fields.find((x) => x.field === f);

  it("maps each field by type and name", () => {
    expect(d.mapping).toEqual({
      title: { id: PROP.title, name: "Name" },
      status: { id: PROP.status, name: "Status", type: "status" },
      assignee: { id: PROP.assignee, name: "Assignee" },
      due: { id: PROP.due, name: "Due date" },
      points: { id: PROP.points, name: "Story points", type: "number" },
      milestone: { id: PROP.epic, name: "Epic", type: "relation" },
      priority: { id: PROP.priority, name: "Priority" },
    });
  });

  it("reports confidence and leaves unused properties for manual mapping", () => {
    expect(field("status")?.confidence).toBeGreaterThan(0.9);
    expect(field("due")?.confidence).toBeGreaterThan(0.9);
    expect(d.unmapped.map((u) => u.name)).toEqual(["Notes"]);
  });

  it("uses a select named like status when there is no status property, and size selects for points", () => {
    const schema: NotionDataSourceSchema = {
      id: "x",
      properties: {
        Task: { id: "t", name: "Task", type: "title" },
        Stage: { id: "s", name: "Stage", type: "select", select: { options: [{ name: "Todo" }, { name: "Doing" }, { name: "Shipped" }] } },
        "T-shirt": { id: "z", name: "T-shirt", type: "select", select: { options: ["XS", "S", "M", "L", "XL"].map((name) => ({ name })) } },
        Owner: { id: "o", name: "Owner", type: "people" },
        Deadline: { id: "d", name: "Deadline", type: "date" },
        Phase: { id: "ph", name: "Phase", type: "select", select: { options: [{ name: "Alpha" }] } },
      },
    };
    const r = detectMapping(schema);
    expect(r.mapping?.status).toEqual({ id: "s", name: "Stage", type: "select" });
    expect(r.mapping?.points).toEqual({ id: "z", name: "T-shirt", type: "select" });
    expect(r.mapping?.milestone).toEqual({ id: "ph", name: "Phase", type: "select" });
    expect(r.mapping?.due?.name).toBe("Deadline");
    expect(r.statusMapping).toEqual({ Todo: "todo", Doing: "in_progress", Shipped: "done" });
  });

  it("returns no mapping without a title, and low confidence for a guess", () => {
    expect(detectMapping({ id: "x", properties: {} }).mapping).toBeNull();
    const r = detectMapping({ id: "x", properties: { T: { id: "t", name: "T", type: "title" }, Count: { id: "c", name: "Count", type: "number" } } });
    expect(r.fields.find((f) => f.field === "points")?.confidence).toBeLessThan(0.5);
  });

  it("requests every mapped property (2026-12-01 returns only the title otherwise) and flags removed ones", () => {
    expect(filterPropertyIds(d.mapping!).sort()).toEqual([PROP.title, PROP.status, PROP.assignee, PROP.due, PROP.points, PROP.epic, PROP.priority].sort());
    const trimmed = structuredClone(schemaFixture);
    delete trimmed.properties["Due date"];
    expect(missingMappedProperties(trimmed, d.mapping!)).toEqual(["due (Due date)"]);
  });
});

describe("status mapping", () => {
  it("maps the fixture's options using group and name", () => {
    expect(detectMapping(schemaFixture).statusMapping).toEqual({
      "Not started": "todo",
      "In progress": "in_progress",
      "In review": "in_review",
      Done: "done",
      "Won't do": "cancelled",
      Backlog: "backlog",
    });
  });
  it("name hints beat the group, the group beats vague names", () => {
    expect(mapStatusOption("Cancelled", "Complete")).toBe("cancelled");
    expect(mapStatusOption("Waiting on legal", "In progress")).toBe("in_progress");
    expect(mapStatusOption("Waiting on legal", "To-do")).toBe("todo");
    expect(mapStatusOption("Shipped", null)).toBe("done");
    expect(mapStatusOption("Code review", "In progress")).toBe("in_review");
    expect(mapStatusOption("Whatever")).toBe("todo");
  });
  it("maps priorities", () => {
    expect(["Urgent", "High", "Medium", "Low", "P0", "P2", null, "Zzz"].map((p) => mapPriorityOption(p))).toEqual(["urgent", "high", "medium", "low", "urgent", "medium", "none", "none"]);
  });
});

describe("extractTaskFields", () => {
  const d = detectMapping(schemaFixture);
  const page = standardPages()[0];

  it("reads every mapped value", () => {
    const t = extractTaskFields(page, d.mapping!, d.statusMapping);
    expect(t).toMatchObject({ title: "Design schema", status: "done", statusName: "Done", dueDate: "2026-12-10", estimatePoints: "5.00", priority: "high", size: null });
    expect(t.assignees.map((a) => a.name)).toEqual(["Anna Lee"]);
    expect(t.milestone).toEqual({ kind: "relation", ids: [IDS.epicA] });
  });

  it("falls back to a readable name when Notion sends name: null", () => {
    const t = extractTaskFields(standardPages()[2], d.mapping!, d.statusMapping);
    expect(t.assignees[0]).toMatchObject({ name: "Notion user ab12", nameIsFallback: true });
    expect(fallbackPersonName(IDS.userNoName)).toBe("Notion user ab12");
  });

  it("uses the email when the name is missing, and tolerates empty values", () => {
    const p = makePage({ id: "x", title: "", status: null, assignees: [{ id: IDS.userBen, name: null, email: "ben@example.test" }] });
    const t = extractTaskFields(p, d.mapping!, d.statusMapping);
    expect(t.title).toBe("Untitled");
    expect(t.status).toBe("todo");
    expect(t.assignees[0].name).toBe("ben@example.test");
    expect(t.dueDate).toBeNull();
    expect(t.estimatePoints).toBeNull();
  });

  it("reads a size select into size", () => {
    const mapping = { ...d.mapping!, points: { id: "z", name: "Size", type: "select" as const } };
    const p = makePage({ id: "x", title: "t" });
    p.properties["Size"] = { id: "z", type: "select", select: { name: "XL" } };
    expect(extractTaskFields(p, mapping, {}).size).toBe("XL");
  });
});

describe("previewRows", () => {
  it("returns at most 10 rows through the mapping, in one request that asks for the mapped properties", async () => {
    const pages = Array.from({ length: 14 }, (_, i) => makePage({ id: `p000000${String(i).padStart(2, "0")}-0000-4000-8000-000000000000`, title: `Task ${i}`, status: "Done", points: i, created: `2026-12-01T09:${String(i).padStart(2, "0")}:00.000Z` }));
    const mock = createMockNotion(pages);
    const client = createNotionClient({ token: mock.state.validToken, fetch: mock.fetch, retry: false });
    const d = detectMapping(schemaFixture);
    const rows = await previewRows(client, IDS.ds, d.mapping!, d.statusMapping);
    expect(rows).toHaveLength(10);
    expect(rows[0]).toMatchObject({ title: "Task 0", status: "done", points: "0.00" });
    expect(mock.state.calls.filter((c) => c.path.endsWith("/query"))).toHaveLength(1);
    expect(mock.state.calls[0].query.getAll("filter_properties")).toContain(PROP.status);
  });
});

describe("NPAR: parent relation and Blocked", () => {
  const schema: NotionDataSourceSchema = {
    id: "ds-self",
    properties: {
      Name: { id: "t", name: "Name", type: "title" },
      Status: { id: "s", name: "Status", type: "status", status: { options: [{ id: "a", name: "Doing" }, { id: "b", name: "On hold" }, { id: "c", name: "Waiting for review" }, { id: "d", name: "Done" }] } },
      "Sub-item": { id: "sub", name: "Sub-item", type: "relation", relation: { data_source_id: "ds-self" } },
      "Parent item": { id: "par", name: "Parent item", type: "relation", relation: { data_source_id: "ds-self" } },
      Related: { id: "rel", name: "Related", type: "relation", relation: { data_source_id: "ds-self" } },
      Epic: { id: "ep", name: "Epic", type: "relation", relation: { data_source_id: "epics" } },
      "Blocked by": { id: "bb", name: "Blocked by", type: "rich_text" },
    },
  };

  it("takes Notion's Parent item for the parent, never a relation to the same table for the milestone", () => {
    const d = detectMapping(schema);
    expect(d.mapping?.parent).toEqual({ id: "par", name: "Parent item" });
    expect(d.mapping?.milestone).toEqual({ id: "ep", name: "Epic", type: "relation" });
    expect(d.mapping?.blockedReason).toEqual({ id: "bb", name: "Blocked by" });
    const noEpic = structuredClone(schema);
    delete noEpic.properties.Epic;
    expect(detectMapping(noEpic).mapping?.milestone).toBeUndefined();
    expect(filterPropertyIds(d.mapping!)).toEqual(expect.arrayContaining(["par", "bb"]));
  });

  it("suggests Blocked for blocker-like options, but keeps review and done", () => {
    expect(detectMapping(schema).statusMapping).toEqual({ Doing: "in_progress", "On hold": "blocked", "Waiting for review": "in_review", Done: "done" });
    expect(mapStatusOption("Blocked", "In progress")).toBe("in_progress"); // write-back and unmapped options never say blocked
  });

  it("extracts the parent page and the reason; a row is blocked only through its status option", () => {
    const mapping = { title: { id: "t", name: "Name" }, status: { id: "s", name: "Status", type: "status" as const }, parent: { id: "par", name: "Parent item" }, blockedReason: { id: "bb", name: "Blocked by" } };
    const pg = (status: string, reason: string, parents: string[]) => ({
      id: "me",
      created_time: "2026-12-01T00:00:00.000Z",
      last_edited_time: "2026-12-01T00:00:00.000Z",
      properties: {
        Name: { id: "t", type: "title", title: [{ plain_text: "Task" }] },
        Status: { id: "s", type: "status", status: { name: status } },
        "Parent item": { id: "par", type: "relation", relation: parents.map((id) => ({ id })) },
        "Blocked by": { id: "bb", type: "rich_text", rich_text: reason ? [{ plain_text: reason }] : [] },
      },
    });
    const sm = { Doing: "in_progress" as const, "On hold": "blocked" as const };
    expect(extractTaskFields(pg("On hold", "Vendor", ["p1", "p2"]), mapping, sm)).toMatchObject({ status: "in_progress", blockedReason: "Vendor", parentPageId: "p1" });
    expect(extractTaskFields(pg("On hold", "", []), mapping, sm)).toMatchObject({ blockedReason: "Marked On hold in Notion", parentPageId: null });
    expect(extractTaskFields(pg("Doing", "Vendor", ["me"]), mapping, sm)).toMatchObject({ status: "in_progress", blockedReason: null, parentPageId: null });
    expect(extractTaskFields(pg("On hold", "x".repeat(1500), []), mapping, sm).blockedReason).toHaveLength(1000);
  });
});

describe("category and hours (MATH_SPEC 21)", () => {
  const schema: NotionDataSourceSchema = {
    id: "x",
    properties: {
      Task: { id: "t", name: "Task", type: "title" },
      Estimate: { id: "e", name: "Estimate", type: "number" },
      "Hours spent est.": { id: "h", name: "Hours spent est.", type: "number" },
      Category: { id: "c", name: "Category", type: "select", select: { options: [{ name: "Build" }, { name: "Fix" }] } },
      Size: { id: "z", name: "Size", type: "select", select: { options: ["XS", "S", "M", "L", "XL"].map((name) => ({ name })) } },
    },
  };

  it("detects a category select and an hours number, without taking them for points", () => {
    const r = detectMapping(schema);
    expect(r.mapping?.category).toEqual({ id: "c", name: "Category" });
    expect(r.mapping?.hours).toEqual({ id: "h", name: "Hours spent est." });
    expect(r.mapping?.points?.id).toBe("z");
    expect(filterPropertyIds(r.mapping!)).toEqual(expect.arrayContaining(["c", "h"]));
    // A size select is never a category; nothing named like one leaves it unmapped.
    const none = detectMapping({ id: "x", properties: { T: { id: "t", name: "T", type: "title" }, Size: schema.properties.Size! } });
    expect(none.mapping?.category).toBeUndefined();
    expect(none.fields.find((f) => f.field === "category")?.reason).toMatch(/uncategorised/);
  });

  it("extracts the option name and the hours; empty, negative or unmapped give null", () => {
    const mapping = detectMapping(schema).mapping!;
    const p = makePage({ id: "x", title: "t" });
    p.properties["Category"] = { id: "c", type: "select", select: { name: "  Fix   it " } };
    p.properties["Hours spent est."] = { id: "h", type: "number", number: 2.5 };
    expect(extractTaskFields(p, mapping, {})).toMatchObject({ categoryName: "Fix it", estimateHours: "2.50" });
    p.properties["Category"] = { id: "c", type: "select", select: null };
    p.properties["Hours spent est."] = { id: "h", type: "number", number: -1 };
    expect(extractTaskFields(p, mapping, {})).toMatchObject({ categoryName: null, estimateHours: null });
    const { category: _c, hours: _h, ...without } = mapping;
    expect(extractTaskFields(p, without, {})).toMatchObject({ categoryName: null, estimateHours: null });
  });
});
