import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "./helpers/test";
import { config } from "dotenv";
import path from "node:path";
import postgres from "postgres";
import { signIn } from "./helpers/auth";
import { closeDb } from "./helpers/otp";

config({ path: path.join(__dirname, "../.env.local"), quiet: true });

/**
 * Phase 2 behind the flag. Run twice:
 *   FEATURE_PHASE2=1 pnpm e2e e2e/phase2.spec.ts                         (flag on: settings, toggling, roles)
 *   FEATURE_PHASE2=0 E2E_PHASE2=off E2E_PORT=3101 pnpm e2e e2e/phase2.spec.ts   (flag off: everything 404)
 */
const FLAG_OFF = process.env.E2E_PHASE2 === "off";
const NOT_FOUND = "We can’t find that page";

let sql: ReturnType<typeof postgres> | undefined;
// E2E_ADMIN_URL: a superuser URL (default: the owner URL's database as user postgres, trust auth on localhost).
const adminUrl = () => process.env.E2E_ADMIN_URL ?? (process.env.DATABASE_OWNER_URL ?? process.env.DATABASE_URL!).replace(/\/\/[^@]*@/, "//postgres@");
const db = () => (sql ??= postgres(adminUrl(), { max: 1 }));

test.afterAll(async () => {
  await sql?.end();
  sql = undefined;
  await closeDb();
});

/** Moves a freshly signed-in user into another user's workspace with a role (their own workspace is removed from the picture). */
async function moveInto(email: string, founderEmail: string, role: string) {
  const [u] = await db()`select id, name from "user" where email = ${email}`;
  const uid = u!.id as string;
  // Forced row level security applies to the owner role too, so this setup step uses a superuser connection.
  const [f] = await db()`select m.workspace_id from memberships m join "user" x on x.id = m.user_id where x.email = ${founderEmail}`;
  const target = f!.workspace_id as string;
  await db()`delete from memberships where user_id = ${uid}`;
  await db()`insert into memberships (workspace_id, id, user_id, role) values (${target}, ${randomUUID()}, ${uid}, ${role}::membership_role)`;
  await db()`insert into people (workspace_id, id, user_id, display_name, email) values (${target}, ${randomUUID()}, ${uid}, ${"Demo: " + (u!.name as string)}, ${email}) on conflict do nothing`;
}

const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });

test.describe("flag on", () => {
  test.skip(FLAG_OFF, "needs FEATURE_PHASE2=1");

  test("settings save with a specific toast, weights are validated, and the choice persists", async ({ page }) => {
    await signIn(page, "ph2-settings");
    await page.goto("/settings");
    const ws = page.getByTestId("workspace-settings");
    await expect(ws).toBeVisible();

    await ws.getByLabel("Days", { exact: true }).fill("7");
    await ws.getByLabel("Days", { exact: true }).blur();
    await expect(page.getByText("Projects are stale after 7 days")).toBeVisible();

    await ws.getByRole("button", { name: "Saturday" }).click();
    await expect(page.getByText("Saturday is now a working day")).toBeVisible();

    // weights: 40/25/10/15/10 -> make the total 99
    await ws.getByLabel("Collaboration").fill("9");
    await expect(page.getByTestId("weights-total")).toHaveText("Total 99. The weights must add up to 100.");
    await expect(ws.getByRole("button", { name: "Save weights" })).toBeDisabled();
    await ws.getByLabel("Quality").fill("16");
    await expect(page.getByTestId("weights-total")).toHaveText("Total 100");
    await ws.getByRole("button", { name: "Save weights" }).click();
    await expect(page.getByText("Score weights saved")).toBeVisible();

    // holidays
    await ws.getByLabel("Date").fill("2026-12-25");
    await ws.getByLabel("Name", { exact: true }).fill("Christmas Day");
    await ws.getByRole("button", { name: "Add holiday" }).click();
    await expect(page.getByText("Christmas Day added to holidays")).toBeVisible();

    // own-breakdown toggle
    await ws.getByRole("switch", { name: "People can see their own score breakdown" }).click();
    await expect(page.getByText("Score breakdowns are now hidden from the people they belong to")).toBeVisible();

    await page.reload();
    await expect(page.getByTestId("workspace-settings").getByLabel("Days", { exact: true })).toHaveValue("7");
    await expect(page.getByTestId("workspace-settings").getByLabel("Quality")).toHaveValue("16");
    await expect(page.getByTestId("workspace-settings").getByText("Christmas Day")).toBeVisible();
    await expect(page.getByTestId("workspace-settings").getByRole("switch", { name: "People can see their own score breakdown" })).toHaveAttribute("aria-checked", "false");
  });

  test("Phase 2 is hidden until a founder switches it on, then Leaderboard and Team appear; off again hides them", async ({ page, isMobile }) => {
    await signIn(page, "ph2-toggle");
    // off: routes are not found and there is no nav item
    for (const route of ["/leaderboard", "/team", "/team/scores"]) {
      await page.goto(route);
      await expect(page.getByText(NOT_FOUND)).toBeVisible();
    }
    await page.goto("/settings");
    if (!isMobile) await expect(nav(page).getByRole("link", { name: "Leaderboard" })).toHaveCount(0);

    const toggle = page.getByRole("switch", { name: "Turn on Phase 2 for this workspace" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(page.getByText("Phase 2 is on: Team and Leaderboard are in the menu")).toBeVisible();
    if (!isMobile) {
      await expect(nav(page).getByRole("link", { name: "Leaderboard" })).toBeVisible();
      await expect(nav(page).getByRole("link", { name: "Team" })).toBeVisible();
    }

    await page.goto("/leaderboard");
    await expect(page.getByRole("heading", { name: "Leaderboard" })).toBeVisible();
    await expect(page.getByTestId("board-table")).toBeVisible();

    await page.goto("/team");
    await expect(page.getByRole("heading", { name: "Team", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Assign projects" })).toBeVisible();
    await page.goto("/team/scores");
    await expect(page.getByRole("heading", { name: "Everyone's scores" })).toBeVisible();

    await page.goto("/settings");
    await page.getByRole("switch", { name: "Turn on Phase 2 for this workspace" }).click();
    await expect(page.getByText("Phase 2 is off")).toBeVisible();
    await page.goto("/leaderboard");
    await expect(page.getByText(NOT_FOUND)).toBeVisible();
  });

  test("a member is sent to their score from the leaderboard and sees no team, team scores or workspace settings", async ({ page, browser }) => {
    const founderEmail = await signIn(page, "ph2-founder");
    await page.goto("/settings");
    await page.getByRole("switch", { name: "Turn on Phase 2 for this workspace" }).click();
    await expect(page.getByText("Phase 2 is on: Team and Leaderboard are in the menu")).toBeVisible();

    const ctx = await browser.newContext();
    const mp = await ctx.newPage();
    const memberEmail = await signIn(mp, "ph2-member");
    await moveInto(memberEmail, founderEmail, "member");

    // UI1: the leaderboard is a founder view; members land on their own score.
    await mp.goto("/leaderboard");
    await expect(mp).toHaveURL(/\/score$/);
    await expect(mp.getByRole("heading", { name: "What is measured, and why" })).toBeVisible();
    for (const route of ["/team", "/team/scores"]) {
      await mp.goto(route);
      await expect(mp.getByText("Your role cannot open this page")).toBeVisible();
    }
    await mp.goto("/settings");
    await expect(mp.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
    await expect(mp.getByTestId("workspace-settings")).toHaveCount(0);
    await ctx.close();

    // PERM: a team lead keeps Team (and its load figures) but not other people's scores, which are founder only.
    const lctx = await browser.newContext();
    const lp = await lctx.newPage();
    const leadEmail = await signIn(lp, "ph2-lead");
    await moveInto(leadEmail, founderEmail, "team_lead");
    await lp.goto("/team");
    await expect(lp.getByRole("heading", { name: "Team" })).toBeVisible();
    await expect(lp.getByTestId("team-person-load").first()).toBeVisible();
    await expect(lp.getByRole("link", { name: "Everyone’s scores" })).toHaveCount(0);
    await lp.goto("/team/scores");
    await expect(lp.getByText("Your role cannot open this page")).toBeVisible();
    await lctx.close();
  });
});

test.describe("flag off (FEATURE_PHASE2 unset on the server)", () => {
  test.skip(!FLAG_OFF, "needs E2E_PHASE2=off and a server started with FEATURE_PHASE2=0");

  test("routes are not found, nav items and the Phase 2 toggle are absent", async ({ page, isMobile }) => {
    await signIn(page, "ph2-flagoff");
    for (const route of ["/leaderboard", "/team", "/team/scores"]) {
      await page.goto(route);
      await expect(page.getByText(NOT_FOUND)).toBeVisible();
    }
    await page.goto("/settings");
    await expect(page.getByTestId("workspace-settings")).toBeVisible();
    await expect(page.getByRole("switch", { name: "Turn on Phase 2 for this workspace" })).toHaveCount(0);
    if (!isMobile) {
      await expect(nav(page).getByRole("link", { name: "Leaderboard" })).toHaveCount(0);
      await expect(nav(page).getByRole("link", { name: "Team" })).toHaveCount(0);
    }
  });
});
