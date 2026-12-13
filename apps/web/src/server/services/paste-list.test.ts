import { describe, expect, it } from "vitest";
import { parseTaskList } from "./paste-list";

describe("parseTaskList", () => {
  it("creates one task per non-empty line and skips blanks", () => {
    const r = parseTaskList("Write brief\n\n  \nDraft homepage\n");
    expect(r.items.map((i) => i.title)).toEqual(["Write brief", "Draft homepage"]);
    expect(r.items.map((i) => i.line)).toEqual([1, 4]);
    expect(r.skipped).toEqual([]);
  });

  it("strips bullets and numbering", () => {
    const src = ["- one", "* two", "+ three", "• four", "1. five", "2) six", "(3) seven", "a) eight", "10. nine"].join("\n");
    expect(parseTaskList(src).items.map((i) => i.title)).toEqual([
      "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
    ]);
  });

  it("does not mangle titles that merely start with a number or letter", () => {
    const r = parseTaskList("404 page design\n3D hero image\nA better footer");
    expect(r.items.map((i) => i.title)).toEqual(["404 page design", "3D hero image", "A better footer"]);
  });

  it("reads [points] shorthand", () => {
    const r = parseTaskList("Build nav [3]\nBuild footer [2.5]\nSEO pass [8 pts]\nCopy edit [5 points]\nTags [1p]");
    expect(r.items.map((i) => i.estimatePoints)).toEqual([3, 2.5, 8, 5, 1]);
    expect(r.items.map((i) => i.title)).toEqual(["Build nav", "Build footer", "SEO pass", "Copy edit", "Tags"]);
  });

  it("reads (SIZE) and [SIZE] shorthand in any letter case", () => {
    const r = parseTaskList("a (M)\nb (xl)\nc [S]\nd (XS)\ne (L)");
    expect(r.items.map((i) => i.size)).toEqual(["M", "XL", "S", "XS", "L"]);
    expect(r.items.map((i) => i.title)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("reads both points and size on one line, in either order", () => {
    const a = parseTaskList("Migrate blog [5] (L)").items[0];
    const b = parseTaskList("Migrate blog (L) [5]").items[0];
    for (const t of [a, b]) {
      expect(t.title).toBe("Migrate blog");
      expect(t.estimatePoints).toBe(5);
      expect(t.size).toBe("L");
    }
  });

  it("leaves brackets in the middle of a title alone", () => {
    const r = parseTaskList("Fix [bug] in nav (mobile) menu");
    expect(r.items[0].title).toBe("Fix [bug] in nav (mobile) menu");
    expect(r.items[0].size).toBeNull();
  });

  it("treats checkboxes as status: [x] is done", () => {
    const r = parseTaskList("- [ ] open one\n- [x] closed one\n[X] closed two");
    expect(r.items.map((i) => i.status)).toEqual([null, "done", "done"]);
    expect(r.items.map((i) => i.title)).toEqual(["open one", "closed one", "closed two"]);
  });

  it("makes indented lines subtasks of the nearest shallower line", () => {
    const r = parseTaskList("Parent\n  child a\n  child b\n    grandchild\nSibling\n  child c");
    expect(r.items.map((i) => i.parentIndex)).toEqual([null, 0, 0, 2, null, 4]);
  });

  it("skips headings and lines with nothing but shorthand", () => {
    const r = parseTaskList("# Plan\nreal task\n- [3]\n");
    expect(r.items.map((i) => i.title)).toEqual(["real task"]);
    expect(r.skipped.map((s) => s.line)).toEqual([1, 3]);
  });

  it("skips over-long titles with a reason", () => {
    const r = parseTaskList("x".repeat(301));
    expect(r.items).toHaveLength(0);
    expect(r.skipped[0].reason).toMatch(/longer than/);
  });

  it("handles CRLF and collapses inner whitespace", () => {
    const r = parseTaskList("one   two\r\nthree\r\n");
    expect(r.items.map((i) => i.title)).toEqual(["one two", "three"]);
  });
});
