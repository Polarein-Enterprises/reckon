import { test as base, type Page } from "@playwright/test";

export * from "@playwright/test";

/*
 * React 19.3 reveals streamed Suspense segments in batches, up to ~300 ms after their HTML arrives, and the client
 * may render the same content from the RSC payload first. In that window the page holds two copies: the live one
 * and a `<div hidden id="S:…">` at the end of <body>, so a strict locator fails at once. After every full page load,
 * wait for those hidden segments to go. Patched on the Page prototype, so pages from `browser.newContext()` get it too.
 */
const patched = new WeakSet<object>();

function settleAfterLoads(page: Page) {
  const proto = Object.getPrototypeOf(page) as Record<"goto" | "reload", (...args: unknown[]) => Promise<unknown>>;
  if (patched.has(proto)) return;
  patched.add(proto);
  for (const name of ["goto", "reload"] as const) {
    const original = proto[name];
    proto[name] = async function (this: Page, ...args: unknown[]) {
      const response = await original.apply(this, args);
      await this.waitForFunction(() => !document.querySelector('div[hidden][id^="S:"]'), undefined, { timeout: 5_000 }).catch(() => undefined);
      return response;
    };
  }
}

export const test = base.extend<{ settleStreams: void }>({
  settleStreams: [
    async ({ page }, use) => {
      settleAfterLoads(page);
      await use();
    },
    { auto: true },
  ],
});
