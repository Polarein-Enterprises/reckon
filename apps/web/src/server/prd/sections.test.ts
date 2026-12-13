import { describe, expect, it } from "vitest";
import { isWithin, parseSections, renderSectionsForPrompt, sectionAt } from "./sections";

const md = `Intro before any heading.

# Spec

## 1. Overview
Text.

## 2 Requirements

### 2.1 Export
- Users must export CSV.

**Edge cases**

- Empty exports show a message.

\`\`\`
# not a heading
\`\`\`

Setext title
============

Body under setext.
`;

describe("parseSections (markdown)", () => {
  const tree = parseSections(md);
  const byTitle = (t: string) => tree.sections.find((s) => s.title === t)!;

  it("finds ATX, setext and bold headings, and ignores code fences", () => {
    expect(tree.mode).toBe("markdown");
    expect(tree.sections.map((s) => s.title)).toEqual(["Preamble", "Spec", "Overview", "Requirements", "Export", "Edge cases", "Setext title"]);
  });
  it("keeps numbering and builds the hierarchy", () => {
    expect(byTitle("Overview").number).toBe("1");
    expect(byTitle("Export").number).toBe("2.1");
    expect(byTitle("Export").path).toEqual(["Spec", "Requirements", "Export"]);
    expect(byTitle("Edge cases").kind).toBe("bold");
    expect(byTitle("Edge cases").parentId).toBe(byTitle("Export").id);
    expect(byTitle("Setext title").depth).toBe(0);
  });
  it("offsets slice the original text exactly", () => {
    for (const s of tree.sections) {
      expect(md.slice(s.bodyStart, s.end)).toBe(s.text);
      expect(md.slice(s.bodyStart, s.ownEnd)).toBe(s.ownText);
      expect(s.start).toBeLessThanOrEqual(s.bodyStart);
    }
    expect(byTitle("Export").ownText).toContain("Users must export CSV.");
    expect(byTitle("Export").ownText).not.toContain("Empty exports");
    expect(byTitle("Requirements").text).toContain("Empty exports");
    expect(byTitle("Edge cases").text).toContain("# not a heading");
  });
  it("finds the deepest section at an offset", () => {
    const at = md.indexOf("Empty exports");
    expect(sectionAt(tree, at)?.title).toBe("Edge cases");
    expect(isWithin(tree, byTitle("Edge cases").id, byTitle("Requirements").id)).toBe(true);
    expect(isWithin(tree, byTitle("Overview").id, byTitle("Requirements").id)).toBe(false);
  });
  it("ids are stable when body text changes and unique for repeated titles", () => {
    const edited = parseSections(md.replace("Users must export CSV.", "Users must export CSV and XLSX files."));
    expect(edited.sections.map((s) => s.id)).toEqual(tree.sections.map((s) => s.id));
    const dup = parseSections("# A\n## Notes\nx\n# B\n## Notes\ny\n## Notes\nz\n");
    const ids = dup.sections.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("renders sections with ids for the prompt", () => {
    const out = renderSectionsForPrompt(tree);
    expect(out).toContain(`<section id="${byTitle("Export").id}" path="Spec > Requirements > Export">`);
    expect(out).toContain("2.1 Export");
  });
});

describe("parseSections (plain text, e.g. from PDF)", () => {
  const text = `PRODUCT REQUIREMENTS

1 Overview

We build a thing.

2 Scope

2.1 Exports

Users must export CSV files.
1. first step
2. second step

OPEN QUESTIONS

Who owns this?`;
  const tree = parseSections(text);

  it("uses numbered and ALL-CAPS headings", () => {
    expect(tree.mode).toBe("plain");
    expect(tree.sections.map((s) => [s.title, s.number, s.depth])).toEqual([
      ["Product requirements", null, 0],
      ["Overview", "1", 0],
      ["Scope", "2", 0],
      ["Exports", "2.1", 1],
      ["Open questions", null, 0],
    ]);
  });
  it("does not treat numbered list items or sentences as headings", () => {
    const exportsSec = tree.sections.find((s) => s.title === "Exports")!;
    expect(exportsSec.ownText).toContain("1. first step");
    expect(exportsSec.ownText).toContain("2. second step");
  });
  it("handles a document with no headings at all", () => {
    const t = parseSections("just one paragraph of text.");
    expect(t.sections).toHaveLength(1);
    expect(t.sections[0].kind).toBe("preamble");
  });
});
