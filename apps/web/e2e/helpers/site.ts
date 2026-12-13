import { createHash, randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { adminSql, DEMO_PROJECT, ROLE_EMAIL, type RoleName } from "./roles";

/** Ids the route list needs, read once from the seeded demo workspace. */
export interface DemoIds {
  workspaceId: string;
  projectId: string;
  /** The demo founder's person id, for /team/scores/[personId]. */
  personId: string;
}

export async function demoIds(): Promise<DemoIds> {
  const sql = adminSql();
  try {
    const [r] = await sql<{ workspace_id: string; project_id: string; person_id: string }[]>`
      select p.workspace_id, p.id as project_id, pe.id as person_id from projects p
      join "user" u on u.email = ${ROLE_EMAIL.founder}
      join people pe on pe.workspace_id = p.workspace_id and pe.user_id = u.id
      where p.name = ${DEMO_PROJECT} limit 1`;
    if (!r) throw new Error("Demo data missing: SEED_TODAY=2026-12-11 pnpm db:seed");
    return { workspaceId: r.workspace_id, projectId: r.project_id, personId: r.person_id };
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** A fresh share link for the demo project (no password, names shown). Returns the token. */
export async function demoShareToken(ids: DemoIds, label = "e2e crawl"): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const sql = adminSql();
  try {
    await sql`insert into share_links (workspace_id, project_id, token_hash, label)
      values (${ids.workspaceId}, ${ids.projectId}, ${createHash("sha256").update(token).digest("hex")}, ${label})`;
  } finally {
    await sql.end({ timeout: 5 });
  }
  return token;
}

export interface RouteCase {
  /** Short name for reports and screenshot files. */
  name: string;
  path: string;
  /** A locator that is visible once the page has its real content (not the skeleton). */
  ready: string;
}

/** The main routes each role can open. Every one must render without console errors. */
export function routesFor(role: RoleName | "anon", ids: DemoIds, shareToken?: string): RouteCase[] {
  const p = `/projects/${ids.projectId}`;
  const project: RouteCase[] = [
    { name: "project-overview", path: p, ready: '[data-testid="burnup-svg"]' },
    { name: "project-tasks", path: `${p}?section=tasks`, ready: '[data-testid="task-list"]' },
    { name: "project-board", path: `${p}?section=tasks&view=board`, ready: '[data-testid="task-board"]' },
    { name: "project-timeline", path: `${p}?section=tasks&view=timeline`, ready: '[data-testid="task-timeline"]' },
    { name: "project-milestones", path: `${p}?section=milestones`, ready: '[role="tabpanel"]' },
    { name: "project-contributors", path: `${p}?section=contributors`, ready: '[role="tabpanel"]' },
    { name: "project-risks", path: `${p}?section=risks`, ready: '[role="tabpanel"]' },
    { name: "project-activity", path: `${p}?section=activity`, ready: '[role="tabpanel"]' },
  ];
  const common: RouteCase[] = [
    { name: "dashboard", path: "/projects", ready: '[data-testid="project-row"]' },
    ...project,
    { name: "score", path: "/score", ready: "main h1" },
    { name: "activity", path: "/activity", ready: "main h1" },
    { name: "settings", path: "/settings", ready: "main h1" },
  ];
  switch (role) {
    case "anon":
      return [
        { name: "sign-in", path: "/sign-in", ready: "form" },
        ...(shareToken ? [{ name: "share", path: `/s/${shareToken}`, ready: '[data-testid="share-dial"], main h1' }] : []),
      ];
    case "founder":
      return [
        ...common,
        { name: "project-settings", path: `${p}?section=settings`, ready: '[data-testid="project-settings"]' },
        { name: "score-november", path: "/score?month=2026-11", ready: "main h1" },
        { name: "portfolio", path: "/portfolio", ready: "main h1" },
        { name: "workload", path: "/workload", ready: "main h1" },
        { name: "new-project", path: "/projects/new", ready: "main h1" },
        { name: "new-blank", path: "/projects/new?from=blank", ready: '[data-testid="new-project-form"]' },
        { name: "new-prd", path: "/projects/new/prd", ready: "main h1" },
        { name: "new-notion", path: "/projects/new/notion", ready: "main h1" },
        { name: "team", path: "/team", ready: "main h1" },
        { name: "team-scores", path: "/team/scores", ready: "main h1" },
        { name: "team-person", path: `/team/scores/${ids.personId}`, ready: "main h1" },
        { name: "leaderboard", path: "/leaderboard", ready: "main h1" },
      ];
    case "member":
      return [
        ...common,
        { name: "portfolio", path: "/portfolio", ready: "main h1" },
        { name: "workload", path: "/workload", ready: "main h1" },
        { name: "leaderboard", path: "/leaderboard", ready: "main h1" },
        { name: "team-forbidden", path: "/team", ready: "main h1" },
      ];
    case "guest":
      return common;
  }
}

/** Console errors, warnings and uncaught exceptions on a page, collected from the moment this is called. */
export function watchConsole(page: Page) {
  const problems: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") problems.push(`console.${m.type()}: ${m.text()} (${m.location().url})`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  return problems;
}

/** True when the Next error overlay (dev) or the global error page is showing. */
export async function hasErrorOverlay(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const portal = document.querySelector("nextjs-portal");
    const overlay = portal?.shadowRoot?.querySelector("[data-nextjs-dialog], [data-nextjs-toast-errors-parent], [data-issues]");
    const global = /Application error: a (client|server)-side exception/.test(document.body.innerText);
    return !!overlay || global;
  });
}
