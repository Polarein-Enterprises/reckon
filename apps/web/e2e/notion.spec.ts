import path from "node:path";
import { expect, test, type Page } from "./helpers/test";
import { signIn } from "./helpers/auth";
import { ensureFakeNotion, FAKE_DB_URL, FAKE_NOTION_TOKEN } from "./helpers/fake-notion";

// N2: Notion connect wizard, mapping, import, the project's Notion panel and webhook setup.
//
// Live Notion is not reachable here, so the dev server must send its Notion calls to the local
// fake (e2e/helpers/fake-notion.ts; the spec starts it if nothing answers on its port):
//
//   NOTION_API_BASE=http://localhost:3399 APP_URL=… BETTER_AUTH_URL=… E2E_OTP_FILE=… pnpm dev --port 3300
//   E2E_PORT=3300 pnpm exec playwright test e2e/notion.spec.ts
//
// NOTION_API_BASE is refused in production (src/server/env.ts).
//
// Screenshots: set N2_SCREENSHOTS=<dir> to also save each wizard step, the panel and the webhook
// setup at 1440×900 and 390×844 (deviceScaleFactor 2).

/**
 * Notion sends one verification token per subscription, and the server stores a handshake on
 * every pending setup slot. Parallel tests therefore all use the same token, so whichever request
 * lands first, each test's slot ends up with the token it expects.
 */
const VERIFICATION_TOKEN = "secret_e2e_verification_token_n2WXYZ";

/** Our alerts; Next's route announcer is also role="alert" (and empty). */
const alerts = (page: Page) => page.locator('[role="alert"]:not(#__next-route-announcer__)');

test.beforeAll(async () => {
  await ensureFakeNotion();
});

async function openWizard(page: Page) {
  await page.goto("/projects/new");
  await page.getByRole("link", { name: "Connect Notion" }).click();
  await expect(page).toHaveURL(/\/projects\/new\/notion$/);
  await expect(page.getByRole("heading", { name: "Import from Notion" })).toBeVisible();
}

/** Step 1, then waits for step 2's preview. */
async function connect(page: Page) {
  await page.getByLabel("Database link").fill(FAKE_DB_URL);
  await page.getByLabel("Integration token").fill(FAKE_NOTION_TOKEN);
  await page.getByRole("button", { name: "Check and continue" }).click();
  await expect(page.getByRole("heading", { name: "Fields" })).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveURL(/step=mapping&integration=[0-9a-f-]{36}/);
  await expect(page.getByTestId("mapping-preview")).toContainText("Design schema");
}

async function pick(page: Page, combobox: string, option: string) {
  await page.getByRole("combobox", { name: combobox, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

/** Connect, keep the suggested mapping, import under `name`; ends on the project page. Returns the project id. */
async function importProject(page: Page, name: string): Promise<string> {
  await openWizard(page);
  await connect(page);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Project name").fill(name);
  await page.getByRole("button", { name: "Import and create project" }).click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  return page.url().split("/").pop() as string;
}

test("connect, map, import, then sync, write-back and disconnect from the panel", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, "notion");
  await openWizard(page);

  // Plain validation before anything is sent.
  await page.getByRole("button", { name: "Check and continue" }).click();
  await expect(page.getByText("Paste the link to your Notion database.")).toBeVisible();
  await expect(page.getByText("Paste the integration token. It starts with ntn_ or secret_.")).toBeVisible();
  await expect(page.getByLabel("Integration token")).toHaveAttribute("type", "password");
  await expect(page.getByText("Stored encrypted at rest and never shown again")).toBeVisible();
  // The OAuth button only appears when NOTION_OAUTH_CLIENT_ID and _SECRET are set.
  await expect(page.getByRole("button", { name: "Connect with Notion" })).toHaveCount(0);

  // A wrong token: Notion's answer in plain words, and the token is not echoed back.
  await page.getByLabel("Database link").fill(FAKE_DB_URL);
  await page.getByLabel("Integration token").fill("secret_wrong_token_000000");
  await page.getByRole("button", { name: "Check and continue" }).click();
  await expect(alerts(page)).toContainText("Notion rejected the token");

  await page.getByLabel("Integration token").fill(FAKE_NOTION_TOKEN);
  await page.getByRole("button", { name: "Check and continue" }).click();
  await expect(page.getByRole("heading", { name: "Fields" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("connected-source")).toContainText("Tasks");
  expect(await page.content()).not.toContain(FAKE_NOTION_TOKEN);

  // Suggested mapping and the live preview (5 of the 6 rows).
  await expect(page.getByRole("combobox", { name: "Status", exact: true })).toContainText("Status (status)");
  await expect(page.getByRole("combobox", { name: "Points or estimate", exact: true })).toContainText("Story points");
  await expect(page.getByRole("combobox", { name: "Milestone", exact: true })).toContainText("Epic");
  const preview = page.getByTestId("mapping-preview");
  await expect(preview).toContainText("Not started · To do");
  await expect(preview).toContainText("Won't do · Left out");
  await expect(preview).not.toContainText("Ideas"); // the sixth row is not in the sample

  // A refresh keeps the step and the connection.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Fields" })).toBeVisible({ timeout: 15_000 });

  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByLabel("Project name")).toHaveValue("Tasks");
  const name = `Notion e2e ${Date.now()}`;
  await page.getByLabel("Project name").fill(name);
  await expect(page.getByLabel("Write status changes back to Notion")).not.toBeChecked();
  await page.getByRole("button", { name: "Import and create project" }).click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const projectId = page.url().split("/").pop() as string;
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();

  // The project's Notion panel.
  await page.goto(`/projects/${projectId}/notion`);
  await expect(page.getByRole("heading", { name: "Notion sync", level: 1 })).toBeVisible();
  await expect(page.getByTestId("notion-connection")).toContainText("Connected to Acme");
  await expect(page.getByTestId("last-synced")).toContainText("Last synced");
  await expect(page.getByTestId("sync-log")).toContainText("First import");
  await expect(page.getByTestId("sync-log")).toContainText("6 created");

  await page.getByRole("button", { name: "Sync now" }).click();
  await expect(page.getByTestId("sync-result")).toContainText("Synced.", { timeout: 15_000 });
  await expect(page.getByTestId("sync-log")).toContainText("Sync now");

  const wb = page.getByLabel("Write status changes back to Notion");
  await wb.check();
  await expect(wb).toBeChecked();
  await expect(wb).toBeEnabled();
  await page.reload();
  await expect(page.getByLabel("Write status changes back to Notion")).toBeChecked();

  // Disconnect, with an inline confirmation.
  await page.getByRole("button", { name: "Disconnect from Notion" }).click();
  const confirm = page.getByTestId("disconnect-confirm");
  await expect(confirm).toContainText(`Disconnect ${name} from Notion?`);
  await confirm.getByRole("button", { name: "Keep syncing" }).click();
  await expect(confirm).toHaveCount(0);
  await page.getByRole("button", { name: "Disconnect from Notion" }).click();
  await page.getByTestId("disconnect-confirm").getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(page.getByText("Disconnected from Notion")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("notion-not-connected")).toContainText("Not connected to Notion");
  // The tasks stay.
  await page.goto(`/projects/${projectId}`);
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
});

test("status mapping needs a Done", async ({ page }) => {
  test.setTimeout(60_000);
  await signIn(page, "notion-status");
  await openWizard(page);
  await connect(page);

  // Done is suggested for the Complete group; take it away and the preview re-labels at once.
  await pick(page, "Done", "In progress");
  await expect(page.getByTestId("mapping-preview")).toContainText("Done · In progress");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(alerts(page).filter({ hasText: "Pick at least one Notion status that means Done" })).toBeVisible();
  await expect(page.getByLabel("Project name")).toHaveCount(0);

  // No status property at all is also refused, in plain words.
  await pick(page, "Status", "Not mapped");
  await expect(alerts(page).filter({ hasText: "Choose the Notion property that holds each task’s status" })).toBeVisible();

  // Map it again: the options come back with their suggestions, so Done is Done again.
  await pick(page, "Status", "Status (status)");
  await expect(page.getByRole("combobox", { name: "Done", exact: true })).toContainText("Done");
  await expect(alerts(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByLabel("Project name")).toBeVisible();
});

test("webhook setup: start, verification arrives, reveal once, confirm the last four", async ({ page, request }) => {
  test.setTimeout(90_000);
  await signIn(page, "notion-webhook");
  const projectId = await importProject(page, `Webhook e2e ${Date.now()}`);
  await page.goto(`/projects/${projectId}/notion`);

  const setup = page.getByTestId("webhook-setup");
  await setup.getByRole("button", { name: "Set up webhook" }).click();
  await expect(setup).toHaveAttribute("data-state", "pending");
  const endpoint = await page.getByTestId("webhook-endpoint").inputValue();
  // Per-integration URL (R2): a handshake on any other path is dropped.
  expect(endpoint).toMatch(/\/api\/webhooks\/notion\/[0-9a-f-]{36}\.[\w-]{32}$/);
  await expect(page.getByTestId("webhook-waiting")).toContainText(/Expires in \d+:\d\d/);

  // Notion's verification request (unsigned, by design).
  const res = await request.post(new URL(endpoint).pathname, { data: { verification_token: VERIFICATION_TOKEN } });
  expect(res.status()).toBe(200);

  // The page polls and moves on by itself.
  await expect(setup).toHaveAttribute("data-state", "received", { timeout: 15_000 });
  await setup.getByRole("button", { name: "Reveal token" }).click();
  await expect(page.getByTestId("webhook-token")).toHaveValue(VERIFICATION_TOKEN);
  await expect(setup.getByRole("button", { name: "Reveal token" })).toHaveCount(0);

  await page.getByLabel("Last 4 characters of the token").fill("0000");
  await setup.getByRole("button", { name: "Confirm" }).click();
  await expect(setup.getByText("Those characters do not match the token that arrived.")).toBeVisible();

  await page.getByLabel("Last 4 characters of the token").fill(VERIFICATION_TOKEN.slice(-4));
  await setup.getByRole("button", { name: "Confirm" }).click();
  await expect(setup).toHaveAttribute("data-state", "confirmed");
  await expect(page.getByTestId("webhook-confirmed")).toContainText("Webhook verified");
  await expect(page.getByTestId("webhook-token")).toHaveCount(0);
  expect(await page.content()).not.toContain(VERIFICATION_TOKEN);

  // Never shown again, also after a reload.
  await page.reload();
  await expect(page.getByTestId("webhook-confirmed")).toBeVisible();
  expect(await page.content()).not.toContain(VERIFICATION_TOKEN);
});

test("OAuth errors come back as plain sentences", async ({ page }) => {
  await signIn(page, "notion-oauth");
  await page.goto("/projects/new/notion?error=denied");
  await expect(alerts(page)).toContainText("Notion access was not granted.");
  await page.goto("/projects/new/notion?error=expired");
  await expect(alerts(page)).toContainText("The Notion sign-in expired or was already used. Start again.");
  // Unknown codes never put their own text on the page.
  await page.goto("/projects/new/notion?error=%3Cb%3Ecall%20us%3C%2Fb%3E");
  await expect(alerts(page)).toContainText("Could not finish connecting Notion.");
  await expect(page.getByText("call us")).toHaveCount(0);
});

/* ------------------------------------------------------------ screenshots */

test.describe("screenshots", () => {
  const dir = process.env.N2_SCREENSHOTS;
  test.skip(!dir, "set N2_SCREENSHOTS=<dir> to save them");

  const sizes = [
    { tag: "desktop", viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, isMobile: false },
    { tag: "phone", viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true },
  ];

  for (const size of sizes) {
    test(`wizard, panel and webhook at ${size.tag}`, async ({ browser }, testInfo) => {
      test.skip(testInfo.project.name !== "desktop", "one run per size is enough");
      test.setTimeout(120_000);
      const context = await browser.newContext({ viewport: size.viewport, deviceScaleFactor: size.deviceScaleFactor, isMobile: size.isMobile, hasTouch: size.isMobile, colorScheme: "dark", reducedMotion: "reduce" });
      const page = await context.newPage();
      const shot = (name: string, fullPage = true) => page.screenshot({ path: path.join(dir as string, `n2-${name}-${size.tag}.png`), fullPage });
      await signIn(page, `notion-shots-${size.tag}`);

      await openWizard(page);
      await shot("1-connect");
      await page.getByRole("button", { name: "Check and continue" }).click();
      await page.getByLabel("Database link").fill(FAKE_DB_URL);
      await shot("1-connect-errors");
      await page.getByLabel("Integration token").fill(FAKE_NOTION_TOKEN);
      await page.getByRole("button", { name: "Check and continue" }).click();
      await expect(page.getByTestId("mapping-preview")).toContainText("Design schema", { timeout: 15_000 });
      await shot("2-mapping");
      await pick(page, "Done", "In progress");
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(alerts(page).first()).toBeVisible();
      await page.getByRole("heading", { name: "Statuses" }).scrollIntoViewIfNeeded();
      await shot("2-mapping-error", false);
      await pick(page, "Done", "Done");
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByLabel("Project name").fill("Website relaunch");
      await shot("3-import");
      await page.getByRole("button", { name: "Import and create project" }).click();
      await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/, { timeout: 30_000 });
      const projectId = page.url().split("/").pop() as string;

      await page.goto(`/projects/${projectId}/notion`);
      await expect(page.getByTestId("sync-log")).toContainText("First import");
      await page.getByRole("button", { name: "Sync now" }).click();
      await expect(page.getByTestId("sync-result")).toContainText("Synced.", { timeout: 15_000 });
      await shot("4-panel");

      const setup = page.getByTestId("webhook-setup");
      await setup.getByRole("button", { name: "Set up webhook" }).click();
      await expect(setup).toHaveAttribute("data-state", "pending");
      await setup.scrollIntoViewIfNeeded();
      await shot("5-webhook-waiting", false);
      const hookPath = new URL(await page.getByTestId("webhook-endpoint").inputValue()).pathname;
      await page.request.post(hookPath, { data: { verification_token: VERIFICATION_TOKEN } });
      await expect(setup).toHaveAttribute("data-state", "received", { timeout: 15_000 });
      await setup.getByRole("button", { name: "Reveal token" }).click();
      await page.getByLabel("Last 4 characters of the token").fill(VERIFICATION_TOKEN.slice(-4));
      await page.getByTestId("webhook-token").scrollIntoViewIfNeeded();
      await page.mouse.wheel(0, -200);
      await shot("5-webhook-reveal", false);
      await setup.getByRole("button", { name: "Confirm" }).click();
      await expect(setup).toHaveAttribute("data-state", "confirmed");
      await setup.scrollIntoViewIfNeeded();
      await shot("5-webhook-confirmed", false);

      await page.getByRole("button", { name: "Disconnect from Notion" }).click();
      await page.getByTestId("disconnect-confirm").scrollIntoViewIfNeeded();
      await shot("6-disconnect-confirm", false);
      await context.close();
    });
  }
});
