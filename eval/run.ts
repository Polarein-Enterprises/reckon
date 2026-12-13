/**
 * Reckon AI evaluation. Run from the repo root:
 *   pnpm --filter @reckon/web exec tsx ../../eval/run.ts            (offline, rule-based)
 *   ANTHROPIC_API_KEY=... pnpm --filter @reckon/web exec tsx ../../eval/run.ts   (adds the Claude planner)
 * Options: --json <file> writes all metrics as JSON.
 *
 * Everything here is synthetic: the PRDs, labels and pairs are written for evaluation.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { aiConfigFromEnv, generateAiPlan } from "../apps/web/src/server/prd/ai-plan";
import type { PlanDraft } from "../apps/web/src/server/prd/plan-schema";
import { buildRulePlan, type PrdDoc } from "../apps/web/src/server/prd/rule-plan";
import { isWithin, parseSections, sectionAt, type SectionTree } from "../apps/web/src/server/prd/sections";
import {
  fitVectorizer,
  cosine,
  jaccard,
  traceToSections,
  TRACE_METHOD,
  TRACE_THRESHOLD,
  type SimilarityMethod,
} from "../apps/web/src/server/prd/similarity";
import { findQuote, normaliseWithMap, tokenize } from "../apps/web/src/server/prd/text";
import { verifyPlan, type VerifiedPlan } from "../apps/web/src/server/prd/verify";
import { detectThroughputShift, naiveDropRule } from "../apps/web/src/server/ai/changepoint";

const EVAL_DIR = path.resolve(process.cwd(), "../../eval");
const DOCS = ["approvals", "pantry", "returns"] as const;

/* ---------------- matching rules ---------------- */

/** Title similarity: Dice coefficient on stemmed content-word sets. */
export function titleSim(a: string, b: string): number {
  const A = new Set(tokenize(a));
  const B = new Set(tokenize(b));
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return (2 * inter) / (A.size + B.size);
}

/** Overlap of two PRD spans as a share of the shorter span. */
function spanOverlap(a: { start: number; end: number }, b: { start: number; end: number }): number {
  const o = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  if (o <= 0) return 0;
  return o / Math.min(a.end - a.start, b.end - b.start);
}

export const MATCH_THRESHOLD = 0.5;

/** Greedy one-to-one matching by descending score; pairs below the threshold are not matched. */
function greedyMatch(nPred: number, nGold: number, score: (p: number, g: number) => number, threshold = MATCH_THRESHOLD) {
  const all: Array<{ p: number; g: number; s: number }> = [];
  for (let p = 0; p < nPred; p++) for (let g = 0; g < nGold; g++) {
    const s = score(p, g);
    if (s >= threshold) all.push({ p, g, s });
  }
  all.sort((x, y) => y.s - x.s || x.p - y.p || x.g - y.g);
  const usedP = new Set<number>();
  const usedG = new Set<number>();
  const pairs: Array<{ p: number; g: number; s: number }> = [];
  for (const m of all) {
    if (usedP.has(m.p) || usedG.has(m.g)) continue;
    usedP.add(m.p);
    usedG.add(m.g);
    pairs.push(m);
  }
  return pairs;
}

/* ---------------- labels ---------------- */

interface Labels {
  document: string;
  milestones: Array<{ title: string; section: string; due: string | null }>;
  tasks: Array<{ title: string; section: string; quote: string }>;
  questions: Array<{ about: string; quote: string }>;
}

interface Gold {
  name: string;
  doc: PrdDoc;
  labels: Labels;
  milestones: Array<{ title: string; sectionId: string; due: string | null }>;
  tasks: Array<{ title: string; sectionId: string; start: number; end: number }>;
  questions: Array<{ about: string; start: number; end: number }>;
}

function resolveSection(tree: SectionTree, title: string, where: string): string {
  const hits = tree.sections.filter((s) => s.title.toLowerCase() === title.toLowerCase());
  if (hits.length !== 1) throw new Error(`${where}: section "${title}" matched ${hits.length} sections`);
  return hits[0].id;
}

function loadGold(name: string, transform?: (text: string) => string, files = { doc: `${name}.md`, labels: `${name}.labels.json` }): Gold {
  const raw = readFileSync(path.join(EVAL_DIR, files.doc), "utf8");
  const text = transform ? transform(raw) : raw;
  const tree = parseSections(text);
  const labels = JSON.parse(readFileSync(path.join(EVAL_DIR, files.labels), "utf8")) as Labels;
  const norm = normaliseWithMap(text);
  const locate = (q: string, where: string) => {
    const span = findQuote(norm, q);
    if (!span) throw new Error(`${where}: quote not found in PRD: ${q}`);
    return span;
  };
  return {
    name,
    doc: { text, tree },
    labels,
    milestones: labels.milestones.map((m) => ({ title: m.title, sectionId: resolveSection(tree, m.section, name), due: m.due })),
    tasks: labels.tasks.map((t) => ({ title: t.title, sectionId: resolveSection(tree, t.section, name), ...locate(t.quote, name) })),
    questions: labels.questions.map((q) => ({ about: q.about, ...locate(q.quote, name) })),
  };
}

/* ---------------- plan scoring ---------------- */

interface PlanScores {
  milestones: { predicted: number; gold: number; matched: number; precision: number; recall: number; dueCorrect: number; dueLabelled: number };
  tasks: { predicted: number; gold: number; matched: number; precision: number; recall: number; f1: number };
  traceability: { matched: number; traceable: number; accuracy: number };
  questions: { predicted: number; gold: number; matched: number; recall: number };
  verifier: VerifiedPlan["stats"];
}

const ratio = (a: number, b: number) => (b === 0 ? NaN : a / b);

function scorePlan(gold: Gold, plan: VerifiedPlan): PlanScores {
  const { tree } = gold.doc;
  const predMs = plan.milestones;
  const sectionCount = new Map<string, number>();
  for (const m of gold.milestones) sectionCount.set(m.sectionId, (sectionCount.get(m.sectionId) ?? 0) + 1);
  const msPairs = greedyMatch(predMs.length, gold.milestones.length, (p, g) => {
    const gm = gold.milestones[g];
    const pm = predMs[p];
    const bySection = pm.source_section_id === gm.sectionId && sectionCount.get(gm.sectionId) === 1 ? 1 : 0;
    return Math.max(titleSim(pm.title, gm.title), bySection);
  });
  const dueLabelled = msPairs.filter((m) => gold.milestones[m.g].due !== null).length;
  const dueCorrect = msPairs.filter((m) => gold.milestones[m.g].due !== null && predMs[m.p].suggested_due === gold.milestones[m.g].due).length;

  const predTasks = plan.milestones.flatMap((m) => m.epics.flatMap((e) => e.tasks));
  const taskPairs = greedyMatch(predTasks.length, gold.tasks.length, (p, g) => {
    const pt = predTasks[p];
    const gt = gold.tasks[g];
    return Math.max(titleSim(pt.title, gt.title), spanOverlap({ start: pt.verification.quoteStart, end: pt.verification.quoteEnd }, gt));
  });
  // Traceable: the cited passage was found in the PRD (true for every verified task) and lies in the labelled section.
  const traceable = taskPairs.filter((m) => {
    const pt = predTasks[m.p];
    const sec = sectionAt(tree, pt.verification.quoteStart);
    return sec !== null && isWithin(tree, sec.id, gold.tasks[m.g].sectionId);
  }).length;

  const predQ = plan.questions;
  const qPairs = greedyMatch(predQ.length, gold.questions.length, (p, g) => {
    const pq = predQ[p];
    const gq = gold.questions[g];
    if (pq.quoteStart !== null && pq.quoteEnd !== null) return spanOverlap({ start: pq.quoteStart, end: pq.quoteEnd }, gq) > 0 ? 1 : 0;
    return titleSim(pq.question, `${gq.about} ${gold.doc.text.slice(gq.start, gq.end)}`);
  });

  const tp = ratio(taskPairs.length, predTasks.length);
  const tr = ratio(taskPairs.length, gold.tasks.length);
  return {
    milestones: {
      predicted: predMs.length,
      gold: gold.milestones.length,
      matched: msPairs.length,
      precision: ratio(msPairs.length, predMs.length),
      recall: ratio(msPairs.length, gold.milestones.length),
      dueCorrect,
      dueLabelled,
    },
    tasks: { predicted: predTasks.length, gold: gold.tasks.length, matched: taskPairs.length, precision: tp, recall: tr, f1: (2 * tp * tr) / (tp + tr) },
    traceability: { matched: taskPairs.length, traceable, accuracy: ratio(traceable, taskPairs.length) },
    questions: { predicted: predQ.length, gold: gold.questions.length, matched: qPairs.length, recall: ratio(qPairs.length, gold.questions.length) },
    verifier: plan.stats,
  };
}

/** Micro-average: pool counts across documents. */
function pool(scores: PlanScores[]) {
  const sum = (f: (s: PlanScores) => number) => scores.reduce((a, s) => a + f(s), 0);
  const tp = sum((s) => s.tasks.matched);
  const P = tp / sum((s) => s.tasks.predicted);
  const R = tp / sum((s) => s.tasks.gold);
  return {
    milestonePrecision: sum((s) => s.milestones.matched) / sum((s) => s.milestones.predicted),
    milestoneRecall: sum((s) => s.milestones.matched) / sum((s) => s.milestones.gold),
    taskPrecision: P,
    taskRecall: R,
    taskF1: (2 * P * R) / (P + R),
    traceability: sum((s) => s.traceability.traceable) / sum((s) => s.traceability.matched),
    questionRecall: sum((s) => s.questions.matched) / sum((s) => s.questions.gold),
    tasksMatched: tp,
    tasksGold: sum((s) => s.tasks.gold),
    tasksPredicted: sum((s) => s.tasks.predicted),
  };
}

/* ---------------- planners ---------------- */

function runRules(gold: Gold): VerifiedPlan {
  return verifyPlan(buildRulePlan(gold.doc), gold.doc);
}

async function runAi(gold: Gold): Promise<{ plan: VerifiedPlan; costUsd: number; model: string; rawTasks: number } | { error: string }> {
  let draft: PlanDraft | null = null;
  let cost = 0;
  let model = "";
  for await (const ev of generateAiPlan(gold.doc, {})) {
    if (ev.type === "estimate") process.stderr.write(`  ${gold.name}: ~${ev.inputTokens} input tokens, max_tokens ${ev.maxOutputTokens}, worst case $${ev.worstCaseUsd.toFixed(3)}\n`);
    if (ev.type === "error") return { error: `${ev.code}: ${ev.message}` };
    if (ev.type === "done") {
      draft = ev.draft;
      cost = ev.usage.costUsd;
      model = ev.servedBy;
    }
  }
  if (!draft) return { error: "no plan returned" };
  const rawTasks = draft.milestones.reduce((s, m) => s + m.epics.reduce((t, e) => t + e.tasks.length, 0), 0);
  return { plan: verifyPlan(draft, gold.doc), costUsd: cost, model, rawTasks };
}

/* ---------------- traceability of manual tasks ---------------- */

type Method = SimilarityMethod;
const METHODS: Method[] = ["jaccard", "tfidf", "tfidf_char", "bm25"];

interface TraceCase {
  doc: string;
  inDoc: boolean;
  correct: boolean; // top-1 section is (within) the labelled section
  score: number;
}

function traceCases(golds: Gold[], method: Method): TraceCase[] {
  const out: TraceCase[] = [];
  for (const g of golds) {
    const sections = g.doc.tree.sections.filter((s) => s.kind !== "preamble");
    const run = (title: string) => traceToSections({ title }, sections, { method, threshold: 0 }).ranked[0];
    for (const t of g.tasks) {
      const top = run(t.title);
      out.push({ doc: g.name, inDoc: true, correct: !!top && isWithin(g.doc.tree, top.sectionId, t.sectionId), score: top?.score ?? 0 });
    }
    for (const other of golds) {
      if (other.name === g.name) continue;
      for (const t of other.tasks) out.push({ doc: g.name, inDoc: false, correct: false, score: run(t.title)?.score ?? 0 });
    }
  }
  return out;
}

/** Balanced accuracy at threshold t: mean of (in-doc placed correctly) and (out-of-doc rejected). */
function traceBalanced(cases: TraceCase[], t: number) {
  const pos = cases.filter((c) => c.inDoc);
  const neg = cases.filter((c) => !c.inDoc);
  const placed = pos.filter((c) => c.correct && c.score >= t).length / pos.length;
  const rejected = neg.filter((c) => c.score < t).length / neg.length;
  return { placed, rejected, balanced: (placed + rejected) / 2 };
}

const GRID = Array.from({ length: 81 }, (_, i) => i / 100);

function bestThreshold<T>(items: T[], evalAt: (items: T[], t: number) => number): number {
  let best = 0;
  let bestV = -Infinity;
  for (const t of GRID) {
    const v = evalAt(items, t);
    if (v > bestV + 1e-12) {
      bestV = v;
      best = t;
    }
  }
  return best;
}

function traceEval(golds: Gold[]) {
  const rows: Record<string, unknown>[] = [];
  for (const method of METHODS) {
    const cases = traceCases(golds, method);
    const pos = cases.filter((c) => c.inDoc);
    const top1 = pos.filter((c) => c.correct).length / pos.length;
    if (method === "bm25") {
      rows.push({ method, top1, cvPlaced: NaN, cvRejected: NaN, cvBalanced: NaN, threshold: NaN });
      continue;
    }
    // Leave-one-document-out: pick the threshold on two documents, test on the third.
    let placedN = 0, posN = 0, rejectedN = 0, negN = 0;
    for (const held of golds.map((g) => g.name)) {
      const train = cases.filter((c) => c.doc !== held);
      const test = cases.filter((c) => c.doc === held);
      const t = bestThreshold(train, (items, th) => traceBalanced(items, th).balanced);
      const tp = test.filter((c) => c.inDoc);
      const tn = test.filter((c) => !c.inDoc);
      placedN += tp.filter((c) => c.correct && c.score >= t).length;
      posN += tp.length;
      rejectedN += tn.filter((c) => c.score < t).length;
      negN += tn.length;
    }
    const threshold = bestThreshold(cases, (items, th) => traceBalanced(items, th).balanced);
    rows.push({ method, top1, cvPlaced: placedN / posN, cvRejected: rejectedN / negN, cvBalanced: (placedN / posN + rejectedN / negN) / 2, threshold });
  }
  return rows;
}

/* ---------------- duplicates ---------------- */

interface Pair {
  domain: string;
  a: string;
  b: string;
  duplicate: boolean;
}

function prf(items: Array<{ score: number; duplicate: boolean }>, t: number) {
  const tp = items.filter((x) => x.duplicate && x.score >= t).length;
  const fp = items.filter((x) => !x.duplicate && x.score >= t).length;
  const fn = items.filter((x) => x.duplicate && x.score < t).length;
  const p = tp + fp === 0 ? 1 : tp / (tp + fp);
  const r = tp + fn === 0 ? 1 : tp / (tp + fn);
  return { tp, fp, fn, p, r, f1: p + r === 0 ? 0 : (2 * p * r) / (p + r) };
}

function duplicateEval(golds: Gold[]) {
  const pairs = (JSON.parse(readFileSync(path.join(EVAL_DIR, "duplicates.pairs.json"), "utf8")) as { pairs: Pair[] }).pairs;
  const rows: Record<string, unknown>[] = [];
  for (const method of ["jaccard", "tfidf", "tfidf_char"] as const) {
    const scored = pairs.map((p) => {
      const g = golds.find((x) => x.name === p.domain)!;
      const domainPairs = pairs.filter((q) => q.domain === p.domain);
      const corpus = [...g.doc.tree.sections.map((s) => s.ownText), ...domainPairs.flatMap((q) => [q.a, q.b])];
      const v = fitVectorizer(corpus, method);
      const va = v.vector(p.a);
      const vb = v.vector(p.b);
      return { domain: p.domain, duplicate: p.duplicate, score: method === "jaccard" ? jaccard(va, vb) : cosine(va, vb) };
    });
    let tp = 0, fp = 0, fn = 0;
    for (const held of DOCS) {
      const t = bestThreshold(scored.filter((x) => x.domain !== held), (items, th) => prf(items, th).f1);
      const r = prf(scored.filter((x) => x.domain === held), t);
      tp += r.tp;
      fp += r.fp;
      fn += r.fn;
    }
    const p = tp / Math.max(1, tp + fp);
    const r = tp / Math.max(1, tp + fn);
    const threshold = bestThreshold(scored, (items, th) => prf(items, th).f1);
    rows.push({ method, cvPrecision: p, cvRecall: r, cvF1: (2 * p * r) / (p + r || 1), threshold, inSampleF1: prf(scored, threshold).f1 });
  }
  return { pairs: pairs.length, positives: pairs.filter((p) => p.duplicate).length, rows };
}

/* ---------------- change-point backtest (simulated, seeded) ---------------- */

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function poisson(r: () => number, lambda: number): number {
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= r();
  } while (p > L);
  return k - 1;
}

/** Negative binomial via gamma-Poisson mixture with variance = dispersion x mean. */
function overdispersed(r: () => number, mean: number, dispersion: number): number {
  if (dispersion <= 1) return poisson(r, mean);
  const shape = mean / (dispersion - 1);
  // Marsaglia-Tsang gamma sampler (shape may be < 1: boost).
  const gamma = (k: number): number => {
    if (k < 1) return gamma(k + 1) * Math.pow(r(), 1 / k);
    const d = k - 1 / 3;
    const c = 1 / Math.sqrt(9 * d);
    for (;;) {
      let x: number, v: number;
      do {
        const u1 = r(), u2 = r();
        x = Math.sqrt(-2 * Math.log(u1 || 1e-12)) * Math.cos(2 * Math.PI * u2);
        v = 1 + c * x;
      } while (v <= 0);
      v = v * v * v;
      const u = r();
      if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
    }
  };
  return poisson(r, gamma(shape) * (dispersion - 1));
}

function changepointBacktest() {
  const r = rng(20261211);
  const sims = 400;
  const n = 40;
  const at = 25;
  const rows: Record<string, unknown>[] = [];
  for (const dispersion of [1, 2]) {
    for (const lambda of [0.5, 1, 2, 4]) {
      let falsePelt = 0, falseNaive = 0, hitPelt = 0, hitNaive = 0, locErr = 0;
      for (let i = 0; i < sims; i++) {
        const stationary = Array.from({ length: n }, () => overdispersed(r, lambda, dispersion));
        if (detectThroughputShift(stationary).lastShift?.direction === "drop") falsePelt++;
        if (naiveDropRule(stationary)) falseNaive++;
        const drop = Array.from({ length: n }, (_, d) => overdispersed(r, d < at ? lambda : lambda / 2, dispersion));
        const sig = detectThroughputShift(drop).lastShift;
        if (sig?.direction === "drop" && Math.abs(sig.index - at) <= 5) {
          hitPelt++;
          locErr += Math.abs(sig.index - at);
        }
        if (naiveDropRule(drop)) hitNaive++;
      }
      rows.push({
        dispersion,
        lambda,
        falseAlarmPelt: falsePelt / sims,
        falseAlarmNaive: falseNaive / sims,
        detectPelt: hitPelt / sims,
        detectNaive: hitNaive / sims,
        meanLocationError: hitPelt ? locErr / hitPelt : NaN,
      });
    }
  }
  return { sims, n, changeAt: at, effect: "rate halves", rows };
}

/* ---------------- report ---------------- */

const pct = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : "n/a");
const num = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : "n/a");

function printScores(label: string, s: PlanScores) {
  console.log(
    `| ${label} | ${s.milestones.matched}/${s.milestones.predicted} pred, ${s.milestones.matched}/${s.milestones.gold} gold | ${pct(s.tasks.precision)} | ${pct(s.tasks.recall)} | ${pct(s.tasks.f1)} | ${pct(s.traceability.accuracy)} | ${s.questions.matched}/${s.questions.gold} (${pct(s.questions.recall)}) | ${s.questions.predicted} |`,
  );
}

async function main() {
  const args = process.argv.slice(2);
  const jsonOut = args.includes("--json") ? args[args.indexOf("--json") + 1] : null;
  const golds = DOCS.map((d) => loadGold(d));
  const plainApprovals = loadGold("approvals", (t) => t.replace(/^#{1,6}\s+/gm, "").replace(/\*\*/g, "").replace(/^>\s?/gm, ""));
  plainApprovals.name = "approvals (plain text)";

  const results: Record<string, unknown> = { generatedAt: new Date().toISOString(), matchThreshold: MATCH_THRESHOLD };

  console.log("\n## Plan extraction: rule-based planner (offline)\n");
  console.log("| Document | Milestones matched | Task precision | Task recall | Task F1 | Traceability | Question recall | Questions asked |");
  console.log("|---|---|---|---|---|---|---|---|");
  const ruleScores: PlanScores[] = [];
  const perDoc: Record<string, PlanScores> = {};
  for (const g of golds) {
    const s = scorePlan(g, runRules(g));
    ruleScores.push(s);
    perDoc[g.name] = s;
    printScores(g.name, s);
  }
  const pooledRules = pool(ruleScores);
  console.log(
    `| **pooled** | P ${pct(pooledRules.milestonePrecision)} / R ${pct(pooledRules.milestoneRecall)} | ${pct(pooledRules.taskPrecision)} | ${pct(pooledRules.taskRecall)} | ${pct(pooledRules.taskF1)} | ${pct(pooledRules.traceability)} | ${pct(pooledRules.questionRecall)} | |`,
  );
  const plainScore = scorePlan(plainApprovals, runRules(plainApprovals));
  printScores("approvals as plain text (PDF-like, robustness check)", plainScore);
  results.rules = { perDoc, pooled: pooledRules, plainTextApprovals: plainScore };

  // Held-out document: labelled before any parser ran on it; never used for tuning.
  const holdout = loadGold("foodbank", undefined, { doc: "holdout/foodbank.txt", labels: "holdout/foodbank.labels.json" });
  const holdoutScore = scorePlan(holdout, runRules(holdout));
  printScores("**held-out: foodbank (plain text, user stories)**", holdoutScore);
  results.rulesHoldout = holdoutScore;

  const ai = aiConfigFromEnv();
  if (ai.enabled) {
    console.log(`\n## Plan extraction: Claude planner (${ai.config.model}, effort ${ai.config.effort})\n`);
    console.log("| Document | Milestones matched | Task precision | Task recall | Task F1 | Traceability | Question recall | Questions asked |");
    console.log("|---|---|---|---|---|---|---|---|");
    const aiScores: PlanScores[] = [];
    const aiPerDoc: Record<string, unknown> = {};
    let totalCost = 0;
    for (const g of golds) {
      const res = await runAi(g);
      if ("error" in res) {
        console.log(`| ${g.name} | error: ${res.error} | | | | | | |`);
        aiPerDoc[g.name] = res;
        continue;
      }
      const s = scorePlan(g, res.plan);
      aiScores.push(s);
      totalCost += res.costUsd;
      aiPerDoc[g.name] = { ...s, costUsd: res.costUsd, model: res.model, quoteVerificationRate: res.plan.stats.tasksVerified / Math.max(1, res.rawTasks) };
      printScores(g.name, s);
    }
    if (aiScores.length) {
      const pooled = pool(aiScores);
      console.log(`| **pooled** | P ${pct(pooled.milestonePrecision)} / R ${pct(pooled.milestoneRecall)} | ${pct(pooled.taskPrecision)} | ${pct(pooled.taskRecall)} | ${pct(pooled.taskF1)} | ${pct(pooled.traceability)} | ${pct(pooled.questionRecall)} | |`);
      console.log(`\nTotal cost: $${totalCost.toFixed(3)}`);
      results.ai = { model: ai.config.model, perDoc: aiPerDoc, pooled, totalCostUsd: totalCost };
    }
  } else {
    console.log("\nClaude planner not evaluated: ANTHROPIC_API_KEY is not set.");
    results.ai = null;
  }

  console.log("\n## Traceability of hand-written task titles to PRD sections\n");
  console.log("In-document queries: the 65 labelled task titles. Out-of-document queries: each document is also queried with the other documents' titles, which should be rejected. Threshold picked by leave-one-document-out CV on balanced accuracy.\n");
  console.log("| Method | Top-1 section accuracy | CV placed correctly | CV out-of-doc rejected | CV balanced | Threshold (all docs) |");
  console.log("|---|---|---|---|---|---|");
  const trace = traceEval(golds);
  for (const r of trace) {
    console.log(`| ${r.method} | ${pct(r.top1 as number)} | ${pct(r.cvPlaced as number)} | ${pct(r.cvRejected as number)} | ${pct(r.cvBalanced as number)} | ${num(r.threshold as number)} |`);
  }
  // Held-out check with the shipped defaults (method and threshold from similarity.ts).
  const hoSections = holdout.doc.tree.sections.filter((s) => s.kind !== "preamble");
  const hoPlaced = holdout.tasks.filter((t) => {
    const best = traceToSections({ title: t.title }, hoSections, { method: TRACE_METHOD, threshold: TRACE_THRESHOLD }).best;
    return best !== null && isWithin(holdout.doc.tree, best.sectionId, t.sectionId);
  }).length;
  const hoNeg = golds.flatMap((g) => g.tasks);
  const hoRejected = hoNeg.filter((t) => traceToSections({ title: t.title }, hoSections, { method: TRACE_METHOD, threshold: TRACE_THRESHOLD }).best === null).length;
  console.log(`\nHeld-out (foodbank) with shipped defaults (${TRACE_METHOD}, threshold ${TRACE_THRESHOLD}): ${hoPlaced}/${holdout.tasks.length} placed correctly (${pct(hoPlaced / holdout.tasks.length)}), ${hoRejected}/${hoNeg.length} out-of-doc titles rejected (${pct(hoRejected / hoNeg.length)}).`);
  results.traceability = { rows: trace, holdout: { placed: hoPlaced, of: holdout.tasks.length, rejected: hoRejected, ofNeg: hoNeg.length } };

  console.log("\n## Duplicate-task detection\n");
  const dup = duplicateEval(golds);
  console.log(`${dup.pairs} labelled pairs, ${dup.positives} duplicates. Threshold picked by leave-one-domain-out CV on F1.\n`);
  console.log("| Method | CV precision | CV recall | CV F1 | Threshold (all pairs) | In-sample F1 at that threshold |");
  console.log("|---|---|---|---|---|---|");
  for (const r of dup.rows) {
    console.log(`| ${r.method} | ${pct(r.cvPrecision as number)} | ${pct(r.cvRecall as number)} | ${pct(r.cvF1 as number)} | ${num(r.threshold as number)} | ${pct(r.inSampleF1 as number)} |`);
  }
  results.duplicates = dup;

  console.log("\n## Change-point detection on simulated daily throughput\n");
  const cp = changepointBacktest();
  console.log(`${cp.sims} simulations per row, ${cp.n} working days, rate halves at day ${cp.changeAt}. Detection counts only drops located within 5 days of the true change (PELT); the naive rule has no location.\n`);
  console.log("| Dispersion | Rate/day | False alarms PELT | False alarms naive | Detected PELT | Detected naive | Mean location error (days) |");
  console.log("|---|---|---|---|---|---|---|");
  for (const r of cp.rows) {
    console.log(`| ${r.dispersion} | ${r.lambda} | ${pct(r.falseAlarmPelt as number)} | ${pct(r.falseAlarmNaive as number)} | ${pct(r.detectPelt as number)} | ${pct(r.detectNaive as number)} | ${num(r.meanLocationError as number)} |`);
  }
  results.changepoint = cp;

  if (jsonOut) {
    writeFileSync(jsonOut, JSON.stringify(results, null, 2));
    console.log(`\nWrote ${jsonOut}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
