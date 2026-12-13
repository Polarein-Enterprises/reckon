import { config } from "dotenv";
import path from "node:path";
import postgres from "postgres";
import { expect, test } from "./helpers/test";
import { signIn } from "./helpers/auth";
import { closeDb } from "./helpers/otp";

// A2: import a PRD, review the drafted plan, create the project.
// Runs without ANTHROPIC_API_KEY, so the plan comes from the rule-based parser.

config({ path: path.join(__dirname, "../.env.local"), quiet: true });
const PANTRY = path.join(__dirname, "../../../eval/pantry.md");

let sql: ReturnType<typeof postgres> | undefined;
function db() {
  // The app role: app_user_workspaces() only answers when the caller is not its owner.
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set (apps/web/.env.local)");
  return (sql ??= postgres(url, { max: 1 }));
}

type TaskRow = { title: string; prd_section_id: string | null; prd_quote: string | null };

/** Reads a project's tasks the way the app does: tables have forced RLS, so set the user, then the workspace. */
async function projectTasks(email: string, projectId: string): Promise<TaskRow[]> {
  return db().begin(async (tx) => {
    const [user] = await tx<{ id: string }[]>`select id from "user" where email = ${email.toLowerCase()}`;
    if (!user) throw new Error(`no user for ${email}`);
    await tx`select set_config('app.user_id', ${user.id}, true)`;
    const [ws] = await tx<{ workspace_id: string }[]>`select workspace_id from app_user_workspaces(${user.id})`;
    if (!ws) throw new Error(`no workspace for ${email}`);
    await tx`select set_config('app.workspace_id', ${ws.workspace_id}, true)`;
    return tx<TaskRow[]>`select title, prd_section_id, prd_quote from tasks where project_id = ${projectId}`;
  });
}

test.afterAll(async () => {
  await sql?.end();
  await closeDb();
});

test("upload a PRD, review the plan and create the project", async ({ page }) => {
  test.setTimeout(90_000);
  const email = await signIn(page, "prd");
  await page.goto("/projects/new/prd");
  await expect(page.getByRole("heading", { name: "Start from a PRD" })).toBeVisible();
  await expect(page.getByTestId("ai-status")).toContainText("AI is off: headings become milestones, list items become tasks.");

  await page.locator('input[type="file"]').first().setInputFiles(PANTRY);
  await expect(page.getByTestId("chosen-file")).toContainText("pantry.md");
  await page.getByRole("button", { name: "Read PRD and draft a plan" }).click();

  // Streaming progress, then the review tree.
  const tree = page.getByTestId("plan-tree");
  await expect(tree).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/projects\/new\/prd\?doc=[0-9a-f-]{36}$/);
  const rows = page.getByTestId("task-row");
  const proposed = await rows.count();
  expect(proposed).toBeGreaterThan(3);

  // Once the page scrolls, the sticky summary bar sits right under the app's sticky top bar, not behind it.
  await page.mouse.wheel(0, 1500);
  await expect
    .poll(async () => {
      const bar = await page.getByTestId("summary-bar").boundingBox();
      const top = await page.locator("header").first().boundingBox();
      return bar && top ? Math.round(bar.y - (top.y + top.height)) : -999;
    })
    .toBe(0);
  await page.mouse.wheel(0, -3000);
  const accepted = page.getByTestId("accepted-count");
  const before = Number(await accepted.textContent());

  // Reject the first task.
  const first = rows.first();
  const rejectedTitle = await first.getByLabel("Task title").inputValue();
  await first.getByRole("checkbox", { name: `Accept ${rejectedTitle}` }).uncheck();
  await expect(accepted).toHaveText(String(before - 1));
  await expect(first).toHaveAttribute("data-accepted", "false");
  const saveState = page.getByTestId("save-state");
  await expect(saveState).toHaveText("Draft saved", { timeout: 10_000 });

  // Edit the second task's title.
  const second = rows.nth(1);
  const edited = `Edited in e2e ${Date.now()}`;
  await second.getByLabel("Task title").fill(edited);
  // Saves are debounced: wait for this edit's save, not the earlier one.
  await expect(saveState).toHaveText("Saving…");
  await expect(saveState).toHaveText("Draft saved", { timeout: 10_000 });

  // A refresh keeps the draft (it is stored on the server).
  await page.reload();
  await expect(page.getByTestId("plan-tree")).toBeVisible();
  await expect(page.getByTestId("task-row").nth(1).getByLabel("Task title")).toHaveValue(edited);
  await expect(page.getByTestId("accepted-count")).toHaveText(String(before - 1));

  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const projectId = /\/projects\/([0-9a-f-]{36})$/.exec(page.url())?.[1] ?? "";

  // The project exists with the accepted tasks, each linked to a PRD section with a quote.
  const tasks = await projectTasks(email, projectId);
  expect(tasks.length).toBe(before - 1);
  expect(tasks.map((t) => t.title)).toContain(edited);
  expect(tasks.map((t) => t.title)).not.toContain(rejectedTitle);
  for (const t of tasks) {
    expect(t.prd_section_id).not.toBeNull();
    expect(t.prd_quote).toBeTruthy();
  }

  // The tasks show on the project page's Tasks tab.
  await page.getByRole("tab", { name: /^Tasks/ }).click();
  await expect(page.getByTestId("task-list").locator(`[data-task-row][aria-label="${edited}"]`)).toBeVisible({ timeout: 15_000 });
});
