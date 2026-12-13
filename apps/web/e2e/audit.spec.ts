import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "./helpers/test";
import { signIn } from "./helpers/auth";
import { adminSql, STATE, type RoleName } from "./helpers/roles";
import { demoIds, demoShareToken, hasErrorOverlay, routesFor, watchConsole, type DemoIds, type RouteCase } from "./helpers/site";

/*
 * Polish audit (slice 11). Every main route, as founder, member, guest and logged out, at desktop
 * and at 390×844 on the phone project:
 *   - no console error or warning, no uncaught exception, no Next error overlay;
 *   - axe (WCAG 2.2 A/AA): no serious or critical violation;
 *   - phone: no horizontal scroll, and every tap target at least 44×44 CSS px (inline links in a
 *     sentence are exempt, as in WCAG 2.5.5).
 * Findings are also written to test-results/audit/*.json for the review log.
 *
 * FINAL_SHOTS=<dir> also saves a full-page screenshot of each founder, logged-out and first-run
 * route at 1440×900 (desktop project) and 390×844 (phone project), both at deviceScaleFactor 2.
 */

const AUDIT_DIR = path.join(__dirname, "../test-results/audit");
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const SHOTS = process.env.FINAL_SHOTS ? path.resolve(process.env.FINAL_SHOTS) : null;
if (SHOTS) test.use({ deviceScaleFactor: 2 });

async function size(page: Page, phone: boolean) {
  if (phone) await page.setViewportSize({ width: 390, height: 844 });
  else if (SHOTS) await page.setViewportSize({ width: 1440, height: 900 });
}

/**
 * Reloads (the audit scrolls things into view, sideways scrollers included), walks the page so
 * first-view reveals have played, then saves it from the top.
 */
async function finalShot(page: Page, phone: boolean, name: string) {
  if (!SHOTS) return;
  await page.reload();
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.evaluate(async () => {
    for (let y = 0; y < document.documentElement.scrollHeight; y += 500) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 80));
    }
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(800);
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${phone ? "390" : "1440"}-${name}.png`), fullPage: true, animations: "disabled" });
}

let ids: DemoIds;
let shareToken: string;
test.beforeAll(async () => {
  ids = await demoIds();
  shareToken = await demoShareToken(ids, "e2e audit");
});

interface Findings {
  console: string[];
  overlay: boolean;
  axe: { id: string; impact: string; help: string; nodes: string[] }[];
  overflow: string[];
  taps: string[];
}

/** Elements wider than the viewport, deepest first (the ones that cause the scroll). */
async function overflowing(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth <= vw + 1) return [];
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("body *"))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.right <= vw + 1) continue;
      // Skip elements inside a horizontal scroller: they do not widen the page.
      let p = el.parentElement;
      let clipped = false;
      while (p && p !== document.body) {
        const ox = getComputedStyle(p).overflowX;
        if (ox !== "visible") {
          clipped = true;
          break;
        }
        p = p.parentElement;
      }
      if (clipped) continue;
      if (Array.from(el.children).some((c) => c.getBoundingClientRect().right > vw + 1)) continue;
      out.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? `.${el.className.split(" ").slice(0, 3).join(".")}` : ""} right=${Math.round(r.right)} "${(el.textContent ?? "").trim().slice(0, 40)}"`);
    }
    return out.slice(0, 10);
  });
}

/**
 * Interactive elements whose hit area is under 44×44. Each one is scrolled to the middle of the
 * screen and probed with elementFromPoint 21 px left, right, above and below its centre, so an
 * invisible enlarged hit area counts and a neighbour covering it does not.
 */
async function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const sel = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="link"], [role="checkbox"], [role="switch"], [role="combobox"], [role="menuitem"], [role="radio"]';
    const out: string[] = [];
    const startY = window.scrollY;
    for (const el of Array.from(new Set(document.querySelectorAll<HTMLElement>(sel)))) {
      if (el.closest('[aria-hidden="true"], [inert]')) continue;
      if ((el as HTMLButtonElement).disabled) continue;
      let r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue; // visually hidden (sr-only)
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.opacity === "0") continue;
      // Inline links in running text are exempt.
      if (el.tagName === "A" && cs.display === "inline") {
        const parentText = (el.parentElement?.textContent ?? "").trim().length;
        if (parentText > (el.textContent ?? "").trim().length + 8) continue;
      }
      // A visually hidden native input drawn by its label: probe the label.
      // A native input inside its label (or drawn by it) is reached through the whole label.
      const label = el instanceof HTMLInputElement ? el.labels?.[0] : undefined;
      const target: HTMLElement = label && (r.width < 2 || label.contains(el)) ? label : el;
      target.scrollIntoView({ block: "center", inline: "nearest" });
      r = target.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const hits = (x: number, y: number) => {
        const h = document.elementFromPoint(x, y);
        return !!h && (h === target || target.contains(h) || (el !== target && (h === el || el.contains(h))));
      };
      if (!hits(cx, cy)) continue; // covered at its centre (behind a bar or an overlay): not reachable here anyway
      // Dense task rows are held to WCAG 2.5.8 (24 px) instead; they are listed in REVIEW.md.
      const reach = el.closest("[data-tap-dense]") ? 11 : 21;
      const probes: [number, number][] = [
        [cx - reach, cy],
        [cx + reach, cy],
        [cx, cy - reach],
        [cx, cy + reach],
      ];
      const miss = probes.find(([x, y]) => !hits(x, y));
      if (!miss) continue;
      const other = document.elementFromPoint(miss[0], miss[1]);
      const by = other ? `${other.tagName.toLowerCase()} "${(other.getAttribute("aria-label") ?? other.textContent ?? "").trim().slice(0, 24)}"` : "nothing";
      const name = (el.getAttribute("aria-label") ?? el.textContent ?? (el as HTMLInputElement).placeholder ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
      out.push(`${el.tagName.toLowerCase()}${el.getAttribute("role") ? `[role=${el.getAttribute("role")}]` : ""} "${name}" ${Math.round(r.width)}×${Math.round(r.height)} (probe hit ${by})`);
    }
    window.scrollTo(0, startY);
    return out;
  });
}

async function audit(page: Page, route: RouteCase, phone: boolean, problems: string[]): Promise<Findings> {
  await page.goto(route.path);
  await expect(page.locator(route.ready).filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 });
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.waitForTimeout(600);
  const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  return {
    console: [...problems],
    overlay: await hasErrorOverlay(page),
    axe: axe.violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => ({ id: v.id, impact: v.impact ?? "", help: v.help, nodes: v.nodes.slice(0, 5).map((n) => n.target.join(" ")) })),
    overflow: phone ? await overflowing(page) : [],
    taps: phone ? await smallTargets(page) : [],
  };
}

/** A new founder with an empty workspace, then one project with no tasks: the first-run and empty states. */
async function emptyProject(email: string): Promise<string> {
  const sql = adminSql();
  try {
    const [m] = await sql<{ workspace_id: string }[]>`select m.workspace_id from memberships m join "user" u on u.id = m.user_id where u.email = ${email}`;
    if (!m) throw new Error(`no workspace for ${email}`);
    const [p] = await sql<{ id: string }[]>`insert into projects (workspace_id, name, description) values (${m.workspace_id}, 'Empty project', 'A project with no tasks yet.') returning id`;
    return p!.id;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

const FRESH: { name: string; path: string; ready: string; project?: boolean }[] = [
  { name: "dashboard-empty", path: "/projects", ready: "main h1" },
  { name: "score-empty", path: "/score", ready: "main h1" },
  { name: "portfolio-empty", path: "/portfolio", ready: "main h1" },
  { name: "workload-empty", path: "/workload", ready: "main h1" },
  { name: "activity-empty", path: "/activity", ready: "main h1" },
  { name: "project-empty", path: "", ready: "main h1", project: true },
  { name: "project-empty-tasks", path: "?section=tasks", ready: '[role="tabpanel"]', project: true },
];

test.describe("audit as a new founder", () => {
  for (const r of FRESH) {
    test(r.name, async ({ page, isMobile }, info) => {
      test.setTimeout(60_000);
      await size(page, isMobile);
      const email = await signIn(page, `audit-${r.name}`);
      const path_ = r.project ? `/projects/${await emptyProject(email)}${r.path}` : r.path;
      const problems = watchConsole(page);
      const f = await audit(page, { name: r.name, path: path_, ready: r.ready }, isMobile, problems);
      await finalShot(page, isMobile, `first-run-${r.name}`);
      mkdirSync(AUDIT_DIR, { recursive: true });
      writeFileSync(path.join(AUDIT_DIR, `${info.project.name}-fresh-${r.name}.json`), JSON.stringify(f, null, 2));
      expect.soft(f.console, "console errors and warnings").toEqual([]);
      expect.soft(f.overlay, "error overlay").toBe(false);
      expect.soft(f.axe, "serious or critical axe violations").toEqual([]);
      expect.soft(f.overflow, "horizontal scroll at 390 px").toEqual([]);
      expect.soft(f.taps, "tap targets under 44 px").toEqual([]);
    });
  }
});

const ROLES: (RoleName | "anon")[] = ["anon", "founder", "member", "guest"];

for (const role of ROLES) {
  test.describe(`audit as ${role}`, () => {
    if (role !== "anon") test.use({ storageState: STATE[role] });

    // The route list needs the demo ids, which are read in beforeAll; the names are fixed, so the
    // tests are declared from a placeholder id and resolved at run time.
    const placeholder: DemoIds = { workspaceId: "w", projectId: "p", personId: "x" };
    for (const r of routesFor(role, placeholder, "token")) {
      test(`${r.name}`, async ({ page, isMobile }, info) => {
        test.setTimeout(60_000);
        await size(page, isMobile);
        const route = routesFor(role, ids, shareToken).find((x) => x.name === r.name);
        if (!route) throw new Error(`route ${r.name} missing`);
        const problems = watchConsole(page);
        const f = await audit(page, route, isMobile, problems);
        if (role === "founder" || role === "anon" || r.name === "team-forbidden") await finalShot(page, isMobile, `${role}-${r.name}`);
        mkdirSync(AUDIT_DIR, { recursive: true });
        writeFileSync(path.join(AUDIT_DIR, `${info.project.name}-${role}-${r.name}.json`), JSON.stringify(f, null, 2));
        expect.soft(f.console, "console errors and warnings").toEqual([]);
        expect.soft(f.overlay, "error overlay").toBe(false);
        expect.soft(f.axe, "serious or critical axe violations").toEqual([]);
        expect.soft(f.overflow, "horizontal scroll at 390 px").toEqual([]);
        expect.soft(f.taps, "tap targets under 44 px").toEqual([]);
      });
    }
  });
}
