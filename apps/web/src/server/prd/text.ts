/**
 * Text helpers shared by the PRD parser, the verifier and the similarity code.
 * Pure functions, no I/O.
 */

/** Characters that commonly differ between a PRD and a model's quotation of it. */
const CHAR_MAP: Record<string, string> = {
  "‘": "'",
  "’": "'",
  "‚": "'",
  "‛": "'",
  "′": "'",
  "´": "'",
  "`": "'",
  "“": '"',
  "”": '"',
  "„": '"',
  "″": '"',
  "«": '"',
  "»": '"',
  "‐": "-",
  "‑": "-",
  "‒": "-",
  "–": "-",
  "—": "-",
  "―": "-",
  "−": "-",
  "…": "...",
  // sections.ts neutraliseDelimiters writes this for a "<" that would open or close one of our prompt tags.
  "\u2039": "<",
  " ": " ",
  " ": " ",
  " ": " ",
  "​": "",
  "﻿": "",
};

/** Markdown emphasis characters dropped before matching (models often omit them). */
const DROP = new Set(["*", "_"]);

export interface NormalisedText {
  /** Normalised string: lower case, straight quotes, ASCII dashes, single spaces, no emphasis marks. */
  norm: string;
  /** map[i] = index in the original string of norm[i]. Has one extra entry for the end. */
  map: number[];
}

function isSpace(ch: string): boolean {
  return ch === " " || ch === "\n" || ch === "\t" || ch === "\r" || ch === "\f" || ch === "\v";
}

/**
 * Normalise text for quote matching and keep a map back to original offsets.
 * Whitespace runs collapse to one space; quotes and dashes are unified; case is folded.
 */
export function normaliseWithMap(text: string): NormalisedText {
  const out: string[] = [];
  const map: number[] = [];
  let lastWasSpace = true; // suppress leading space
  for (let i = 0; i < text.length; i++) {
    const raw = text[i];
    if (DROP.has(raw)) continue;
    let rep = CHAR_MAP[raw] ?? raw;
    if (rep.length === 1 && rep.charCodeAt(0) > 127) rep = rep.normalize("NFKC");
    rep = rep.toLowerCase();
    for (const ch of rep) {
      if (isSpace(ch)) {
        if (lastWasSpace) continue;
        out.push(" ");
        map.push(i);
        lastWasSpace = true;
      } else {
        out.push(ch);
        map.push(i);
        lastWasSpace = false;
      }
    }
  }
  if (out.length > 0 && out[out.length - 1] === " ") {
    out.pop();
    map.pop();
  }
  map.push(text.length);
  return { norm: out.join(""), map };
}

export function normalise(text: string): string {
  return normaliseWithMap(text).norm;
}

/** Strip wrapping quotes, list markers and trailing punctuation/ellipsis a model may add to a quote. */
export function cleanQuote(quote: string): string {
  let q = quote.trim();
  q = q.replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim();
  q = q.replace(/^(?:[-*+•]|\d+(?:\.\d+)*[.)]?|[a-z][.)])\s+/, "");
  q = q.replace(/^(?:\.\.\.|…)\s*/, "").replace(/\s*(?:\.\.\.|…)$/, "");
  q = q.replace(/[.;:,]+$/, "");
  return q.trim();
}

export interface Span {
  start: number;
  end: number;
}

/**
 * Find a quote in the source text after normalisation. Returns original-text offsets or null.
 * Quotes with an ellipsis in the middle are matched fragment by fragment, in order, within a window.
 */
export function findQuote(source: string | NormalisedText, quote: string): Span | null {
  const src = typeof source === "string" ? normaliseWithMap(source) : source;
  const q = normalise(cleanQuote(quote));
  if (q.length < 3) return null;
  const idx = src.norm.indexOf(q);
  if (idx >= 0) return { start: src.map[idx], end: src.map[idx + q.length - 1] + 1 };

  if (q.includes("...")) {
    const parts = q
      .split("...")
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    if (parts.length < 2 || parts.some((p) => p.length < 12)) return null;
    let searchFrom = 0;
    let first = -1;
    let lastEnd = -1;
    for (const part of parts) {
      const at = src.norm.indexOf(part, searchFrom);
      if (at < 0) return null;
      if (first >= 0 && at - lastEnd > 600) return null;
      if (first < 0) first = at;
      lastEnd = at + part.length;
      searchFrom = lastEnd;
    }
    return { start: src.map[first], end: src.map[lastEnd - 1] + 1 };
  }
  return null;
}

const ABBREVIATIONS = new Set(["e.g", "i.e", "etc", "vs", "dr", "mr", "mrs", "ms", "approx", "incl", "no", "fig", "cf"]);

/** Split a passage into sentences with offsets relative to `offset`. */
export function splitSentences(text: string, offset = 0): Array<Span & { text: string }> {
  const out: Array<Span & { text: string }> = [];
  let start = 0;
  const push = (end: number) => {
    let s = start;
    let e = end;
    while (s < e && isSpace(text[s])) s++;
    while (e > s && isSpace(text[e - 1])) e--;
    if (e > s) out.push({ start: offset + s, end: offset + e, text: text.slice(s, e) });
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== "." && ch !== "!" && ch !== "?") continue;
    // Consume closing punctuation/quotes.
    let j = i + 1;
    while (j < text.length && (text[j] === '"' || text[j] === "'" || text[j] === ")" || text[j] === "”")) j++;
    if (j < text.length && !isSpace(text[j])) continue;
    // Next non-space character.
    let k = j;
    while (k < text.length && isSpace(text[k])) k++;
    if (k < text.length) {
      const next = text[k];
      const startsSentence = /[A-Z0-9"'(“]/.test(next);
      if (!startsSentence) continue;
    }
    if (ch === ".") {
      const before = text.slice(Math.max(0, i - 6), i);
      const word = (before.match(/([A-Za-z.]+)$/)?.[1] ?? "").toLowerCase();
      if (ABBREVIATIONS.has(word) || /^[a-z]$/.test(word)) continue;
      if (/\d$/.test(before) && k < text.length && /\d/.test(text[k])) continue; // 4.1.2
    }
    push(j);
    start = j;
  }
  push(text.length);
  return out;
}

const STOPWORDS = new Set(
  (
    "a an the and or but if then else of to in on at by for with from as is are was were be been being it its this that " +
    "these those there their they them we our us you your he she his her i me my can could will would shall should must may " +
    "might do does did done not no so than too very just also into over under about via per each any all some such only own " +
    "same other more most less least which who whom what when where why how able need needs needed have has had let lets get " +
    "gets e g ie eg etc"
  ).split(" "),
);

/** Light suffix stripping, deterministic and good enough for lexical matching. */
export function stem(word: string): string {
  let w = word;
  if (w.length > 5 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 6 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 5 && w.endsWith("ed")) w = w.slice(0, -2);
  else if (w.length > 4 && /(?:ss|sh|ch|x)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us")) w = w.slice(0, -1);
  if (w.length > 6 && w.endsWith("ly")) w = w.slice(0, -2);
  if (w.length > 4 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

/** Lower-case word tokens, stop words removed, stemmed. */
export function tokenize(text: string): string[] {
  const cleaned = text.toLowerCase().replace(/[^a-z0-9À-ɏ]+/g, " ");
  const out: string[] = [];
  for (const raw of cleaned.split(" ")) {
    if (raw.length < 2 && !/^\d$/.test(raw)) continue;
    if (STOPWORDS.has(raw)) continue;
    out.push(stem(raw));
  }
  return out;
}

/** Deterministic 32-bit FNV-1a hash rendered in base 36. */
export function fnv1a(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};

function iso(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Find explicit calendar dates (with a year) in text, returned as ISO dates in order of appearance. */
export function findDates(text: string): Array<{ iso: string; index: number; raw: string }> {
  const out: Array<{ iso: string; index: number; raw: string }> = [];
  const month = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
  const patterns: Array<[RegExp, (m: RegExpExecArray) => string | null]> = [
    [/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m) => iso(+m[1], +m[2], +m[3])],
    [new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${month}\\.?,?\\s+(\\d{4})\\b`, "gi"), (m) => iso(+m[3], MONTHS[m[2].toLowerCase()], +m[1])],
    [new RegExp(`\\b${month}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, "gi"), (m) => iso(+m[3], MONTHS[m[1].toLowerCase()], +m[2])],
  ];
  for (const [re, conv] of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const v = conv(m);
      if (v) out.push({ iso: v, index: m.index, raw: m[0] });
    }
  }
  out.sort((a, b) => a.index - b.index);
  return out;
}
