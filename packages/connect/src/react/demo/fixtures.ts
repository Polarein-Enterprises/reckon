/** Made-up reports for the demo page and the tests. No real project, person or task. */
import type { Block, FieldMatch, ReckonReport, Recognition, SheetColumn, Tone } from "../../types";

const day = (n: number) => new Date(Date.UTC(2027, 0, 4) + n * 86_400_000).toISOString().slice(0, 10);
/** The same wobble on every run. */
const wobble = (i: number) => ((i * 7919) % 13) / 13;

export const COLUMNS: SheetColumn[] = [
  { id: "c1", name: "ZZ Task", kind: "title" },
  { id: "c2", name: "ZZ State", kind: "status" },
  { id: "c3", name: "ZZ Deadline", kind: "date" },
  { id: "c4", name: "ZZ Owner", kind: "person" },
  { id: "c5", name: "ZZ Effort", kind: "number" },
  { id: "c6", name: "ZZ Notes", kind: "text" },
];

const f = (field: FieldMatch["field"], columnId: string | null, confidence: FieldMatch["confidence"], why: string): FieldMatch => ({ field, columnId, columnName: COLUMNS.find((c) => c.id === columnId)?.name ?? null, confidence, why });
const RECOGNITION: Recognition = {
  isTaskSheet: true,
  reason: null,
  fields: [
    f("title", "c1", "certain", "It is the table's title column."),
    f("status", "c2", "certain", "It is the only status column."),
    f("due", "c3", "likely", "Its name says deadline and it holds dates."),
    f("assignee", "c4", "certain", "It is the only person column."),
    f("points", "c5", "guess", "It holds small whole numbers, but its name could mean hours."),
    f("start", null, "none", "No date column looks like a start date."),
    f("milestone", null, "none", "No column looks like a milestone."),
  ],
  statuses: [
    { optionId: "o1", name: "ZZ Backlog", meaning: "todo", confidence: "certain" },
    { optionId: "o2", name: "ZZ Doing", meaning: "in_progress", confidence: "certain" },
    { optionId: "o3", name: "ZZ With client", meaning: "in_review", confidence: "guess" },
    { optionId: "o4", name: "ZZ Shipped", meaning: "done", confidence: "certain" },
  ],
  fingerprint: "zz-1",
};

const base = (over: Partial<ReckonReport>): ReckonReport => ({ schema: "reckon.report-view.v1", engine: "fixture", asOf: "2027-03-15T09:00:00Z", recognition: RECOGNITION, summary: "", tone: "neutral", sections: [], gaps: [], ...over });

/** Burn-up: `finished` tasks up to `today`, a plan to `due` and a forecast to `end`. */
const burnUp = (total: number, finished: number, today: number, due: number, end: number, tone: Tone): Block => {
  const done = Array.from({ length: today + 1 }, (_, i) => Math.floor(((finished * i) / today) * (0.9 + 0.1 * wobble(i))));
  done[today] = finished;
  for (let i = 1; i < done.length; i++) done[i] = Math.max(done[i]!, done[i - 1]!);
  const now = done.at(-1)!;
  return {
    type: "lines",
    title: "Work finished against the plan",
    yLabel: "Tasks",
    series: [
      { id: "scope", label: "All tasks", role: "scope", points: Array.from({ length: today + 1 }, (_, i) => ({ x: day(i), y: Math.round(total * (i < 20 ? 0.8 : i < 45 ? 0.92 : 1)) })) },
      { id: "plan", label: "Plan", role: "plan", points: Array.from({ length: due + 1 }, (_, i) => ({ x: day(i), y: (total * i) / due })) },
      { id: "actual", label: "Finished", role: "actual", points: done.map((y, i) => ({ x: day(i), y })) },
      { id: "forecast", label: "Likely", role: "forecast", points: [{ x: day(today), y: now }, { x: day(end), y: total }] },
    ],
    bands: [{ label: "Likely finish, 8 chances in 10", fromX: day(end - 8), toX: day(end + 9) }],
    markers: [
      { x: day(today), label: "Today" },
      { x: day(due), label: "Due", tone },
    ],
  };
};
const dots = (mid: number, due: number, spread: number): Block => ({
  type: "dots",
  title: "When this is likely to finish",
  points: [1, 2, 4, 5, 3, 2, 1, 1, 1].map((count, i) => ({ x: day(mid + Math.round((i - 3) * spread)), count })),
  markers: [{ x: day(due), label: "Due" }],
});
const load = (names: string[], values: number[]): Block => ({
  type: "bars",
  title: "Open work for each person",
  unit: "Days of work",
  items: names.map((label, i) => ({ id: `p${i}`, label, value: values[i]!, display: `${values[i]} days`, tone: values[i]! > 15 ? "bad" : values[i]! > 10 ? "warning" : "neutral", note: values[i]! > 15 ? "More than fits before the due date" : null })),
  mark: { value: 10, label: "Working days left before the due date" },
});

const good = base({
  summary: "62 of 100 tasks are finished. At this pace the work is likely to end between 9 and 26 April, before the due date of 30 April.",
  tone: "good",
  sections: [
    {
      id: "overview",
      title: "Where this stands",
      missing: null,
      blocks: [
        {
          type: "stats",
          items: [
            { id: "done", label: "Finished", value: "62%", note: "62 of 100 tasks", explain: "Finished tasks divided by all tasks that are not cancelled. Every task counts the same because fewer than half have a size." },
            { id: "finish", label: "Likely finish", value: "17 April", note: "9 to 26 April", tone: "good", explain: "The middle of 10,000 replays of the pace of the last 8 weeks." },
            { id: "pace", label: "Pace", value: "6.2 a week", note: "Last 8 weeks" },
            { id: "late", label: "Overdue", value: "3", note: "Oldest by 4 days", tone: "warning" },
          ],
        },
        { type: "progress", pct: 62, label: "Tasks finished", parts: [{ label: "Done", count: 62, tone: "good" }, { label: "In progress", count: 9, tone: "neutral" }, { label: "Blocked", count: 2, tone: "bad" }, { label: "To do", count: 27, tone: "neutral" }] },
        burnUp(100, 62, 70, 116, 103, "neutral"),
      ],
    },
    { id: "forecast", title: "Forecast", missing: null, blocks: [dots(103, 116, 3)] },
    {
      id: "risks",
      title: "Risks",
      missing: null,
      blocks: [
        { type: "note", tone: "warning", text: "2 tasks have been blocked for more than a week." },
        {
          type: "table",
          title: "Open tasks to look at first",
          columns: [{ id: "t", label: "Task" }, { id: "w", label: "Why" }, { id: "d", label: "Due" }, { id: "c", label: "Chance on time", align: "right" }],
          rows: [
            { id: "r1", rowId: "row-1", cells: [{ text: "ZZ Move the sign-in page" }, { text: "Blocked for 9 days", tone: "bad" }, { text: "18 March" }, { text: "20%", explain: "1 of 5 similar tasks made it from here." }] },
            { id: "r2", rowId: "row-2", cells: [{ text: "ZZ Write the import guide" }, { text: "Open twice as long as usual", tone: "warning" }, { text: "24 March" }, { text: "55%" }] },
            { id: "r3", rowId: "row-3", cells: [{ text: "ZZ Check the invoices" }, { text: "Nobody has it", tone: "warning" }, { text: "2 April" }, { text: "70%" }] },
          ],
        },
      ],
    },
    { id: "workload", title: "Workload", missing: null, blocks: [load(["ZZ Asha", "ZZ Bela", "ZZ Chandra", "ZZ Devi"], [4, 9, 12, 18])] },
  ],
  gaps: [{ text: "31 open tasks have no due date.", field: "due" }, { text: "No column holds a start date, so waiting time is measured from the day a task was created.", field: "start" }],
});

const thin = base({
  summary: "2 of 9 tasks are finished. There is not enough history yet for a finish date.",
  sections: [
    { id: "overview", title: "Where this stands", missing: null, blocks: [{ type: "stats", items: [{ id: "done", label: "Finished", value: "22%", note: "2 of 9 tasks" }] }, { type: "progress", pct: 22.2, label: "Tasks finished" }] },
    { id: "forecast", title: "Forecast", missing: "Needs at least 5 finished tasks over 2 weeks. There are 2.", blocks: [] },
    { id: "history", title: "Pace", missing: null, blocks: [{ type: "lines", title: "Tasks finished", yLabel: "Tasks", series: [{ id: "a", label: "Finished", role: "actual", points: [{ x: day(0), y: 2 }] }] }] },
    { id: "workload", title: "Workload", missing: "Needs a person on the open tasks.", blocks: [] },
  ],
  gaps: [{ text: "No column holds a due date.", field: "due" }, { text: "Status changes are only known from 1 January 2027.", field: null }],
});

const late = base({
  summary: "28 of 90 tasks are finished and the due date of 15 February has passed. At this pace the work is likely to end in August.",
  tone: "bad",
  sections: [
    {
      id: "overview",
      title: "Where this stands",
      missing: null,
      blocks: [
        { type: "stats", items: [{ id: "done", label: "Finished", value: "31%", note: "28 of 90 tasks", tone: "bad" }, { id: "finish", label: "Likely finish", value: "12 August", note: "4 July to 30 September", tone: "bad" }, { id: "slip", label: "Behind the plan", value: "178 days", tone: "bad", explain: "From the due date to the likely finish." }] },
        burnUp(90, 28, 70, 42, 220, "bad"),
      ],
    },
    { id: "forecast", title: "Forecast", missing: null, blocks: [dots(220, 42, 11)] },
    { id: "slip", title: "Moved dates", missing: null, blocks: [{ type: "bars", title: "Days late or early", unit: "Days after the due date", items: [{ id: "a", label: "ZZ Discovery", value: -4, display: "4 early", tone: "good" }, { id: "b", label: "ZZ Build", value: 31, display: "31 late", tone: "bad" }, { id: "c", label: "ZZ Launch", value: 12, display: "12 late", tone: "warning" }] }] },
  ],
});

const many = base({
  summary: "121 of 200 tasks are finished.",
  sections: [
    { id: "overview", title: "Where this stands", missing: null, blocks: [burnUp(200, 121, 400, 520, 640, "warning"), { type: "stats", items: Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, label: `ZZ Measure ${i + 1}`, value: String((i + 1) * 1234), note: null })) }] },
    { id: "tasks", title: "All open tasks", missing: null, blocks: [{ type: "bars", title: "Age of open tasks", unit: "Working days", items: Array.from({ length: 79 }, (_, i) => ({ id: `b${i}`, rowId: `row-${i}`, label: `ZZ Task ${i + 1}`, value: Math.round(90 - i * 1.1), display: `${Math.round(90 - i * 1.1)}`, tone: i < 6 ? "bad" : i < 20 ? "warning" : "neutral" })), mark: { value: 40, label: "Usual age when finished" } }, { type: "table", title: "Open tasks", columns: [{ id: "a", label: "Task" }, { id: "b", label: "Days", align: "right" }], rows: Array.from({ length: 200 }, (_, i) => ({ id: `r${i}`, rowId: `row-${i}`, cells: [{ text: `ZZ Task ${i + 1}` }, { text: String(200 - i) }] })) }] },
    { id: "workload", title: "Workload", missing: null, blocks: [load(Array.from({ length: 18 }, (_, i) => `ZZ Person ${i + 1}`), Array.from({ length: 18 }, (_, i) => 19 - i))] },
  ],
});

const LONG = "ZZ Prepare the complete migration checklist for every regional office including the ones that joined after the second round of planning and still use the old forms";
const long = base({
  summary: `${LONG}. ${LONG}.`,
  tone: "warning",
  sections: [
    {
      id: "a",
      title: "A section title that is much longer than anyone would sensibly write but still has to fit on a phone",
      missing: null,
      blocks: [
        { type: "stats", items: [{ id: "x", label: "A label that takes more than one line", value: "Donaudampfschifffahrtsgesellschaft", note: LONG, tone: "warning", explain: `${LONG} ${LONG}` }, { id: "y", label: "Short", value: "3" }] },
        { type: "bars", title: LONG, unit: "Hours", items: [{ id: "1", label: LONG, rowId: "row-1", value: 1250, display: "1,250 hours", note: LONG, tone: "bad" }, { id: "2", label: "ZZUnbrokenwordwithoutasinglespaceanywhereinitatallfromstarttoend", value: 3, display: "3 hours" }], mark: { value: 40, label: "A long name for the line that marks the usual number of hours in one week" } },
        { type: "table", title: "Table", columns: [{ id: "a", label: "Task" }, { id: "b", label: "Reason" }, { id: "c", label: "Number", align: "right" }], rows: [{ id: "1", rowId: "row-1", cells: [{ text: LONG }, { text: LONG, tone: "bad" }, { text: "12" }] }] },
        { type: "lines", title: "Close dates", yLabel: "Tasks", series: [{ id: "a", label: "Finished", role: "actual", points: [0, 1, 2, 3, 4, 5].map((i) => ({ x: day(i * 9), y: i === 2 ? null : i * 1000 })) }], markers: [{ x: day(40), label: "Milestone with a long name" }, { x: day(41), label: "Second milestone" }, { x: day(42), label: "Third milestone" }, { x: day(43), label: "Fourth milestone" }, { x: day(44), label: "Fifth milestone" }] },
      ],
    },
  ],
});

/** Every text a table can hold, written as an attack. It must show as these very characters. */
export const EVIL = `<img src=x onerror="window.__hit=1"><script>window.__hit=1</script>`;
const html = base({
  summary: `${EVIL} is the task that is most behind.`,
  tone: "warning",
  recognition: { ...RECOGNITION, fields: RECOGNITION.fields.map((x) => (x.field === "due" ? { ...x, columnName: EVIL, why: EVIL } : x)), statuses: [{ optionId: "o1", name: EVIL, meaning: "todo", confidence: "guess" }] },
  sections: [
    {
      id: "x",
      title: EVIL,
      missing: EVIL,
      blocks: [
        { type: "stats", items: [{ id: "a", label: EVIL, value: EVIL, note: EVIL, explain: EVIL }] },
        { type: "progress", pct: 40, label: EVIL, parts: [{ label: EVIL, count: 4, tone: "good" }, { label: "Open", count: 6, tone: "neutral" }] },
        { type: "bars", title: EVIL, unit: EVIL, items: [{ id: "a", label: EVIL, value: 2, display: EVIL, note: EVIL, rowId: "javascript:alert(1)" }], mark: { value: 1, label: EVIL } },
        { type: "lines", title: EVIL, yLabel: EVIL, series: [{ id: "a", label: EVIL, role: "actual", points: [{ x: day(0), y: 1 }, { x: day(9), y: 4 }, { x: EVIL, y: 9 }] }], markers: [{ x: day(5), label: EVIL }], bands: [{ label: EVIL, fromX: day(6), toX: day(8) }] },
        { type: "dots", title: EVIL, points: [{ x: day(3), count: 20 }], markers: [{ x: day(4), label: EVIL }] },
        { type: "table", title: EVIL, columns: [{ id: "a", label: EVIL }], rows: [{ id: "r", rowId: EVIL, cells: [{ text: EVIL, explain: EVIL }] }] },
        { type: "note", tone: "warning", text: EVIL },
      ],
    },
  ],
  gaps: [{ text: EVIL, field: "due" }],
});

export const FIXTURES = { good, thin, late, many, long, html };
export type FixtureName = keyof typeof FIXTURES;
export const NOT_TASKS = base({ recognition: { ...RECOGNITION, isTaskSheet: false, reason: "No column says whether a row is finished." } });
