/** One test for each finding of the independent review of 26 Dec 2026: each failed before its fix. */
import { performance } from "node:perf_hooks";
import { computeProjectMetrics } from "@reckon/metrics";
import { describe, expect, it } from "vitest";
import { buildReport, recognise, toProjectInput } from "../src/index";
import { fold } from "../src/names";
import { hasAcceptance } from "../src/project";
import { MAX_COLUMNS } from "../src/recognise";
import { meaningOf } from "../src/statuses";
import { RECKON_LABELS } from "../src/types";
import type { Block, ReckonReport, Section, SheetColumn, SheetInput } from "../src/types";
import { Column, Zone, instantMs, plainText, sizeWord, textDate, textHours, textNumber } from "../src/values";
import { dateWords } from "../src/words";
import { tracked } from "./make";

const sec = (r: ReckonReport, id: string): Section | undefined => r.sections.find((x) => x.id === id);
const statOf = (r: ReckonReport, s: string, id: string) => sec(r, s)?.blocks.flatMap((b) => (b.type === "stats" ? b.items : [])).find((x) => x.id === id);
const table = (s: Section | undefined) => s?.blocks.find((b): b is Extract<Block, { type: "table" }> => b.type === "table");
/** As many people as the report lists. */
const LISTED = 40;
const lead = { role: "lead" as const };
const member = { role: "member" as const, personId: "u1" };

const PEOPLE = [{ id: "u1", name: "Asha Rao" }, { id: "u2", name: "Bilal Khan" }, { id: "u3", name: "Chitra Sen" }];
const STATUS: SheetColumn = { id: "st", name: "Status", kind: "status", options: [{ id: "a", name: "To do", group: "todo" }, { id: "b", name: "Doing", group: "in_progress" }, { id: "c", name: "Done", group: "complete" }] };
const COLS: SheetColumn[] = [{ id: "n", name: "Task", kind: "title" }, STATUS, { id: "d", name: "Due", kind: "date" }, { id: "w", name: "Owner", kind: "person" }];
type Row = SheetInput["rows"][number];
function sheet(n: number, of: (i: number) => Record<string, unknown> & { parentId?: string }, more: SheetColumn[] = [], over: Partial<SheetInput> = {}): SheetInput {
  const rows = Array.from({ length: n }, (_, i): Row => {
    const { parentId, ...v } = of(i);
    return { id: `r${i}`, createdAt: "2026-11-05T09:00:00Z", ...(parentId ? { parentId } : {}), values: { n: `Step ${i}`, st: ["a", "b", "c"][i % 3] as string, d: "2027-01-10", w: [`u${(i % 3) + 1}`], ...v } as Row["values"] };
  });
  return { id: "t", title: "Website tasks", columns: [...COLS, ...more], rows, people: PEOPLE, now: "2026-12-20T09:00:00Z", timeZone: "Asia/Kolkata", viewer: lead, trackedColumns: ["st"], ...over };
}
const select = (id: string, name: string, names: string[]): SheetColumn => ({ id, name, kind: "select", options: names.map((x, i) => ({ id: `${id}${i}`, name: x })) });

describe("H2: a member sees nobody else's numbers", () => {
  const others = /Bilal|Khan|Chitra|Sen\b/;
  const clean = (s: SheetInput) => expect(JSON.stringify(buildReport({ ...s, viewer: member }))).not.toMatch(others);

  it("a written name that two people share is nobody's", () => {
    const s = tracked(90);
    const who = s.columns.find((c) => c.kind === "person") as SheetColumn;
    const name = new Map(s.people?.map((p) => [p.id, p.name]));
    who.kind = "text";
    for (const r of s.rows) r.values[who.id] = ((r.values[who.id] as string[] | null) ?? []).map((x) => name.get(x)).join(", ") || null;
    const twin = { ...s, people: [...(s.people ?? []), { id: "twin", name: "Asha" }] };
    for (const personId of ["twin", "u1"]) {
      const r = buildReport({ ...twin, viewer: { role: "member", personId } });
      expect(sec(r, "workload")?.missing, personId).toBe("No task here could be matched to you.");
      expect(sec(r, "shares")).toBeUndefined();
    }
    expect(statOf(buildReport({ ...s, viewer: member }), "workload", "open")).toBeDefined(); // a name of one person still works
  });

  const names = ["Asha Rao", "Bilal Khan", "Chitra Sen"];
  it.each([
    ["Team", "category", names], ["Phase", "milestone", names], ["Epic", "milestone", ["Asha", "Bilal", "Chitra"]], ["Type", "category", ["Asha's tasks", "Bilal Khan's tasks", "Chitra Sen tasks"]],
  ])("a %s column that holds people", (name, field, options) => {
    const s = sheet(24, (i) => ({ x: `x${i % 3}` }), [select("x", name, options)]);
    expect(recognise(s).fields.find((f) => f.field === field)?.columnId).toBe("x");
    clean(s);
    expect(JSON.stringify(buildReport(s))).toMatch(others); // a lead does see it
  });
  it.each(["category", "milestone", "priority", "status", "blocked_reason", "title"])("the people column picked by hand as %s", (field) => {
    clean(sheet(24, (i) => ({ x: `x${i % 3}` }), [select("x", "Assignee", names)], { overrides: { columns: { [field]: "x" } } }));
    clean(sheet(24, () => ({}), [], { overrides: { columns: { [field]: "w" } } }));
  });
  it("labels that are people the host never listed, in a column named after a role", () => {
    const s = sheet(24, (i) => ({ x: `x${i % 3}` }), [select("x", "Reviewer", ["Zed", "Yan", "Xi"])], { overrides: { columns: { category: "x" } } });
    expect(JSON.stringify(buildReport({ ...s, viewer: member }).sections)).not.toMatch(/Zed|Yan/);
  });
  it("names inside titles and reasons", () => {
    const s = sheet(24, (i) => ({ n: i % 2 ? "Bilal Khan" : `Call Chitra Sen ${i}`, d: "2026-12-01", why: "Waiting for Bilal Khan" }), [{ id: "why", name: "Blocker", kind: "text" }]);
    clean(s);
    const r = buildReport({ ...s, viewer: { role: "member", personId: null } });
    expect(JSON.stringify(r)).not.toMatch(/Bilal|Khan|Chitra|Asha/);
    expect(JSON.stringify(table(sec(r, "blocked")))).toContain("Waiting for Someone");
  });
  it("an ordinary column stays for a member", () => {
    const r = buildReport({ ...sheet(24, (i) => ({ x: `x${i % 3}` }), [select("x", "Type", ["Design", "Print", "Web"])]), viewer: member });
    expect(JSON.stringify(sec(r, "mix"))).toContain("Design");
  });
});

describe("H3: no text takes long to read", () => {
  const zone = new Zone("Asia/Kolkata");
  const column = (kind: SheetColumn["kind"], name = "Notes") => new Column({ id: "x", name, kind }, { id: "t", title: "", columns: [], rows: [], people: [{ id: "u1", name: "A" }], now: "", timeZone: "UTC", viewer: lead }, zone);
  const c = column("text");
  const READERS: Record<string, (s: string) => unknown> = {
    hasAcceptance, plainText, sizeWord, textNumber, textHours, fold, instantMs, meaningOf,
    textDate: (s) => textDate(s, zone, "dmy"), range: (s) => c.range(s), labels: (s) => c.labels(s), persons: (s) => c.persons(s), number: (s) => c.number(s), hours: (s) => c.hours(s),
  };
  const BITS = ["given ", "given when ", "when then ", " ", "\t", "(", ")", "()", "- ", " to ", " and ", ",", "/", ".", "1", "1,", "1 ", "12:", "0h", "a", "aA", "é", "'", "2026-", "Jan ", "th", "AC", "\u202e", "\n"];
  const long = BITS.flatMap((b) => ["", "a", "1"].flatMap((edge) => [`${edge}${b.repeat(50_000 / b.length)}`, `${edge}${b.repeat(50_000 / b.length)}${edge || "!"}`]));
  it.each(Object.keys(READERS))("%s", (name) => {
    const f = READERS[name] as (s: string) => unknown;
    f("warm up");
    let slowest = 0;
    let at = "";
    for (const s of long) {
      // The best of three: a pause of the machine is not the expression's.
      const ms = Math.min(...[0, 1, 2].map(() => { const t = performance.now(); f(s); return performance.now() - t; }));
      if (ms > slowest) [slowest, at] = [ms, JSON.stringify(s.slice(0, 12))];
    }
    expect(slowest, at).toBeLessThan(50);
  });
  it("a whole sheet of such cells", () => {
    const s = sheet(20, (i) => ({ x: long[i * 7], n: long[i * 5] }), [{ id: "x", name: "Description", kind: "text" }]);
    const t = performance.now();
    buildReport(s);
    expect(performance.now() - t).toBeLessThan(2000);
  });
  it("acceptance criteria are found as the model's own pattern finds them", () => {
    const REF = /acceptance criteria|\bgiven\b[\s\S]*\bwhen\b[\s\S]*\bthen\b|definition of done|\bAC:/i; // ml/02_extract.py
    const words = ["given", "when", "then", "Given", "whenever", "forgiven", "AC:", "MAC:", "ac:", "acceptance criteria", "definition of\ndone", "Definition of Done", "x"];
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    let yes = 0;
    for (let k = 0; k < 4000; k++) {
      const s = Array.from({ length: 1 + next(7) }, () => words[next(words.length)]).join([" ", "\n", "-", ""][next(4)]);
      expect(hasAcceptance(s), s).toBe(REF.test(s));
      if (REF.test(s)) yes++;
    }
    expect(yes).toBeGreaterThan(300);
  });
});

it("H4: two dates are named by their chances, never as the likely range", () => {
  const s = tracked(90);
  const r = buildReport(s);
  const mc = computeProjectMetrics(toProjectInput(s).project).forecast.monte_carlo;
  if (!mc.available || !mc.p50_date || !mc.p85_date) throw new Error("the example needs a forecast");
  const [even, late] = [dateWords(mc.p50_date), dateWords(mc.p85_date)];
  expect(JSON.stringify(r)).not.toMatch(/likely to finish (between|by)/i);
  expect(r.summary).toContain(`At this pace, as much work as is open now is finished by ${even} (even chance) or ${late} (17 chances in 20).`);
  expect(statOf(r, "overview", "finish")).toMatchObject({ value: `Even chance by ${even}`, note: `17 chances in 20 by ${late}` });
});

describe("H5: sub-tasks are counted where a person has to act", () => {
  const s = sheet(14, (i) => (i < 6 ? { st: "b", w: ["u2"] } : { parentId: "r0", st: "b", d: "2026-12-01", w: ["u1"] }));
  it("overdue, at risk and per person", () => {
    const r = buildReport(s);
    expect(statOf(r, "overview", "overdue")).toMatchObject({ value: "8", note: "All sub-tasks" });
    expect(table(sec(r, "risks"))?.rows.length).toBe(8);
    const row = table(sec(r, "workload"))?.rows.find((x) => x.id === "u1");
    expect(row?.cells.map((c) => c.text)).toEqual(["Asha Rao", "8", "8", "Sub-tasks only"]);
    expect(statOf(buildReport({ ...s, viewer: member }), "workload", "overdue")?.value).toBe("8");
  });
  it("the work itself is not counted twice", () => {
    const m = computeProjectMetrics(toProjectInput(s).project);
    expect(m.progress.items).toBe(6);
    expect(statOf(buildReport(s), "overview", "progress")?.value).toBe("0 of 6");
  });
  it("a sub-task closed with its main task is not late, and is mentioned", () => {
    const r = buildReport({ ...s, rows: s.rows.map((x) => (x.id === "r0" ? { ...x, values: { ...x.values, st: "c" } } : x)) });
    expect(statOf(r, "overview", "overdue")?.value).toBe("0");
    expect(JSON.stringify(sec(r, "trust"))).toContain("8 open sub-tasks belong to a finished task and are counted as closed.");
  });
});

it("M1: a turned or almost finished word is not done", () => {
  for (const n of ["Not live", "Not fixed", "Need to be published", "Needs to be deployed", "To be released", "Yet to be closed", "Never shipped", "Unresolved", "Undelivered", "Not approved", "Not yet delivered"]) expect(meaningOf(n).meaning, n).toBe("todo");
  for (const n of ["Almost done", "Nearly complete", "Mostly finished"]) expect(meaningOf(n).meaning, n).toBe("in_progress");
  for (const n of ["Done", "Live", "Completed (not verified)", "Done by client", "Fixed", "Closed, no action needed"]) expect(meaningOf(n).meaning, n).toBe("done");
});

it("M2: a word for no blocker is no blocker", () => {
  const with_ = (bl: string) => statOf(buildReport(sheet(9, () => ({ bl }), [{ id: "bl", name: "Blocker", kind: "text" }])), "overview", "blocked")?.value;
  for (const w of ["None", "No", "NA", "N/A", "n.a.", "-", "--", "nil", "Not blocked", "nahi", "कोई नहीं"]) expect(with_(w), w).toBe("0");
  for (const w of ["No reply from the printer", "Waiting for photos"]) expect(with_(w), w).toBe("6");
});

it("M3 and L1: a member who matches nobody gets one line, whatever his id", () => {
  for (const personId of ["stranger", "constructor", "toString", "valueOf", "__proto__", "hasOwnProperty"]) {
    const r = buildReport({ ...tracked(90), viewer: { role: "member", personId } });
    expect(sec(r, "workload"), personId).toMatchObject({ missing: "No task here could be matched to you.", blocks: [] });
    expect(sec(r, "shares"), personId).toBeUndefined();
  }
  // A member who has tasks but finished none in the time looked at.
  const s = tracked(90);
  const [st, w] = ["status", "person"].map((k) => (s.columns.find((c) => c.kind === k) as SheetColumn).id) as [string, string];
  s.rows.push({ id: "new", createdAt: "2026-12-20T09:00:00Z", values: { c0: "One more", [st]: "status:to-do", [w]: ["constructor"] } });
  expect(statOf(buildReport({ ...s, viewer: { role: "member", personId: "constructor" } }), "shares", "share")?.value).toBe("0%");
});

it("L3: the page's words come from the light file too", () => {
  expect(RECKON_LABELS.chooseColumn).toBeTruthy();
});

it("L4: now may be a plain date", () => {
  for (const timeZone of ["Asia/Kolkata", "UTC", "America/Los_Angeles", "Pacific/Kiritimati"]) {
    const s = { ...sheet(9, () => ({})), timeZone };
    expect(buildReport({ ...s, now: "2026-12-20" }).asOf, timeZone).toBe("2026-12-20");
    expect(JSON.stringify(buildReport({ ...tracked(60), timeZone, now: "2026-12-23" }))).toBe(JSON.stringify(buildReport({ ...tracked(60), timeZone, now: "2026-12-23T23:59:00" + { "Asia/Kolkata": "+05:30", UTC: "Z", "America/Los_Angeles": "-08:00", "Pacific/Kiritimati": "+14:00" }[timeZone] })));
  }
});

it("a text for how long tasks take does not speak of sizes the table lacks", () => {
  // Every finished task took the same time, so the engine answers from this table's own history (MATH_SPEC 27.2.4).
  const day = (k: number) => new Date(Date.UTC(2026, 11, 20 + k)).toISOString().slice(0, 10);
  const dates: SheetColumn[] = [{ id: "s", name: "Start date", kind: "date" }, { id: "c", name: "Completed on", kind: "date" }, { id: "p", name: "Points", kind: "number" }];
  const s = sheet(40, (i) => (i < 30 ? { st: "c", s: day(-7 * (i % 6) - 14), c: day(-7 * (i % 6) - 7), p: 3 } : { st: "b", s: day(-2), d: day(2), p: 3 }), dates);
  expect(JSON.stringify(sec(buildReport(s), "risks"))).toContain("of this size took");
  const none = JSON.stringify(sec(buildReport({ ...s, columns: s.columns.filter((c) => c.name !== "Points") }), "risks"));
  expect(none).toContain("finished tasks in this table took");
  expect(none).not.toContain("of this size");
});

describe("L10: very many labels or columns", () => {
  it("10,000 milestones", () => {
    const s = tracked(400);
    const phase = s.columns.find((c) => c.name === "Phase") as SheetColumn;
    phase.options = s.rows.map((_, i) => ({ id: `m${i}`, name: `M ${i}` }));
    s.rows.forEach((r, i) => (r.values[phase.id] = `m${i}`));
    expect(sec(buildReport(s), "milestones")).toMatchObject({ blocks: [], missing: expect.stringMatching(/^There are \d+ different values in "Phase"\. Above 100/) });
  });
  it("more columns than are read: the task columns are found, and the report says so", () => {
    const s = tracked(60);
    const want = recognise(s).fields.map((f) => f.columnId);
    const notes = Array.from({ length: 150 }, (_, i): SheetColumn => ({ id: `x${i}`, name: `Note ${i}`, kind: "text" }));
    const big = { ...s, columns: [...notes, ...s.columns] };
    expect(recognise(big).fields.map((f) => f.columnId)).toEqual(want);
    expect(buildReport(big).gaps).toContainEqual(expect.objectContaining({ text: `This table has 160 columns; the ${MAX_COLUMNS} that say most about tasks were read.`, fix: "Pick it by hand." }));
    expect(recognise({ ...big, overrides: { columns: { category: "x149" } } }).fields.find((f) => f.field === "category")?.columnId).toBe("x149");
  });
});

describe("L6: every count reads right for 0, 1 and 2", () => {
  const summary = (done: number, all: number) => buildReport(sheet(all, (i) => ({ st: i < done ? "c" : "b" }))).summary;
  it("the summary", () => {
    expect(summary(0, 1)).toMatch(/^0 of 1 task is done\./);
    expect(summary(1, 1)).toMatch(/^The only task is done\./);
    expect(summary(0, 2)).toMatch(/^0 of 2 tasks are done\./);
    expect(summary(1, 2)).toMatch(/^1 of 2 tasks is done\./);
    expect(summary(2, 2)).toMatch(/^All 2 tasks are done\./);
    expect(summary(2, 3)).toMatch(/^2 of 3 tasks are done\./);
  });
  it("the gaps, with no finish or due date", () => {
    const gaps = (n: number, all: number, state: string) => JSON.stringify(buildReport(sheet(all, (i) => ({ st: state, d: i < n ? null : "2027-01-10" }))).gaps);
    expect(gaps(1, 1, "b")).toContain("1 of 1 open task has no due date.");
    expect(gaps(1, 2, "b")).toContain("1 of 2 open tasks has no due date.");
    expect(gaps(2, 2, "b")).toContain("2 of 2 open tasks have no due date.");
    expect(gaps(0, 2, "b")).not.toContain("no due date");
    expect(gaps(0, 1, "c")).toContain("1 of 1 finished task has no finish date.");
    expect(gaps(0, 2, "c")).toContain("2 of 2 finished tasks have no finish date.");
  });

  const NOUNS = "tasks|sub-tasks|days|weeks|people|chances|dates|columns|statuses|values";
  const ONE_MANY = new RegExp(`(?<![\\d.,]|\\d of |last )\\b1 (?:[a-z-]+ ){0,4}?(?:${NOUNS})\\b|\\b(?:of|last) 1 (?:[a-z-]+ ){0,3}?(?:${NOUNS})\\b`);
  const MANY_ONE = /(?<![\d.,])\b(?:0|[2-9]|\d\d+) (?:open |finished |started |working |more |or )*(?:task|sub-task|day|person|chance|column)\b(?! of| without points counts)/;
  const VERB = /\b1 of \d+ (?:[a-z]+ )*tasks? (?:are|have)\b|\bof 1 (?:[a-z]+ )*task (?:are|have)\b|(?<!of )\b1 (?:[a-z-]+ )*(?:task|sub-task)(?: [a-z ]+)? (?:are|have|were|belong)\b/;
  const texts = (x: unknown): string[] => (typeof x === "string" ? [x] : x && typeof x === "object" ? Object.entries(x).flatMap(([k, v]) => (k === "recognition" ? [] : texts(v))) : []);
  it("the patterns below find what they should", () => {
    for (const s of ["1 tasks late", "1 of 1 tasks", "1 finished tasks", "1 more people not shown."]) expect(ONE_MANY.test(s), s).toBe(true);
    for (const s of ["1 of 2 tasks is done", "11 tasks", "1.5 days", "About 1 chance in 20"]) expect(ONE_MANY.test(s), s).toBe(false);
    for (const s of ["0 task", "2 more person", "12 working day"]) expect(MANY_ONE.test(s), s).toBe(true);
    for (const s of ["0 of 1 task are done", "1 of 5 tasks have", "1 task without points count as"]) expect(VERB.test(s) || / 1? ?task without points count /.test(` ${s}`), s).toBe(true);
  });
  it("every sentence of many small tables", () => {
    const POINTS: SheetColumn = { id: "p", name: "Points", kind: "number" };
    const OTHER: SheetColumn = { id: "cx", name: "Completed on", kind: "date" };
    const WHY: SheetColumn = { id: "why", name: "Blocker", kind: "text" };
    const wrong = new Set<string>();
    let seen = 0;
    const read = (s: SheetInput) => {
      for (const t of texts(buildReport(s))) {
        seen++;
        if (ONE_MANY.test(t) || MANY_ONE.test(t) || VERB.test(t) || /\b1 task without points count /.test(t)) wrong.add(t);
      }
    };
    for (let done = 0; done <= 2; done++)
      for (let open = 0; open <= 2; open++)
        for (let k = 0; k <= 2; k++) // how many lack a date or points, are late or blocked, and how many sub-tasks there are
          for (const role of ["lead", "member"] as const) {
            const n = done + open;
            const of = (i: number) => ({ st: i < done ? "c" : "b", d: i % 3 < k ? null : i % 2 ? "2026-12-18" : "2027-01-10", w: i % 3 < k ? null : ["u1"], p: i % 3 < k ? null : 3, cx: i < done && i >= k ? "2026-12-17" : i < done ? null : k === 2 ? "2027-05-01" : null, why: i % 3 < k ? "Paper" : null });
            const s = sheet(n + k, (i) => (i < n ? of(i) : { ...of(i), st: "b", d: "2026-12-01", w: ["u1"], parentId: k === 1 ? "r0" : `r${Math.max(0, n - 1)}` }), [POINTS, OTHER, WHY], { viewer: { role, personId: "u1" } });
            read(s);
            read({ ...s, trackedColumns: [], columns: s.columns.filter((c) => c.id !== "cx") });
          }
    // One or two more people than are listed, and one or two of the many finished tasks without a finish date.
    for (const extra of [1, 2]) {
      const big = tracked(90);
      const who = (big.columns.find((c) => c.kind === "person") as SheetColumn).id;
      big.rows.forEach((r, i) => (r.values[who] = [`p${i % (LISTED + extra)}`]));
      expect(JSON.stringify(sec(buildReport(big), "workload"))).toContain(extra === 1 ? "1 more person not shown." : "2 more people not shown.");
      const doneRows = big.rows.filter((r) => r.values.c1 === "status:done").slice(0, extra).map((r) => r.id);
      read({ ...big, changes: (big.changes ?? []).filter((c) => !doneRows.includes(c.rowId)) });
    }
    expect([...wrong]).toEqual([]);
    expect(seen).toBeGreaterThan(5000);
  });
});
