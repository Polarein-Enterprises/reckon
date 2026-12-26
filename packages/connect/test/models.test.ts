/** What the report says about where its dates and chances come from, for each source the engine can name. */
import { ageingWip, computeProjectMetrics, criticalPath, milestoneForecast, taskChance } from "@reckon/metrics";
import { describe, expect, it } from "vitest";
import { buildReport, toProjectInput } from "../src/index";
import type { ReckonReport, SheetInput } from "../src/types";
import { dateWords } from "../src/words";
import { day, tracked } from "./make";

type State = "todo" | "doing" | "done";
interface Task { state: State; start?: number; done?: number; due?: number; phase?: number; waits?: string }
const PHASES = ["Discover", "Build", "Launch"];
/** A made-up table with date columns for start and finish, so that each test decides what is known. */
function sheet(tasks: Task[], over: Partial<SheetInput> = {}): SheetInput {
  const on = (k: number | undefined) => (k === undefined ? null : day(k));
  return {
    id: "models", title: "Website tasks", now: "2026-12-23T09:30:00Z", timeZone: "Asia/Kolkata", viewer: { role: "lead" }, people: [],
    columns: [
      { id: "n", name: "Task", kind: "title" },
      { id: "st", name: "Status", kind: "status", options: [{ id: "todo", name: "To do", group: "todo" }, { id: "doing", name: "Doing", group: "in_progress" }, { id: "done", name: "Done", group: "complete" }] },
      { id: "s", name: "Start date", kind: "date" }, { id: "c", name: "Completed on", kind: "date" }, { id: "d", name: "Due date", kind: "date" },
      { id: "p", name: "Phase", kind: "select", options: PHASES.map((name, i) => ({ id: `p${i}`, name })) },
      { id: "b", name: "Blocked by", kind: "relation", relation: "blocked_by" },
    ],
    rows: tasks.map((t, i) => ({ id: `r${i}`, createdAt: `${day(-70 + (i % 9))}T09:00:00Z`, values: { n: `Step ${i}`, st: t.state, s: on(t.start), c: on(t.done), d: on(t.due), p: `p${t.phase ?? 1}`, b: t.waits ? [t.waits] : null } })),
    ...over,
  };
}
const many = (n: number, of: (i: number) => Task): Task[] => Array.from({ length: n }, (_, i) => of(i));

const engine = (s: SheetInput) => {
  const { project } = toProjectInput(s);
  const one = { project_id: project.project.id, projects: [project] };
  const mc = computeProjectMetrics(project).forecast.monte_carlo;
  return { model: mc.available ? mc.model : "none", mc, chances: taskChance(one).tasks, ageing: ageingWip(one).tasks, path: criticalPath(project), milestones: milestoneForecast(project).milestones };
};
const text = (r: ReckonReport, id: string) => JSON.stringify(r.sections.find((x) => x.id === id));
const missing = (r: ReckonReport, id: string) => r.sections.find((x) => x.id === id)?.missing;
/** No engine word, no unknown shown as a number, no sample of nothing. */
function usable(r: ReckonReport) {
  const walk = (x: unknown): void => {
    if (typeof x === "number") expect(Number.isFinite(x)).toBe(true);
    else if (typeof x === "string") expect(x).not.toMatch(/\b(null|NaN|undefined|Infinity|pace_model|nothing_finished|not_started)\b|\b0 finished tasks?\b/);
    else if (x && typeof x === "object") for (const y of Object.values(x)) walk(y);
  };
  walk(r.sections);
  walk(r.gaps);
  walk(r.summary);
}

const undated = sheet(many(20, (i) => ({ state: i < 12 ? "done" : "todo" })));
const early = sheet(many(12, (i) => (i < 4 ? { state: "doing", start: -6 - i, due: 1 } : { state: "todo" })));
/** Every task took the same time, so the table's own history is much closer than the model (27.2.4). */
const steady = sheet(many(40, (i) => (i < 30 ? { state: "done", start: -7 * (i % 6) - 14, done: -7 * (i % 6) - 7 } : i < 34 ? { state: "doing", start: -1, due: 2 } : { state: "todo", waits: `r${i - 1}` })));

describe("what the finish date rests on", () => {
  const ANSWERS = "At this pace, as much work as is open now is finished by";
  const LAST = "The last few tasks often take longer.";
  it("enough history: the model, never called simulated or rough", () => {
    const s = tracked(60);
    expect(engine(s).model).toBe("pace");
    const r = buildReport(s);
    for (const t of [text(r, "finish"), text(r, "overview"), r.summary]) for (const x of [ANSWERS, LAST]) expect(t).toContain(x);
    expect(JSON.stringify(r)).not.toMatch(/P50|P85|calibrat|the rest is finished|all tasks (are )?(done|finished) by/i);
    expect(text(r, "overview")).toContain("how fast tasks were finished lately");
    for (const id of ["finish", "overview"]) expect(text(r, id), id).not.toMatch(/simulated|[Rr]ough estimate/);
    expect(r.summary).not.toContain("rough estimate");
    // The chance by the last due date and the health tile follow one rule, so their colours never disagree.
    const tones = r.sections.flatMap((x) => x.blocks).flatMap((b) => (b.type === "stats" ? b.items : [])).filter((x) => x.id === "health" || x.id === "chance").map((x) => x.tone);
    expect(tones.length).toBe(2);
    expect(new Set(tones).size).toBe(1);
    usable(r);
  });
  it("no date before a first task is finished, and the reason in plain words", () => {
    expect(engine(early).model).toBe("none");
    const r = buildReport(early);
    const NONE = "No task is finished yet, so there is no pace to go by.";
    expect(missing(r, "finish")).toBe(NONE);
    expect(r.summary).toContain(NONE);
    for (const id of ["pace", "burnup"]) expect(missing(r, id), id).toBe("This fills in once a first task is finished.");
    usable(r);
  });
  it("no finish dates: always called a rough estimate", () => {
    const e = engine(undated);
    expect(e.model).toBe("counts");
    const r = buildReport(undated);
    expect(missing(r, "finish")).toBeNull();
    for (const id of ["finish", "overview"]) {
      expect(text(r, id), id).toContain("Too few finished tasks have a finish date to read a pace, so this is a rough estimate");
      expect(text(r, id), id).not.toMatch(/simulated|finished lately|missing from the pace/);
    }
    expect(r.summary).toContain(dateWords(e.mc.available ? e.mc.p50_date : null));
    expect(r.summary).toContain("This is a rough estimate.");
    usable(r);
  });
  it("no finish dates: the parts that need them still say so", () => {
    const r = buildReport(undated);
    for (const id of ["pace", "burnup"]) expect(missing(r, id), id).toBe("This needs the finish dates of finished tasks.");
  });
  const on = (s: SheetInput, k: number): SheetInput => ({ ...s, rows: s.rows.map((r) => ({ ...r, createdAt: `${day(k)}T09:00:00Z` })) });
  it.each([
    ["two tasks", "too_few_tasks", sheet([{ state: "done", start: -6, done: -3 }, { state: "todo" }]), "at least 3 tasks", null],
    ["nothing started", "nothing_started", sheet(many(9, () => ({ state: "todo" as const }))), "No task is finished yet, so there is no pace to go by.", null],
    ["quiet for 60 days", "no_recent_finish", sheet([...many(8, (i) => ({ state: "done" as const, start: -140 - i, done: -120 - i })), ...many(6, () => ({ state: "todo" as const }))]), "in the last 60 working days", "Nothing was finished in the last 60 working days."],
    ["imported in one day without finish dates", "no_finish_dates", on(undated, -40), 'Fill a "Completed on" date column', "12 of 12 finished tasks have no finish date."],
    ["no day added at all", "no_finish_dates", { ...undated, rows: undated.rows.map(({ createdAt: _, ...x }) => x) }, 'Fill a "Completed on" date column', "12 of 12 finished tasks have no finish date."],
  ])("%s: no date, and the report and its list of gaps give the same reason", (_, reason, s, need, gap) => {
    const e = engine(s);
    expect(e.mc).toEqual({ available: false, reason });
    const r = buildReport(s);
    expect(missing(r, "finish")).toContain(need);
    if (gap) expect(r.gaps.find((g) => g.text === gap)).toMatchObject({ tone: "bad" });
    usable(r);
  });
});

describe("finished on the day they were added, and a last due date that has passed", () => {
  const stats = (r: ReckonReport, id: string) => r.sections.flatMap((x) => x.blocks).flatMap((b) => (b.type === "stats" ? b.items : [])).filter((x) => x.id === id);
  const added = (of: (i: number) => number) => {
    const s = sheet([...many(12, (i) => ({ state: "done" as const, done: of(i) })), ...many(5, () => ({ state: "todo" as const }))]);
    return { ...s, rows: s.rows.map((r, i) => ({ ...r, createdAt: `${day(i < 12 ? of(i) : -10)}T09:00:00Z` })) };
  };
  it("never says that they have no finish date only, and the gap list names them", () => {
    const one = buildReport(added(() => -10));
    expect(missing(one, "finish")).toContain("were added already finished");
    const spread = buildReport(added((i) => -40 + (i >> 2) * 10));
    expect(text(spread, "finish")).toContain("Most finished tasks have no finish date or were added already finished, so this is a rough estimate");
    for (const r of [one, spread]) {
      expect(r.gaps.map((g) => g.text)).toContain("12 of 12 finished tasks were added already finished.");
      usable(r);
    }
    expect(buildReport(undated).gaps.map((g) => g.text).join()).not.toContain("already finished");
  });
  it("the chance never says more than the health words, and a milestone with everything agrees with both", () => {
    const seen = new Set<string>();
    for (let due = 2; due < 200; due += 3) {
      const r = buildReport(sheet([...many(20, (i) => ({ state: "done" as const, start: -55 + i * 2, done: -50 + i * 2 })), ...many(8, () => ({ state: "todo" as const, due }))]));
      const [h, c] = [stats(r, "health")[0], stats(r, "chance")[0]];
      const n = String(c?.value).startsWith("Less") ? 0 : Number(/\d+/.exec(String(c?.value))?.[0]);
      seen.add(String(h?.value));
      if (h?.value === "On track") expect(n).toBeGreaterThanOrEqual(14);
      else if (h?.value === "Could be late") expect(n >= 10 && n < 14, String(c?.value)).toBe(true);
      else expect(n).toBeLessThan(10);
      const cells = r.sections.find((x) => x.id === "milestones")?.blocks.flatMap((b) => (b.type === "table" ? b.rows : []))[0]?.cells;
      expect(cells?.[4]?.tone).toBe(h?.tone);
    }
    expect(seen.size).toBe(3);
  });
  it("a last due date that has passed is called that, without a chance", () => {
    const r = buildReport(sheet([...many(20, (i) => ({ state: "done" as const, start: -55 + i * 2, done: -50 + i * 2 })), ...many(8, () => ({ state: "todo" as const, due: -5 }))]));
    expect(stats(r, "chance")[0]?.value).toBe("This date has passed");
    expect(stats(r, "health")[0]?.explain).toContain("has passed and work is still open");
  });
});

describe("what a task's chance, usual time and place in the chain rest on", () => {
  it("the model: no sample is counted", () => {
    const s = sheet(many(24, (i) => (i < 12 ? { state: "done", start: -50 + i * 2, done: -48 + i * 2 + ((i * 7) % 11) } : i < 18 ? { state: "doing", start: -60, due: 1 } : { state: "todo", waits: `r${i - 1}` })));
    const e = engine(s);
    const asked = e.chances.filter((x) => x.status === "estimated");
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((x) => x.source === "learned" && x.completed_in_sample === null)).toBe(true);
    expect(e.ageing.every((x) => x.source === "learned")).toBe(true);
    expect(e.path.duration_source).toBe("learned");
    const r = buildReport(s);
    expect(text(r, "risks")).toContain("From a model trained on finished tasks, tested on chances within 5 and 20 working days.");
    expect(text(r, "risks")).not.toContain("Going by how long");
    expect(text(r, "ageing")).toContain("according to a model trained on finished tasks");
    expect(text(r, "chain")).toContain("a model trained on finished tasks expects");
    usable(r);
  });
  it("the table's own history: the sample is counted and no model is named", () => {
    const e = engine(steady);
    const asked = e.chances.filter((x) => x.status === "estimated");
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((x) => x.source === "project")).toBe(true);
    expect(e.path.duration_source).not.toBe("learned");
    const r = buildReport(steady);
    expect(text(r, "risks")).toContain(`Going by how long ${asked[0]?.completed_in_sample} finished tasks in this table took.`);
    expect(text(r, "chain")).toContain("each taking its usual time");
    for (const id of ["risks", "ageing", "chain"]) expect(text(r, id), id).not.toContain("model");
    usable(r);
  });
});

describe("what a milestone's dates rest on", () => {
  const done = (i: number): Task => ({ state: "done", start: -40 + i, done: -34 + i, phase: 0 });
  const doing: Task = { state: "doing", start: -8 };
  const read = (s: SheetInput) => ({ kinds: engine(s).milestones.map((x) => `${x.status}/${x.model}`), body: text(buildReport(s), "milestones") });
  const OWN = "Each date goes by the milestone's own tasks: at this pace, as much work as is open in it now is finished by then.";
  const NO_ORDER = "one after another";

  it("its own tasks through the model", () => {
    const s = sheet([...many(12, done), ...many(10, (i) => (i < 3 ? { ...done(30 + i), phase: 1 } : i < 5 ? { ...doing, phase: 1 } : { state: "todo", phase: 1 }))]);
    const { kinds, body } = read(s);
    expect(kinds).toEqual(["no_open_work/null", "forecast/pace"]);
    expect(body).toContain(OWN);
    expect(body).not.toMatch(/one after another|rough estimate/);
    usable(buildReport(s));
  });
  it("a milestone where nothing has started gets no date, whatever the pace of the others", () => {
    const { kinds, body } = read(sheet([...many(12, done), ...many(5, () => ({ state: "todo" as const, phase: 2 }))]));
    expect(kinds).toEqual(["no_open_work/null", "not_started/null"]);
    expect(body).toContain("Not started yet");
    expect(body).not.toContain(OWN);
  });
  it("no finish dates: a rough estimate where the model answers, a reason where it does not", () => {
    const s = sheet([...many(6, (i) => ({ state: i < 3 ? ("done" as const) : ("todo" as const), phase: 1 })), ...many(5, () => ({ state: "todo" as const, phase: 2 })), { state: "doing", phase: 0 }]);
    const { kinds, body } = read(s);
    expect(kinds).toEqual(expect.arrayContaining(["forecast/counts", "not_started/null", "no_forecast/null"]));
    expect(body).toContain("a rough estimate from the number of tasks and their age");
    expect(body).toContain("Not started yet");
    expect(body).toContain("at least 3 tasks for a date");
    expect(body).not.toContain(NO_ORDER);
    usable(buildReport(s));
  });
});

it("every source at many sizes gives usable text", () => {
  const seen = new Set<string>();
  for (let n = 1; n <= 40; n++) {
    for (const k of [0, 1, 2, 3]) {
      const s = sheet(many(n, (i) => {
        const x = (i * 7 + n) % 10;
        const t = { phase: i % 3, due: (x - 3) * 4 } as const;
        if (x < k * 3) return { ...t, state: "done", ...(k === 2 ? {} : { start: -30 + x, done: -25 + x * 2 }) };
        return x < 8 ? { ...t, state: "doing", ...(n % 3 ? { start: -x * 3 } : {}) } : { ...t, state: "todo", ...(i > 0 ? { waits: `r${i - 1}` } : {}) };
      }));
      seen.add(String(engine(s).model));
      usable(buildReport(s));
    }
  }
  expect([...seen].sort()).toEqual(expect.arrayContaining(["pace", "counts", "none"]));
});
