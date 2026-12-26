import path from "node:path";
import { expect, test, type Page } from "./helpers/test";
import { adminSql, STATE } from "./helpers/roles";

// F4: engine numbers on the dashboard and the project page, the dial hand-over between them, and
// the score page's "too early" state. Needs the demo seed: SEED_TODAY=2026-12-11 pnpm db:seed
// (demo@reckon.local, project "Demo: Website relaunch", 60% done by points).

const DEMO_PROJECT = "Demo: Website relaunch";
/** Review screenshots go to test-results/ unless E2E_SHOTS_DIR names a folder (e.g. ../../screenshots). */
const SHOTS = process.env.E2E_SHOTS_DIR ?? path.join(__dirname, "../test-results/shots");

/** Records every view transition the page starts and the view-transition names present when it is ready. */
async function recordViewTransitions(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __vt: { names: string[]; ready?: boolean }[] };
    w.__vt = [];
    const doc = document as Document & { startViewTransition?: (arg: unknown) => ViewTransition };
    const orig = doc.startViewTransition?.bind(document);
    if (!orig) return;
    const names = () =>
      Array.from(document.querySelectorAll("*"))
        .map((e) => getComputedStyle(e).viewTransitionName)
        .filter((n) => n && n !== "none");
    doc.startViewTransition = (arg: unknown) => {
      const rec: { names: string[]; ready?: boolean } = { names: names() };
      w.__vt.push(rec);
      const t = orig(arg);
      t.ready.then(
        () => {
          rec.ready = true;
          rec.names.push(...names());
        },
        () => undefined,
      );
      return t;
    };
  });
}

/** Hides the dev-mode indicator, which is not part of the product. */
async function hideDevIndicator(page: Page) {
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const st = document.createElement("style");
      st.textContent = "nextjs-portal{display:none!important}";
      document.head.appendChild(st);
    });
  });
}

test.use({ storageState: STATE.founder });

test.describe("project detail (F4)", () => {
  test("dashboard dial, hand-over to the header, burn-up and explain popover", async ({ page, isMobile }) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    page.on("pageerror", (e) => errors.push(e.message));
    await recordViewTransitions(page);
    await page.goto("/projects");

    // The dashboard dial shows the engine's text for the demo project.
    const row = page.getByTestId("project-row").filter({ hasText: DEMO_PROJECT });
    const rowDial = row.getByRole("img", { name: /^60 percent done/ }).filter({ visible: true });
    await expect(rowDial).toBeVisible();
    await expect(row).toContainText("60%");
    await expect(page.getByTestId("dashboard-summary")).toContainText(/Active projects\s*1/);

    // Clicking the dial opens the project; the header dial is the same element morphed across.
    await rowDial.click();
    await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/);
    const header = page.locator('[data-slot="metrics-header"]');
    await expect(header.getByRole("img", { name: /^60 percent done/ })).toBeVisible();
    const vts = await page.evaluate(() => (window as unknown as { __vt: { names: string[]; ready?: boolean }[] }).__vt);
    expect(vts.length).toBeGreaterThan(0);
    expect(vts.some((v) => v.ready && v.names.includes("project-dial"))).toBe(true);

    // The three numbers.
    await expect(page.getByTestId("planned-finish")).toContainText("1 Jan");
    // The forecast is as of today, so its dates move on after the seeded day; the engine's own tests check the values.
    await expect(page.getByTestId("forecast-finish")).toContainText(/Even chance by \d{1,2} [A-Z][a-z]{2}.*, 17 in 20 by \d{1,2} [A-Z][a-z]{2}/);
    await expect(page.getByTestId("days-ahead")).toContainText(/\d+\s*working days behind/);

    // Overview: the burn-up svg.
    await expect(page.getByTestId("burnup-svg").filter({ visible: true })).toBeVisible();

    // "How is this calculated?" on the forecast opens text from the engine's explain.
    await page.getByTestId("forecast-finish").getByRole("button", { name: "How is the forecast calculated?" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(/Trained on [\d,]+ releases/);
    await page.keyboard.press("Escape");

    // Every tab renders without console errors.
    for (const tab of ["Milestones", "Team", "Risks", "Activity", "Tasks", "Settings"]) {
      await page.getByRole("tab", { name: new RegExp(`^${tab}`) }).click();
    }
    await page.getByRole("tab", { name: /^Risks/ }).click();
    await expect(page.getByTestId("risks-list")).toBeVisible();
    await page.getByRole("tab", { name: /^Activity/ }).click();
    await expect(page.getByTestId("activity-feed")).toBeVisible();
    if (!isMobile) {
      await page.getByRole("tab", { name: /^Team/ }).click();
      await expect(page.getByTestId("contributors-table")).toContainText("Demo: Chen");
    }
    expect(errors).toEqual([]);
  });

  test("the score page shows the too-early state for this month", async ({ page }) => {
    // The seed has fixed dates and the page uses today's month, so one open task gets a due date at the end of it.
    const now = new Date();
    const lastDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    const sql = adminSql();
    await sql`update tasks t set due_date = ${lastDay} from projects p
              where p.id = t.project_id and p.name = ${DEMO_PROJECT} and t.title = 'Pricing page redesign'`;
    await sql.end();
    await page.goto("/projects");
    await page.goto("/score");
    const head = page.getByTestId("score-too-early");
    await expect(head).toBeVisible();
    // UI1: no period sentence under the title; the period picker names the month.
    await expect(page.getByRole("combobox", { name: "Period" })).toContainText(now.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }));
    await expect(head).toContainText("No score yet");
    await expect(page.getByRole("heading", { name: "Components" })).toBeVisible();
    await expect(page.getByTestId("score-in-flight")).toContainText("Pricing page redesign");
  });
});

/* Screenshots for review: 1440×900 and 390×844 at 2×, dark only (one theme). */
test.describe("f4 screenshots", () => {
  test.skip(({ isMobile }) => isMobile, "Viewports are set explicitly.");
  test.use({ deviceScaleFactor: 2, colorScheme: "dark" });

  test("f4 screens", async ({ page }) => {
    test.setTimeout(240_000);
    await hideDevIndicator(page);
    await page.goto("/projects");
    const id = await page.getByTestId("project-row").filter({ hasText: DEMO_PROJECT }).getAttribute("data-project-id");
    expect(id).toBeTruthy();
    const sizes = [
      { tag: "desktop", width: 1440, height: 900 },
      { tag: "phone", width: 390, height: 844 },
    ] as const;
    for (const s of sizes) {
      await page.setViewportSize({ width: s.width, height: s.height });
      const shot = async (name: string, ready: string, scrollTo?: string) => {
        await expect(page.locator(ready).filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 });
        await page.evaluate((sel) => {
          window.scrollTo(0, 0);
          const el = sel ? document.querySelector(sel) : null;
          if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 72);
        }, scrollTo ?? null);
        // Let the dial and the staggered sections settle.
        await page.waitForTimeout(1500);
        await page.screenshot({ path: path.join(SHOTS, `f4-${name}-${s.tag}.png`), fullPage: s.tag === "desktop" });
      };
      await page.goto("/projects");
      await shot("dashboard", '[data-testid="project-row"]');
      await page.goto(`/projects/${id}`);
      await shot("detail-overview", '[data-testid="burnup-svg"]');
      const sections = [
        ["milestones", '[data-testid="milestone-row"]'],
        ["team", s.tag === "desktop" ? '[data-testid="contributors-table"]' : '[role="tabpanel"]'],
        ["risks", '[data-testid="risks-list"]'],
        ["activity", '[data-testid="activity-feed"]'],
      ] as const;
      for (const [name, ready] of sections) {
        await page.goto(`/projects/${id}?section=${name}`);
        await shot(name, ready, s.tag === "phone" ? '[role="tablist"]' : undefined);
      }
      await page.goto("/score");
      await shot("score", '[data-testid="score-too-early"]');
    }
  });
});
