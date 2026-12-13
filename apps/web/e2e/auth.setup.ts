import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test as setup, type Browser } from "./helpers/test";
import { readSignInCode } from "./helpers/otp";
import { adminSql, DEMO_PROJECT, ROLE_EMAIL, STATE, type RoleName } from "./helpers/roles";

/*
 * E2ESESS: sign in once per role and save the browser state, so specs never ask for codes (the
 * limit is 5 per address per 10 minutes). A saved state that still has a live session is reused
 * as is, so back-to-back runs send no codes at all.
 *
 * founder = demo@reckon.local, the seeded owner of "Demo: Website relaunch".
 * member  = e2e-member@example.com, a member of the demo workspace.
 * guest   = e2e-guest@example.com, a guest who was invited to the demo project only.
 * Phase 2 is switched on for the demo workspace so /team and /leaderboard can be checked.
 */

async function sessionEmail(browser: Browser, file: string): Promise<string | null> {
  if (!existsSync(file)) return null;
  const ctx = await browser.newContext({ storageState: file });
  try {
    const res = await ctx.request.get("/api/auth/get-session");
    if (!res.ok()) return null;
    const body = (await res.json()) as { user?: { email?: string } } | null;
    return body?.user?.email ?? null;
  } finally {
    await ctx.close();
  }
}

async function signInAndSave(browser: Browser, role: RoleName) {
  const email = ROLE_EMAIL[role];
  if ((await sessionEmail(browser, STATE[role])) === email) return;
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto("/sign-in");
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await page.getByLabel("Code").fill(await readSignInCode(email));
  await expect(page).toHaveURL(/\/projects$/, { timeout: 15_000 });
  await ctx.storageState({ path: STATE[role] });
  await ctx.close();
}

setup("sign in founder, member and guest", async ({ browser }) => {
  setup.setTimeout(60_000);
  mkdirSync(path.dirname(STATE.founder), { recursive: true });
  const sql = adminSql();
  try {
    const [demo] = await sql<{ workspace_id: string; project_id: string }[]>`
      select p.workspace_id, p.id as project_id from projects p
      join memberships m on m.workspace_id = p.workspace_id and m.role = 'founder'
      join "user" u on u.id = m.user_id and u.email = ${ROLE_EMAIL.founder}
      where p.name = ${DEMO_PROJECT} limit 1`;
    if (!demo) throw new Error(`No "${DEMO_PROJECT}" for ${ROLE_EMAIL.founder}. Run: SEED_TODAY=2026-12-11 pnpm db:seed`);
    await sql`update workspaces set settings = settings || '{"phase2Enabled": true}'::jsonb where id = ${demo.workspace_id}`;

    for (const role of ["founder", "member", "guest"] as const) await signInAndSave(browser, role);

    // Move member and guest into the demo workspace (idempotent).
    for (const role of ["member", "guest"] as const) {
      const [u] = await sql<{ id: string }[]>`select id from "user" where email = ${ROLE_EMAIL[role]}`;
      if (!u) throw new Error(`no user row for ${ROLE_EMAIL[role]}`);
      await sql`delete from memberships where user_id = ${u.id} and workspace_id <> ${demo.workspace_id}`;
      await sql`
        insert into memberships (workspace_id, id, user_id, role) values (${demo.workspace_id}, ${randomUUID()}, ${u.id}, ${role}::membership_role)
        on conflict (workspace_id, user_id) do update set role = excluded.role`;
      const name = role === "member" ? "Demo: Member" : "Demo: Guest";
      const [p] = await sql`select 1 from people where workspace_id = ${demo.workspace_id} and user_id = ${u.id}`;
      if (!p) await sql`insert into people (workspace_id, id, user_id, display_name, email) values (${demo.workspace_id}, ${randomUUID()}, ${u.id}, ${name}, ${ROLE_EMAIL[role]})`;
      if (role === "guest") {
        const [g] = await sql`select 1 from project_members where workspace_id = ${demo.workspace_id} and project_id = ${demo.project_id} and user_id = ${u.id}`;
        if (!g) await sql`insert into project_members (workspace_id, id, project_id, user_id, role) values (${demo.workspace_id}, ${randomUUID()}, ${demo.project_id}, ${u.id}, 'viewer')`;
      }
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
});
