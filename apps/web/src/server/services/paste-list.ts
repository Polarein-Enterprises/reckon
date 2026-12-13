/**
 * Paste-a-list parsing (pure; no I/O). One task per line.
 *
 * Accepted syntax, per line:
 *   - leading bullets or numbering are stripped: `- `, `* `, `+ `, `• `, `1. `, `1) `, `(1) `, `a) `
 *   - markdown checkboxes: `[ ] title` (todo) and `[x] title` (done)
 *   - trailing shorthand, up to one of each kind, in any order:
 *       points  `[3]`, `[2.5]`, `[3 pts]`, `[3 points]`, `[3p]`
 *       size    `(M)` or `[M]` where size is XS, S, M, L or XL (any letter case)
 *   - indentation (2+ spaces or a tab) under a line makes the line a subtask of the nearest
 *     less-indented line above it
 *   - blank lines and markdown headings (`# ...`) are skipped
 *
 * Example:  `- [x] Write launch post (S)`  ->  done task "Write launch post", size S
 *           `2) Migrate blog posts [8]`   ->  task "Migrate blog posts", 8 points
 */
export const MAX_PASTED_TASKS = 500;
export const MAX_TITLE_LENGTH = 300;

export type PastedSize = "XS" | "S" | "M" | "L" | "XL";

export interface ParsedTaskLine {
  /** 1-based line number in the pasted text. */
  line: number;
  title: string;
  estimatePoints: number | null;
  size: PastedSize | null;
  /** "done" when the line had a checked checkbox, otherwise null (caller's default applies). */
  status: "done" | null;
  /** Index into `items` of the parent line, or null. */
  parentIndex: number | null;
}

export interface SkippedLine {
  line: number;
  text: string;
  reason: string;
}

export interface ParsedTaskList {
  items: ParsedTaskLine[];
  skipped: SkippedLine[];
}

const BULLET = /^(?:[-*+•▪◦–—]|\d{1,4}[.)]|\(\d{1,4}\)|[A-Za-z][.)])\s+/;
const CHECKBOX = /^\[([ xX])\]\s+/;
const POINTS_TAIL = /\s*\[\s*(\d+(?:\.\d{1,2})?)\s*(?:pts?|points?|p)?\s*\]\s*$/i;
const SIZE_TAIL = /\s*(?:\(\s*(XS|S|M|L|XL)\s*\)|\[\s*(XS|S|M|L|XL)\s*\])\s*$/i;

function indentWidth(raw: string): number {
  let w = 0;
  for (const ch of raw) {
    if (ch === " ") w += 1;
    else if (ch === "\t") w += 4;
    else break;
  }
  return w;
}

export function parseTaskList(text: string): ParsedTaskList {
  const items: ParsedTaskLine[] = [];
  const skipped: SkippedLine[] = [];
  const stack: { indent: number; index: number }[] = [];

  text.split(/\r\n|\r|\n/).forEach((raw, i) => {
    const line = i + 1;
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (/^#{1,6}\s/.test(trimmed)) {
      skipped.push({ line, text: trimmed, reason: "Heading, not a task" });
      return;
    }

    let body = trimmed;
    let status: "done" | null = null;
    body = body.replace(BULLET, "");
    const box = CHECKBOX.exec(body);
    if (box) {
      status = box[1] === " " ? null : "done";
      body = body.slice(box[0].length);
    }

    let estimatePoints: number | null = null;
    let size: PastedSize | null = null;
    for (let pass = 0; pass < 2; pass++) {
      const sz = SIZE_TAIL.exec(body);
      if (sz && size === null) {
        size = (sz[1] ?? sz[2]).toUpperCase() as PastedSize;
        body = body.slice(0, sz.index);
        continue;
      }
      const pt = POINTS_TAIL.exec(body);
      if (pt && estimatePoints === null) {
        estimatePoints = Number(pt[1]);
        body = body.slice(0, pt.index);
        continue;
      }
      break;
    }

    const title = body.replace(/\s+/g, " ").trim();
    if (!title) {
      skipped.push({ line, text: trimmed, reason: "No title left after removing the bullet and shorthand" });
      return;
    }
    if (title.length > MAX_TITLE_LENGTH) {
      skipped.push({ line, text: trimmed.slice(0, 80), reason: `Title is longer than ${MAX_TITLE_LENGTH} characters` });
      return;
    }

    const indent = indentWidth(raw);
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const parentIndex = stack.length ? stack[stack.length - 1].index : null;
    items.push({ line, title, estimatePoints, size, status, parentIndex });
    stack.push({ indent, index: items.length - 1 });
  });

  return { items, skipped };
}
