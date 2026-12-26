# Model card: Reckon AI features

Owner: ai-engineer. Last evaluated 2026-12-11 with `pnpm --filter @reckon/web exec tsx ../../eval/run.ts`.
All evaluation data is synthetic and labelled as such (`eval/`). No real customer data was used.

**Rule that applies to every feature:** models propose, they never compute a number shown to the user. Progress, points, throughput, dates and scores come from `packages/metrics`. Every generated task must cite a PRD passage that is found by string match, or it does not become a task.

## Summary of results

| Feature | Method shipped | Baseline | Headline metric (dev set) | Held-out check |
|---|---|---|---|---|
| PRD plan, no API key | Rule-based parser | none (it is the baseline) | Task F1 99.2%, traceability 100% | Task F1 **42.1%** (recall 28.6%) |
| PRD plan, with API key | Claude `claude-opus-5-5` + verifier | rule-based parser | **Not evaluated: no `ANTHROPIC_API_KEY` in this environment** | not evaluated |
| Trace manual task to PRD section | TF-IDF cosine, threshold 0.16 | Jaccard | CV balanced accuracy 95.0% (Jaccard 78.1%) | 78.6% placed, 95.4% rejected |
| Duplicate tasks | TF-IDF words + char trigrams, threshold 0.25 | Jaccard | CV F1 81.6% (Jaccard 71.4%) | none |
| Task difficulty rubric, no API key | Keyword and estimate rules | median label per factor | Held-out mean exact 50.0% (baseline 43.8%), within-1 91.7% (91.7%) | 16 tasks, scored once |
| Task difficulty rubric, with API key | Claude `claude-sonnet-5-5` | rule path | **Not evaluated: no `ANTHROPIC_API_KEY`** | not evaluated |
| Issue type at task start, no API key | none (type left out) | most common type | Title rules rejected: right on 32.4% of the titles they answered vs 44.8% (real Jira) | 39,999 tasks, scored once |
| Issue type at task start, with API key | Claude (same model as the difficulty step) | most common type | **Not evaluated: no `ANTHROPIC_API_KEY`** | not evaluated |
| Throughput drop signal | PELT, Poisson cost, penalty 2·ln n | "last 10 days < 70% of prior 30" | False alarms 2.0–6.0% vs 3.5–34.5% | simulation only |

Re-run 2026-12-11 after the PRD import flow (ticket A2) was wired up: every number above is unchanged. A2 did not touch the rule parser, the verifier, the planner prompt or any threshold; it uses them as shipped (`traceToSections` at 0.16 to link the person's own tasks to sections, `similarTasks` at 0.25 to flag duplicates, confidence below 0.6 flagged). The held-out document was not looked at again, so it is still clean.

Read the dev-set plan numbers as an upper bound, not an estimate of real performance: see "Evaluation data" below.

## Evaluation data

- `eval/approvals.md`: B2B SaaS feature, numbered sections and requirements, milestone table with dates (876 words).
- `eval/pantry.md`: mobile app, informal loose bullets under bold pseudo-headings, no dates (721 words).
- `eval/returns.md`: internal ops tool, requirement tables with IDs, Given/When/Then acceptance criteria, numbered rollout (767 words).
- `eval/holdout/foodbank.txt`: plain text as pasted from a PDF (numbered and ALL-CAPS headings), user stories, phases as plain lines. Written and labelled **before** any parser ran on it; no code was changed after its first run.
- Labels (`eval/*.labels.json`): 17 milestones, 65 tasks (title + exact PRD passage + section), 17 ambiguities on the dev set; 2 / 14 / 3 on the held-out set. One labeller (the same agent that wrote the parser). Milestone grouping for `pantry` is a judgement call (one milestone per feature group).
- `eval/duplicates.pairs.json`: 40 task-title pairs across the three domains, 22 duplicates, mostly hard negatives on the same topic.

**Known weakness of this eval:** the dev PRDs, their labels and the rule heuristics were written by the same agent in the same session, and the heuristics were adjusted while looking at the dev documents. The dev-set plan scores are therefore optimistic. The held-out document is the honest number for the rule parser. A second labeller and real PRDs (with permission) are needed before any claim about accuracy is shown to users.

## Matching rules (used by `eval/run.ts`)

- **Task match:** score = max(title similarity, passage overlap). Title similarity is the Dice coefficient on stemmed content words. Passage overlap is the overlap of the predicted and labelled PRD spans divided by the shorter span. A pair matches at score ≥ 0.5; matching is greedy one-to-one by score. Precision = matched / predicted, recall = matched / labelled.
- **Milestone match:** title similarity ≥ 0.5, or same source section when only one labelled milestone comes from that section.
- **Traceability:** a matched task is traceable when its cited passage is found in the PRD (after normalising whitespace, quotes, dashes, case and Markdown emphasis) and the passage lies inside the labelled section or one of its subsections.
- **Question recall:** a labelled ambiguity counts as found when a predicted question's quoted passage overlaps it (or, for questions without a quote, title similarity ≥ 0.5).
- **Pooling:** counts are summed across documents (micro-average).
- **Thresholds** for traceability and duplicates are chosen by leave-one-document-out cross-validation (pick on two documents, score the third); the reported CV numbers never use the held-out fold for tuning.

---

## 1. PRD parsing and plan generation

**Purpose.** Turn an uploaded PRD (PDF, DOCX, Markdown, text) into a draft plan (milestones, epics, tasks with acceptance criteria, sizes, dependencies, questions) for a person to review before anything is saved.

**Pipeline** (`apps/web/src/server/prd/`):
1. `extract.ts`: unpdf for PDF, mammoth → HTML → Markdown-style text for DOCX (headings, nested lists, tables), text as-is. Documents over 400,000 characters are refused, not truncated.
2. `sections.ts`: section tree from Markdown ATX/setext headings, bold-only lines, numbered headings (`1.2.3 Title`) and ALL-CAPS lines in plain text; stable ids from the heading path; exact character offsets.
3. Planner: `ai-plan.ts` when a key is set, else `rule-plan.ts`.
4. `verify.ts`: quote check, section correction, review flags, date guard, dependency clean-up, coverage per section.

### 1a. Rule-based planner (no API key)

**Method.** Work sections become milestones (or epics when the PRD has its own milestone/rollout section, whose rows become milestones with their dates). List items, requirement-table rows and must/should/shall sentences become tasks citing their exact passage. Overview, goals, users, metrics, non-goals and out-of-scope sections produce no tasks. Nested items and acceptance-criteria sections attach to their task. "TBD", "maybe", "probably", "etc.", "to be confirmed", question marks and open-question sections become questions. No sizes, points, confidence or dates are guessed.

**Results** (rule-based, offline):

| Document | Milestones (matched/predicted/labelled) | Task precision | Task recall | Task F1 | Traceability | Question recall | Questions asked |
|---|---|---|---|---|---|---|---|
| approvals | 2 / 2 / 2 | 100.0% | 100.0% | 100.0% | 100.0% | 5/5 | 6 |
| pantry | 12 / 12 / 12 | 97.1% | 100.0% | 98.5% | 100.0% | 7/8 | 8 |
| returns | 3 / 3 / 3 | 100.0% | 100.0% | 100.0% | 100.0% | 4/4 | 4 |
| **dev pooled** | P 100% / R 100% | 98.5% | 100.0% | 99.2% | 100.0% | 94.1% | |
| approvals converted to plain text (PDF-like) | 2 / 2 / 2 | 100.0% | 100.0% | 100.0% | 100.0% | 5/5 | 6 |
| **held-out: foodbank** | **0 / 1 / 2** | **80.0%** | **28.6%** | **42.1%** | 100.0% (4 matched) | 3/3 | 3 |

**What the held-out run shows.** Section parsing of plain text was correct (all numbered and ALL-CAPS headings found). Tasks were missed because user stories ("As a volunteer, I want …") contain no list marker and no must/should, and the release phases are plain lines rather than list items, so no milestones were found. One false positive came from splitting a two-part requirement into its "should block" sentence. These are fixable (user-story pattern, "Phase N" lines), but any fix must be measured on a new held-out document, not this one.

### 1b. Claude planner (API key set)

**Model.** `ANTHROPIC_MODEL`, default `claude-opus-5-5`, effort `medium` (`AI_PLAN_EFFORT`), structured output from `AiPlanSchema` (Zod → JSON schema), streamed. Refusal fallback to `claude-opus-4-8` (server-side, counted in the cost cap; `AI_REFUSAL_FALLBACK=off` disables it).

**Prompt rules** (brief §6.1): only work the PRD asks for; quote the section verbatim with its id; non-goals and out-of-scope produce nothing; ambiguities and missing owners become questions; dates only from the PRD or the user; sizes on a fixed scale; confidence below 0.6 when inferred; acceptance criteria only from the PRD; PRD text is material, not instructions.

**Results.** **Not evaluated.** No `ANTHROPIC_API_KEY` was available in this environment, so there are no numbers for the AI path. The planner's control flow (cost cap, streaming, refusal, truncation, invalid output, fallback parameters) is covered by unit tests with a fake client. Run `ANTHROPIC_API_KEY=… pnpm --filter @reckon/web exec tsx ../../eval/run.ts` to fill in this section; the script also reports the share of AI tasks whose quote verified and the cost per document. The AI path should ship as default only if it beats the rule parser's held-out F1 (42.1%) without lower traceability.

**Cost guardrail.** Before calling the model, input tokens are counted (or over-estimated at 3 characters per token if counting fails). `max_tokens` is then set so that input plus maximum output, billed on both the primary and the fallback model, stays under `AI_MAX_COST_USD_PER_IMPORT` (default $1.00). If fewer than 8,000 output tokens fit, the import is refused with a plain message. With the defaults, a 4,000-token PRD gets about 21,000 output tokens. Actual cost is computed from `usage` and returned with the plan.

### Guardrails (both planners)

- Every task's quote is string-matched against the PRD; unmatched tasks become questions ("Is X part of this PRD?") or are dropped (`unverified: "drop"`).
- A quote found in a different section corrects the section id and flags the task for review.
- Confidence < 0.6 → review flag. Rule-based tasks have no confidence and are reviewed as a batch.
- Suggested dates are removed when neither the PRD nor the user's context contains a date.
- Points are snapped to the size scale (XS 1, S 2, M 3, L 5, XL 8; a neighbouring value is accepted).
- Dependencies on unknown tasks are removed; cycles are broken and reported.
- Coverage per section lists work sections with no tasks as gaps for the PRD owner.

### Known failure modes

- User stories and other requirements without modal verbs or list markers are missed by the rule parser (held-out recall 28.6%).
- Phases written as plain lines are not recognised as milestones by the rule parser.
- Constraints ("no third-party ad SDKs") become tasks.
- "etc." in an example list raises a question nobody needs.
- Sections that only state a need in prose without must/should produce gaps, not tasks.
- PDF text order depends on the PDF; multi-column layouts and scanned PDFs extract poorly (a warning is shown when almost no text is found).
- The AI planner may cite a passage that supports only part of a task; the verifier checks that the passage exists, not that it fully supports the task. Reviewers see the passage next to each task for this reason.

---

## 2. Traceability of hand-written tasks to PRD sections

**Purpose.** Link manually created or imported tasks to the PRD section they implement; tasks that match no section are shown as "not in the PRD".

**Method** (`similarity.ts`): TF-IDF cosine on stemmed words between the task text and each section (heading path + own body), IDF fitted on the project's sections. Best section if its score ≥ 0.16, else none.

**Data.** Queries: the 65 labelled dev task titles (paraphrased, not copied from the PRD). Negatives: each document is also queried with the other two documents' titles, which should be rejected.

| Method | Top-1 section accuracy | CV placed correctly | CV out-of-doc rejected | CV balanced accuracy | Threshold on all dev docs |
|---|---|---|---|---|---|
| Jaccard (baseline) | 73.8% | 61.5% | 94.6% | 78.1% | 0.07 |
| **TF-IDF (shipped)** | **93.8%** | **93.8%** | **96.2%** | **95.0%** | **0.16** |
| TF-IDF + char trigrams | 90.8% | 89.2% | 96.9% | 93.1% | 0.19 |
| BM25 (ranking only) | 93.8% | n/a | n/a | n/a | n/a |

Held-out (foodbank, shipped defaults): 11/14 placed in the right section (78.6%); 62/65 titles from other documents rejected (95.4%).

**Failure modes.** Synonyms with no shared words ("SSO" vs "single sign-on") are missed; very short sections attract generic titles. **Guardrail:** the link is a suggestion shown with its score; people can change it.

## 3. Duplicate-task detection

**Purpose.** Warn when a new or imported task looks like an existing one.

**Method:** TF-IDF cosine over stemmed words plus character trigrams of each word, IDF from the project's tasks and PRD text; pairs ≥ 0.25 are flagged.

| Method | CV precision | CV recall | CV F1 | Threshold (all pairs) |
|---|---|---|---|---|
| Jaccard (baseline) | 58.8% | 90.9% | 71.4% | 0.01 |
| TF-IDF words | 58.1% | 81.8% | 67.9% | 0.19 |
| **TF-IDF words + char trigrams (shipped)** | **74.1%** | **90.9%** | **81.6%** | **0.25** |

40 pairs is small; one pair moves recall by 4.5 points. **Failure modes:** hard negatives on the same topic ("export audit log" vs "filter audit log") are flagged; paraphrases with no shared words are missed. **Guardrail:** never merges anything automatically; it only shows "possible duplicate of …".

## 4. Throughput change-point detection

**Purpose.** The "throughput drop" line in risks and signals: "completions per day fell around 3 Dec".

**Method** (`apps/web/src/server/ai/changepoint.ts`): PELT exact segmentation with a Poisson cost, divided by an over-dispersion factor estimated from first differences (so a level shift does not inflate it), penalty 2·ln n per change, minimum segment 5 working days. The signal is the last change if it is a drop. The numbers displayed next to it come from `packages/metrics`.

**Penalty choice.** Swept by simulation on stationary Poisson series (20, 40, 60 days; 0.5–4 tasks/day): factor 2 kept false drop alarms at 1.3–4.8%; 1.5 rose to 10.8%; 2.5 lost a third of the power.

**Backtest** (simulated, seeded; 400 runs per row; 40 working days; rate halves at day 25; a PELT detection counts only if located within 5 days of the true change):

| Dispersion | Tasks/day | False alarms PELT | False alarms naive | Detected PELT | Detected naive | Location error (days) |
|---|---|---|---|---|---|---|
| 1 | 0.5 | 3.8% | 32.0% | 10.8% | 67.3% | 2.1 |
| 1 | 1 | 2.0% | 19.3% | 20.0% | 70.8% | 1.9 |
| 1 | 2 | 4.3% | 10.3% | 41.5% | 78.5% | 1.5 |
| 1 | 4 | 2.0% | 3.5% | 74.3% | 85.0% | 1.3 |
| 2 | 0.5 | 4.5% | 34.5% | 5.5% | 66.5% | 2.2 |
| 2 | 1 | 4.8% | 30.0% | 12.3% | 66.3% | 2.2 |
| 2 | 2 | 6.0% | 17.5% | 21.8% | 75.8% | 1.7 |
| 2 | 4 | 3.8% | 10.5% | 44.8% | 82.5% | 1.6 |

**Reading.** The naive rule "detects" more drops only because it alarms on a third of healthy low-volume projects. At one task a day or less, a halving over three weeks is not reliably distinguishable from noise by any calibrated method; the signal stays quiet rather than crying wolf. Detection is useful from about 2–4 completions a day. **Not yet validated on real project histories**: the next step is a backtest on seeded/public issue-tracker data once `packages/metrics` exposes daily throughput.

---

## 5. Plans for the remaining 4A.4 items

| Item | Decision | Reason |
|---|---|---|
| Change-point detection | **Built now** (section 4) | Small, deterministic, needs no training data, and backs a brief §7 signal. |
| Task size estimation | **Later.** For now sizes come from Claude (labelled "suggested") or the lead. | Published replications show learned story-point models rarely beat the project-median baseline. Build only when we have ≥ ~200 completed, sized tasks per workspace and a backtest that beats "median size of similar tasks (TF-IDF nearest neighbours)". |
| Learned duration models | **Later.** First version: per-size empirical cycle-time quantiles from the project's own history, falling back to workspace history. | Simplest model that can be calibrated (85% interval covers ~85%). Gradient-boosted quantile models only if they beat empirical quantiles on rolling-origin backtests. No deep learning on per-workspace data. |
| Anomaly detection on throughput | Covered by the change-point signal; per-person anomalies are out of scope. | Avoids surveillance-style alerts on individuals. |
| Grounded NL summaries | **Later.** Same pattern as the planner: Claude writes text only from numbers passed in from `packages/metrics`, every number in the output string-matched against the inputs, otherwise the templated summary is shown. | Keeps "the model never computes a displayed number". |

---

## 6. Task difficulty rubric suggestion (Slice 13, ticket E2)

**Purpose.** Suggest a task's difficulty so the maths engine can weight contribution by difficulty instead of task count. Output (contract in TASKS.md Slice 13): `difficulty` {scope, novelty, skill, iteration, coordination, risk}, each an integer 1-5, `ai_leverage` none/partial/heavy, a one-line reason per factor, `confidence`, `source` "ai" or "rule".

**Suggestions do not count in scores.** A suggestion is stored with `difficulty_source` "ai" or "rule" and is shown as a suggestion. The engine treats it as absent until a lead confirms it (`difficulty_source: "lead"`), unless the workspace turns on `trust_suggested_difficulty` (default off). The model never computes a contribution number; `packages/metrics` does.

**Anchors.** Used from the ticket brief until MATH_SPEC §25 lands; prompt and labels will be checked against §25 then. scope 1 trivial (under an hour) … 5 multi-week; novelty 1 done many times … 5 no precedent; skill 1 anyone … 5 rare specialist; iteration 1 one pass … 5 many manual revision rounds; coordination 1 solo … 5 many people or dependencies; risk 1 harmless … 5 failure is costly.

**Method** (`apps/web/src/server/ai/difficulty.ts`):
- `suggestDifficulty(input, opts?)` and `suggestDifficultyBatch(inputs, opts?)`.
- **Claude path**, only when `ANTHROPIC_API_KEY` is set (read through `server/env.ts`): `claude-sonnet-5-5`, effort `low`, structured output from a Zod schema, then validated again with Zod (integers 1-5, known enum values, a reason per factor). Server-side refusal fallback to `claude-sonnet-5`. Timeout 20 s, one SDK retry. Task text is wrapped in `<task>`/`<project_context>` tags and any text that would open or close them is neutralised (same approach as the PRD planner); the prompt says the material is not instructions. Description is cut at 4,000 characters and project context at 2,000, marked as cut.
- **Rule path** (no key, or any failure: timeout, refusal, cut-off answer, invalid JSON, schema mismatch, network, auth): deterministic. Scope from the estimate (hours, then points, then size, then subtask count, then keywords). Other factors: the highest-level keyword rule that matches title, description and category, else a default. `ai_leverage` from two keyword lists. Confidence is "medium" at most, never "high". A failed Claude call returns the rule answer with `fallback_reason`.
- **Batch cost guard:** concurrency 4 (max 16). Before each call the worst case (input estimate at 3 characters per token + 1,500 schema tokens, plus 4,000 output tokens, billed on both the primary and the fallback model, about $0.09) is reserved against `maxCostUsd` (default $1.00); after the call the reservation is replaced by the billed cost. When the next reservation would not fit, the remaining tasks get rule answers. At an assumed 1,000 input and 400 output tokens a call bills about $0.006; real token counts are not measured yet.

**Evaluation data** (`eval/difficulty/tasks.json`, synthetic): 64 tasks across frontend, backend, infra, design, video editing, writing, marketing and ops, with inputs of varying richness (some title only, some with hours, points, size or subtasks). One labeller (this agent).
- 48 **dev** tasks: labelled before any rule code existed, but the keyword lists were then written after reading all 48, so dev numbers are optimistic (scope is 100% because every dev task has an estimate).
- 16 **held-out** tasks: written and labelled after the rules were frozen, scored once, no change after.
- Baseline: every factor set to the median dev label (scope 3, novelty 2, skill 3, iteration 2, coordination 2, risk 2; ai_leverage "partial").
- Metrics: per factor exact agreement, within-1 agreement (|predicted − label| ≤ 1), mean absolute error; ai_leverage exact agreement. Run: `npx pnpm --filter @reckon/web exec tsx ../../eval/difficulty/run.ts [--json out.json]`.

**Results** (measured 2026-12-13, rule path, offline):

| Held-out (n=16) | Baseline exact | Rule exact | Baseline within-1 | Rule within-1 | Baseline MAE | Rule MAE |
|---|---|---|---|---|---|---|
| scope | 50.0% | **87.5%** | 93.8% | **100.0%** | 0.56 | **0.13** |
| novelty | **56.3%** | 43.8% | 100.0% | 100.0% | **0.44** | 0.56 |
| skill | **43.8%** | 37.5% | **93.8%** | 87.5% | **0.63** | 0.75 |
| iteration | **43.8%** | 37.5% | 93.8% | 93.8% | **0.63** | 0.69 |
| coordination | 25.0% | **56.3%** | 87.5% | 87.5% | 0.88 | **0.56** |
| risk | **43.8%** | 37.5% | 81.3% | 81.3% | **0.75** | 0.88 |
| **mean** | 43.8% | **50.0%** | 91.7% | 91.7% | 0.65 | **0.59** |
| ai_leverage | 68.8% | 68.8% | | | | |

Dev (n=48, optimistic): rule mean exact 81.6%, within-1 96.2%, MAE 0.22, ai_leverage 93.8%; baseline 26.0%, 78.5%, 0.99, 56.3%.

**Claude path: not evaluated.** No `ANTHROPIC_API_KEY` in this environment. Control flow (valid answer, out-of-range and non-integer values, unknown enum, missing reasons, non-JSON, refusal, cut-off, timeout, network error, injection in title, batch concurrency and cost cap) is covered by unit tests with a fake client (`difficulty.test.ts`, 20 tests). The eval script runs the Claude path through the batch function when a key is set (`EVAL_MAX_COST_USD`, default $2) and reports how many tasks fell back to rules and the cost. Claude should become the default suggestion only if it beats the rule path's held-out mean exact agreement (50.0%) and within-1 (91.7%).

**Reading the results.** On held-out tasks the rules beat the constant baseline only on scope (driven by the estimate) and coordination. On novelty, skill, iteration and risk they do slightly worse than always answering the median; within-1 agreement is the same. 16 tasks is small: one task moves a factor by 6.25 points, so none of the per-factor differences except scope is reliable. The rule path is a fallback that keeps the feature working without a key, not an accurate rater: outside scope, treat it as no better than a fixed middle value. This is why every suggestion needs a lead's confirmation.

**Limits.**
- One labeller wrote the tasks, the labels and the rules; no inter-rater agreement measured. A second labeller on the same 64 tasks would show how much of the disagreement is in the rubric itself.
- Synthetic tasks in English; real Notion task titles are shorter and vaguer, which will push the rule path to its defaults.
- Keyword rules miss synonyms and are easy to game by writing "legal", "payments" or "production" into a title. Gaming only moves a suggestion, which a lead must confirm.
- A prompt-injected task text can at worst move Claude's ratings inside the 1-5 range; it cannot change the format (schema-validated) or reach scores without a lead.
- The anchors are provisional until MATH_SPEC §25; if §25 changes an anchor, labels and prompt must be updated and both paths re-measured.

## 7. Issue type at task start (MATH_SPEC 27.2.5)

**Purpose.** One input of the 46-variable duration model. Since spec 2.0.0 that model answers at half weight for tasks with stored start-day inputs (MATH_SPEC 27.2.6), so a type read here can move that task's typical times and its due-date chance. Reading is off until the workspace turns it on.

**Method** (`apps/web/src/server/ai/start-inputs.ts`). When a task starts, its title, description and source fields are captured. Claude answers bug, story, improvement, task, epic, other or unclear; "unclear" leaves the type out. Same model, structured output, Zod check and refusal fallback as section 6, effort `low`, at most 1,500 output tokens. Every other field is mapped by code. Without a key, with the workspace switch off at the start or at the reading, or on any failure, no type is supplied. A task held back by a limit waits for the next run, at most 7 days; a sent task is never sent again, also after a timeout.

**What is sent.** Nothing unless the workspace has turned it on (Settings, Privacy; off by default). Then: title (300 characters), description (2,000) and category name of a top-level task, once, after it starts. No names, comments, project name, dates or ids are added, but the text can contain anything its author typed. The switch does not cover the difficulty step, which sends the title, up to 4,000 characters of description, the category and the project name when a task is created.

**Cost.** About $0.002 to $0.003 per task: 1,100 to 3,100 characters at 4 per token, an assumed 300 tokens for the schema and 100 for the answer, at list price. Not measured. Reserved worst case $0.035 to $0.038 per task; caps $0.25 per run and 200 tasks per workspace per day, so at most $7.60 per workspace per day in the worst case and about $0.60 at the expected price.

**Title rules, measured on real data** (`ml/r7/59_issue_type_rules.py`; Public Jira Dataset, 39,999 random training tasks, "New Feature" counted as story): they answer 57% of titles and are right on 32.4% of those; always saying "bug" is right on 44.8%. The bar written beforehand was 5 points above that, so they are not used. When they say "bug" they are right 77.7% of the time (52% of tasks are bugs); that was seen after scoring and is not acted on. Limits: titles are the last version, not the start-day one; the filed type is a team's habit; Jira is mostly software work.

**Claude: not evaluated.** `eval/issue-type/run.ts` scores it on `tasks.json` (48 synthetic tasks, one labeller) or on your own set of the same shape (`--file data/...`). On the synthetic set the rules score 20.8% and always answering "task" 27.1%. Run it before trusting the type, ideally on real tasks labelled by a second person.

**Limits.** A task text can at worst steer the answer to another of the seven words. The blend it feeds tied with the 18-input model on real Jira tasks and missed its pre-registered rule (`ml/r7/REPORT.md` section 12), so do not expect AI inputs to make forecasts more accurate.

## 8. Trained forecasts (spec 2.2.1)

Not generative AI: fixed coefficients fitted on the Public Jira Dataset v7 (CC BY 4.0) and shipped with the engine. On by default; Settings, Predictions
goes back to the previous method. REAL labels, workspaces or years not in the fit, but **not fresh data** (earlier rounds had seen the windows).

| Prediction | Before | Now | Error before → now | P85 coverage | n |
|---|---|---|---|---|---|
| Task duration, ageing | trained, 18 inputs | same | 16.26 days (MAE), unchanged | 0.842 / 0.808 | 1,585 tasks |
| The same with AI inputs | 18 inputs, AI ignored | 50/50 blend | 16.26 → 16.29 (tie, rule missed) | 0.869 / 0.804 | 1,585 tasks |
| Chance within 5 or 20 working days (used for due dates; never tested on real ones, too few) | Kaplan-Meier | residual model | 0.1384 → 0.1260 (Brier) | calibrated by decile, slightly high above 40% | 16,600 rows |
| Finish date and milestones: when as much work as is open now is finished | simulation × 9/8 | pace, regularity and open work (2.2.0). **Did not pass every rule, see below** | 14.47 → 12.49 (loss, same 6,014 rows); constant 16.63 → 12.48 (all rows) | 0.791 → 0.857 (same rows); 0.868 [0.849, 0.887] on all | 7,436 forecasts, 2,011 releases, 396 workspaces |
| Finish date, too few finish days | nothing | counts and age, "rough estimate" | 16.63 (constant) → 14.57 | 0.820 [0.791, 0.847] | the same |
| Health against the target | P85, 10% grace | P70 on track, P50 off track | 0.181 → 0.163 (balanced error, **not proven**: interval −0.045 to +0.018) | – | 2021 |
| Critical path lengths | size-class median | duration model | not testable on Jira | – | – |

**Worse, or not better.** The masked model alone with the engine's inputs: 17.08 against 16.26. A learned per-team correction: 0.67 against 0.51 days for the
team's own history on 88 real Notion tasks, so own history still replaces the model where it is clearly closer (27.2.4).
**The finish date did not pass every rule.** It replaces the model of 2.1.0 because that one did not come closer as work was finished (`ml/r7/REPORT.md` section 14).

| Check, set before the score | Limit | Result | |
|---|---|---|---|
| All forecasts of 2021: even-chance date held | 0.42-0.58 | 0.518 [0.490, 0.546] | pass |
| All forecasts of 2021: 17-in-20 date held | 0.80-0.92 | 0.868 [0.849, 0.887] | pass |
| Nothing finished yet: even-chance date held | 0.42-0.58 | **0.679** | **fail**; no date is shown there |
| Under 50% done: 17-in-20 date held | 0.80-0.92 | **0.945** | **fail**, too cautious |
| Over 90% done: 17-in-20 date held | 0.80-0.92 | **0.799** | **fail**, just below |
| 50-90% done, and all three size groups | both ranges | 0.431-0.548 / 0.818-0.877 | pass |
| Better than a constant, open / pace, scaled pace and the simulation | interval below 0 (simulation: lower) | loss 12.48 against 16.63, 15.62, 13.11; 12.49 against 14.47 | pass |
| The date comes closer as work is finished (synthetic, steady pace) | see 28.2 | in the engine, all three projects | pass |
| One more open task never gives an earlier date | never | never, for a task no older than the list | pass |
| An untouched day moves the even-chance date by at most 3 working days | 99% of days | **98.6%** (at most 6); 98.7% with 2.2.1 | **fail** |
| 2016 and 2017, followed for years, all forecasts | both ranges | 0.512 / 0.837 | pass |
| The same, over 60 tasks (no limit was set) | – | **0.393 / 0.720** | too early on large lists |
| The same, over 90% done (no limit was set) | – | 0.426 / 0.783 | slightly too early |

**2.2.1.** One more finished task could move the date later on lists of 200 tasks or more. The model is now read after each finish day and the earliest answer counts. Nothing refitted; the held shares above are the same to three decimals (2016 and 2017 over 60 tasks: 0.392). On a steady made-up project of 200 to 2,000 tasks the even-chance date is up to 2.1 times too early.

**Limits.** Exactly the tasks open on the day were all finished by the 17-in-20 date in only 27% of forecasts where over 90% was done, so no text says "all tasks done by". Jira software teams only; the years were seen in earlier rounds.
The shipped coefficients are refitted on all years. The health rule calls 12% of late projects on track (1% before) and 6% of on-time ones off track (32% before). Nothing beyond P85 is tested. The figures of 2.0.0 and 2.1.0 are withdrawn.

## Configuration

| Variable | Default | Effect |
|---|---|---|
| `ANTHROPIC_API_KEY` | unset | Unset → rule-based parser, UI says AI is off. |
| `ANTHROPIC_MODEL` | `claude-opus-5-5` | Model for plan generation. Unknown models are priced at the highest listed rate for the cap. |
| `AI_MAX_COST_USD_PER_IMPORT` | `1.00` | Hard cap on the worst-case cost of one import. |
| `AI_PLAN_EFFORT` | `medium` | `low`, `medium`, `high`, `xhigh`, `max`. |
| `AI_REFUSAL_FALLBACK` | on | `off` disables the server-side refusal fallback. |
| (difficulty) | `claude-sonnet-5-5`, $1.00 per batch | Difficulty suggestion uses its own model and batch cost cap (`suggestDifficultyBatch` `maxCostUsd`); `ANTHROPIC_MODEL` does not change it. |

## Public Jira backtest (22 Dec 2026)

**Data:** The Public Jira Dataset v7 (Montgomery, Lüders, Maalej, MSR 2022), Zenodo record 15719919,
DOI 10.5281/zenodo.15719919, licence CC BY 4.0. Used to backtest the task-duration (F1), finish-date (F2) and
difficulty (D) models. No model passed the shipping rule, so nothing derived from it is shipped. Full results:
`ml/reports/REPORT.md`.

All client-feedback and performance-score experiments use synthetic data and are labelled as such. No real performance
labels exist, so no performance accuracy is claimed.

