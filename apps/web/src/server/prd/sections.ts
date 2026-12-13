/**
 * Split a PRD's text into a tree of sections, keeping headings and numbering.
 *
 * Recognised headings:
 * - Markdown ATX (`#`..`######`) and setext (`===` / `---` underline)
 * - Bold-only lines (`**Adding items**`) as pseudo-headings one level below the current heading
 * - In documents without Markdown headings (PDF, plain text): numbered lines (`1.2.3 Title`)
 *   and ALL-CAPS lines
 * DOCX is converted to Markdown headings by `extract.ts`, so it takes the Markdown path.
 *
 * Every section keeps character offsets into the original text, so passages can be cited exactly.
 */
import { fnv1a } from "./text";

export type HeadingKind = "atx" | "setext" | "bold" | "numbered" | "caps" | "preamble";

export interface Section {
  /** Stable id derived from the heading path; unchanged when body text is edited. */
  id: string;
  parentId: string | null;
  childIds: string[];
  /** Heading numbering as written, e.g. "4.2.1", or null. */
  number: string | null;
  /** Heading text without numbering or Markdown markers. */
  title: string;
  /** Heading level as written (1 = top). Bold pseudo-headings get parent level + 1. */
  level: number;
  /** Depth in the tree (0 = root). */
  depth: number;
  /** Titles from the root down to this section. */
  path: string[];
  kind: HeadingKind;
  /** Offset where the heading line starts. */
  start: number;
  /** Offset where the body starts (after the heading line(s)). */
  bodyStart: number;
  /** Offset where this section's own body stops (first child heading, or end). */
  ownEnd: number;
  /** Offset where the section, including descendants, ends. */
  end: number;
  /** Body text, including descendants. */
  text: string;
  /** Body text before the first child heading. */
  ownText: string;
}

export interface SectionTree {
  sections: Section[];
  byId: Map<string, Section>;
  /** "markdown" when any Markdown heading was found, else "plain" (numbered / caps heuristics). */
  mode: "markdown" | "plain";
}

interface Line {
  text: string;
  start: number;
  end: number; // exclusive, excludes the newline
}

interface HeadingCandidate {
  lineIndex: number;
  lineSpan: number; // 1, or 2 for setext
  level: number | null; // null = relative (bold)
  kind: HeadingKind;
  number: string | null;
  title: string;
}

function splitLines(text: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length || text[i] === "\n") {
      let end = i;
      if (end > start && text[end - 1] === "\r") end--;
      lines.push({ text: text.slice(start, end), start, end });
      start = i + 1;
    }
  }
  return lines;
}

const ATX = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const SETEXT_1 = /^ {0,3}=+\s*$/;
const SETEXT_2 = /^ {0,3}-{2,}\s*$/;
const LIST_ITEM = /^\s*(?:[-*+•]|\d+[.)]|\d+(?:\.\d+)+\.?)\s+/;
const BOLD_LINE = /^\s*(?:\*\*|__)([^*_]{1,80}?)(?:\*\*|__)\s*:?\s*$/;
const NUMBERED = /^\s*(\d+(?:\.\d+)*)\.?\s+(\S.*?)\s*$/;
const FENCE = /^\s*(```|~~~)/;

export function splitNumber(title: string): { number: string | null; title: string } {
  const m = /^(\d+(?:\.\d+)*)\.?\s+(.+)$/.exec(title.trim());
  if (m) return { number: m[1], title: m[2].trim() };
  return { number: null, title: title.trim() };
}

function stripInline(title: string): string {
  return title.replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
}

function wordCount(s: string): number {
  return s.trim().split(/\s+/).filter(Boolean).length;
}

function isBlank(line: Line | undefined): boolean {
  return !line || line.text.trim() === "";
}

function numberDepth(n: string): number {
  return n.split(".").length;
}

function detectCandidates(lines: Line[]): { candidates: HeadingCandidate[]; mode: "markdown" | "plain" } {
  const inCode: boolean[] = [];
  let fenced = false;
  for (const line of lines) {
    if (FENCE.test(line.text)) {
      inCode.push(true);
      fenced = !fenced;
      continue;
    }
    inCode.push(fenced);
  }

  const md: HeadingCandidate[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (inCode[i]) continue;
    const t = lines[i].text;
    const atx = ATX.exec(t);
    if (atx) {
      const { number, title } = splitNumber(stripInline(atx[2]));
      if (title) md.push({ lineIndex: i, lineSpan: 1, level: atx[1].length, kind: "atx", number, title });
      continue;
    }
    const next = lines[i + 1];
    if (
      next &&
      !inCode[i + 1] &&
      t.trim() !== "" &&
      !LIST_ITEM.test(t) &&
      !t.trim().startsWith("|") &&
      !t.trim().startsWith(">") &&
      (SETEXT_1.test(next.text) || (SETEXT_2.test(next.text) && !next.text.includes("|")))
    ) {
      const { number, title } = splitNumber(stripInline(t));
      md.push({ lineIndex: i, lineSpan: 2, level: SETEXT_1.test(next.text) ? 1 : 2, kind: "setext", number, title });
      i++;
      continue;
    }
  }
  const mode: "markdown" | "plain" = md.length > 0 ? "markdown" : "plain";

  const candidates: HeadingCandidate[] = [...md];
  const taken = new Set<number>();
  for (const c of md) for (let k = 0; k < c.lineSpan; k++) taken.add(c.lineIndex + k);

  for (let i = 0; i < lines.length; i++) {
    if (inCode[i] || taken.has(i)) continue;
    const t = lines[i].text;
    const bold = BOLD_LINE.exec(t);
    if (bold && isBlank(lines[i - 1]) && wordCount(bold[1]) <= 10) {
      const { number, title } = splitNumber(bold[1]);
      candidates.push({ lineIndex: i, lineSpan: 1, level: null, kind: "bold", number, title });
      continue;
    }
    if (mode !== "plain") continue;

    const num = NUMBERED.exec(t);
    if (num) {
      const title = num[2];
      const depth = numberDepth(num[1]);
      const prev = lines[i - 1];
      const nextLine = lines[i + 1];
      const sameDepthNeighbour = (l: Line | undefined) => {
        const m = l ? NUMBERED.exec(l.text) : null;
        return !!m && numberDepth(m[1]) === depth;
      };
      if (
        wordCount(title) <= 12 &&
        title.length <= 90 &&
        !/[.;:,]$/.test(title) &&
        /^[A-Z]/.test(title) &&
        (isBlank(prev) || i === 0) &&
        !sameDepthNeighbour(nextLine) &&
        !sameDepthNeighbour(prev)
      ) {
        candidates.push({ lineIndex: i, lineSpan: 1, level: depth, kind: "numbered", number: num[1], title: title.trim() });
        continue;
      }
    }

    const trimmed = t.trim();
    const letters = trimmed.replace(/[^A-Za-z]/g, "");
    if (
      letters.length >= 3 &&
      letters === letters.toUpperCase() &&
      wordCount(trimmed) <= 10 &&
      trimmed.length <= 70 &&
      !/[.;,]$/.test(trimmed) &&
      (isBlank(lines[i - 1]) || i === 0) &&
      !LIST_ITEM.test(t)
    ) {
      const title = trimmed.replace(/:$/, "");
      candidates.push({ lineIndex: i, lineSpan: 1, level: 1, kind: "caps", number: null, title: toTitleCase(title) });
    }
  }
  candidates.sort((a, b) => a.lineIndex - b.lineIndex);
  return { candidates, mode };
}

function toTitleCase(s: string): string {
  const lower = s.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/** Parse text into a section tree. Offsets refer to `text` exactly as given. */
export function parseSections(text: string): SectionTree {
  const lines = splitLines(text);
  const { candidates, mode } = detectCandidates(lines);

  interface Draft {
    cand: HeadingCandidate;
    level: number;
    start: number;
    bodyStart: number;
  }
  const drafts: Draft[] = [];
  let lastRealLevel = 0;
  for (const c of candidates) {
    let level: number;
    if (c.level === null) level = lastRealLevel + 1;
    else {
      level = c.level;
      lastRealLevel = level;
    }
    const first = lines[c.lineIndex];
    const last = lines[c.lineIndex + c.lineSpan - 1];
    const bodyStart = Math.min(text.length, last.end + 1);
    drafts.push({ cand: c, level, start: first.start, bodyStart });
  }

  const sections: Section[] = [];
  const preambleEnd = drafts.length > 0 ? drafts[0].start : text.length;
  const preambleText = text.slice(0, preambleEnd);
  if (preambleText.trim() !== "") {
    sections.push({
      id: "",
      parentId: null,
      childIds: [],
      number: null,
      title: "Preamble",
      level: 1,
      depth: 0,
      path: ["Preamble"],
      kind: "preamble",
      start: 0,
      bodyStart: 0,
      ownEnd: preambleEnd,
      end: preambleEnd,
      text: preambleText,
      ownText: preambleText,
    });
  }

  const stack: Section[] = [];
  for (let i = 0; i < drafts.length; i++) {
    const d = drafts[i];
    while (stack.length > 0 && stack[stack.length - 1].level >= d.level) stack.pop();
    const parent = stack[stack.length - 1] ?? null;
    const sec: Section = {
      id: "",
      parentId: null,
      childIds: [],
      number: d.cand.number,
      title: d.cand.title,
      level: d.level,
      depth: stack.length,
      path: [...(parent ? parent.path : []), d.cand.title],
      kind: d.cand.kind,
      start: d.start,
      bodyStart: d.bodyStart,
      ownEnd: i + 1 < drafts.length ? drafts[i + 1].start : text.length,
      end: text.length,
      text: "",
      ownText: "",
    };
    sections.push(sec);
    // Remember the parent object; ids are assigned after the tree is complete.
    (sec as Section & { _parent?: Section })._parent = parent ?? undefined;
    stack.push(sec);
  }

  // Section end = start of the next section whose depth <= this depth.
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    if (s.kind === "preamble") continue;
    let end = text.length;
    for (let j = i + 1; j < sections.length; j++) {
      if (sections[j].depth <= s.depth) {
        end = sections[j].start;
        break;
      }
    }
    s.end = end;
    s.ownEnd = Math.min(s.ownEnd, end);
    s.text = text.slice(s.bodyStart, s.end);
    s.ownText = text.slice(s.bodyStart, s.ownEnd);
  }

  // Stable ids from the normalised heading path, with an occurrence counter for duplicates.
  const seen = new Map<string, number>();
  for (const s of sections) {
    const key = s.path.map((p) => p.toLowerCase().replace(/\s+/g, " ").trim()).join(" > ");
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    s.id = `sec_${fnv1a(n === 1 ? key : `${key}#${n}`)}`;
  }
  for (const s of sections) {
    const parent = (s as Section & { _parent?: Section })._parent;
    delete (s as Section & { _parent?: Section })._parent;
    if (parent) {
      s.parentId = parent.id;
      parent.childIds.push(s.id);
    }
  }

  return { sections, byId: new Map(sections.map((s) => [s.id, s])), mode };
}

/** The deepest section whose span contains `offset`. */
export function sectionAt(tree: SectionTree, offset: number): Section | null {
  let best: Section | null = null;
  for (const s of tree.sections) {
    if (offset >= s.start && offset < Math.max(s.end, s.start + 1)) {
      if (!best || s.depth > best.depth || (s.depth === best.depth && s.start > best.start)) best = s;
    }
  }
  return best;
}

/** True when `id` is `ancestorId` or one of its descendants. */
export function isWithin(tree: SectionTree, id: string, ancestorId: string): boolean {
  let cur: Section | undefined = tree.byId.get(id);
  while (cur) {
    if (cur.id === ancestorId) return true;
    cur = cur.parentId ? tree.byId.get(cur.parentId) : undefined;
  }
  return false;
}

/** The tags we wrap prompt material in. Text inside must never open or close one of them (RV8). */
const DELIMITER_TAG = /<(?=[\s\u200b-\u200f\u2060\ufeff]*\/?[\s\u200b-\u200f\u2060\ufeff]*(?:prd|section|user_context|task_list)\b)/gi;

/**
 * Neutralises our own delimiter tags inside user-supplied text: the `<` that would open `<prd>`,
 * `</prd>`, `<section`, `</user_context>` and the like becomes `‹` (U+2039). One character for one, so
 * every offset stays where it was, and quote matching maps `‹` back to `<` (text.ts), so a quote the
 * model copies from the prompt still matches the original PRD.
 */
export function neutraliseDelimiters(text: string): string {
  return text.replace(DELIMITER_TAG, "\u2039");
}

/** Render sections for a prompt: each with its id, path and own text. */
export function renderSectionsForPrompt(tree: SectionTree): string {
  return tree.sections
    .map((s) => {
      const heading = neutraliseDelimiters(`${s.number ? s.number + " " : ""}${s.title}`);
      const body = neutraliseDelimiters(s.ownText.trim());
      return `<section id="${s.id}" path="${escapeAttr(s.path.join(" > "))}">\n${heading}\n${body}\n</section>`;
    })
    .join("\n\n");
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
