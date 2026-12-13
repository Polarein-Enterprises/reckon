import { expect, type Page } from "@playwright/test";
import { readSignInCode, uniqueEmail } from "./otp";

/** Signs in through the real UI with an email code and waits for the projects page. */
export async function signIn(page: Page, tag = "user"): Promise<string> {
  const email = uniqueEmail(tag);
  await page.goto("/sign-in");
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  const code = await readSignInCode(email);
  await page.getByLabel("Code").fill(code);
  await expect(page).toHaveURL(/\/projects$/);
  return email;
}
