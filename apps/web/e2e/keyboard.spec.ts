import { expect, test, type Locator, type Page } from "./helpers/test";
import { signIn } from "./helpers/auth";
import { FAKE_DB_URL, FAKE_NOTION_TOKEN } from "./helpers/fake-notion";
import { STATE } from "./helpers/roles";
import { demoIds } from "./helpers/site";

/**
 * Keyboard-only pass (slice 11): every control below is reached with Tab or focused once and then
 * driven with keys only, never clicked. Also checks the focus ring is visible on the black canvas
 * and that prefers-reduced-motion stops movement.
 */

test.skip(({ isMobile }) => isMobile, "Keyboard flows run on desktop; the phone has no hardware keyboard.");

/** Presses Tab until `target` has focus (at most `max` presses); fails if it never does. */
async function tabTo(page: Page, target: Locator, max = 60) {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement || el.contains(document.activeElement)).catch(() => false)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab never reached ${target.toString()}`);
}

/** The focus ring of the focused element: a visible outline or ring, not the browser default "none". */
async function focusRing(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    // Chart marks are SVG groups: their ring is the stroke of the hit rect inside them.
    const ring = el instanceof SVGGElement ? el.querySelector("rect") : null;
    if (ring) {
      const r = getComputedStyle(ring);
      return { tag: "svg-g", outline: r.stroke === "transparent" || r.stroke === "none" ? "none" : "solid", width: parseFloat(r.strokeWidth), color: r.stroke, shadow: "none" };
    }
    const s = getComputedStyle(el);
    return { tag: el.tagName.toLowerCase(), outline: s.outlineStyle, width: parseFloat(s.outlineWidth), color: s.outlineColor, shadow: s.boxShadow };
  });
}

const inside = (dialog: Locator) => dialog.evaluate((d) => d.contains(document.activeElement));

test.describe("as the demo founder", () => {
  test.use({ storageState: STATE.founder });

  test("palette and shortcuts reach team and leaderboard (NAV)", async ({ page }) => {
    await page.goto("/projects");
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await expect(palette).toBeVisible();
    await page.keyboard.type("go to team");
    await expect(palette.getByRole("option", { name: /Go to team/ })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/team$/);
    await expect(palette).toBeHidden(); // an open palette takes the keys
    await expect(page.getByRole("heading", { name: "Team", level: 1 })).toBeVisible();
    await page.keyboard.press("g");
    await page.keyboard.press("l");
    await expect(page).toHaveURL(/\/leaderboard$/);
    await page.keyboard.press("Shift+?");
    const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(help.getByText("Go to team")).toBeVisible();
    await expect(help.getByText("Go to leaderboard")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(help).toBeHidden();
  });

  test("focus ring is visible on every stop of the project page", async ({ page }) => {
    const ids = await demoIds();
    await page.goto(`/projects/${ids.projectId}`);
    await expect(page.locator('[data-slot="metrics-header"]')).toBeVisible();
    const missing: string[] = [];
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press("Tab");
      const r = await focusRing(page);
      if (!r) continue;
      const ok = (r.outline !== "none" && r.width >= 2 && !/rgba\(.*, 0\)$/.test(r.color)) || r.shadow !== "none";
      if (!ok) missing.push(`${r.tag} ${JSON.stringify(r)}`);
    }
    expect(missing).toEqual([]);
  });

  test("share dialog and account menu work from the keyboard", async ({ page }) => {
    const ids = await demoIds();
    await page.goto(`/projects/${ids.projectId}`);
    const share = page.getByRole("button", { name: "Share", exact: true });
    await tabTo(page, share);
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: /^Share / })).toBeVisible();
    await expect.poll(() => inside(dialog)).toBe(true);
    // Focus stays trapped in the dialog.
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      expect(await inside(dialog)).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(share).toBeFocused();

    const account = page.getByRole("button", { name: /^Account menu/ });
    await account.focus();
    await page.keyboard.press("Enter");
    // The account menu is a popover: focus moves into it, Tab reaches "Sign out", Escape closes it.
    const menu = page.locator("[data-radix-popper-content-wrapper]").filter({ has: page.getByRole("button", { name: "Sign out" }) });
    await expect(menu).toBeVisible();
    await tabTo(page, menu.getByRole("button", { name: "Sign out" }), 10);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(account).toBeFocused();
  });

  test("a board card moves between columns with Space and the arrow keys", async ({ page }) => {
    const ids = await demoIds();
    await page.goto(`/projects/${ids.projectId}?section=tasks&view=board`);
    const board = page.getByTestId("task-board");
    await expect(board).toBeVisible();
    const card = board.locator('[data-column="todo"] [data-task-card]').first();
    const id = await card.getAttribute("data-task-id");
    expect(id).toBeTruthy();
    const byId = board.locator(`[data-task-card][data-task-id="${id}"]`);

    // dnd-kit announces each step in a live region; wait for it so keys are not sent before the
    // card is picked up (or before the board has hydrated).
    const live = page.locator('[id^="DndLiveRegion"]');
    const move = async (key: "ArrowRight" | "ArrowLeft", to: string) => {
      await expect(async () => {
        await byId.focus();
        await page.keyboard.press("Space");
        await expect(live).toContainText(/Picked up|is over/, { timeout: 1500 });
      }).toPass({ timeout: 10_000 });
      // dnd-kit attaches its arrow-key listener a tick after the pick-up announcement, so an arrow sent at once
      // can be dropped. Send it again only if nothing moved.
      await expect(async () => {
        if (!(await live.textContent())?.includes(`is over ${to}`)) await page.keyboard.press(key);
        await expect(live).toContainText(`is over ${to}`, { timeout: 1000 });
      }).toPass({ timeout: 5_000 });
      await page.keyboard.press("Space");
      await expect(live).toContainText("dropped in");
    };
    await move("ArrowRight", "In progress");
    await expect(board.locator(`[data-column="in_progress"] [data-task-id="${id}"]`)).toBeVisible();
    // Put it back so the demo data is unchanged.
    await move("ArrowLeft", "To do");
    await expect(board.locator(`[data-column="todo"] [data-task-id="${id}"]`)).toBeVisible();
  });
});

test("the Notion wizard can be completed with the keyboard", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, "kbd-notion");
  await page.goto("/projects/new/notion");
  await expect(page.getByRole("heading", { name: "Import from Notion" })).toBeVisible();
  const link = page.getByLabel("Database link");
  await tabTo(page, link);
  await page.keyboard.type(FAKE_DB_URL);
  await tabTo(page, page.getByLabel("Integration token"), 6);
  await page.keyboard.type(FAKE_NOTION_TOKEN);
  await tabTo(page, page.getByRole("button", { name: "Check and continue" }), 10);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Fields" })).toBeVisible({ timeout: 15_000 });

  // A mapping select opens and picks with the keyboard.
  const status = page.getByRole("combobox", { name: "Status", exact: true });
  await status.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toBeHidden();
  await expect(status).toBeFocused();

  await tabTo(page, page.getByRole("button", { name: "Continue" }));
  await page.keyboard.press("Enter");
  const name = page.getByLabel("Project name");
  await expect(name).toBeVisible();
  await name.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Keyboard import");
  await tabTo(page, page.getByRole("button", { name: "Import and create project" }));
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Keyboard import", level: 1 })).toBeVisible({ timeout: 30_000 });
});

test.describe("reduced motion", () => {
  test.use({ storageState: STATE.founder, reducedMotion: "reduce" });

  test("nothing keeps moving and entrances are short fades", async ({ page }) => {
    const ids = await demoIds();
    for (const path of ["/projects", `/projects/${ids.projectId}`, `/projects/${ids.projectId}?section=tasks&view=board`]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true);
      const long = await page.evaluate(() =>
        document
          .getAnimations()
          .filter((a) => a.playState === "running")
          .map((a) => {
            const t = a.effect?.getComputedTiming();
            const target = (a.effect as KeyframeEffect | null)?.target as Element | null;
            return { d: Number(t?.duration ?? 0), it: t?.iterations ?? 1, on: target ? `${target.tagName.toLowerCase()}.${String(target.className).slice(0, 60)}` : "?" };
          })
          .filter((a) => a.it === Infinity || a.d > 250),
      );
      expect(long, path).toEqual([]);
    }
  });
});
