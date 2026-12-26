/**
 * What the renderer writes, checked as the markup a server or a browser gets. What needs a real browser (hover, keys,
 * touch, folding, widths) is checked by demo/shoot.cjs.
 */
import { readdirSync, readFileSync } from "node:fs";
import { renderToStaticMarkup as html } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { FIELDS, RECKON_ABOUT, type Block, type ReckonReport as Report } from "../types";
import { COLUMNS, EVIL, FIXTURES, NOT_TASKS, type FixtureName } from "./demo/fixtures";
import { ReckonBadge, ReckonColumns, ReckonMark, ReckonReport, ReckonState, RECKON_LABELS } from "./index";
import { correctionsOf } from "./ReckonColumns";
import { dateTicks, dayOf, linePath, niceTicks } from "./scale";

const count = (s: string, part: string) => s.split(part).length - 1;
const withBlocks = (...blocks: Block[]): Report => ({ ...FIXTURES.thin, gaps: [], sections: [{ id: "x", title: "ZZ", missing: null, blocks }] });

describe("ReckonReport", () => {
  test.each(Object.keys(FIXTURES) as FixtureName[])("%s: every section shows, open, with its text", (name) => {
    const out = html(<ReckonReport report={FIXTURES[name]} />);
    const r = FIXTURES[name];
    expect(count(out, "<details")).toBe(r.sections.length + (r.gaps.length ? 1 : 0));
    expect(count(out, '<details class="rk-section" open=""')).toBe(count(out, "<details"));
    expect(out).not.toMatch(/NaN|Infinity|undefined|\[object/);
  });

  test("text from the sheet is never markup", () => {
    const out = html(<ReckonReport report={FIXTURES.html} onOpenRow={() => {}} onCorrect={() => {}} />) + html(<ReckonColumns recognition={FIXTURES.html.recognition} columns={[{ id: "x", name: EVIL }]} onChange={() => {}} />);
    expect(count(out, "&lt;img src=x")).toBeGreaterThan(20);
    expect(out).not.toMatch(/<img|<script|href=/);
  });

  test("no source file of the renderer writes markup from text or reaches outside", () => {
    const dir = new URL(".", import.meta.url).pathname;
    for (const f of readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !f.includes(".test."))) {
      const src = readFileSync(dir + f, "utf8");
      expect(src, f).not.toMatch(/dangerouslySetInnerHTML|innerHTML|fetch\(|localStorage|Date\.now|new Date\(\)/);
      for (const m of src.matchAll(/from "([^"]+)"/g)) expect(m[1], f).toMatch(/^(react|\.\.?\/.+)$/);
    }
  });

  test("a chart has its table: the same days and values", () => {
    const b: Block = { type: "lines", title: "ZZ", yLabel: "", series: [{ id: "a", label: "Done", role: "actual", points: [{ x: "2027-01-04", y: 1 }, { x: "2027-01-05T23:30:00Z", y: null }, { x: "not a date", y: 5 }] }] };
    const out = html(<ReckonReport report={withBlocks(b)} />);
    expect(out).toContain('aria-label="Show ZZ as a table"');
    expect(out).toContain("<circle"); // one known point still shows
  });

  test("nothing to draw draws nothing and does not break", () => {
    const out = html(
      <ReckonReport
        report={withBlocks({ type: "lines", title: "L", yLabel: "", series: [] }, { type: "lines", title: "L2", yLabel: "", series: [{ id: "a", label: "a", role: "actual", points: [{ x: "2027-01-01", y: null }] }], markers: [{ x: "2027-01-01", label: "m" }] }, { type: "dots", title: "D", points: [] }, { type: "bars", title: "B", unit: "", items: [] }, { type: "table", title: "T", columns: [], rows: [] }, { type: "stats", items: [] }, { type: "from_the_future" } as unknown as Block)}
      />,
    );
    expect(out).not.toContain("<figure");
    expect(out).not.toMatch(/NaN|Infinity/);
  });

  test("bars: a scale that starts at zero, also with all zeros and below zero", () => {
    const bars = (values: number[]) => [...html(<ReckonReport report={withBlocks({ type: "bars", title: "B", unit: "", items: values.map((value, i) => ({ id: `${i}`, label: `${i}`, value, display: `${value}` })) })} />).matchAll(/left:([\d.]+)%;width:([\d.]+)%/g)].map((m) => [Number(m[1]), Number(m[2])]);
    expect(bars([5, 10])).toEqual([[0, 50], [0, 100]]);
    expect(bars([0, 0])).toEqual([]); // nothing is nothing, not a sliver
    expect(bars([-5, 15])).toEqual([[0, 25], [25, 75]]);
  });

  test("two lines of one role look different, and a figure does not repeat its section's title", () => {
    const line = (id: string) => ({ id, label: id, role: "forecast" as const, points: [{ x: "2027-01-01", y: 1 }, { x: "2027-01-09", y: 2 }] });
    const out = html(<ReckonReport report={withBlocks({ type: "lines", title: "ZZ", yLabel: "", series: [line("a"), line("b")] })} />);
    expect(out).toContain('class="rk-line rk-line-forecast"');
    expect(out).toContain('class="rk-line rk-line-forecast rk-second"');
    expect(out).toContain('class="rk-cap-title rk-sr"');
  });

  test("progress never rounds up to finished", () => {
    expect(html(<ReckonReport report={withBlocks({ type: "progress", pct: 99.6, label: "P" })} />)).toContain("P: 99%");
  });

  test("names open rows and gaps ask for a column only where the host can do it", () => {
    const plain = html(<ReckonReport report={FIXTURES.good} />);
    expect(plain).not.toContain("Open ZZ Move the sign-in page");
    expect(plain).not.toContain("Choose a column");
    const able = html(<ReckonReport report={FIXTURES.good} onOpenRow={() => {}} onCorrect={() => {}} />);
    expect(able).toContain('aria-label="Open ZZ Move the sign-in page"');
    expect(count(able, ">Choose a column<")).toBe(2);
    // Each button says which part it is about, so a list of buttons read aloud makes sense.
    const names = [...able.matchAll(/aria-label="Choose a column: ([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(names).size).toBe(2);
  });

  test("not a task sheet, and a report with nothing in it, have their own state", () => {
    expect(html(<ReckonReport report={NOT_TASKS} onCorrect={() => {}} />)).toMatch(/No column says whether a row is finished\..*Choose the columns/);
    expect(html(<ReckonReport report={{ ...FIXTURES.good, sections: [], summary: "", gaps: [] }} />)).toContain("No tasks yet.");
  });

  test("the host's words replace every word of the renderer", () => {
    const labels = Object.fromEntries(Object.entries(RECKON_LABELS).map(([k, v]) => [k, `§${v.replace(/[^{}\s]+(?![^{]*\})/g, "x")}`]));
    const out = [html(<ReckonReport report={FIXTURES.good} labels={labels} onCorrect={() => {}} onOpenRow={() => {}} />), html(<ReckonColumns recognition={{ ...FIXTURES.good.recognition, statuses: [] }} columns={[]} labels={labels} onChange={() => {}} />), html(<ReckonBadge labels={labels} />)].join("");
    for (const v of ["Table", "Needs attention", "Choose a column", "What would sharpen", "Certain", "Due date", "Reckon is in use", "arrow keys"]) expect(out, v).not.toContain(v);
    expect(out).toContain("§x ZZ Move the sign-in page"); // the hole is still filled
  });
});

describe("the other pieces", () => {
  test("states", () => {
    expect(html(<ReckonState kind="loading" />)).toMatch(/role="status".*Working out the report/);
    expect(html(<ReckonState kind="error" onRetry={() => {}} />)).toMatch(/role="alert".*Try again/);
    expect(html(<ReckonState kind="error" />)).not.toContain("<button");
    expect(html(<ReckonState kind="no_access" />)).toContain("You do not have access to this table.");
    expect(html(<ReckonState kind="empty" reason="ZZ none" />)).toContain("ZZ none");
  });

  test("badge and mark", () => {
    const out = html(<ReckonBadge />);
    expect(out).toContain(RECKON_ABOUT);
    expect(out).toContain('aria-label="Reckon"');
    expect(html(<ReckonMark />)).toContain('aria-hidden="true"');
    expect(html(<ReckonMark title="Reckon" />)).toContain('role="img"');
  });

  test("every part of a task has a name", () => {
    for (const f of FIELDS) expect(RECKON_LABELS).toHaveProperty([`field.${f}`]);
  });

  test("corrections: read from the recognition, for reading only without onChange, a lost column counts as not corrected", () => {
    const r = { ...FIXTURES.good.recognition, fields: FIXTURES.good.recognition.fields.map((f) => (f.field === "due" ? { ...f, confidence: "set_by_person" as const } : f.field === "milestone" ? { ...f, confidence: "set_by_person" as const } : f)) };
    expect(correctionsOf(r)).toEqual({ columns: { due: "c3", milestone: null }, statuses: {} });
    const out = html(<ReckonColumns recognition={r} columns={COLUMNS} onChange={() => {}} />);
    const tips = [...out.matchAll(/class="rk-tip" aria-label="([^"]+)"/g)].map((m) => m[1]);
    expect(tips.length).toBeGreaterThan(5);
    expect(new Set(tips).size).toBe(tips.length);
    expect(count(out, "<select")).toBe(r.fields.length + r.statuses.length);
    expect(out).toContain("Undo all changes");
    expect(html(<ReckonColumns recognition={r} columns={COLUMNS} />)).not.toMatch(/<select|Undo/);
    const lost = html(<ReckonColumns recognition={FIXTURES.good.recognition} columns={COLUMNS} overrides={{ columns: { due: "gone" } }} onChange={() => {}} />);
    expect(lost).toMatch(/aria-label="Due date"[^>]*><option value="auto" selected="">ZZ Deadline/);
  });
});

describe("scale", () => {
  test("days are calendar days in every time zone", () => {
    expect(dayOf("1970-01-02")).toBe(1);
    expect(dayOf("2027-03-04T23:59:59Z")).toBe(dayOf("2027-03-04"));
    expect(dayOf("soon")).toBeNull();
  });
  test("ticks", () => {
    expect(niceTicks(0, 100)).toEqual([0, 50, 100]);
    expect(niceTicks(0, 2, 4, true)).toEqual([0, 1, 2]);
    expect(niceTicks(-4, 31)).toEqual([-10, 0, 10, 20, 30, 40]);
    expect(niceTicks(0, 0)[0]).toBe(0);
  });
  test("date names: at least two, never more than fit, all inside", () => {
    for (let span = 1; span < 4000; span += 7)
      for (const most of [2, 3, 4, 9, 16]) {
        const t = dateTicks(20_000, 20_000 + span, most);
        expect(t.length, `${span} days, ${most} fit`).toBeLessThanOrEqual(most + 1);
        expect(t.length, `${span} days, ${most} fit`).toBeGreaterThanOrEqual(span < 2 ? 1 : 2);
        expect(t.every((d) => d >= 20_000 && d <= 20_000 + span)).toBe(true);
      }
  });
  test("a missing value breaks the line", () => {
    expect(linePath([{ x: 0, y: 1 }, { x: 1, y: 2 }, { x: 2, y: null }, { x: 3, y: 4 }])).toBe("M0.0 1.0L1.0 2.0M3.0 4.0");
  });
});
