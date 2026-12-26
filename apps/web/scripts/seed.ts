import { randomUUID } from "node:crypto";
import { config } from "dotenv";
import { and, eq, sql } from "drizzle-orm";
import { closeDb, getDb } from "../src/db/client";
import { listUserWorkspaces, withWorkspace, type Tx } from "../src/db/rls";
import * as s from "../src/db/schema";
import { DEMO_EMAIL, seedSignInLines } from "../src/server/allowlist";
import { findUserByEmail, provisionPersonalWorkspace } from "../src/server/auth";
import { appUrl, getEnv } from "../src/server/env";
import { commitPlan } from "../src/server/services/baselines";
import { createCheckin } from "../src/server/services/checkins";
import { createMilestone } from "../src/server/services/milestones";
import { recomputeProjectInTx } from "../src/server/services/forecast";
import { createProject, deleteProject } from "../src/server/services/projects";
import { backfillSnapshots } from "../src/server/services/snapshots";
import { taskDraft, type TaskDraft } from "../src/server/services/schemas";
import { addAssignee, createTask, updateTask } from "../src/server/services/tasks";
import type { Ctx } from "../src/server/services/types";

/**
 * Demo data: one clearly labelled project, "Demo: Website relaunch", with fictional people.
 *
 *   SEED_EMAIL=you@example.com pnpm db:seed        (default demo@reckon.local)
 *
 * Signing in as the seeded user goes through ALLOWED_EMAILS like any other address: when the list
 * is set, add the seed address to it (the seed prints the exact line). There is no exception for it.
 *   SEED_TODAY=2026-12-11 pnpm db:seed             (pin "today" for reproducible dates)
 *
 * Deterministic: a seeded PRNG (mulberry32) drives every random choice, so the same SEED_TODAY
 * gives the same rows. Idempotent: it deletes and recreates only projects with
 * settings.demo = true. Every write goes through the service layer with a backdated clock, so
 * task_events, started_at, completed_at and reopen_count are exactly what the app would have
 * written over those eight weeks.
 */
config({ path: ".env.local", quiet: true });

const EMAIL = (process.env.SEED_EMAIL ?? DEMO_EMAIL).trim().toLowerCase();
const DAY = 86_400_000;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261211);
const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));

/** Today at 00:00 UTC. */
const today = (() => {
  const raw = process.env.SEED_TODAY;
  const d = raw ? new Date(`${raw}T00:00:00Z`) : new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
})();
/** The Monday on or before today - 56 days: day 0 of the project. */
const D0 = (() => {
  const d = new Date(today.getTime() - 56 * DAY);
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(d.getTime() - dow * DAY);
})();
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const dateAt = (offset: number) => ymd(new Date(D0.getTime() + offset * DAY));

/** A working-hours timestamp on project day `offset` (weekends move to the nearest weekday). */
function when(offset: number): Date {
  let d = new Date(D0.getTime() + offset * DAY);
  const dow = d.getUTCDay();
  if (dow === 6) d = new Date(d.getTime() - DAY);
  if (dow === 0) d = new Date(d.getTime() + DAY);
  const at = new Date(d.getTime() + (9 + int(0, 7)) * 3_600_000 + int(0, 59) * 60_000);
  return at > new Date(today.getTime() + 17 * 3_600_000) ? new Date(today.getTime() + 9 * 3_600_000) : at;
}

type Status = "backlog" | "todo" | "in_progress" | "in_review" | "done" | "cancelled";
type Size = "XS" | "S" | "M" | "L" | "XL";
interface Plan {
  key: number;
  title: string;
  ms: 0 | 1 | 2;
  points: number | null;
  size: Size | null;
  who: 0 | 1 | 2;
  /** Day the work started (null = not started). */
  start: number | null;
  /** Day it was first completed. */
  done: number | null;
  status: Status;
  /** Created after the baseline (scope added at day 28). */
  added?: boolean;
  /** Completed, reopened on `reopenAt`, completed again on `redone` (or still open). */
  reopen?: { at: number; redone: number | null };
  blocked?: { at: number; reason: string; until?: number };
  review?: boolean;
  /** Re-estimate: [day, new points, points it was planned with]. */
  reestimate?: [number, number, number];
  /** Cancelled on this day. */
  cancelled?: number;
}

const SIZE_OF: Record<number, Size> = { 1: "XS", 2: "S", 3: "M", 5: "L", 8: "XL" };
const t = (key: number, title: string, ms: 0 | 1 | 2, points: number | null, who: 0 | 1 | 2, start: number | null, done: number | null, status: Status, extra: Partial<Plan> = {}): Plan => ({
  key, title, ms, points, size: points ? SIZE_OF[points] : null, who, start, done, status, ...extra,
});

const PLAN: Plan[] = [
  // Milestone 1: discovery
  t(1, "Interview three stakeholders", 0, 3, 0, 1, 6, "done"),
  t(2, "Audit existing pages and traffic", 0, 5, 1, 1, 9, "done", { review: true }),
  t(3, "Inventory brand assets", 0, 2, 2, 2, 5, "done"),
  t(4, "Define success metrics", 0, 2, 0, 5, 8, "done"),
  t(5, "Content audit spreadsheet", 0, 5, 1, 6, 15, "done", { review: true }),
  t(6, "Competitor teardown", 0, 3, 2, 7, 13, "done"),
  t(7, "Sitemap proposal", 0, 3, 0, 10, 16, "done"),
  t(8, "Choose a CMS", 0, 2, 1, 9, 14, "done"),
  t(9, "Redirect map draft", 0, 3, 2, 14, 20, "done", { reopen: { at: 23, redone: 26 } }),
  t(10, "Stakeholder sign-off on scope", 0, 1, 0, 18, 21, "done"),
  // Milestone 2: design and build
  t(11, "Design system tokens", 1, 5, 0, 16, 27, "done", { review: true }),
  t(12, "Homepage wireframes", 1, 3, 2, 17, 24, "done"),
  t(13, "Homepage visual design", 1, 5, 0, 24, 34, "done", { review: true, reopen: { at: 36, redone: 38 } }),
  t(14, "Article template design", 1, 3, 2, 26, 33, "done"),
  t(15, "Navigation and footer", 1, 3, 1, 22, 31, "done"),
  t(16, "Set up CMS and staging", 1, 5, 1, 20, 29, "done", { blocked: { at: 24, reason: "Waiting on hosting access from IT", until: 26 } }),
  t(17, "Build homepage", 1, 8, 1, 34, 47, "done", { review: true, reestimate: [38, 8, 5] }),
  t(18, "Build article template", 1, 5, 1, 40, 50, "done", { review: true }),
  t(19, "Build landing page components", 1, 5, 2, 38, null, "in_progress", { reopen: { at: 54, redone: null }, done: 50 }),
  t(20, "Migrate blog posts (first 100)", 1, 8, 2, 42, null, "in_review"),
  t(21, "Accessibility pass on templates", 1, 3, 0, 50, null, "in_progress", { blocked: { at: 54, reason: "Waiting on contrast fixes from the brand team" } }),
  t(22, "Contact and forms", 1, 3, 1, 51, null, "in_progress"),
  t(23, "Search integration", 1, 5, 1, null, null, "todo"),
  t(24, "Image optimisation pipeline", 1, 3, 2, 47, 53, "done"),
  t(25, "Analytics and events setup", 1, 2, 2, 44, 49, "done"),
  t(26, "Cookie banner and consent", 1, 2, 0, 52, null, "in_review"),
  t(27, "Legal pages copy", 1, 1, 0, null, null, "todo", { blocked: { at: 52, reason: "Legal review pending" } }),
  t(28, "Staging QA checklist", 1, null, 2, null, null, "todo"),
  // Scope added at day 28
  t(29, "Add case studies section", 1, 5, 1, 41, 49, "done", { added: true }),
  t(30, "Newsletter signup flow", 1, 3, 2, 54, null, "in_progress", { added: true }),
  t(31, "Pricing page redesign", 1, 5, 0, null, null, "todo", { added: true }),
  t(32, "Event landing page", 1, 3, 2, 42, 46, "done", { added: true }),
  t(33, "Multilingual support spike", 1, 3, 1, null, null, "cancelled", { added: true, cancelled: 44 }),
  t(34, "Blog category pages", 1, 2, 2, 48, 51, "done", { added: true }),
  // Milestone 3: launch
  t(35, "Redirect and 301 testing", 2, 3, 2, null, null, "todo"),
  t(36, "Performance budget check", 2, 2, 1, null, null, "backlog"),
  t(37, "Launch runbook and rollback plan", 2, null, 0, null, null, "backlog"),
  t(38, "DNS cutover rehearsal", 2, 3, 1, null, null, "backlog"),
  t(39, "Post-launch monitoring", 2, 2, 2, null, null, "backlog"),
  t(40, "Handover docs and training", 2, null, 0, null, null, "backlog"),
];

const PEOPLE = ["Demo: Asha", "Demo: Ben", "Demo: Chen"];
const MILESTONES = [
  { name: "Discovery and content audit", dueDay: 21, weight: 1 },
  { name: "Design and build", dueDay: 63, weight: 3 },
  { name: "Launch and handover", dueDay: 84, weight: 1 },
];

/** Planned due day for a task: near its actual finish for finished work, spread across the milestone otherwise. */
function dueDay(p: Plan): number {
  if (p.status === "cancelled") return 49;
  if (p.done !== null) return Math.max(3, p.done + int(-3, 5));
  if (p.ms === 1) return int(54, 63);
  if (p.ms === 2) return int(70, 84);
  return 28;
}

const CHECKINS: { week: number; confidence: number; note: string; blockers: string | null; next: string | null }[] = [
  { week: 1, confidence: 4, note: "Kick-off done. Stakeholder interviews are booked and the traffic audit has started.", blockers: null, next: "Finish the audit and the asset inventory." },
  { week: 2, confidence: 4, note: "Audit and metrics are done. The content audit is bigger than expected but on pace.", blockers: null, next: "Sitemap proposal and CMS choice." },
  { week: 3, confidence: 5, note: "Discovery is finished a few days early. Scope signed off by the stakeholders.", blockers: null, next: "Start design tokens and CMS staging." },
  { week: 4, confidence: 4, note: "Design tokens are close. Staging is slower than planned.", blockers: "Hosting access from IT took four days.", next: "Homepage visual design, article template." },
  { week: 5, confidence: 3, note: "Client asked for case studies, an events page and a multilingual spike. Added to scope.", blockers: "Scope grew by about six tasks.", next: "Decide whether to move the launch date." },
  { week: 6, confidence: 3, note: "Homepage design was reopened once after review. Build of the homepage is under way.", blockers: null, next: "Finish homepage build, start the article template." },
  { week: 7, confidence: 3, note: "Homepage and article template are built. Blog migration has started and is the biggest remaining item.", blockers: "Contrast fixes pending from the brand team.", next: "Accessibility pass, forms, landing components." },
  { week: 8, confidence: 3, note: "Landing components were reopened after QA found layout bugs. Legal copy is waiting on review.", blockers: "Legal review pending. Contrast fixes pending.", next: "Finish migration, search, QA checklist." },
];

interface Op {
  at: Date;
  seq: number;
  run: (tx: Tx, ctx: Ctx) => Promise<unknown>;
}

async function resolveContext(): Promise<Ctx> {
  let user = await findUserByEmail(EMAIL);
  if (!user) {
    const id = randomUUID();
    await getDb().insert(s.user).values({ id, name: "Demo user", email: EMAIL, emailVerified: true });
    await provisionPersonalWorkspace({ id, name: "Demo user", email: EMAIL });
    user = await findUserByEmail(EMAIL);
    console.info(`created user ${EMAIL}`);
  }
  if (!user) throw new Error("could not create the seed user");
  let list = await listUserWorkspaces(user.id);
  if (list.length === 0) {
    await provisionPersonalWorkspace({ id: user.id, name: user.name, email: user.email });
    list = await listUserWorkspaces(user.id);
  }
  const first = list[0];
  if (first.role !== "founder" && first.role !== "admin") {
    throw new Error(`${EMAIL} is a ${first.role}; seeding needs a founder or admin (it deletes the previous demo project)`);
  }
  return { userId: user.id, workspaceId: first.workspaceId, role: first.role };
}

async function main() {
  getEnv();
  const ctx = await resolveContext();

  const summary = await withWorkspace({ workspaceId: ctx.workspaceId, userId: ctx.userId }, async (tx) => {
    // Idempotent: remove only previous demo projects.
    const old = await tx
      .select({ id: s.projects.id })
      .from(s.projects)
      .where(and(eq(s.projects.workspaceId, ctx.workspaceId), sql`${s.projects.settings} ->> 'demo' = 'true'`));
    for (const o of old) await deleteProject(tx, ctx, o.id);

    const startAt = when(0);
    const { project, milestoneIds } = await (async () => {
      const r = await createProject(
        tx,
        ctx,
        {
          name: "Demo: Website relaunch",
          description: "Demo data. A fictional website relaunch with fictional people, generated by scripts/seed.ts. Safe to delete.",
          startDate: ymd(D0),
          targetDate: dateAt(84),
          progressMethod: "weighted_effort",
          colour: "#c2410c",
        },
        { at: startAt },
      );
      await tx.update(s.projects).set({ settings: { demo: true } }).where(eq(s.projects.id, r.project.id));
      const ids: string[] = [];
      for (const m of MILESTONES) {
        const created = await createMilestone(tx, ctx, { projectId: r.project.id, name: m.name, weight: m.weight, dueDate: dateAt(m.dueDay) }, { at: startAt });
        ids.push(created.id);
      }
      return { project: r.project, milestoneIds: ids };
    })();

    const peopleIds: string[] = [];
    // The first demo person ("Demo: Asha") is the signed-in demo user's own person, so /score has real data to show.
    // The other two stay fictional people without a user. The tasks and the project name carry the "Demo:" label.
    const [me] = await tx.select({ id: s.people.id }).from(s.people).where(and(eq(s.people.workspaceId, ctx.workspaceId), eq(s.people.userId, ctx.userId)));

    const taskIds = new Map<number, string>();
    const draftOf = (p: Plan): TaskDraft =>
      taskDraft.parse({
        title: p.title,
        status: p.status === "backlog" ? "backlog" : "todo",
        priority: p.blocked ? "high" : "none",
        size: p.reestimate ? SIZE_OF[p.reestimate[2]] : p.size,
        estimatePoints: p.reestimate ? p.reestimate[2] : p.points,
        milestoneId: milestoneIds[p.ms],
        startDate: p.start !== null ? dateAt(p.start) : null,
        dueDate: dateAt(dueDay(p)),
      });
    const create = async (p: Plan, at: Date) => {
      const task = await createTask(tx, ctx, project.id, draftOf(p), { at, source: "manual" });
      taskIds.set(p.key, task.id);
      const person = await addAssignee(tx, ctx, p.who === 0 && me ? { taskId: task.id, personId: me.id } : { taskId: task.id, name: PEOPLE[p.who] }, { at });
      if (!peopleIds.includes(person.assignees[0].id)) peopleIds.push(person.assignees[0].id);
    };

    // Day 0: the plan, then the baseline.
    for (const p of PLAN.filter((x) => !x.added)) await create(p, new Date(startAt.getTime() + p.key * 60_000));
    await commitPlan(tx, ctx, project.id, { at: new Date(startAt.getTime() + 45 * 60_000) });

    // Everything after day 0, in time order.
    const ops: Op[] = [];
    let seq = 0;
    const add = (at: Date, run: Op["run"]) => ops.push({ at, seq: seq++, run });
    const move = (p: Plan, at: Date, status: Status) =>
      add(at, (tx2, c) => updateTask(tx2, c, { taskId: taskIds.get(p.key)!, status }, { at }));

    for (const p of PLAN) {
      if (p.added) add(when(28), async () => create(p, when(28)));
      const doneAt = p.done !== null ? when(p.done) : null;
      if (p.start !== null) {
        const startAtP = when(p.start);
        move(p, startAtP, "in_progress");
        if (p.review && p.done !== null) move(p, new Date(Math.max(startAtP.getTime() + 3_600_000, doneAt!.getTime() - DAY)), "in_review");
        if (p.status === "in_review" && !p.reopen) move(p, when(Math.min(p.start + 4, 55)), "in_review");
      }
      if (doneAt) move(p, doneAt, "done");
      if (p.reopen) {
        const re = when(p.reopen.at);
        move(p, re, "in_progress");
        if (p.reopen.redone !== null) move(p, when(p.reopen.redone), "done");
      }
      if (p.blocked) {
        const b = p.blocked;
        const at = when(b.at);
        add(at, (tx2, c) => updateTask(tx2, c, { taskId: taskIds.get(p.key)!, blockedReason: b.reason }, { at }));
        if (b.until !== undefined) {
          const un = when(b.until);
          add(un, (tx2, c) => updateTask(tx2, c, { taskId: taskIds.get(p.key)!, blockedReason: null }, { at: un }));
        }
      }
      if (p.reestimate) {
        const [day, pts] = p.reestimate;
        const at = when(day);
        add(at, (tx2, c) => updateTask(tx2, c, { taskId: taskIds.get(p.key)!, estimatePoints: pts, size: SIZE_OF[pts] }, { at }));
      }
      if (p.key === 20) {
        const at = when(47);
        add(at, (tx2, c) => updateTask(tx2, c, { taskId: taskIds.get(p.key)!, dueDate: dateAt(58), baselineReason: "The content is ready later than planned" }, { at }));
      }
      if (p.cancelled !== undefined) move(p, when(p.cancelled), "cancelled");
    }
    for (const c of CHECKINS) {
      // Friday of that week, late afternoon.
      const at = new Date(when(c.week * 7 - 3).getTime());
      add(at, (tx2, ctx2) =>
        createCheckin(tx2, ctx2, { projectId: project.id, note: c.note, confidence: c.confidence, blockers: c.blockers, nextSteps: c.next, taskMoves: [] }, { at }),
      );
    }

    ops.sort((a, b) => a.at.getTime() - b.at.getTime() || a.seq - b.seq);
    for (const op of ops) await op.run(tx, ctx);

    // History for the burn-up and calibration: one snapshot per day, replayed from the event log,
    // then today's forecast cache. With SEED_TODAY pinned, "now" is the end of that day.
    const now = process.env.SEED_TODAY ? new Date(today.getTime() + 23 * 3_600_000) : undefined;
    const backfill = await backfillSnapshots(tx, project.id, { now });
    const today0 = await recomputeProjectInTx(tx, project.id, { now });

    const [counts] = Array.from(
      await tx.execute<{ tasks: number; events: number; checkins: number }>(sql`
        select (select count(*) from tasks where project_id = ${project.id})::int as tasks,
               (select count(*) from task_events where project_id = ${project.id})::int as events,
               (select count(*) from status_updates where project_id = ${project.id})::int as checkins`),
    );
    return { projectId: project.id, replaced: old.length, ...counts, snapshots: backfill.rows, from: backfill.from, health: today0.health };
  });

  console.info(`seeded "Demo: Website relaunch" for ${EMAIL}: ${summary.tasks} tasks, ${summary.events} task events, ${summary.checkins} check-ins (replaced ${summary.replaced} previous demo project${summary.replaced === 1 ? "" : "s"})`);
  console.info(`project ${summary.projectId}, day 0 = ${ymd(D0)}, today = ${ymd(today)}`);
  console.info(`snapshots: ${summary.snapshots} days from ${summary.from}; health today: ${summary.health}`);
  for (const line of seedSignInLines(EMAIL, getEnv().ALLOWED_EMAILS, appUrl())) console.info(line);
}

main()
  .then(() => closeDb())
  .catch(async (err: unknown) => {
    console.error("seed failed:", err);
    await closeDb();
    process.exit(1);
  });
