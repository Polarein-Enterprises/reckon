import { createHash, randomBytes, randomUUID, scryptSync } from "node:crypto";
import { expect, test } from "./helpers/test";
import { config } from "dotenv";
import path from "node:path";
import postgres from "postgres";

config({ path: path.join(__dirname, "../.env.local"), quiet: true });

/**
 * Seeds a workspace, a project and a share link straight into the database as the owner
 * role (the service layer is server-only and cannot be imported here), then exercises the
 * public page in a logged-out browser context.
 */
async function seedShare(projectName: string) {
  const url = process.env.DATABASE_OWNER_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_OWNER_URL is not set (apps/web/.env.local)");
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const linkId = randomUUID();
  const token = randomBytes(32).toString("base64url");
  try {
    await sql.begin(async (tx) => {
      await tx`select set_config('app.workspace_id', ${workspaceId}, true)`;
      await tx`insert into workspaces (id, name) values (${workspaceId}, 'e2e share')`;
      await tx`insert into projects (workspace_id, id, name) values (${workspaceId}, ${projectId}, ${projectName})`;
      await tx`insert into tasks (workspace_id, project_id, title, status) values (${workspaceId}, ${projectId}, 'Visible task', 'done')`;
      await tx`insert into share_links (workspace_id, id, project_id, token_hash) values (${workspaceId}, ${linkId}, ${projectId}, ${createHash("sha256").update(token).digest("hex")})`;
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
  const revoke = async () => {
    const s = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await s.begin(async (tx) => {
        await tx`select set_config('app.workspace_id', ${workspaceId}, true)`;
        await tx`update share_links set revoked_at = now() where id = ${linkId}`;
      });
    } finally {
      await s.end({ timeout: 5 });
    }
  };
  return { token, revoke };
}

test("a share link shows the project to a logged-out visitor, and stops after revoking", async ({ page }) => {
  const name = `Shared e2e ${Date.now()}`;
  const { token, revoke } = await seedShare(name);

  const res = await page.goto(`/s/${token}`);
  expect(res?.status()).toBe(200);
  expect(res?.headers()["x-robots-tag"]).toContain("noindex");
  expect(res?.headers()["cache-control"]).toContain("no-store");
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.getByText("Visible task")).toBeVisible();

  await revoke();
  // The page streams, so the status stays 200; the not-found UI replaces the content.
  await page.goto(`/s/${token}`);
  await expect(page.getByText("This link doesn’t work")).toBeVisible();
  await expect(page.getByText(name)).toHaveCount(0);
  await expect(page.getByText("Visible task")).toHaveCount(0);
});

test("an unknown token shows the not-found page", async ({ page }) => {
  await page.goto(`/s/${randomBytes(32).toString("base64url")}`);
  await expect(page.getByText("This link doesn’t work")).toBeVisible();
  await expect(page.getByText("It may have been revoked or expired.")).toBeVisible();
});

/**
 * A share link for the seeded "Demo: Website relaunch" project (pnpm db:seed), created straight in the
 * database. The password hash uses the same format as src/server/crypto.ts (scrypt$salt$hash, base64url).
 */
async function seedDemoLink(opts: { hideNames?: boolean; hideTaskDetails?: boolean; dialOnly?: boolean; password?: string } = {}) {
  const url = process.env.DATABASE_OWNER_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_OWNER_URL is not set");
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  const token = randomBytes(32).toString("base64url");
  let linkId = "";
  let workspaceId = "";
  try {
    const [u] = await sql`select id from "user" where email = 'demo@reckon.local'`;
    if (!u) throw new Error("Demo data missing: run pnpm db:seed");
    // The membership lookup is a definer function meant for the app role.
    const app = postgres(process.env.DATABASE_URL ?? url, { max: 1, onnotice: () => {} });
    try {
      const [w] = await app.begin(async (tx) => {
        await tx`select set_config('app.user_id', ${u.id as string}, true)`;
        return tx`select workspace_id from app_user_workspaces(${u.id as string}::uuid) limit 1`;
      });
      workspaceId = w!.workspace_id as string;
    } finally {
      await app.end({ timeout: 5 });
    }
    await sql.begin(async (tx) => {
      await tx`select set_config('app.workspace_id', ${workspaceId}, true)`;
      const [p] = await tx`select id from projects where name = 'Demo: Website relaunch' limit 1`;
      if (!p) throw new Error("Demo project missing: run pnpm db:seed");
      let hash: string | null = null;
      if (opts.password) {
        const salt = randomBytes(16);
        hash = `scrypt$${salt.toString("base64url")}$${scryptSync(opts.password.normalize("NFKC"), salt, 64).toString("base64url")}`;
      }
      const [l] = await tx`insert into share_links (workspace_id, project_id, token_hash, hide_names, hide_task_details, dial_only, password_hash)
        values (${workspaceId}, ${p.id as string}, ${createHash("sha256").update(token).digest("hex")}, ${opts.hideNames ?? false}, ${opts.hideTaskDetails ?? false}, ${opts.dialOnly ?? false}, ${hash}) returning id`;
      linkId = l!.id as string;
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
  const revoke = async () => {
    const s = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await s.begin(async (tx) => {
        await tx`select set_config('app.workspace_id', ${workspaceId}, true)`;
        await tx`update share_links set revoked_at = now() where id = ${linkId}`;
      });
    } finally {
      await s.end({ timeout: 5 });
    }
  };
  return { token, revoke };
}

const REAL_NAMES = ["Demo: Ben", "Demo: Chen", "Demo user"];

test("the share page shows the engine's dial, a burn-up chart and, with names hidden, no real people", async ({ page }) => {
  const { token, revoke } = await seedDemoLink({ hideNames: true });
  try {
    await page.goto(`/s/${token}`);
    await expect(page.getByRole("heading", { level: 1, name: "Demo: Website relaunch" })).toBeVisible();
    const dial = page.getByRole("img", { name: /percent done|Done, / });
    await expect(dial).toBeVisible();
    // The dial centre is the engine's text, shown as given: it equals the number in its screen-reader label.
    const label = (await dial.getAttribute("aria-label")) ?? "";
    const n = /^(?:Done, )?(less than 1|\d+) percent/.exec(label)?.[1];
    expect(n, label).toBeTruthy();
    await expect(dial.getByText(n === "less than 1" ? "<1" : (n as string), { exact: true })).toBeVisible();
    await expect(page.locator('[data-testid="burnup-svg"]:visible')).toBeVisible();
    await expect(page.getByText("Planned finish")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Milestones" })).toBeVisible();
    await expect(page.getByText("Contributor 1").first()).toBeVisible();
    const html = await page.content();
    for (const real of REAL_NAMES) expect(html).not.toContain(real);

    await page.getByRole("button", { name: "How is this calculated?" }).click();
    await expect(page.getByText("How these numbers are worked out")).toBeVisible();
  } finally {
    await revoke();
  }
});

test("hiding task details removes titles and the dial-only option removes the chart and the list", async ({ page }) => {
  const a = await seedDemoLink({ hideTaskDetails: true });
  const b = await seedDemoLink({ dialOnly: true });
  try {
    await page.goto(`/s/${a.token}`);
    await expect(page.getByText("Task details are hidden on this link.")).toBeVisible();
    await expect(page.getByText("Build homepage")).toHaveCount(0);
    await page.goto(`/s/${b.token}`);
    await expect(page.getByRole("heading", { name: "Milestones" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Tasks" })).toHaveCount(0);
    await expect(page.locator('[data-testid="burnup-svg"]')).toHaveCount(0);
  } finally {
    await a.revoke();
    await b.revoke();
  }
});

test("a password-protected link asks for the password, explains a wrong one, then opens", async ({ page }) => {
  const { token, revoke } = await seedDemoLink({ password: "correct horse" });
  try {
    await page.goto(`/s/${token}`);
    await expect(page.getByRole("heading", { name: "This project needs a password" })).toBeVisible();
    await expect(page.getByText("Demo: Website relaunch")).toHaveCount(0);
    await page.getByLabel("Password").fill("wrong one");
    await page.getByRole("button", { name: "View project" }).click();
    await expect(page.getByText("That password didn’t match")).toBeVisible();
    await page.getByLabel("Password").fill("correct horse");
    await page.getByRole("button", { name: "View project" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Demo: Website relaunch" })).toBeVisible();
    // The proof cookie keeps working on reload.
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Demo: Website relaunch" })).toBeVisible();
  } finally {
    await revoke();
  }
});

test("a revoked demo link shows the not-found state", async ({ page }) => {
  const { token, revoke } = await seedDemoLink();
  await page.goto(`/s/${token}`);
  await expect(page.getByRole("heading", { level: 1, name: "Demo: Website relaunch" })).toBeVisible();
  await revoke();
  await page.goto(`/s/${token}`);
  await expect(page.getByText("This link doesn’t work")).toBeVisible();
  await expect(page.getByText("Demo: Website relaunch")).toHaveCount(0);
});
