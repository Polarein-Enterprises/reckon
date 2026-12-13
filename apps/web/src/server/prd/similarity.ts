/**
 * Lexical similarity for PRD traceability and duplicate-task detection. Runs offline, no API calls.
 *
 * Methods (compared in eval/run.ts):
 * - "jaccard": token-set overlap. The baseline.
 * - "tfidf": TF-IDF cosine on stemmed word tokens.
 * - "tfidf_char": TF-IDF cosine on stemmed words plus character trigrams of each word
 *   (catches "sign-in" vs "signin", "SSO" vs "single sign-on" does not match either way).
 * - "bm25": Okapi BM25 for ranking sections; scores are not bounded, so no abstention threshold.
 */
import { tokenize } from "./text";

export type SimilarityMethod = "jaccard" | "tfidf" | "tfidf_char" | "bm25";

export type SparseVector = Map<string, number>;

/**
 * Thresholds picked by leave-one-document-out cross-validation on the evaluation set
 * (see eval/run.ts and MODEL_CARD.md). Re-run the eval before changing them.
 */
export const TRACE_METHOD: Exclude<SimilarityMethod, "bm25"> = "tfidf";
export const TRACE_THRESHOLD = 0.16;
export const DUPLICATE_METHOD: Exclude<SimilarityMethod, "bm25"> = "tfidf_char";
export const DUPLICATE_THRESHOLD = 0.25;

export function features(text: string, method: SimilarityMethod): string[] {
  const words = tokenize(text);
  if (method !== "tfidf_char") return words;
  const out = [...words];
  for (const w of words) {
    const padded = `#${w}#`;
    if (padded.length <= 4) {
      out.push(`c:${padded}`);
      continue;
    }
    for (let i = 0; i + 3 <= padded.length; i++) out.push(`c:${padded.slice(i, i + 3)}`);
  }
  return out;
}

function counts(tokens: string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of tokens) m.set(t, (m.get(t) ?? 0) + 1);
  return m;
}

export interface Vectorizer {
  method: SimilarityMethod;
  vector(text: string): SparseVector;
}

/** Fit IDF on a corpus (e.g. the project's PRD sections plus existing task titles). */
export function fitVectorizer(corpus: string[], method: Exclude<SimilarityMethod, "bm25"> = "tfidf"): Vectorizer {
  const df = new Map<string, number>();
  for (const doc of corpus) for (const t of new Set(features(doc, method))) df.set(t, (df.get(t) ?? 0) + 1);
  const n = corpus.length;
  const idf = (t: string) => Math.log((1 + n) / (1 + (df.get(t) ?? 0))) + 1;
  return {
    method,
    vector(text: string): SparseVector {
      const tokens = features(text, method);
      const v: SparseVector = new Map();
      if (method === "jaccard") {
        for (const t of new Set(tokens)) v.set(t, 1);
        return v;
      }
      let norm = 0;
      for (const [t, c] of counts(tokens)) {
        const w = (1 + Math.log(c)) * idf(t);
        v.set(t, w);
        norm += w * w;
      }
      norm = Math.sqrt(norm);
      if (norm > 0) for (const [t, w] of v) v.set(t, w / norm);
      return v;
    },
  };
}

export function cosine(a: SparseVector, b: SparseVector): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [t, w] of small) {
    const x = large.get(t);
    if (x !== undefined) dot += w * x;
  }
  return Math.max(0, Math.min(1, dot));
}

export function jaccard(a: SparseVector, b: SparseVector): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const t of a.keys()) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

export function similarity(v: Vectorizer, a: string, b: string): number {
  const va = v.vector(a);
  const vb = v.vector(b);
  return v.method === "jaccard" ? jaccard(va, vb) : cosine(va, vb);
}

/* ---------------- traceability ---------------- */

export interface TraceableSection {
  id: string;
  title: string;
  path: string[];
  ownText: string;
}

export interface TraceResult {
  /** Best section when its score reaches the threshold; null means "not traceable to the PRD". */
  best: { sectionId: string; score: number } | null;
  ranked: Array<{ sectionId: string; score: number }>;
}

/** Text used to represent a section: heading path (title twice, so it weighs more) and own body. */
export function sectionDocument(s: TraceableSection): string {
  return [s.title, ...s.path, s.ownText].join("\n");
}

function bm25Rank(query: string, docs: string[], k1 = 1.2, b = 0.75): number[] {
  const toks = docs.map((d) => tokenize(d));
  const avg = toks.reduce((s, t) => s + t.length, 0) / Math.max(1, toks.length);
  const df = new Map<string, number>();
  for (const t of toks) for (const w of new Set(t)) df.set(w, (df.get(w) ?? 0) + 1);
  const n = docs.length;
  const q = new Set(tokenize(query));
  return toks.map((t) => {
    const tf = counts(t);
    let score = 0;
    for (const w of q) {
      const f = tf.get(w);
      if (!f) continue;
      const idf = Math.log(1 + (n - (df.get(w) ?? 0) + 0.5) / ((df.get(w) ?? 0) + 0.5));
      score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * t.length) / avg));
    }
    return score;
  });
}

/**
 * Rank PRD sections for a task (title plus optional description).
 * With bm25 the best section is always returned (no threshold); use it for ranking only.
 */
export function traceToSections(
  task: { title: string; description?: string | null },
  sections: TraceableSection[],
  opts: { method?: SimilarityMethod; threshold?: number } = {},
): TraceResult {
  const method = opts.method ?? TRACE_METHOD;
  const threshold = opts.threshold ?? TRACE_THRESHOLD;
  const query = [task.title, task.description ?? ""].join("\n");
  const docs = sections.map(sectionDocument);
  let scores: number[];
  if (method === "bm25") scores = bm25Rank(query, docs);
  else {
    const v = fitVectorizer(docs, method);
    const qv = v.vector(query);
    scores = docs.map((d) => (method === "jaccard" ? jaccard(qv, v.vector(d)) : cosine(qv, v.vector(d))));
  }
  const ranked = sections
    .map((s, i) => ({ sectionId: s.id, score: scores[i] }))
    .sort((a, b) => b.score - a.score || a.sectionId.localeCompare(b.sectionId));
  const top = ranked[0];
  const best = top && top.score > 0 && (method === "bm25" || top.score >= threshold) ? top : null;
  return { best, ranked };
}

/* ---------------- duplicates ---------------- */

export interface TaskText {
  id: string;
  title: string;
  description?: string | null;
}

export interface DuplicatePair {
  a: string;
  b: string;
  score: number;
}

function taskDoc(t: TaskText): string {
  // Titles carry most of the signal; descriptions are often empty or boilerplate.
  return t.description ? `${t.title}\n${t.title}\n${t.description}` : t.title;
}

/**
 * All pairs of tasks whose similarity reaches the threshold, highest first.
 * `corpus` adds documents for IDF (e.g. PRD section texts) so rare domain words weigh more.
 * O(n^2) in the number of tasks, which is fine for a project (hundreds of tasks).
 */
export function findDuplicateTasks(
  tasks: TaskText[],
  opts: { method?: Exclude<SimilarityMethod, "bm25">; threshold?: number; corpus?: string[] } = {},
): DuplicatePair[] {
  const method = opts.method ?? DUPLICATE_METHOD;
  const threshold = opts.threshold ?? DUPLICATE_THRESHOLD;
  const docs = tasks.map(taskDoc);
  const v = fitVectorizer([...docs, ...(opts.corpus ?? [])], method);
  const vecs = docs.map((d) => v.vector(d));
  const out: DuplicatePair[] = [];
  for (let i = 0; i < tasks.length; i++) {
    for (let j = i + 1; j < tasks.length; j++) {
      const s = method === "jaccard" ? jaccard(vecs[i], vecs[j]) : cosine(vecs[i], vecs[j]);
      if (s >= threshold) out.push({ a: tasks[i].id, b: tasks[j].id, score: s });
    }
  }
  return out.sort((x, y) => y.score - x.score);
}

/** Existing tasks most similar to a new one, for a "possible duplicate" hint while typing. */
export function similarTasks(
  candidate: Omit<TaskText, "id">,
  existing: TaskText[],
  opts: { method?: Exclude<SimilarityMethod, "bm25">; threshold?: number; limit?: number; corpus?: string[] } = {},
): DuplicatePair[] {
  const method = opts.method ?? DUPLICATE_METHOD;
  const threshold = opts.threshold ?? DUPLICATE_THRESHOLD;
  const docs = existing.map(taskDoc);
  const v = fitVectorizer([...docs, taskDoc({ id: "", ...candidate }), ...(opts.corpus ?? [])], method);
  const cv = v.vector(taskDoc({ id: "", ...candidate }));
  return existing
    .map((t, i) => {
      const ev = v.vector(docs[i]);
      return { a: "candidate", b: t.id, score: method === "jaccard" ? jaccard(cv, ev) : cosine(cv, ev) };
    })
    .filter((p) => p.score >= threshold)
    .sort((x, y) => y.score - x.score)
    .slice(0, opts.limit ?? 5);
}
