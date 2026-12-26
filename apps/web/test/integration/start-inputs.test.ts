import { ageingWip } from "@reckon/metrics";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withWorkspace } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { fillStartInputs, START_TEXT_DAYS } from "../../src/server/services/start-inputs";
import { recomputeProject } from "../../src/server/services/forecast";
import { buildProjectInput } from "../../src/server/services/metrics-input";
import { loadPoolInputs, taskMeasures, taskSignalsDTO } from "../../src/server/services/project-measures";
import { addAssignee, addDependency, createTask, deleteTask, insertTaskBatch, updateTask } from "../../src/server/services/tasks";
import { NOT_SENT, START_INPUTS_VERSION } from "../../src/server/ai/start-inputs";
import type { Ctx } from "../../src/server/services/types";
import { updateWorkspaceSettings } from "../../src/server/services/workspace";
import { closeDb, pgError } from "./helpers";
import { newFixture, newProject, type Fixture } from "./svc-helpers";

// The whole AI step with a mocked client: start a task, capture, read, store, recompute, and the engine's `inputs` note.

let access: Ctx | null = null;
vi.mock("../../src/server/session", () => ({ requireWorkspace: async () => access }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, updateTag: () => {} }));
const actions = await import("../../src/server/actions/workspace");

let f: Fixture;
let projectId: string;
let me: string;

function mock(type: string) {
  const sent: string[] = [];
  const client = {
    beta: {
      messages: {
        create: async (p: { model: string; messages: { content: string }[] }) => {
          sent.push(p.messages[0]!.content);
          return { model: p.model, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ issue_type: type }) }], usage: { input_tokens: 800, output_tokens: 60 } };
        },
      },
    },
  };
  return { sent, read: { apiKey: "test", client: client as never } };
}
const row = async (taskId: string) => f.run(async (tx) => (await tx.select().from(s.taskStartInputs).where(sql`task_id = ${taskId}`))[0]);
const make = (input: Record<string, unknown>, opts = {}) => f.run((tx, ctx) => createTask(tx, ctx, projectId, input as never, opts));
const start = (taskId: string, opts = {}) => f.run((tx, ctx) => updateTask(tx, ctx, { taskId, status: "in_progress" }, opts));

beforeAll(async () => {
  f = await newFixture("start-inputs");
  projectId = (await newProject(f)).id;
  await f.run((tx, ctx) => updateWorkspaceSettings(tx, ctx, { startDayAi: true }));
  me = (await f.run((tx) => tx.select({ id: s.people.id }).from(s.people)))[0]!.id;
});
afterAll(closeDb);

describe("start-day inputs", () => {
  it("captures at the start, reads once, freezes, and takes part in the task predictions while trained predictions are on", async () => {
    const dep = await make({ title: "Something first" });
    const t = await make({ title: "Checkout totals look odd", description: "Acceptance criteria: totals match.", priority: "high" });
    await f.run((tx, ctx) => addAssignee(tx, ctx, { taskId: t.id, personId: me }));
    await f.run((tx, ctx) => addDependency(tx, ctx, { taskId: t.id, dependsOnTaskId: dep.id }));
    expect(await row(t.id)).toBeUndefined();
    await start(t.id);

    // The task is rewritten after it started and before the job runs: the model still sees the start-day text.
    await f.run((tx, ctx) => updateTask(tx, ctx, { taskId: t.id, title: "Add a whole new checkout", description: "Later text", priority: "low" }));
    const ai = mock("bug");
    const r = await fillStartInputs(f.workspaceId, projectId, { read: ai.read });
    expect(r).toMatchObject({ filled: 1, ai: 1, rule: 0 });
    expect(ai.sent).toHaveLength(1);
    expect(ai.sent[0]).toContain("Checkout totals look odd");
    expect(ai.sent[0]).not.toContain("Later text");

    const got = (await row(t.id))!;
    expect(got).toMatchObject({ title: null, description: null, source: "ai", aiType: "bug", ruleType: null, version: START_INPUTS_VERSION, fallbackReason: null });
    expect(got.inputs).toEqual({
      prio: 4, n_components: 0, n_deps: 1, blocked: 1, log_desc_len: Math.log1p(34), has_acceptance: 1, n_comments_t0: 0, has_reviewer: 0, assignee_is_reporter: 1,
      type_bug: 1, type_story: 0, type_task: 0, type_improvement: 0, type_feature: 0, type_epic: 0, type_other: 0,
    });
    expect(got.shadow!.standard).toMatchObject({ source: "learned", model: "standard_18" });
    expect(got.shadow!.masked).toMatchObject({ source: "learned", model: "masked_46", refused: [] });
    expect(got.shadow!.masked.used).toHaveLength(16);
    expect(got.shadow!.masked.p50_days).toBeGreaterThan(0);

    // Recompute: nothing left to read, the engine uses the stored inputs it cannot work out itself (27.2.6).
    await recomputeProject(projectId, f.workspaceId);
    expect(await row(t.id)).toEqual(got);
    const after = await f.run(async (tx) => {
      const built = await buildProjectInput(tx, projectId);
      const projects = [built.input, ...(await loadPoolInputs(tx, built))];
      return { built, m: await taskMeasures(tx, built), bare: ageingWip({ schema: "reckon.task_risk.v1", project_id: projectId, projects }) };
    });
    const a = after.m.ageing.tasks.find((x) => x.task_id === t.id)!;
    expect(a.inputs).toMatchObject({ model: "blend", ai_ignored: [] });
    expect(a.inputs!.ai_used).toEqual(Object.keys(got.inputs!).sort());
    if (process.env.SHOW_NOTE) console.log(JSON.stringify({ stored: got, note: a.inputs }, null, 1));
    expect(JSON.stringify(after.built.input)).not.toContain("ai_inputs"); // the canonical input and its hash stay as they were
    // Without them the 18-input model answers alone: a different P85 for this task, the same for every other one.
    const plain = after.bare.tasks.find((x) => x.task_id === t.id)!;
    expect(plain.inputs).toBeUndefined();
    expect([a.p50_days, a.p85_days]).not.toEqual([plain.p50_days, plain.p85_days]);
    expect(after.m.ageing.tasks.filter((x) => x.task_id !== t.id)).toEqual(after.bare.tasks.filter((x) => x.task_id !== t.id));
    // With trained predictions switched off they change nothing, as before 2.0.0.
    const classic = await f.run(async (tx) => {
      const built = await buildProjectInput(tx, projectId);
      const off = { ...built, input: { ...built.input, settings: { ...built.input.settings, mc: { ...built.input.settings?.mc, prediction: "classic" as const } } } };
      const projects = [off.input, ...(await loadPoolInputs(tx, off))];
      return { m: await taskMeasures(tx, off), bare: ageingWip({ schema: "reckon.task_risk.v1", project_id: projectId, projects }) };
    });
    expect(classic.m.ageing.tasks.find((x) => x.task_id === t.id)!.inputs).toMatchObject({ model: "standard_18", ai_used: [] });
    expect({ ...classic.m.ageing, tasks: classic.m.ageing.tasks.map((x) => ({ ...x, inputs: undefined })) }).toEqual(classic.bare);
    expect(JSON.stringify(taskSignalsDTO(after.m.chance, after.m.ageing))).not.toMatch(/model_off|masked|ai_/);
  });

  it("a bulk start looks up the review status once, and it is the start-day value", async () => {
    const p = (await newProject(f)).id;
    const add = (n: number, from: number) => f.run((tx) => tx.execute(sql`insert into tasks (id, workspace_id, project_id, number, title, status, position, created_by_user_id)
      select gen_random_uuid(), ${f.workspaceId}::uuid, ${p}::uuid, g + ${from}, 't ' || g, 'todo', g, ${f.ctx.userId}::uuid from generate_series(1, ${n}::int) g`));
    const begin = async () => {
      const t0 = performance.now();
      await f.run((tx) => tx.execute(sql`update tasks set status = 'in_progress', started_at = now() where project_id = ${p}::uuid and status = 'todo'`));
      return performance.now() - t0;
    };
    const used = async () => (await f.run((tx) => tx.execute<{ v: string; n: number }>(sql`select facts ->> 'review_used' as v, count(*)::int as n from task_start_inputs where project_id = ${p}::uuid group by 1 order by 1`))).map((r) => [r.v, r.n]);
    const N = Number(process.env.STARTS ?? 1000);
    await add(N, 1000);
    await f.run((tx) => tx.execute(sql`insert into task_events (workspace_id, project_id, task_id, kind, to_value, source, occurred_at)
      select t.workspace_id, t.project_id, t.id, case when k = 0 then 'created' else 'status_changed' end::task_event_kind, '"todo"'::jsonb, 'manual', now() - interval '1 day' from tasks t, generate_series(0, 9) k where t.project_id = ${p}::uuid`));
    const ms = await begin();
    if (process.env.SHOW_NOTE) console.log(`START ${N} tasks, ${N * 10} events: ${Math.round(ms)} ms`);
    expect(ms).toBeLessThan(N * 2); // it took 13 ms a task before
    expect(await used()).toEqual([["false", N]]);

    // A task goes to review afterwards: the stored rows keep their value, later starts see it.
    await f.run((tx) => tx.execute(sql`insert into task_events (workspace_id, project_id, task_id, kind, to_value, source) select workspace_id, project_id, id, 'status_changed', '"in_review"'::jsonb, 'manual' from tasks where project_id = ${p}::uuid limit 1`));
    await add(3, 500_000);
    await begin();
    expect(await used()).toEqual([["false", N], ["true", 3]]);
  }, 120_000);

  it("two projects in one transaction each get their own value", async () => {
    const [a, b] = [(await newProject(f)).id, (await newProject(f)).id];
    const mk = (p: string, status: string) => f.run((tx, ctx) => createTask(tx, ctx, p, { title: "x", status } as never));
    const ids = [await mk(a, "todo"), await mk(b, "todo"), await mk(a, "todo"), await mk(b, "todo")].map((t) => t.id);
    await mk(b, "in_review");
    await f.run(async (tx, ctx) => { for (const taskId of ids) await updateTask(tx, ctx, { taskId, status: "in_progress" }); });
    expect(await Promise.all(ids.map(async (id) => (await row(id))!.facts.review_used))).toEqual([false, true, false, true]);
  });

  it("a filled row and the captured values cannot be changed", async () => {
    const t = await make({ title: "Fix the footer", status: "in_progress" });
    const set = (q: ReturnType<typeof sql>) => pgError(f.run((tx) => tx.execute(sql`update task_start_inputs set ${q} where task_id = ${t.id}`)));
    expect(await set(sql`title = 'today'`)).toMatch(/start-day values cannot change/);
    expect(await set(sql`facts = '{}'`)).toMatch(/start-day values cannot change/);
    await fillStartInputs(f.workspaceId, projectId, { read: { apiKey: null } });
    expect(await set(sql`inputs = '{}'`)).toMatch(/frozen/);
    const got = (await row(t.id))!;
    expect(got).toMatchObject({ source: "rule", ruleType: "bug", aiType: null });
    expect(got.inputs).toMatchObject({ n_deps: 0, blocked: 0 });
    expect(got.inputs).not.toHaveProperty("type_bug"); // the rules are not good enough to fill the type
  });

  it("does not capture backdated, imported, sub- or already finished tasks", async () => {
    const past = new Date(Date.now() - 3 * 86_400_000);
    const back = await make({ title: "Started last week" }, { at: past });
    await start(back.id, { at: past });
    const child = await make({ title: "Child", parentId: back.id });
    await start(child.id);
    const done = await make({ title: "Done at once", status: "done" });
    const imported = "00000000-0000-4000-8000-00000000a001";
    await f.run((tx, ctx) => insertTaskBatch(tx, ctx, projectId, [{ id: imported, draft: { title: "Imported", description: null, status: "in_progress", priority: "none", blockedReason: null } as never }], { source: "import" }));
    for (const id of [back.id, child.id, done.id, imported]) expect(await row(id)).toBeUndefined();
  });

  it("never sends the text of a task deleted before it was read", async () => {
    const t = await make({ title: "Fix private thing", status: "in_progress" });
    await f.run((tx, ctx) => deleteTask(tx, ctx, t.id));
    const ai = mock("story");
    await fillStartInputs(f.workspaceId, projectId, { read: ai.read });
    expect(ai.sent).toHaveLength(0);
    expect(await row(t.id)).toMatchObject({ title: null, source: "rule", ruleType: "bug", fallbackReason: NOT_SENT.gone });
  });

  it("two runs at once pay for one reading", async () => {
    await make({ title: "Add export", status: "in_progress" });
    const ai = mock("story");
    await Promise.all([1, 2].map(() => fillStartInputs(f.workspaceId, projectId, { read: ai.read })));
    expect(ai.sent).toHaveLength(1);
  });

  it("a failing capture does not stop the task from starting", async () => {
    const owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    try {
      await owner`alter table task_start_inputs add constraint boom check (title is distinct from 'Boom') not valid`;
      const t = await make({ title: "Boom", status: "in_progress" });
      expect(t.status).toBe("in_progress");
      expect(await row(t.id)).toBeUndefined();
    } finally {
      await owner`alter table task_start_inputs drop constraint if exists boom`;
      await owner.end({ timeout: 5 });
    }
  });

  it("reads the start day in UTC when the workspace time zone is not a real one", async () => {
    await f.run((tx) => tx.update(s.workspaces).set({ settings: { timezone: "Not/AZone" } }));
    const t = await make({ title: "Zone test", status: "in_progress" });
    expect((await row(t.id))!.startedOn).toBe(new Date().toISOString().slice(0, 10));
  });

  it("another workspace cannot read or claim the row", async () => {
    const g = await newFixture("start-inputs-other");
    expect(await withWorkspace({ workspaceId: g.workspaceId, userId: g.ctx.userId }, (tx) => tx.select().from(s.taskStartInputs))).toEqual([]);
    expect(await fillStartInputs(g.workspaceId, projectId, { read: { apiKey: null } })).toMatchObject({ filled: 0 });
  });
});

describe("the workspace switch for the start-day AI step", () => {
  async function workspace(name: string) {
    const w = await newFixture(name);
    const p = (await newProject(w)).id;
    return {
      w,
      p,
      begin: async (title: string) => (await w.run((tx, ctx) => createTask(tx, ctx, p, { title, status: "in_progress", priority: "high" } as never))).id,
      fill: (ai: ReturnType<typeof mock>) => fillStartInputs(w.workspaceId, p, { read: ai.read }),
      set: (on: boolean) => w.run((tx, ctx) => updateWorkspaceSettings(tx, ctx, { startDayAi: on })),
      stored: async (id: string) => (await w.run((tx) => tx.select().from(s.taskStartInputs).where(sql`task_id = ${id}`)))[0]!,
      raw: (settings: unknown) => w.run((tx) => tx.execute(sql`update workspaces set settings = ${JSON.stringify(settings)}::jsonb where id = ${w.workspaceId}`)),
      hits: () => w.run(async () => {
        const owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
        try {
          return Number((await owner`select coalesce(sum(count), 0) as n from rate_limits where key = ${`start-inputs:${w.workspaceId}`}`)[0]!.n);
        } finally {
          await owner.end({ timeout: 5 });
        }
      }),
    };
  }

  it("is off by default: with a key present nothing is sent, the code-read fields are stored and the text is erased", async () => {
    const x = await workspace("switch-default");
    const id = await x.begin("Fix the default");
    expect(await x.stored(id)).toMatchObject({ title: "Fix the default", inputs: null });
    const ai = mock("bug");
    expect(await x.fill(ai)).toMatchObject({ filled: 1, ai: 0, rule: 1, costUsd: 0 });
    expect(ai.sent).toHaveLength(0);
    expect(await x.hits()).toBe(0);
    const got = await x.stored(id);
    expect(got).toMatchObject({ title: null, description: null, source: "rule", aiType: null, ruleType: "bug", fallbackReason: NOT_SENT.switchedOff });
    expect(got.inputs).toMatchObject({ prio: 4, n_deps: 0 });
    expect(got.inputs).not.toHaveProperty("type_bug");
    expect(got.shadow).not.toBeNull();
  });

  it("on sends, off again stops, also for a task captured while it was on; on never sends a task already read", async () => {
    const x = await workspace("switch-toggle");
    const early = await x.begin("Fix before the switch");
    const ai = mock("bug");
    await x.fill(ai);
    await x.set(true);
    await x.fill(ai);
    await recomputeProject(x.p, x.w.workspaceId);
    expect(ai.sent).toHaveLength(0);
    expect((await x.stored(early)).fallbackReason).toBe(NOT_SENT.switchedOff);

    const on = await x.begin("Fix while on");
    await x.fill(ai);
    expect(ai.sent).toHaveLength(1);
    expect(ai.sent[0]).toContain("Fix while on");
    expect(await x.stored(on)).toMatchObject({ source: "ai", aiType: "bug", fallbackReason: null });
    expect(await x.hits()).toBe(1);

    const captured = await x.begin("Fix captured while on");
    await x.set(false);
    await x.fill(ai);
    expect(ai.sent).toHaveLength(1);
    expect(await x.stored(captured)).toMatchObject({ title: null, source: "rule", fallbackReason: NOT_SENT.switchedOff });
  });

  it("needs the switch on at the start and at the reading: text written while it was off is never sent", async () => {
    const x = await workspace("switch-both");
    const id = await x.begin("Written while the switch was off");
    await x.set(true);
    const ai = mock("bug");
    await x.fill(ai);
    expect(ai.sent).toHaveLength(0);
    expect(await x.stored(id)).toMatchObject({ title: null, description: null, source: "rule", fallbackReason: NOT_SENT.offAtStart });
  });

  it("a limit leaves the task and its text for the next run, oldest first", async () => {
    const x = await workspace("wait-limit");
    await x.set(true);
    const ids = [await x.begin("Fix one"), await x.begin("Fix two"), await x.begin("Fix three")];
    const ai = mock("bug");
    // Room for one reading in a run.
    const run = () => fillStartInputs(x.w.workspaceId, x.p, { read: { ...ai.read, concurrency: 1, maxCostUsd: 0.04, allow: async () => ai.sent.length < runs } });
    let runs = 1;
    expect(await run()).toMatchObject({ filled: 1, waiting: 2, ai: 1, rule: 0 });
    expect(await x.stored(ids[1]!)).toMatchObject({ title: "Fix two", inputs: null, claimedAt: null, sentAt: null });
    runs = 2;
    expect(await run()).toMatchObject({ filled: 1, waiting: 1 });
    runs = 3;
    expect(await run()).toMatchObject({ filled: 1, waiting: 0 });
    expect(ai.sent.map((s) => /Fix (\w+)/.exec(s)![1])).toEqual(["one", "two", "three"]);
    for (const id of ids) expect(await x.stored(id)).toMatchObject({ title: null, source: "ai", aiType: "bug" });
    expect(await fillStartInputs(x.w.workspaceId, x.p, { read: { ...ai.read, maxCostUsd: 0 } })).toMatchObject({ filled: 0, waiting: 0 });
  });

  it("a waiting task whose switch is turned off is not sent; a call that broke off is not repeated", async () => {
    const x = await workspace("wait-off");
    await x.set(true);
    const id = await x.begin("Fix waiting");
    const ai = mock("bug");
    expect(await fillStartInputs(x.w.workspaceId, x.p, { read: { ...ai.read, maxCostUsd: 0 } })).toMatchObject({ filled: 0, waiting: 1 });
    await x.set(false);
    await x.fill(ai);
    expect(await x.stored(id)).toMatchObject({ title: null, fallbackReason: NOT_SENT.switchedOff });

    // A run died after it sent the text: marked, and the claim has lapsed.
    await x.set(true);
    const died = await x.begin("Fix died");
    await x.w.run((tx) => tx.execute(sql`update task_start_inputs set claimed_at = now() - interval '1 hour', sent_at = now() - interval '1 hour' where task_id = ${died}`));
    expect(await pgError(x.w.run((tx) => tx.execute(sql`update task_start_inputs set sent_at = null where task_id = ${died}`)))).toMatch(/start-day values cannot change/);
    await x.fill(ai);
    expect(ai.sent).toHaveLength(0);
    expect(await x.stored(died)).toMatchObject({ title: null, source: "rule", fallbackReason: NOT_SENT.sentBefore });
  });

  it("the text is kept for 7 days at most, also in a project where nothing happens", async () => {
    const x = await workspace("wait-old");
    await x.set(true);
    const quiet = await x.begin("Fix quiet");
    const other = (await newProject(x.w)).id;
    const owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const age = async (days: number) => {
      await owner`alter table task_start_inputs disable trigger task_start_inputs_frozen`;
      try {
        await x.w.run((tx) => tx.execute(sql`update task_start_inputs set captured_at = now() - make_interval(hours => ${days * 24 + 1}) where task_id = ${quiet}`));
      } finally {
        await owner`alter table task_start_inputs enable trigger task_start_inputs_frozen`;
      }
    };
    const ai = mock("bug");
    try {
      await age(6);
      await fillStartInputs(x.w.workspaceId, other, { read: ai.read });
      expect(await x.stored(quiet)).toMatchObject({ title: "Fix quiet", inputs: null });
      await age(START_TEXT_DAYS);
      await fillStartInputs(x.w.workspaceId, other, { read: ai.read });
    } finally {
      await owner.end({ timeout: 5 });
    }
    expect(ai.sent).toHaveLength(0);
    expect(await x.stored(quiet)).toMatchObject({ title: null, description: null, source: "rule", fallbackReason: NOT_SENT.tooOld });
  });

  it("no key, off, and a failed call are three different reasons", async () => {
    const x = await workspace("switch-reasons");
    await x.set(true);
    const a = await x.begin("Fix a");
    await fillStartInputs(x.w.workspaceId, x.p, { read: { apiKey: null } });
    const b = await x.begin("Fix b");
    await fillStartInputs(x.w.workspaceId, x.p, { read: { apiKey: "test", client: { beta: { messages: { create: async () => { throw new Error("boom"); } } } } as never } });
    await x.set(false);
    const c = await x.begin("Fix c");
    await x.fill(mock("bug"));
    const reasons = await Promise.all([a, b, c].map(async (id) => (await x.stored(id)).fallbackReason));
    expect(reasons[0]).toBe(NOT_SENT.noKey);
    expect(reasons[2]).toBe(NOT_SENT.switchedOff);
    expect(reasons[1]).toBeTruthy();
    expect(Object.values(NOT_SENT)).not.toContain(reasons[1]);
  });

  it.each([["the text true", { startDayAi: "true" }], ["1", { startDayAi: 1 }], ["an object", { startDayAi: { on: true } }], ["null", { startDayAi: null }], ["settings that are a list", ["startDayAi"]], ["settings that are text", "startDayAi"]])(
    "a malformed setting means off: %s",
    async (name, settings) => {
      const x = await workspace("switch-malformed");
      await x.raw({});
      const id = await x.begin("Fix malformed");
      const ai = mock("bug");
      try {
        await x.raw(settings);
        await x.fill(ai);
        if (!name.startsWith("settings")) expect((await x.w.run((tx, ctx) => updateWorkspaceSettings(tx, ctx, { staleDays: 6 }))).settings.startDayAi).toBe(false);
      } finally {
        await x.raw({}); // other files share this database, and the daily job reads every workspace's settings
      }
      expect(ai.sent).toHaveLength(0);
      expect(await x.stored(id)).toMatchObject({ title: null, fallbackReason: NOT_SENT.switchedOff });
    },
  );

  it("one workspace's setting does not reach another", async () => {
    const a = await workspace("switch-a");
    const b = await workspace("switch-b");
    await a.set(true);
    await a.begin("Fix in A");
    const inB = await b.begin("Fix in B");
    const ai = mock("bug");
    await Promise.all([a.fill(ai), b.fill(ai)]);
    expect(ai.sent).toHaveLength(1);
    expect(ai.sent[0]).toContain("Fix in A");
    expect((await b.stored(inB)).fallbackReason).toBe(NOT_SENT.switchedOff);
  });

  it("the server action refuses anyone but a founder or admin, takes only true or false, and logs the change", async () => {
    const { w } = await workspace("switch-roles");
    const current = async () => (await w.run((tx) => tx.select({ v: s.workspaces.settings }).from(s.workspaces)))[0]!.v.startDayAi;
    for (const role of ["member", "team_lead", "viewer", "guest"] as const) {
      access = await w.addMember(role);
      expect(await actions.updateWorkspaceSettings({ startDayAi: true })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    }
    access = w.ctx;
    expect(await actions.updateWorkspaceSettings({ startDayAi: "true" })).toMatchObject({ ok: false, error: { code: "validation" } });
    expect(await current()).not.toBe(true);
    access = await w.addMember("admin");
    expect(await actions.updateWorkspaceSettings({ startDayAi: true })).toMatchObject({ ok: true, data: { settings: { startDayAi: true } } });
    expect(await current()).toBe(true);
    const log = await w.run((tx) => tx.select().from(s.activityLog).where(sql`action = 'workspace.settings_changed'`));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ actorUserId: access.userId, details: { changed: ["startDayAi"] } });
  });
});
