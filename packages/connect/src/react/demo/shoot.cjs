/*
 * Builds the demo page, drives it in a real browser and saves pictures.
 *   node src/react/demo/shoot.cjs <folder for the pictures> [report.json] [host.css]
 * Needs `playwright` with a Chromium where node finds it. With a report.json (a ReckonReport from the engine) that is drawn too;
 * with a host.css the page has that app's colours.
 */
const { buildSync } = require("esbuild");
const { chromium } = require("playwright");
const { mkdirSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const assert = require("node:assert/strict");

const out = process.argv[2];
const given = process.argv[3] ? JSON.parse(readFileSync(process.argv[3], "utf8")) : null;
if (!out) throw new Error("Say where the pictures go.");
mkdirSync(out, { recursive: true });
const js = buildSync({ entryPoints: [join(__dirname, "main.tsx")], bundle: true, write: false, jsx: "automatic", minify: true, define: { "process.env.NODE_ENV": '"production"' } }).outputFiles[0].text;
const css = readFileSync(join(__dirname, "../styles.css"), "utf8");
const host = process.argv[4] ? readFileSync(process.argv[4], "utf8") : "";
const page = (scheme) => `<!doctype html><html lang="en" data-theme="${scheme}" style="color-scheme:${scheme}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${host}</style><style>${css}
body{margin:0;background:var(--reckon-surface,light-dark(#fff,#191919));color:light-dark(#191919,#efefef);font-family:-apple-system,"Segoe UI",Roboto,"Liberation Sans",sans-serif}
#root{max-width:920px;margin:0 auto;padding:24px 16px 64px}.demo-title{font-size:32px;line-height:38px;font-weight:600;margin:0 0 24px}</style><div id="root"></div><script>${js.replaceAll("</script", "<\\/script")}</script></html>`;

(async () => {
  const browser = await chromium.launch();
  const names = ["good", "thin", "late", "many", "long", "html", "states", "columns", ...(given ? ["given"] : [])];
  const problems = [];
  const open = async (name, width, scheme, touch = false) => {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, hasTouch: touch, isMobile: touch, reducedMotion: "reduce" });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => problems.push(`${name}: ${e}`));
    p.on("console", (m) => ["error", "warning"].includes(m.type()) && problems.push(`${name}: ${m.text()}`));
    p.on("dialog", (d) => (problems.push(`${name}: a dialog opened`), d.dismiss()));
    if (given) await p.addInitScript((r) => void (window.__given = r), given);
    await p.route("http://demo.test/**", (r) => r.fulfill({ contentType: "text/html; charset=utf-8", body: page(scheme) }));
    await p.goto(`http://demo.test/#${name}`);
    await p.waitForSelector(".rk");
    await p.waitForTimeout(80);
    return p;
  };

  for (const name of names)
    for (const width of [360, 1280])
      for (const scheme of ["light", "dark"]) {
        const p = await open(name, width, scheme, width === 360);
        // Against the width that was asked for: a phone's innerWidth grows along with what sticks out.
        const [wide, what] = await p.evaluate((w) => [document.documentElement.scrollWidth - w, [...document.querySelectorAll(".rk *")].filter((e) => e.getBoundingClientRect().right > w + 1).slice(0, 4).map((e) => `${e.tagName}.${e.getAttribute("class")} ${e.textContent.slice(0, 40)}`)], width);
        if (wide > 0) problems.push(`${name} at ${width}: the page scrolls sideways by ${wide} px: ${what.join("; ")}`);
        if (await p.evaluate(() => "__hit" in window)) problems.push(`${name}: markup in a text ran`);
        const tracks = await p.$$eval(".rk-bars", (all) => all.map((u) => new Set([...u.querySelectorAll(".rk-bar-track")].map((t) => Math.round(t.getBoundingClientRect().width))).size));
        if (tracks.some((n) => n > 1)) problems.push(`${name} at ${width}: bars on tracks of different widths`);
        const cut = await p.$$eval(".rk-scroll", (all) => all.filter((e) => e.scrollWidth > e.clientWidth + 1).length);
        if (cut) problems.push(`${name} at ${width}: ${cut} table(s) wider than the page`);
        await p.screenshot({ path: join(out, `${name}-${width}-${scheme}.png`), fullPage: true });
        await p.context().close();
      }

  const logged = (p) => p.evaluate(() => window.__log.splice(0));
  const shot = (p, n) => p.screenshot({ path: join(out, `use-${n}.png`) });

  // Mouse and keyboard
  let p = await open("good", 1280, "light");
  const pop = p.locator(".rk-badge .rk-pop");
  const lineHeight = () => p.locator(".demo-title").evaluate((e) => e.getBoundingClientRect().height);
  assert.equal(await lineHeight(), 38, "the badge adds no height to the heading's line");
  await p.hover(".rk-badge button");
  assert.match(await pop.innerText(), /^Reckon is in use on this page\./);
  await shot(p, "badge-hover");
  await p.mouse.move(600, 600);
  await pop.waitFor({ state: "hidden", timeout: 2000 }); // the text goes when the pointer leaves
  await p.keyboard.press("Tab");
  await pop.waitFor({ state: "visible", timeout: 2000 }); // keyboard focus shows the text
  await p.keyboard.press("Escape");
  await pop.waitFor({ state: "hidden", timeout: 2000 }); // Escape closes it
  await p.keyboard.press("Enter");
  assert.deepEqual(await logged(p), ["badge"]);

  const plot = p.locator(".rk-plot").first();
  await plot.hover({ position: { x: 300, y: 120 } });
  await shot(p, "chart-hover");
  assert.match(await p.locator(".rk-readout").innerText(), /2027/);
  await p.mouse.move(5, 5);
  await plot.focus();
  await p.keyboard.press("End");
  await p.keyboard.press("ArrowLeft");
  assert.match(await plot.locator("[aria-live]").innerText(), /2027: /, "the arrow keys read the values aloud");
  await p.getByRole("button", { name: "Show Work finished against the plan as a table" }).click();
  await plot.waitFor({ state: "hidden", timeout: 2000 });
  assert.ok((await p.locator(".rk-figure table").first().locator("tbody tr").count()) === 10);
  await p.getByRole("button", { name: /^Show all/ }).first().click();
  assert.ok((await p.locator(".rk-figure table").first().locator("tbody tr").count()) > 70);
  await p.getByRole("button", { name: "Show Work finished against the plan as a chart" }).click();
  await plot.waitFor({ state: "visible", timeout: 2000 });
  await p.getByRole("button", { name: "Open ZZ Move the sign-in page" }).click();
  await p.getByRole("button", { name: "Choose a column" }).first().click();
  assert.deepEqual(await logged(p), ["open row-1", "correct due"]);
  assert.equal(await p.locator("details.rk-section:not([open])").count(), 0, "every section starts open");
  await p.locator("details.rk-section:has(.rk-plot) > summary").first().click();
  await plot.waitFor({ state: "hidden", timeout: 2000 }); // a section folds
  await p.locator(".rk-tip").last().scrollIntoViewIfNeeded();
  await p.locator(".rk-tip").last().hover();
  await shot(p, "tip");
  // The pointer can move from the word onto its text, and the text stays; it goes when the pointer leaves both.
  const text = p.locator(".rk-pop:popover-open");
  const box = await text.boundingBox();
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
  await p.waitForTimeout(400);
  assert.equal(await text.count(), 1, "the text stays under the pointer");
  await p.mouse.move(5, 5);
  await p.waitForTimeout(400);
  assert.equal(await text.count(), 0);
  await p.context().close();

  // A finger
  p = await open("good", 360, "dark", true);
  const badge = await p.locator(".rk-badge button").evaluate((e) => {
    const r = e.getBoundingClientRect();
    const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
    return [[-21, 0], [21, 0], [0, -21], [0, 21]].every(([dx, dy]) => document.elementFromPoint(x + dx, y + dy) === e || e.contains(document.elementFromPoint(x + dx, y + dy)));
  });
  assert.ok(badge, "44 px to press");
  await p.locator(".rk-badge > button").tap();
  assert.deepEqual(await logged(p), [], "a first tap explains, it does not jump");
  await shot(p, "badge-tap");
  await p.getByRole("button", { name: "Show the report" }).tap();
  assert.deepEqual(await logged(p), ["badge"]);
  await p.context().close();

  // Corrections
  p = await open("columns", 1280, "light");
  assert.equal(await p.evaluate(() => document.activeElement.getAttribute("aria-label")), "Due date", "it starts at the part that was asked about");
  await p.getByRole("combobox", { name: "Start date", exact: true }).selectOption("c3");
  await p.getByRole("combobox", { name: "ZZ With client", exact: true }).selectOption("blocked");
  await p.getByRole("combobox", { name: "Milestone", exact: true }).selectOption("none");
  await shot(p, "columns-changed");
  await p.getByRole("combobox", { name: "Start date", exact: true }).selectOption("auto");
  await p.getByRole("combobox", { name: "Status", exact: true }).selectOption("c6");
  await p.getByRole("button", { name: "Undo all changes" }).click();
  assert.deepEqual((await logged(p)).map((s) => JSON.parse(s)), [
    { columns: { start: "c3" }, statuses: {} },
    { columns: { start: "c3" }, statuses: { o3: "blocked" } },
    { columns: { start: "c3", milestone: null }, statuses: { o3: "blocked" } },
    { columns: { milestone: null }, statuses: { o3: "blocked" } },
    { columns: { milestone: null, status: "c6" }, statuses: {} },
    {},
  ]);
  // Another part is asked about while the corrections are open: the focus follows.
  await p.evaluate(() => window.__focus("milestone"));
  await p.waitForTimeout(80);
  assert.equal(await p.evaluate(() => document.activeElement.getAttribute("aria-label")), "Milestone");
  await p.context().close();

  await browser.close();
  assert.deepEqual(problems, []);
  console.log(`${names.length * 4 + 5} pictures in ${out}; hover, keys, touch, folding and corrections work; no page error, no sideways scroll`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
