import { expect, test, type Page } from "./helpers/test";
import path from "node:path";
import { config } from "dotenv";
import postgres from "postgres";
import { signIn } from "./helpers/auth";

config({ path: path.join(__dirname, "../.env.local"), quiet: true });

/**
 * The share dialog on a real project page, signed in as a new founder with one project. Creates a
 * link, checks the "shown once" copy, opens it logged out, revokes it with confirmation and checks
 * it stops working at once.
 *
 * SH3_SCREENSHOTS=<dir> also saves the dialog at each step (one per Playwright project).
 */

/** Signs in as a new user and gives their personal workspace one project with a few tasks. */
async function signInWithProject(page: Page, tag: string): Promise<string> {
  const email = await signIn(page, tag);
  const owner = process.env.DATABASE_OWNER_URL ?? process.env.DATABASE_URL;
  const appUrl = process.env.DATABASE_URL ?? owner;
  if (!owner || !appUrl) throw new Error("DATABASE_URL is not set");
  const app = postgres(appUrl, { max: 1, onnotice: () => {} });
  const sql = postgres(owner, { max: 1, onnotice: () => {} });
  try {
    const [u] = await sql`select id from "user" where email = ${email}`;
    const [w] = await app.begin(async (tx) => {
      await tx`select set_config('app.user_id', ${u!.id as string}, true)`;
      return tx`select workspace_id from app_user_workspaces(${u!.id as string}::uuid) limit 1`;
    });
    const ws = w!.workspace_id as string;
    return await sql.begin(async (tx) => {
      await tx`select set_config('app.workspace_id', ${ws}, true)`;
      const [p] = await tx`insert into projects (workspace_id, name) values (${ws}, 'Client portal') returning id`;
      await tx`insert into tasks (workspace_id, project_id, title, status) values (${ws}, ${p!.id as string}, 'A task', 'done')`;
      return p!.id as string;
    });
  } finally {
    await app.end({ timeout: 5 });
    await sql.end({ timeout: 5 });
  }
}
const SHOTS = process.env.SH3_SCREENSHOTS;
const shot = (page: Page, project: string, step: string) =>
  SHOTS ? page.screenshot({ path: path.join(SHOTS, `sh3-share-dialog-${project}-${step}.png`) }) : Promise.resolve();

test("create a link, see it once, revoke it with confirmation", async ({ page, browser }, info) => {
  const projectId = await signInWithProject(page, "sharedlg");
  await page.goto(`/projects/${projectId}`);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: /^Share / })).toBeVisible();
  await shot(page, info.project.name, "1-open");

  await dialog.getByRole("button", { name: "New link" }).click();
  await dialog.getByLabel(/^Name/).fill("E2E client link");
  await dialog.getByLabel("Hide names").check();
  await dialog.getByLabel("Password (optional)").fill("short");
  await dialog.getByRole("button", { name: "Create link" }).click();
  // The password rule comes back from the server, next to the field.
  await expect(dialog.getByText("Use at least 8 characters")).toBeVisible();
  await dialog.getByLabel("Password (optional)").fill("correct horse");
  await shot(page, info.project.name, "2-form");
  await dialog.getByRole("button", { name: "Create link" }).click();

  await expect(dialog.getByText("Copy this link now. We only show it once.")).toBeVisible();
  const url = await dialog.getByLabel("Share link").inputValue();
  expect(url).toMatch(/\/s\/[\w-]{20,}$/);
  await shot(page, info.project.name, "3-created");
  await expect(dialog.getByText("E2E client link").first()).toBeVisible();

  // Logged out, the password gate shows; the link is live.
  const anon = await browser.newContext();
  const visitor = await anon.newPage();
  const sharePath = new URL(url).pathname;
  await visitor.goto(sharePath);
  await expect(visitor.getByRole("heading", { name: "This project needs a password" })).toBeVisible();

  // Revoke asks first, then takes effect immediately.
  await dialog.getByRole("button", { name: "I’ve copied it" }).click();
  await dialog.getByRole("button", { name: "Revoke E2E client link" }).click();
  await expect(dialog.getByText("Anyone using it loses access straight away")).toBeVisible();
  await shot(page, info.project.name, "4-confirm");
  await dialog.getByRole("button", { name: "Revoke link" }).click();
  await expect(dialog.getByText(/Revoked/)).toBeVisible();
  await visitor.goto(sharePath);
  await expect(visitor.getByText("This link doesn’t work")).toBeVisible();
  await anon.close();
});

test("invite by email shows a pending invitation", async ({ page }) => {
  const projectId = await signInWithProject(page, "invite");
  await page.goto(`/projects/${projectId}`);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const email = `invitee-${Date.now()}@example.com`;
  await dialog.getByLabel("Invite by email").fill(email);
  await dialog.getByRole("button", { name: "Invite", exact: true }).click();
  await expect(dialog.getByText(`Invitation sent to ${email}`)).toBeVisible();
  await expect(dialog.getByText(email).nth(1)).toBeVisible();
});
