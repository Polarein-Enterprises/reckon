# Reckon for a task sheet

Give it a table of tasks. It works out which column is which, then returns a report: progress, a likely finish date, charts, risks and workload. It only reads: it never changes the table and makes no network or AI call.

| File | Where it runs | What it is |
| --- | --- | --- |
| `index.js` | Server only (2.3 MB with `models/`) | `recognise(input)` and `buildReport(input)` |
| `types.js` | Anywhere | The types, `RECKON_ABOUT` (the hover text of the badge) and `RECKON_LABELS` (the words of the page parts, to translate) |
| `react/` | Browser | The components that draw the report, one stylesheet and their own README. They need React 19 |

If a page imports the package by its name, the `browser` entry in `package.json` stops it with a clear error. A relative path such as the one below does not read `package.json`, so import `index.js` only from a server file (in Next.js, put `import "server-only"` at its top).

There is nothing to install. The core uses no Node API and never reads the clock, so it also runs in an edge or worker runtime.

## Use

```ts
// server
import { buildReport, type SheetInput } from "./reckon-connect/index.js";

const input: SheetInput = {
  id: table.id,
  title: "Website tasks",
  columns: [
    { id: "name", name: "Task", kind: "title" },
    { id: "st", name: "Status", kind: "status", options: [
      { id: "o1", name: "To do", group: "todo" },
      { id: "o2", name: "Doing", group: "in_progress" },
      { id: "o3", name: "Shipped", group: "complete" },
    ] },
    { id: "due", name: "Due", kind: "date" },
    { id: "who", name: "Owner", kind: "person" },
  ],
  rows: [
    { id: "r1", createdAt: "2026-03-01T09:00:00Z", values: { name: "Draft home page", st: "o3", due: "2026-03-06", who: ["u1"] } },
  ],
  changes: [{ rowId: "r1", columnId: "st", from: "o2", to: "o3", at: "2026-03-05T11:20:00Z", by: "u1" }],
  trackedColumns: ["st"],
  people: [{ id: "u1", name: "Asha" }],
  now: new Date().toISOString(),
  timeZone: "Asia/Kolkata",
  viewer: { role: "lead", personId: "u1" },
};
const report = buildReport(input);
```

```tsx
// page
import { ReckonBadge, ReckonReport } from "./reckon-connect/react/index.js";
import "./reckon-connect/react/styles.css";

<ReckonBadge />
<ReckonReport report={report} onOpenRow={openRow} onCorrect={openCorrections} />
```

`onCorrect(field)` is called when a person wants to say which column is which. Open the corrections there (`ReckonColumns`): at that part when `field` is given, at the top when it is `null`. Store what `ReckonColumns` gives back as `overrides`, then build the report again.

## What to pass

- **Only what the viewer may see.** Remove hidden columns and rows first. Reckon cannot know the host's permissions.
- **`viewer`.** `lead` sees the team. `member` sees only his own numbers, found by `personId`. A `member` without a `personId`, or any unknown role, sees no person at all. Decide the role on the server. For a member, a column whose labels are people is left out whatever it is called, and other people's names in titles and reasons are replaced by "Someone". A `personId` that matches no task gets one sentence and no numbers. If names are written as text, a name that two people share belongs to neither.
- **Values.** Options, people and linked rows are ids. A person or multi-select value is a list. A date is `YYYY-MM-DD` or an instant; a range is `{ start, end }`. A `duration` is minutes.
- **Status `group`.** Pass it when the host has one. It decides before the option's name does.
- **`changes`.** The recorded status changes. Changes of the due date, points and assignee columns are used too, if the host has them.
- **`trackedColumns`.** The columns whose changes the host records at all. Without it, "no change recorded" is not read as "never changed".
- **`createdAt`** on each row and **`parentId`** for sub-tasks, when known. Neither needs a column.
- **Links.** A column of tasks that wait for each other needs `kind: "relation"`, and `relation: "blocked_by"` if the host knows it. If milestones are pages in another table, pass their names as that column's `options`.
- **`descriptionLength`**, optional: the number of characters in the row's own page. The forecast uses it. Never send the text.
- **`now`.** The moment the report is for. A plain date (`2026-12-20`) works too and means that whole day in `timeZone`.
- **`overrides`.** What a person corrected. Pass it every time. `recognition.fingerprint` changes when the columns, their options or the corrections change.

## How finish dates are known

A finish is the recorded change into a done status. If there is none, it is the date in a "Completed on" column. If there is neither, the task counts as done but is missing from the pace, and the report says how many are. The last-edited time is never used, because any later edit moves it.

## Where the finish date comes from

The dates answer one question: at the pace so far, when is as much work as is open now finished? They do not say that exactly these tasks are done by then. Work added later does not move them, and the last few tasks often take longer.

They come from a model trained on 17,891 software releases as they stood on each day, finished or not. Tested on 2021 with a model fitted on earlier years (7,436 forecasts, 2,011 releases, 396 workspaces), the even-chance date held in 52% and the "17 chances in 20" date in 87%. The test was not passed everywhere: for work over 90% done the later date held in 80%, and in an older period, for more than 60 tasks, in 72%. For work over 90% done, *exactly the tasks open that day* were all finished by the later date in only 27%.

| The table has | The finish date |
| --- | --- |
| At least 3 tasks, one of them finished | From how fast tasks were finished lately and how many are open |
| Finish dates for fewer than half of the finished tasks | From the number of tasks and their age only. The report calls it a rough estimate. It needs `createdAt`, rows added on more than one day, and work younger than about a year |
| No finish in the last 60 working days | None: there is no pace to go by |
| Nothing finished yet, or under 3 tasks | None |

Against the last due date: "On track" means at least 7 chances in 10 of being finished by then, "Could be late" an even chance or a little better, "Likely late" less than an even chance.

A finish recorded on the day the row was added, without a start and for at least 3 rows at once, is read as an import, not as pace; the list of gaps then says that these tasks were added already finished. A milestone gets its dates from its own tasks in the same way.

A task's chance of being done in time was tested for 5 and 20 working days ahead. Too few tasks in the test data had real due dates to test those.

## How sub-tasks count

Progress, pace and forecasts count main tasks, so no effort is counted twice. Overdue, at risk, blocked and each person's open tasks count sub-tasks too, because someone has to do them. An open sub-task of a finished task counts as closed, and the report says how many there are.

## What shows when something is missing

A part that lacks data keeps its title and says in one sentence what the table needs (`section.missing`). Nothing is made up.

| The table has no | What does not show |
| --- | --- |
| Recorded changes and no "Completed on" dates | Finished work over time, pace, days of work ahead, time spent waiting, who finished the work. A finish date is still given if the rows have `createdAt`, but only as a rough estimate |
| Due dates | Overdue, tasks at risk, due dates against finished work |
| Sizes or points | Tasks by size. Everything else shows, and each task counts the same |
| Links between tasks | The chain that sets the finish |

With two status-like columns, the one whose options describe work is used ("Status" before "Payment status"), and a person can pick the other. If two columns fit a field equally well, none is picked and the report says so.

A table that is not a list of tasks gives `recognition.isTaskSheet: false`, no sections, and one sentence saying why in `summary`.

Limits: above 60 columns, the 60 whose name and kind say most are read. Above 100 different milestones, none is forecast on its own. The report says so in both cases. A column a person picked is always read.

Not included: performance scores, and a comparison with the original plan, because a table keeps no saved plan.

## Speed

Measured on one core with a made-up table that has every column, whole process included:

| Rows | First call | Later calls | Peak memory |
| --- | --- | --- | --- |
| 1,000 | 0.2 s | 0.1 s | 125 MB |
| 10,000 | 1.3 s | 1.1 s | 310 MB |
| 20,000 | 3.0 s | 2.9 s | 400 MB |

The report itself stays near 35 KB. It is worked out in one go and blocks the thread meanwhile, so above a few thousand rows keep the report and build it again only when the table, the viewer or the day changes.

## Updating

Run `node scripts/export-connect.mjs <folder>` in the Reckon repository. It replaces the folder. `VERSION` holds a hash of the content, so two copies can be compared. Do not edit the files by hand. Keep `THIRD_PARTY_NOTICES.md`: the licence of the data behind the models requires it.
