import path from "node:path";
import { expect, test, type Page } from "./helpers/test";
import { signIn } from "./helpers/auth";
import { closeDb } from "./helpers/otp";

test.afterAll(async () => {
  await closeDb();
});

/** Review screenshots go to test-results/ unless E2E_SHOTS_DIR names a folder (e.g. ../../screenshots). */
const SHOTS = process.env.E2E_SHOTS_DIR ?? path.join(__dirname, "../test-results/shots");
const DAY = 86_400_000;
const isoIn = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

/** Fills the blank form with pasted tasks and lands on the new project's task list. */
async function createProject(page: Page, name: string) {
  await page.goto("/projects/new?from=blank");
  const form = page.getByTestId("new-project-form");
  await form.getByLabel("Name", { exact: true }).fill(name);
  await form.getByLabel("Description").fill("Rebuild the checkout so cards and wallets go through one flow.");
  const target = new Date(Date.now() + 42 * 86_400_000).toISOString().slice(0, 10);
  await form.getByLabel("Target date").fill(target);
  await form.getByLabel("Paste tasks").fill("Design checkout form (M)\nStore card token [3]\nRetry failed payments [5]");
  await expect(page.getByTestId("paste-summary")).toContainText("3 tasks");
  await form.getByRole("button", { name: "Create project with 3 tasks" }).click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}/);
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await page.getByRole("tab", { name: /^Tasks/ }).click();
  const list = page.getByTestId("task-list");
  for (const t of ["Design checkout form", "Store card token", "Retry failed payments"]) {
    await expect(list.locator(`[data-task-row][aria-label="${t}"]`)).toBeVisible();
  }
}

function row(page: Page, title: string) {
  return page.getByTestId("task-list").locator(`[data-task-row][aria-label="${title}"]`);
}

test.describe("projects", () => {
  test.skip(({ isMobile }) => isMobile, "Pointer and keyboard flows run on desktop; phone layout is covered by screenshots.");

  test("create, edit, undo, drag, check in and preview a CSV", async ({ page }) => {
    test.setTimeout(90_000);
    await signIn(page, "f2");
    const name = `Checkout ${Date.now()}`;
    await createProject(page, name);

    // Inline create: Enter saves and keeps focus for the next one.
    const create = page.getByPlaceholder("Add a task").first();
    await create.fill("Write release notes");
    await create.press("Enter");
    await expect(row(page, "Write release notes")).toBeVisible();
    await expect(create).toBeFocused();

    // Optimistic status change with the keyboard, then undo from the toast.
    const r = row(page, "Store card token");
    await r.focus();
    await r.press("5");
    await expect(r).toHaveAttribute("data-status", "done");
    const toasts = page.getByRole("list", { name: "Notifications" });
    await toasts.getByRole("listitem").filter({ hasText: "Store card token" }).getByRole("button", { name: "Undo" }).click();
    await expect(r).toHaveAttribute("data-status", "todo");

    // Board: drag a card into Done.
    await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Board" }).click();
    await expect(page).toHaveURL(/view=board/);
    const board = page.getByTestId("task-board");
    const card = board.locator('[data-task-card][data-task-id]').filter({ hasText: "Retry failed payments" });
    const done = board.locator('[data-column="done"]');
    // The board starts below the fold at 1280×720; a press outside the viewport selects text instead of dragging.
    await card.scrollIntoViewIfNeeded();
    const from = await card.boundingBox();
    const to = await done.boundingBox();
    if (!from || !to) throw new Error("Board not laid out");
    await page.mouse.move(from.x + 20, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 40, from.y + from.height / 2, { steps: 4 });
    await page.mouse.move(to.x + to.width / 2, to.y + 80, { steps: 12 });
    // One more small move once over the column, so the drop target is measured before release.
    await page.mouse.move(to.x + to.width / 2, to.y + 90, { steps: 2 });
    // The move is optimistic: wait for the server action to answer before reloading, or the reload
    // can land before the write and show the old column.
    const saved = page.waitForResponse((r) => r.request().method() === "POST" && !!r.request().headers()["next-action"]);
    const scrolled = await page.evaluate(() => window.scrollY);
    await page.mouse.up();
    await expect(done.locator("[data-task-card]").filter({ hasText: "Retry failed payments" })).toBeVisible();
    await saved;
    // DRAG1: the action's answer re-renders the page (the header's points come from the server).
    // It must not scroll the page to the top, as it did after a view switch through replaceState.
    await expect(page.getByText(/^5 of \d+ points done/)).toBeVisible();
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
    await page.reload();
    await expect(page.getByTestId("task-board").locator('[data-column="done"] [data-task-card]').filter({ hasText: "Retry failed payments" })).toBeVisible();

    // Check-in.
    await page.getByRole("button", { name: "Log check-in" }).first().click();
    const sheet = page.getByTestId("checkin-form");
    await sheet.getByLabel("What happened since the last check-in?").fill("Card form is in review.");
    await sheet.getByRole("radio", { name: /High/ }).first().click();
    await sheet.getByRole("button", { name: "Log check-in" }).click();
    await expect(page.getByText("Check-in logged")).toBeVisible();

    // CSV import preview with a row error.
    await page.getByRole("group", { name: "View" }).getByRole("button", { name: "List" }).click();
    await page.getByRole("button", { name: "Import CSV" }).click();
    await page.getByLabel("CSV file").setInputFiles({
      name: "tasks.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("title,status,points\nWallet button,todo,3\n,todo,2\nRefund flow,in_progress,5\n"),
    });
    const preview = page.getByTestId("csv-preview");
    await expect(preview).toContainText("Wallet button");
    await expect(preview).toContainText("Title is empty.");
    await expect(page.getByRole("button", { name: "Import 2 valid rows" })).toBeEnabled();
  });
});

/* Screenshots for review: 1440×900 and 390×844 (one theme). */
test.describe("screenshots", () => {
  test.skip(({ isMobile }) => isMobile, "Viewports are set explicitly.");

  test("f2 screens", async ({ page }) => {
    test.setTimeout(180_000);
    await signIn(page, "f2shots");
    await createProject(page, "Checkout rebuild");
    const projectUrl = page.url().split("?")[0];
    // A milestone and some dated tasks (via CSV import) make the timeline worth looking at.
    await page.getByRole("tab", { name: /Milestones/ }).click();
    const add = page.getByRole("form", { name: "Add a milestone" });
    await add.getByLabel("New milestone").fill("Payments live");
    await add.getByLabel("Due date").fill(isoIn(21));
    await add.getByRole("button", { name: "Add milestone" }).click();
    await expect(page.getByRole("list", { name: "Milestones" }).getByText("Payments live")).toBeVisible();
    await page.getByRole("tab", { name: /Tasks/ }).click();
    await page.getByRole("button", { name: "Import CSV" }).click();
    const csv = [
      "title,status,points,size,due,milestone",
      `Card form validation,done,2,S,${isoIn(-3)},Payments live`,
      `Wallet buttons,in_progress,3,M,${isoIn(6)},Payments live`,
      `Refund flow,todo,5,L,${isoIn(18)},Payments live`,
      `Receipt emails,todo,2,S,${isoIn(30)},`,
    ].join("\n");
    await page.getByLabel("CSV file").setInputFiles({ name: "checkout.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    await expect(page.getByTestId("csv-preview")).toContainText("Refund flow");
    await page.getByRole("button", { name: "Import 4 tasks" }).click();
    await expect(page.getByTestId("task-list").locator('[data-task-row][aria-label="Refund flow"]')).toBeVisible();
    // Start dates turn the due-date markers into bars on the timeline.
    for (const [title, start] of [["Card form validation", -12], ["Wallet buttons", -4], ["Refund flow", 5], ["Receipt emails", 16]] as const) {
      await row(page, title).getByRole("button", { name: /Change dates/ }).click();
      await page.getByLabel("Planned start").fill(isoIn(start));
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByRole("list", { name: "Notifications" })).toContainText(`planned to start`);
    }
    // The dev-mode indicator is not part of the product.
    await page.addInitScript(() => {
      document.addEventListener("DOMContentLoaded", () => {
        const st = document.createElement("style");
        st.textContent = "nextjs-portal{display:none!important}";
        document.head.appendChild(st);
      });
    });

    const sizes = [
      { tag: "desktop", width: 1440, height: 900 },
      { tag: "phone", width: 390, height: 844 },
    ];
    const theme = "dark"; // one theme (DESIGN.md §0)
    {
      for (const s of sizes) {
        await page.setViewportSize({ width: s.width, height: s.height });
        // Phones: a viewport shot (fixed bars stay put), scrolled to the section being shown.
        const shot = async (name: string, scrollTo?: string) => {
          // Wait for hydration: select triggers render their value on the client.
          await page.waitForFunction(() =>
            Array.from(document.querySelectorAll('button[role="combobox"]')).every((b) => (b.textContent ?? "").trim().length > 0),
          );
          await page.evaluate(() => window.scrollTo(0, 0));
          if (scrollTo && s.tag === "phone") {
            await page.evaluate((sel) => {
              const el = document.querySelector(sel);
              if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 64);
            }, scrollTo);
          }
          await page.waitForTimeout(400);
          await page.screenshot({ path: path.join(SHOTS, `f2-${name}-${s.tag}-${theme}.png`), fullPage: s.tag === "desktop" && name !== "checkin" });
        };
        await page.goto("/projects/new?from=blank");
        await page.getByTestId("new-project-form").getByLabel("Paste tasks").fill("Design checkout form (M)\nStore card token [3]\n  Tokenise on the server\nRetry failed payments [5]");
        await shot("new-project");
        await page.goto(`${projectUrl}?section=tasks`);
        await expect(page.getByTestId("task-list")).toBeVisible();
        await shot("tasks-list", '[role="tablist"]');
        await page.goto(`${projectUrl}?section=tasks&view=board`);
        await expect(page.getByTestId("task-board")).toBeVisible();
        await shot("tasks-board", '[role="tablist"]');
        await page.goto(`${projectUrl}?section=tasks&view=timeline`);
        await expect(page.getByTestId("task-timeline")).toBeVisible();
        await shot("tasks-timeline", '[role="tablist"]');
        await page.goto(`${projectUrl}?section=tasks`);
        await page.getByRole("button", { name: "Log check-in" }).first().click();
        await expect(page.getByTestId("checkin-form")).toBeVisible();
        await shot("checkin", "body");
        await page.goto(`${projectUrl}?section=settings`);
        await expect(page.getByTestId("project-settings")).toBeVisible();
        await shot("settings", '[role="tablist"]');
        await page.goto("/projects");
        await expect(page.getByTestId("project-list")).toBeVisible();
        await shot("dashboard");
      }
    }
  });
});
