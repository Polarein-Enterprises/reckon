/**
 * Rule-based planner: the fallback when no Anthropic API key is configured.
 *
 * - Work sections become milestones (or epics, when the PRD has its own milestones/rollout section).
 * - List items, requirement-table rows and "must/should/shall" sentences become tasks,
 *   each citing its exact source passage (an exact slice of the PRD text).
 * - Sections such as Overview, Goals, Non-goals and Success metrics produce no tasks.
 * - Ambiguous wording ("TBD", "maybe", "?", "etc.") and open-question sections become questions.
 * Sizes, points and confidence are left empty: the rule planner does not estimate.
 */
import type { PlanDraft, PlanEpic, PlanMilestone, PlanQuestion, PlanTask } from "./plan-schema";
import type { Section, SectionTree } from "./sections";
import { findDates, splitSentences } from "./text";
import { suggestCategory } from "../services/category-defaults";

export interface PrdDoc {
  text: string;
  tree: SectionTree;
}

export type SectionRole = "work" | "non_work" | "non_goals" | "questions" | "milestones" | "acceptance";

const ROLE_PATTERNS: Array<[SectionRole, RegExp]> = [
  ["non_goals", /^(non-?goals|out of scope|not in (scope|v\d+|this release|the first release|mvp)|won'?t (do|have)|exclusions|not included|later|future work|future)$/],
  ["questions", /^(open (questions|issues|stuff|items|points)|questions|unknowns|unresolved( questions)?|tbd|to be decided)$/],
  ["milestones", /^(milestones?|phases?|timeline|roadmap|release plan|rollout( plan)?|launch plan|schedule|delivery plan|key dates)$/],
  ["acceptance", /^(acceptance criteria|acceptance tests?|definition of done|ac\b.*)$/],
  [
    "non_work",
    /^(preamble|overview|summary|executive summary|tl;?dr|background|context|introduction|problem( statement)?|motivation|why|goals?( and non-?goals)?|objectives|users|target users|user personas?|personas?|audience|stakeholders|success (metrics|criteria|measures)|metrics|kpis?|glossary|definitions|appendix( [a-z0-9]+)?|references|risks?( and mitigations)?|faq|assumptions|status|document (history|status)|change ?log|revision history|sign-?off|approvers)$/,
  ],
];

export function ownRole(section: Section): SectionRole {
  const t = section.title
    .toLowerCase()
    .replace(/[:.]$/, "")
    .replace(/\s+/g, " ")
    .trim();
  for (const [role, re] of ROLE_PATTERNS) if (re.test(t)) return role;
  return "work";
}

/** A section inherits a non-work role from its nearest ancestor that has one. */
export function sectionRole(tree: SectionTree, section: Section): SectionRole {
  let cur: Section | undefined = section;
  while (cur) {
    const r = ownRole(cur);
    if (r !== "work") return r;
    cur = cur.parentId ? tree.byId.get(cur.parentId) : undefined;
  }
  return "work";
}

/* ---------------- item extraction ---------------- */

interface Item {
  kind: "list" | "row" | "sentence";
  /** Span of the item's content (marker excluded) in the PRD text. */
  start: number;
  end: number;
  indent: number;
  /** Requirement id from a table id column or a requirement number prefix ("FR-1", "4.2.1"). */
  ref: string | null;
  sectionId: string;
}

interface Line {
  text: string;
  start: number;
  end: number;
}

function linesIn(text: string, start: number, end: number): Line[] {
  const out: Line[] = [];
  let s = start;
  for (let i = start; i <= end; i++) {
    if (i === end || text[i] === "\n") {
      out.push({ text: text.slice(s, i), start: s, end: i });
      s = i + 1;
    }
  }
  return out;
}

const LIST_RE = /^(\s*)([-*+•]|\d+[.)]|\d+(?:\.\d+)+\.?|[a-z][.)])\s+/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const REQ_HEADER = /requirement|feature|story|description|task|deliverable|capability|^need/i;
const ID_HEADER = /^(id|#|ref|req(uirement)? ?id|key|no\.?)$/i;
const MODAL = /\b(must|shall|should|needs? to|has to|is required to|are required to)\b/i;
const AMBIGUOUS =
  /\b(tbd|tbc|to be (decided|determined|confirmed|agreed|defined)|maybe|perhaps|possibly|probably|not sure|unclear|undecided|etc\b|and so on|and\/or|as needed|as appropriate|if possible|or similar)|\?/i;

function trimSpan(text: string, start: number, end: number): [number, number] {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(text[s])) s++;
  while (e > s && /\s/.test(text[e - 1])) e--;
  return [s, e];
}

function tableCells(line: Line): Array<[number, number]> {
  const cells: Array<[number, number]> = [];
  const t = line.text;
  const i = t.indexOf("|");
  if (i < 0) return cells;
  let cellStart = i + 1;
  for (let j = i + 1; j <= t.length; j++) {
    if (j === t.length || t[j] === "|") {
      if (j === t.length && t.slice(cellStart).trim() === "") break;
      cells.push(trimSpan(line.text, cellStart, j).map((x) => x + line.start) as [number, number]);
      cellStart = j + 1;
    }
  }
  return cells;
}

/** Extract list items, requirement-table rows and modal sentences from [start, end). */
function extractItems(
  text: string,
  start: number,
  end: number,
  sectionId: string,
): { items: Item[]; paragraphs: Array<[number, number]>; otherRows: Array<[number, number]> } {
  const items: Item[] = [];
  const paragraphs: Array<[number, number]> = [];
  const otherRows: Array<[number, number]> = [];
  const lines = linesIn(text, start, end);
  let i = 0;
  let fenced = false;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line.text)) {
      fenced = !fenced;
      i++;
      continue;
    }
    if (fenced || line.text.trim() === "") {
      i++;
      continue;
    }
    if (line.text.trim().startsWith("|")) {
      const block: Line[] = [];
      while (i < lines.length && lines[i].text.trim().startsWith("|")) block.push(lines[i++]);
      const hasHeader = block.length >= 2 && TABLE_SEP.test(block[1].text);
      const header = hasHeader ? tableCells(block[0]).map(([s, e]) => text.slice(s, e)) : [];
      const reqCol = header.findIndex((h) => REQ_HEADER.test(h));
      if (reqCol < 0) {
        for (const row of block) if (!TABLE_SEP.test(row.text)) otherRows.push([row.start, row.end]);
        continue;
      }
      const idCol = header.findIndex((h) => ID_HEADER.test(h.trim()));
      const prioCol = header.findIndex((h) => /priority|moscow/i.test(h));
      for (const row of block.slice(2)) {
        const cells = tableCells(row);
        const cell = cells[reqCol];
        if (!cell || cell[1] <= cell[0]) continue;
        if (prioCol >= 0 && cells[prioCol] && /won'?t/i.test(text.slice(cells[prioCol][0], cells[prioCol][1]))) continue;
        const ref = idCol >= 0 && cells[idCol] ? text.slice(cells[idCol][0], cells[idCol][1]).trim() || null : null;
        items.push({ kind: "row", start: cell[0], end: cell[1], indent: 0, ref, sectionId });
      }
      continue;
    }
    const lm = LIST_RE.exec(line.text);
    if (lm) {
      const indent = lm[1].replace(/\t/g, "    ").length;
      const contentStart = line.start + lm[0].length;
      let contentEnd = line.end;
      i++;
      while (i < lines.length) {
        const next = lines[i];
        if (next.text.trim() === "" || LIST_RE.test(next.text) || next.text.trim().startsWith("|")) break;
        contentEnd = next.end;
        i++;
      }
      const [s, e] = trimSpan(text, contentStart, contentEnd);
      const marker = lm[2];
      const ref = /^\d+(?:\.\d+)+\.?$/.test(marker) ? marker.replace(/\.$/, "") : null;
      if (e > s) items.push({ kind: "list", start: s, end: e, indent, ref, sectionId });
      continue;
    }
    // Paragraph: until blank line, list item or table.
    const pStart = line.start;
    let pEnd = line.end;
    i++;
    while (i < lines.length) {
      const next = lines[i];
      if (next.text.trim() === "" || LIST_RE.test(next.text) || next.text.trim().startsWith("|")) break;
      pEnd = next.end;
      i++;
    }
    paragraphs.push([pStart, pEnd]);
    for (const s of splitSentences(text.slice(pStart, pEnd), pStart)) {
      if (MODAL.test(s.text) && !s.text.trim().endsWith("?")) {
        items.push({ kind: "sentence", start: s.start, end: s.end, indent: 0, ref: null, sectionId });
      }
    }
  }
  return { items, paragraphs, otherRows };
}

/**
 * A list item is a question, not a task, when it opens with a question: the text before the
 * first "?" has no sentence or clause break ("weekly summary? not sure anyone wants this").
 */
export function isQuestionItem(content: string): boolean {
  const q = content.indexOf("?");
  if (q < 0) return false;
  const before = content.slice(0, q);
  return !/[.:;]\s|\s[\u2013\u2014-]\s/.test(before);
}

/* ---------------- titles and quotes ---------------- */

const MAX_QUOTE = 300;

function quoteSpan(text: string, start: number, end: number): [number, number] {
  if (end - start <= MAX_QUOTE) return [start, end];
  const first = splitSentences(text.slice(start, end), start)[0];
  if (first && first.end - first.start <= MAX_QUOTE) return [first.start, first.end];
  let cut = start + MAX_QUOTE;
  while (cut > start + 40 && !/\s/.test(text[cut])) cut--;
  return trimSpan(text, start, cut);
}

export function makeTitle(raw: string): string {
  let t = raw.replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
  t = t.replace(/^[A-Z]{1,5}-\d+[:.]?\s+/, "").replace(/^\d+(?:\.\d+)+\.?\s+/, "");
  const first = splitSentences(t)[0]?.text ?? t;
  t = first.replace(/[.;:,]+$/, "").trim();
  const modal = /^((?:[\w'-]+\s+){0,3}?[\w'-]+)\s+(?:must|should|shall|will|can|needs? to|has to)\s+(?:be able to\s+)?/i.exec(t);
  if (modal && !/^(not|be)\b/i.test(t.slice(modal[0].length)) && !/^(it|this|there)$/i.test(modal[1])) {
    const rest = t.slice(modal[0].length);
    if (rest.split(" ").length >= 2) t = rest;
  }
  if (t.length > 90) {
    let cut = 90;
    while (cut > 40 && t[cut] !== " ") cut--;
    t = t.slice(0, cut).replace(/[,;:(\s-]+$/, "") + "…";
  }
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function milestoneTitle(raw: string): string {
  let t = raw.replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
  const cut = t.search(/\s[\u2014\u2013-]\s|[:,]\s|\s\(/);
  if (cut > 0) t = t.slice(0, cut);
  return makeTitle(t);
}

/* ---------------- planner ---------------- */

interface Group {
  section: Section;
  ownOnly: boolean;
}

function children(tree: SectionTree, s: Section): Section[] {
  return s.childIds.map((id) => tree.byId.get(id)).filter((c): c is Section => c !== undefined);
}

function hasOwnItems(doc: PrdDoc, s: Section): boolean {
  const { items } = extractItems(doc.text, s.bodyStart, s.ownEnd, s.id);
  return items.length > 0;
}

/** Choose the sections that become milestones (or epics when the PRD defines its own milestones). */
export function workGroups(doc: PrdDoc): Group[] {
  const { tree } = doc;
  const roots = tree.sections.filter((s) => s.depth === 0 && s.kind !== "preamble");
  const groups: Group[] = [];
  let tops = roots;
  if (roots.length === 1 && roots[0].childIds.length > 0) {
    if (sectionRole(tree, roots[0]) === "work" && hasOwnItems(doc, roots[0])) groups.push({ section: roots[0], ownOnly: true });
    tops = children(tree, roots[0]);
  }
  let queue = tops.filter((s) => sectionRole(tree, s) === "work");
  // A work section with no items of its own and work children is a container: use its children.
  let changed = true;
  while (changed) {
    changed = false;
    const next: Section[] = [];
    for (const s of queue) {
      const kids = children(tree, s).filter((c) => sectionRole(tree, c) === "work");
      if (kids.length > 0 && !hasOwnItems(doc, s)) {
        next.push(...kids);
        changed = true;
      } else next.push(s);
    }
    queue = next;
  }
  for (const s of queue) groups.push({ section: s, ownOnly: false });
  return groups;
}

function sectionsInGroup(tree: SectionTree, g: Group): Section[] {
  if (g.ownOnly) return [g.section];
  const out: Section[] = [];
  const walk = (s: Section) => {
    if (sectionRole(tree, s) !== "work") return;
    out.push(s);
    for (const c of children(tree, s)) walk(c);
  };
  walk(g.section);
  return out;
}

export function buildRulePlan(doc: PrdDoc): PlanDraft {
  const { text, tree } = doc;
  let taskN = 0;
  let epicN = 0;
  let qN = 0;
  const warnings: string[] = [];
  const questions: PlanQuestion[] = [];
  const questionSpans = new Set<string>();
  const tasksByRef = new Map<string, PlanTask>();

  const addQuestion = (start: number, end: number, sectionId: string, question: string, reason: string) => {
    const key = `${start}:${end}`;
    if (questionSpans.has(key)) return;
    for (const k of questionSpans) {
      const [s, e] = k.split(":").map(Number);
      if (start < e && s < end) return; // overlapping span already asked
    }
    questionSpans.add(key);
    const [qs, qe] = quoteSpan(text, start, end);
    questions.push({ key: `q${++qN}`, question, reason, source_section_id: sectionId, source_quote: text.slice(qs, qe) });
  };

  const clean = (t: string) => t.replace(/\*\*|__/g, "").replace(/\s+/g, " ").trim();

  const scanAmbiguity = (start: number, end: number, sectionId: string) => {
    for (const s of splitSentences(text.slice(start, end), start)) {
      const m = AMBIGUOUS.exec(s.text);
      if (!m) continue;
      const sentence = clean(s.text);
      if (sentence.endsWith("?")) addQuestion(s.start, s.end, sectionId, sentence, "Open question in the PRD");
      else addQuestion(s.start, s.end, sectionId, `Needs a decision: "${sentence}"`, `The PRD says "${m[0]}" here`);
    }
  };

  // 1. Questions: open-question sections, question-style list items, and ambiguous wording
  //    anywhere except non-goals.
  for (const s of tree.sections) {
    const role = sectionRole(tree, s);
    if (role === "non_goals") continue;
    const { items, paragraphs, otherRows } = extractItems(text, s.bodyStart, s.ownEnd, s.id);
    if (role === "questions") {
      for (const it of items) {
        if (it.indent > 0) continue;
        addQuestion(it.start, it.end, s.id, clean(text.slice(it.start, it.end)), "Listed as an open question in the PRD");
      }
      for (const [ps, pe] of paragraphs) {
        for (const sen of splitSentences(text.slice(ps, pe), ps)) {
          if (sen.text.trim().endsWith("?")) addQuestion(sen.start, sen.end, s.id, clean(sen.text), "Listed as an open question in the PRD");
        }
      }
      continue;
    }
    for (const it of items) {
      const content = text.slice(it.start, it.end);
      if (it.kind === "list" && isQuestionItem(content)) addQuestion(it.start, it.end, s.id, clean(content), "Open question in the PRD");
      else scanAmbiguity(it.start, it.end, s.id);
    }
    for (const [ps, pe] of paragraphs) scanAmbiguity(ps, pe, s.id);
    for (const [rs, re] of otherRows) scanAmbiguity(rs, re, s.id);
  }

  /** Turn the items of one section into tasks (nested list items become acceptance criteria). */
  const tasksFromSection = (s: Section): PlanTask[] => {
    const { items } = extractItems(text, s.bodyStart, s.ownEnd, s.id);
    const out: PlanTask[] = [];
    const parents: Array<{ indent: number; task: PlanTask | null }> = [];
    for (const it of items) {
      const content = text.slice(it.start, it.end);
      if (it.kind === "list") {
        while (parents.length > 0 && parents[parents.length - 1].indent >= it.indent) parents.pop();
        const parent = parents[parents.length - 1];
        if (parent) {
          if (parent.task) parent.task.acceptance_criteria.push(clean(content));
          parents.push({ indent: it.indent, task: null });
          continue;
        }
        if (isQuestionItem(content)) {
          parents.push({ indent: it.indent, task: null });
          continue;
        }
      }
      const [qs, qe] = quoteSpan(text, it.start, it.end);
      const task: PlanTask = {
        key: `t${++taskN}`,
        title: makeTitle(content),
        description: clean(content),
        acceptance_criteria: [],
        size: null,
        points: null,
        confidence: null,
        category: suggestCategory(content),
        depends_on: [],
        suggested_start: null,
        suggested_due: null,
        source_section_id: s.id,
        source_quote: text.slice(qs, qe),
      };
      out.push(task);
      if (it.ref) tasksByRef.set(it.ref.toUpperCase(), task);
      if (it.kind === "list") parents.push({ indent: it.indent, task });
    }
    return out;
  };

  // 2. Work groups and their tasks.
  const groups = workGroups(doc);
  const epicsForGroup = (g: Group): PlanEpic[] => {
    const secs = sectionsInGroup(tree, g);
    const epics: PlanEpic[] = [];
    const own = tasksFromSection(g.section);
    const childEpics: PlanEpic[] = [];
    for (const s of secs) {
      if (s.id === g.section.id) continue;
      // Tasks of deeper sections go to the epic of their top-level child within the group.
      let top: Section = s;
      for (let p = top.parentId; p && p !== g.section.id; p = top.parentId) {
        const parent = tree.byId.get(p);
        if (!parent) break;
        top = parent;
      }
      let epic = childEpics.find((e) => e.source_section_id === top.id);
      if (!epic) {
        epic = { key: "", title: top.title, source_section_id: top.id, tasks: [] };
        childEpics.push(epic);
      }
      epic.tasks.push(...tasksFromSection(s));
    }
    if (own.length > 0) epics.push({ key: "", title: g.section.title, source_section_id: g.section.id, tasks: own });
    epics.push(...childEpics.filter((e) => e.tasks.length > 0));
    for (const e of epics) e.key = `e${++epicN}`;
    return epics;
  };

  const groupEpics = groups.map((g) => ({ group: g, epics: epicsForGroup(g) })).filter((x) => x.epics.length > 0);

  // 3. Milestones: from the PRD's own milestone section if it has one, else one per work group.
  const msSection = tree.sections.find((s) => ownRole(s) === "milestones");
  const declared = msSection ? declaredMilestones(text, msSection) : [];
  let milestones: PlanMilestone[];
  if (declared.length > 0 && msSection) {
    milestones = declared.map((d, i) => ({
      key: `m${i + 1}`,
      title: d.title,
      source_section_id: msSection.id,
      suggested_due: d.due,
      epics: [],
    }));
    for (const { group, epics } of groupEpics) {
      const idx = assignMilestone(group.section, declared);
      milestones[idx].epics.push(...epics);
    }
  } else {
    milestones = groupEpics.map(({ group, epics }, i) => ({
      key: `m${i + 1}`,
      title: group.section.title,
      source_section_id: group.section.id,
      suggested_due: null,
      epics: mergeSingleEpic(epics, group.section),
    }));
  }

  // 4. Acceptance-criteria sections attach to the task they reference.
  for (const s of tree.sections) {
    if (sectionRole(tree, s) !== "acceptance") continue;
    const ref = /\b([A-Z]{1,5}-\d+)\b/.exec(s.title)?.[1] ?? /\b(\d+(?:\.\d+)+)\b/.exec(s.title)?.[1] ?? null;
    const { items } = extractItems(text, s.bodyStart, s.ownEnd, s.id);
    if (items.length === 0) continue;
    const task = ref ? tasksByRef.get(ref.toUpperCase()) : undefined;
    if (!task) {
      warnings.push(`Acceptance criteria under "${s.title}" could not be matched to a task.`);
      continue;
    }
    for (const it of items) task.acceptance_criteria.push(text.slice(it.start, it.end).replace(/\s+/g, " ").trim());
  }

  return { generator: "rules", model: null, milestones, questions, warnings };
}

function mergeSingleEpic(epics: PlanEpic[], section: Section): PlanEpic[] {
  if (epics.length <= 1) return epics.map((e) => ({ ...e, title: e.title || section.title }));
  return epics;
}

interface DeclaredMilestone {
  title: string;
  due: string | null;
  raw: string;
}

/** Milestones listed in the PRD's own milestone/rollout section: list items, table rows or sub-headings. */
export function declaredMilestones(text: string, section: Section): DeclaredMilestone[] {
  const out: DeclaredMilestone[] = [];
  const lines = linesIn(text, section.bodyStart, section.end);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.text.trim().startsWith("|")) {
      const block: Line[] = [];
      while (i < lines.length && lines[i].text.trim().startsWith("|")) block.push(lines[i++]);
      i--;
      const hasHeader = block.length >= 2 && TABLE_SEP.test(block[1].text);
      const header = hasHeader ? tableCells(block[0]).map(([s, e]) => text.slice(s, e)) : [];
      let col = header.findIndex((h) => /milestone|phase|name|stage|release/i.test(h));
      if (col < 0) col = 0;
      for (const row of block.slice(hasHeader ? 2 : 0)) {
        const cells = tableCells(row);
        const cell = cells[col];
        if (!cell) continue;
        const rawRow = text.slice(row.start, row.end);
        out.push({ title: milestoneTitle(text.slice(cell[0], cell[1])), due: findDates(rawRow)[0]?.iso ?? null, raw: rawRow });
      }
      continue;
    }
    const lm = LIST_RE.exec(line.text);
    if (lm && lm[1].length === 0) {
      const raw = text.slice(line.start + lm[0].length, line.end);
      out.push({ title: milestoneTitle(raw), due: findDates(raw)[0]?.iso ?? null, raw });
    }
  }
  return out.filter((m) => m.title.length > 0);
}

/** Pick the milestone that mentions a group's section number or title; default to the first. */
function assignMilestone(section: Section, declared: DeclaredMilestone[]): number {
  const title = section.title.toLowerCase();
  const tokensOf = (raw: string): string[] => raw.match(/\d+(?:\.\d+)*/g) ?? [];
  for (let i = 0; i < declared.length; i++) {
    const raw = declared[i].raw;
    if (section.number && tokensOf(raw).includes(section.number)) return i;
    if (title.length >= 4 && raw.toLowerCase().includes(title)) return i;
  }
  const number = section.number;
  if (number) {
    for (let i = 0; i < declared.length; i++) {
      if (tokensOf(declared[i].raw).some((t) => number.startsWith(t + "."))) return i;
    }
  }
  return 0;
}
