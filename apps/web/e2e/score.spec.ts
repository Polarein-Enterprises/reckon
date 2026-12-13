import { expect, test } from "./helpers/test";
import { signIn } from "./helpers/auth";
import { closeDb } from "./helpers/otp";
import { STATE } from "./helpers/roles";

test.afterAll(async () => {
  await closeDb();
});

test.describe("my score", () => {
  test("a new user with no tasks sees the empty state", async ({ page }) => {
    await signIn(page, "score-empty");
    await page.goto("/score");
    await expect(page.getByRole("heading", { name: "My score" })).toBeVisible();
    await expect(page.getByText(/^No score for /)).toBeVisible();
    await expect(page.getByText("No tasks due or finished in this period")).toBeVisible();
    await expect(page.getByRole("heading", { name: "What is measured, and why" })).toBeVisible();
  });

  // Needs the demo seed: SEED_TODAY=2026-12-11 pnpm db:seed (demo@reckon.local, project "Demo: Website relaunch").
  test.describe(() => {
    test.use({ storageState: STATE.founder });
  test("the demo user sees a score, components, trend, movers and breakdown", async ({ page }) => {
    await page.goto("/score?month=2026-11");
    await expect(page.getByRole("heading", { name: "My score" })).toBeVisible();
    await expect(page.getByLabel(/^Score \d+ out of 100$/)).toBeVisible();
    await expect(page.getByText("Based on 3 tasks. Treat this as a rough signal")).toBeVisible();
    await expect(page.getByText("Demo data", { exact: true })).toBeVisible();
    for (const name of ["Delivery", "Reliability", "Estimate accuracy", "Quality", "Collaboration"]) {
      await expect(page.getByRole("listitem").filter({ hasText: name }).first()).toBeVisible();
    }
    await expect(page.getByRole("img", { name: /^Score by month/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: /^Biggest changes since/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Late tasks and why" })).toBeVisible();
    await expect(page.getByText(/Finished 3 days after its due date/)).toBeVisible();

    // trend as a table
    await page.getByRole("button", { name: "Show as table" }).click();
    await expect(page.getByRole("cell", { name: "November 2026" }).first()).toBeVisible();
    await page.getByRole("button", { name: "Show chart" }).click();

    // formulas popover
    await page.getByRole("button", { name: "How is this calculated?" }).click();
    await expect(page.getByText("How your score is calculated")).toBeVisible();
    await page.keyboard.press("Escape");

    // period picker
    await page.getByRole("combobox", { name: "Period" }).click();
    await page.getByRole("option", { name: "October 2026" }).click();
    await expect(page).toHaveURL(/month=2026-10/);
    await expect(page.getByRole("combobox", { name: "Period" })).toContainText("October 2026");
    await expect(page.getByRole("heading", { name: "My score" })).toBeVisible();
  });
  });
});
