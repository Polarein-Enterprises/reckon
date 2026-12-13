import { expect, test } from "./helpers/test";
import { signIn } from "./helpers/auth";
import { closeDb, readSignInCode, uniqueEmail } from "./helpers/otp";

test.afterAll(async () => {
  await closeDb();
});

test.describe("signed out", () => {
  test("the landing page sends you to sign-in", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(page.getByRole("heading", { name: "Sign in to Reckon" })).toBeVisible();
    await expect(page.getByText("We’ll email you a 6-digit code.")).toBeVisible();
  });

  test("an app page redirects to sign-in", async ({ page }) => {
    await page.goto("/settings");
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test("a wrong code shows an error and keeps you on the page", async ({ page }) => {
    const email = uniqueEmail("wrong");
    await page.goto("/sign-in");
    await page.getByLabel("Email address").fill(email);
    await page.getByRole("button", { name: "Send code" }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    const real = await readSignInCode(email);
    const wrong = real === "000000" ? "111111" : "000000";
    await page.getByLabel("Code").fill(wrong);
    await expect(page.getByText("That code isn’t right. Check it and try again.")).toBeVisible();
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test("an empty email is rejected before anything is sent", async ({ page }) => {
    await page.goto("/sign-in");
    await page.getByRole("button", { name: "Send code" }).click();
    await expect(page.getByText("Enter your email address.")).toBeVisible();
  });
});

test.describe("signed in", () => {
  test("email code sign-in lands on the empty projects page", async ({ page }) => {
    await signIn(page, "empty");
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
    await expect(page.getByText("No projects yet")).toBeVisible();
    await expect(page.getByRole("link", { name: "New project" }).first()).toHaveAttribute("href", "/projects/new?from=blank");
    // The landing page now goes straight to projects.
    await page.goto("/");
    await expect(page).toHaveURL(/\/projects$/);
  });

  test("the frame lists every section and the workspace name", async ({ page, isMobile }) => {
    await signIn(page, "frame");
    if (isMobile) {
      const bar = page.getByRole("navigation", { name: "Main" });
      await expect(bar).toBeVisible();
      await expect(bar.getByRole("link", { name: "Projects" })).toHaveAttribute("aria-current", "page");
      await bar.getByRole("button", { name: "More" }).click();
      const more = page.getByRole("dialog", { name: "More" });
      await expect(more.getByRole("link", { name: "Portfolio" })).toBeVisible();
      await expect(more.getByRole("link", { name: "Workload" })).toBeVisible();
      await expect(more.getByRole("link", { name: "Settings" })).toBeVisible();
      await more.getByRole("link", { name: "Settings" }).click();
      await expect(page).toHaveURL(/\/settings$/);
    } else {
      const nav = page.getByRole("navigation", { name: "Main" });
      for (const name of ["Projects", "My score", "Portfolio", "Workload", "Activity"]) {
        await expect(nav.getByRole("link", { name })).toBeVisible();
      }
      await expect(page.getByRole("complementary", { name: "Primary" }).getByRole("link", { name: "Settings" })).toBeVisible();
      await expect(page.getByText(/['’]s workspace$/)).toBeVisible();
      await nav.getByRole("link", { name: "Portfolio" }).click();
      await expect(page).toHaveURL(/\/portfolio$/);
      await expect(page.getByText("Nothing to compare yet")).toBeVisible();
    }
  });

  test("sign out returns to sign-in", async ({ page, isMobile }) => {
    await signIn(page, "out");
    if (isMobile) {
      await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "More" }).click();
      await page.getByRole("dialog", { name: "More" }).getByRole("button", { name: "Sign out" }).click();
    } else {
      await page.getByRole("button", { name: /^Account menu/ }).click();
      await page.getByRole("button", { name: "Sign out" }).click();
    }
    await expect(page).toHaveURL(/\/sign-in$/);
    await page.goto("/projects");
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test("an unknown page shows the designed not-found state", async ({ page }) => {
    await signIn(page, "nf");
    await page.goto("/no-such-page");
    await expect(page.getByText("We can’t find that page")).toBeVisible();
  });

  test("the offline bar appears when the browser goes offline", async ({ page, context }) => {
    await signIn(page, "offline");
    await context.setOffline(true);
    await expect(page.getByRole("status").filter({ hasText: "You’re offline." })).toBeVisible();
    await context.setOffline(false);
    await expect(page.getByText("You’re offline.")).toBeHidden();
  });
});

test.describe("keyboard", () => {
  test.skip(({ isMobile }) => isMobile, "keyboard shortcuts are for desktop");

  test("Ctrl/Cmd+K opens the palette and navigates", async ({ page }) => {
    await signIn(page, "palette");
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await expect(palette).toBeVisible();
    await expect(palette.getByRole("option", { name: /New project/ })).toBeVisible();
    await page.keyboard.type("score");
    await expect(palette.getByRole("option", { name: /Go to my score/ })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/score$/);
    await expect(palette).toBeHidden();
    await expect(page.getByText(/^No score for /)).toBeVisible();
  });

  test("Escape closes the command palette", async ({ page }) => {
    await signIn(page, "palette-esc");
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeHidden();
    await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  });

  test("g then a goes to activity, ? shows the shortcut list", async ({ page }) => {
    await signIn(page, "keys");
    await page.keyboard.press("g");
    await page.keyboard.press("a");
    await expect(page).toHaveURL(/\/activity$/);
    await page.keyboard.press("Shift+?");
    const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(help).toBeVisible();
    await expect(help.getByText("Go to projects")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(help).toBeHidden();
  });
});
