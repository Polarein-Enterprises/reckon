# Reckon design

Owner: ui-ux-engineer. Tokens live in `apps/web/src/app/globals.css`; primitives in `apps/web/src/components/ui/`; the dial in `apps/web/src/components/dial/`; the shell in `apps/web/src/components/app/`. Motion numbers live in `MOTION_SPEC.md` and `apps/web/src/lib/motion.ts`; this file only says where motion appears. The reference page is `/design-lab`.

## 0. Direction (tickets U2 and U4, 11 Dec 2026). This overrides everything that follows where they differ

**Single theme (U4).** The owner: "Just keep one theme, black." Reckon has one theme: pure black `#000000`. The light theme, the theme switch, the `data-theme` attribute, the inline theme script and the "Toggle theme" command are gone; `<html>` always has `color-scheme: dark`, and `theme-color`, the manifest and the icons are black. Token *names* are unchanged so all code compiles. The theme stubs (`ThemeSwitch`, `toggleTheme`, `theme.ts`) were removed in the polish slice. Where this file still mentions a light value, ignore it.

**No imagery (E4, 13 Dec 2026).** The owner: "I don't need any background image or anything … No images, just a professional software." The generated terrain covers, image panels, frosted labels, pixel reveal and the sign-in picture are deleted, with their code, tests and the `coverSeed` field. Nothing in the product is a picture except the app icons. Large light type, hairlines and the dial carry the pages. This replaces the U4 imagery direction (11 Dec).

**Copy (N1, 13 Dec 2026).** The owner: "I don't need any explanation under any tab — every headline is sufficient." Reckon is used by developers, companies and designers. Headings and labels only: no sentence under a page title, section heading, tab or field, and no hint that restates its label. Explanations exist only for numbers, behind a (?) beside the number. A field that may be left empty gets a quiet "Optional" tag (`text-xs`, ink-3) after its label; required fields get nothing. Kept: validation errors, the one-line empty state, confirm-dialog text for destructive actions, and live feedback such as the pasted-task count. Settings hints show values only ("Workspace 0.95×"), not prose. Options the product decides for itself are not offered: the progress-method choice and the project colour swatches are gone (nothing displayed project colour); the stored `progress_method` default and `colour` column stay.

The owner asked for "a professional UI with either complete white or complete black background in dark and light mode and no other bg for anything, extremely professional UI and no nonsense thick lines or cards". The rules:

1. **One background.** The canvas is `#000000`. Every surface token (`--surface`, `--surface-raised`, `--surface-sunken`, tooltip, chip, avatar, skeleton, table header, sidebar, popover, dialog, sheet, input, toast) equals the canvas. No tinted panels, no zebra rows, no shaded headers, no filled chips, pills or nav items.
2. **No fills on controls.** Buttons are outlines or text. Hover and press answer with text or border colour and a 1 px press-down, never a background. Selected and active states use ink colour, weight, or a 1–2 px underline or side mark.
3. **Lines are 1 px hairlines**, low-contrast ink, and only where separation is needed: between list rows, under a page or tab header, round an overlay. No boxed cards, no heavy outlines. The one 2 px line in the product is the active-tab underline.
4. **Overlays** (popover, menu, select, tooltip, dialog, sheet, toast, command palette) are canvas-coloured with a 1 px hairline. No shadow; the hairline alone. Modal veils are black at 85%, never a tinted scrim. The floating top bar gains a black 72% veil with a backdrop blur once the page scrolls.
5. **Monochrome ink.** Neutral greys with zero chroma. Colour appears only where it carries data: health (icon and text colour, never a fill), chart series, the dial arc, danger.
6. **No colour accent.** Focus rings, links, selection and active states are ink. The old magenta accent is gone. Reason: it would be the only colour on screen that carries no data, and it would compete with the health colours.
7. **One typeface:** Switzer (§5, ticket U3). Tabular figures for every number; forecasts in italic.

**What this replaces.** The previous version of this file (11 Dec, morning) built the look on a nautical chart: a pale blue-tinted canvas, tinted "shallow water" wells for tracks and skeletons, navy ink, a chart-magenta accent, Science Gothic with Atkinson Hyperlegible, and bordered cards on a tinted page. It was carefully argued, but it read as themed and decorative, which is the opposite of what the owner asked for. The parts that were about meaning stay: the dial and its geometry rules, butt caps, display rounding, computed health with icon and word, Okabe–Ito health hues, ranges not promises, forecasts in italic, every number explained, chart honesty rules. The parts that were about atmosphere (tints, magenta, ornamental type, boxes, graduations) are removed.

**Enforcement.** `/design-lab` is checked with a Playwright script that reads `getComputedStyle(el).backgroundColor` for every element (overlays open, desktop and phone) and fails on anything other than transparent or the canvas. A canvas-coloured veil with alpha is the only translucent layer allowed. The same script flags borders over 1 px (the active tab excepted) and blurred shadows in dark mode.

Practical rules for other code:
- Never use `bg-accent`, `bg-surface-sunken`, `bg-*-soft` or `bg-ink`. The tokens still exist so old code compiles, but `accent` is ink, so `bg-accent` would make a black block.
- Use `bg-canvas` only on things that must be opaque because they float or stick (top bar, bottom bar, overlays, overlapping avatars).
- A "card" is a group with whitespace, or a row with a hairline under it. `Card` still exists for old call sites and draws nothing; it takes `divider="top|bottom"`.

## 1. Subject, audience, job

- **Subject.** A project tracker that works out where a project will land from where it is and how fast it moves: dead reckoning. The dial is the instrument; everything around it is quiet.
- **Audience.** A founder who wants honest numbers and has no patience for dashboards that flatter. Second audience: the people doing the work, who check one project on a phone.
- **Primary job.** Answer three questions in under five seconds per project: how far along is it, is it keeping pace with the plan, and when will it likely finish (as a range). Then make every one of those numbers explainable in one click.

## 2. Principles

1. **Every number shows its working.** Each %, date and score has an as-of time and a "How is this calculated?" popover. If we can't explain it, we don't show it.
2. **Ranges, not promises.** Forecasts are always ranges or probabilities, set in italic, with the method named.
3. **Spend boldness once.** The dial (a thin coloured arc on a hairline) is the instrument. Everything else is type, whitespace and hairlines.
4. **Colour is data.** If something is coloured, it is a health state, a chart series, an arc, or a danger action. Colour is never alone: health = colour + icon + word; series = colour + label or legend.
5. **Plain words.** Sentence case, specific verbs, no exclamation marks, no "unlock / seamless / elevate / supercharge".

Left alignment everywhere except the dial centre. Numbers that are quantities are right-aligned in tables; dates and ranges in lists are left-aligned.

## 3. Pass history

| Pass | Direction | Outcome |
|---|---|---|
| 1 (U1 draft) | Cream paper, high-contrast serif, Inter, brass accent, rounded shadowed cards | Rejected by me: generic generated look |
| 2 (U1) | Nautical chart: tinted canvas, magenta accent, Science Gothic + Atkinson, bordered cards | Shipped, then rejected by the owner as not professional enough |
| 3 (U2) | Pure white / pure black, monochrome ink, hairlines only, no fills, Archivo | Direction current; typeface rejected by the owner ("not these") |
| 3.1 (U3) | Same direction, Archivo replaced by Switzer (ITF, free commercial licence), self-hosted | Kept |
| 3.2 (U4) | One theme (black). Tirus-like imagery and effects: generated terrain covers, text over images, frosted labels, pixel reveal, floating search pill, large light headlines | Imagery removed in E4 |
| 3.3 (E4) | No pictures. Large light type and hairlines; motion pass: row entrance, press feedback, sliding tab underline | Current |

## 4. What "professional" means here

- Whitespace separates groups; a hairline separates rows. Never both a box and a gap.
- Hierarchy comes from size and weight (400 body, 500 labels and controls, 560–600 headings), not from colour or containers.
- Controls are recognisable by their outline and label, the way a printed form is.
- Nothing is decorated. No gradients, no illustrations, no icon tiles, no tinted badges. No pictures.

## 5. Typeface

| Role | Family | Settings | Where |
|---|---|---|---|
| Everything | **Switzer** (Jérémie Hornus, Indian Type Foundry, from Fontshare; variable `wght 100–900`, roman + italic) | Body 400; labels, buttons, chips 500; headings 560 (`text-display`) to 600; dial numerals 500 | All UI |

Self-hosted with `next/font/local` in **`apps/web/src/app/fonts.ts`**, the only file that knows which face we use. It loads `fonts/switzer/Switzer-Variable.woff2` (43 KB) and `Switzer-VariableItalic.woff2` (33 KB) as declared by ITF, exports `reckonSans` and `fontVariables`, and declares the CSS variable `--font-reckon-sans`. `layout.tsx` puts `fontVariables` on `<html>`. In `globals.css`, Tailwind's `font-sans` and `font-display` both read `--font-reckon-sans`, with `ui-sans-serif, system-ui` behind it; `--font-archivo` survives only as an alias so stray references still resolve. `adjustFontFallback: "Arial"` gives a metric-matched fallback (size-adjust 101.38%, ascent 96.67%, descent 24.66%), so text does not move when the face arrives: measured CLS with the font files delayed 1.5 s was 0 on `/sign-in` and 0.003 on `/design-lab`.

**Why Switzer (ticket U3, 11 Dec 2026).** The owner rejected Archivo and asked for premium, "extremely professional" type. Paid faces need a licence we don't have, so I looked at faces that are free for commercial use, starting with Fontshare. I downloaded 13 families, inspected them with fontTools and rendered them in Chromium (specimen: `screenshots/u3-type-candidates.png`, dashboard row, dial numbers at 64/88/200 px, table and paragraph, light and dark).
- **Numbers first.** Measured at 40 px, weight 500, `tabular-nums`: only three families have equal-width digits. Switzer: every digit is 0.576 em by default ("1111" = "0000" = "7171" = 92.2 px), with no digit kerning. Satoshi: `tnum` feature, 0.660 em (105.6 px). Amulya: `tnum` feature, 0.647 em. General Sans, Supreme, Author, Synonym, Cabinet Grotesk and five others have proportional digits and no `tnum`, so they were out whatever they looked like. Switzer has no `tnum` feature because it doesn't need one: its figures are tabular everywhere, in prose too.
- **The look.** Switzer is a neo-grotesk in the Swiss line: closed apertures, flat terminals, a tall x-height (0.531 em, cap height 0.75 em), no quirks. At 28–48 px with tight tracking it reads like a corporate annual report rather than a startup landing page. Satoshi is half geometric and is now the default face of many template sites; Amulya is humanist and friendly. Neither is restrained enough for this brief.
- **Italic.** Switzer's italic is a drawn 11° italic (`post.italicAngle` −11, with its own a and e), the way Helvetica Oblique or Söhne Kursiv work, not a cursive. Amulya has the only true cursive italic of the three, but loses on tone. An 11° slant is clearly visible at 12–13 px in the specimen ("likely *18–24 Dec*"), so forecasts keep the italic treatment. `.forecast` adds `font-synthesis-style: none` so the browser never fakes a slant if the italic file fails.
- **Weights.** Variable 100–900, so the 400/500/560/600 we use are exact, from two files.
- **Small sizes.** Unhinted (like every Fontshare web font), with a `gasp` table; at 12–14 px on #fff and #000 it renders cleanly in Chromium at 1× and 2×. Its default spacing is tight, so small sizes get a little tracking (§6).
- **Coverage.** 385 characters: Latin, − (U+2212), – —, …, ≈ ≤ ≥ ×, Δ, ·, •. Not in the font: arrows (→ ↑ ↓), ⌘, ₹ and thin space; these fall back to the system face. Avoid arrows in running copy; use icons.

**Licence.** ITF Free Font License (FFL) 2.0, 17 Aug 2026; the full text is `apps/web/src/app/fonts/switzer/FFL.txt`. The relevant lines:
> "You are hereby granted a non-exclusive, non-assignable, non-transferable and terminable license to access, download, install, store and use the Font Software for personal or commercial purposes, free of charge and for an unlimited period of time"
> "You may self-host the Font Software on your own servers or infrastructure for use on your own websites and applications, including through standard webfont technologies such as CSS @font-face."

What it forbids, and what we do about it:
- No modifying, subsetting or format conversion. We serve ITF's WOFF2 files byte-for-byte; `next/font/local` copies them without changes. Don't run them through a subsetter.
- No redistribution, "including ... through another font website, font library, marketplace, repository, ... publicly accessible servers". **Keep the repository private.** If it is ever made public, remove `apps/web/src/app/fonts/switzer/*.woff2` from it (and its history) and have the build fetch the files from Fontshare instead.
- No offering the font to third-party users as a selectable font. Reckon only uses it for its own interface, which is allowed.
- Credit is optional; we credit "Switzer by Indian Type Foundry" in the design lab.

**To use a licensed face such as Söhne** (Klim), Neue Haas Unica or Untitled Sans: buy a web licence that covers the app's traffic, put its WOFF2 files and licence in `apps/web/src/app/fonts/<family>/`, and change the `src` list in `fonts.ts`; nothing else imports a font. Keep `variable: "--font-reckon-sans"`. Then check three things: (1) digits are equal width with `tabular-nums` (measure "1111" against "0000"); the `.num` utility already asks for `tnum`; (2) "100%" still fits the 64 px phone dial; (3) the tracking values on the size tokens in `globals.css` (§6), which are tuned for Switzer's tight spacing.

Rules:
- One family. No monospace anywhere.
- No all-caps labels, no letter-spaced eyebrows. Section labels are sentence case, `--text-sm`, ink-3 or ink-2.
- Headings: `text-display` (weight 560); tracking comes from the size token, tightening as size grows. Body line length ≤ 72 characters.
- **Tabular figures:** the `.num` utility (`tabular-nums lining-nums`) on every number in tables, lists, axes, the dial, counters and dates in lists. With Switzer this changes nothing (its digits are always tabular), but keep it: it is what makes a future face behave.
- Minus sign is U+2212 (−), ranges use an en dash with no spaces (18–24 Dec), percent sign follows the number with no space.
- **Forecasts are italic** (`.forecast`), measured values upright. "62% done" is upright; "likely by *18 Dec*" is italic.

## 6. Type scale

Denser since UI1 (13 Dec 2026): base 14 px on desktop, 15 / 22 on phone. Size / line height; tracking sits on the token (`--text-*--letter-spacing`).

| Token | Size / line | Weight | Use |
|---|---|---|---|
| `--text-xs` | 12 / 16 | 400 | Column headers, stat labels, axis ticks, as-of stamps |
| `--text-sm` | 13 / 18 | 400–500 | Table cells, chips, buttons (sm), tooltips |
| `--text-base` | 14 / 20 | 400 / 500 | Body, inputs, buttons (md), tabs |
| `--text-md` | 15 / 22 | 500–600 | Section heads (`SectionHead`), dialog titles |
| `--text-lg` | 17 / 24 | 500 | Wordmark, sheet titles |
| `--text-xl` | 20 / 26 | 500–600 | Stat values, project name on phone |
| `--text-2xl` | 24 / 30 | 600 | Project name (header) |
| `--text-3xl` | 30 / 36 | 560 | Share page project name |
| `--text-title` | 20 / 26 | 600 | Page titles (`PageHeader`, `pageTitleClass`) |
| `--text-hero` | 56 | 300 | Sign-in statement only |
| `--text-stat` | 32 / 36 | 300 | Large single figures (score page) |
| Dial numerals | 28 / 46 / 64 px | 500, tabular | card / header / share |

## 7. Colour tokens

OKLCH, one theme. Contrast measured with a script against `#000` (WCAG 2.x ratios, 11 Dec 2026). Every pair passes AA.

| Token | Value | ≈ hex | on #000 | Use |
|---|---|---|---|---|
| `--canvas` | 0 0 0 | `#000000` | — | The only background |
| `--surface`, `--surface-raised`, `--surface-sunken`, `--tooltip-bg`, `--health-*-soft`, `--avatar-1..4`, `--accent-soft` | = canvas | | | Kept as names only |
| `--ink` | 0.95 0 0 | `#eeeeee` | 18.2 | Primary text, primary-button border, focus ring, planned tick |
| `--ink-2` | 0.77 0 0 | `#b4b4b4` | 10.1 | Secondary text, secondary-button text |
| `--ink-3` | 0.65 0 0 | `#8f8f8f` | 6.5 | Tertiary text, column headers, as-of stamps |
| `--line` | 0.28 0 0 | `#292929` | 1.4 | Hairlines between rows, overlay borders, chart gridlines |
| `--line-strong` | 0.37 0 0 | `#404040` | 2.0 | Secondary-button and chip outlines, dial track, skeleton outlines |
| `--line-input` | 0.52 0 0 | `#696969` | 3.8 | Input borders (WCAG 1.4.11 needs 3:1) |
| `--accent` / `--accent-hover` / `--accent-ink` | = ink / ink-2 / canvas | | | No colour accent (§0.6) |
| `--danger` | 0.68 0.17 28 | `#ef675a` | 6.8 | Destructive button text and border, error icons |

Selection highlight (`::selection`) is a neutral (ink at 16% over canvas); it is the one system highlight we keep, because people need to see what they selected.

One theme: `:root` holds the only token set and `color-scheme: dark`; `layout.tsx` sets `colorScheme: "dark"` and `theme-color #000000`; there is no inline script. The `dark:` Tailwind variant is kept and always applies.

## 8. Health

Health is computed (brief section 5), never chosen. Five states. Each has an arc colour (graphics, ≥ 3:1 on canvas), a text colour (≥ 4.5:1 on canvas), an icon and a word. **No health state is ever a fill**: the chip is icon + word in the text colour, with no background, border or padding box.

| State | Word | Icon (`icons.tsx`) | Arc / text | on #000 |
|---|---|---|---|---|
| on-track | On track | `IconOnTrack` | 0.70 0.12 172 / 0.80 0.11 172 | 8.3 / 11.8 |
| at-risk | At risk | `IconAtRisk` | 0.78 0.14 75 / 0.84 0.12 78 | 10.3 / 12.7 |
| off-track | Off track | `IconOffTrack` | 0.67 0.17 32 / 0.77 0.13 32 | 6.5 / 9.6 |
| stale | No recent change | `IconStale` | 0.70 0.11 295 / 0.80 0.08 295 | 7.6 / 11.0 |
| none | No data yet | `IconNoData` | 0.60 0 0 / 0.77 0 0 | 5.3 / 10.1 |

Hues come from Okabe–Ito and were validated with the dataviz skill's Machado-2009 simulator in U1 (worst light pair ΔE 10.4 protan, worst dark 9.6 deutan, tritan ≥ 10.2). The hues are unchanged in U2; only the backgrounds moved to pure white and black, which raises every contrast ratio slightly. "No data" is now a true neutral. On black every arc is at least 5.3:1.

"Stale" is a flag that sits beside another state (a project can be at risk *and* stale). On the dial, stale adds a dashed outer hairline in the stale colour; it does not recolour the arc.

Copy for the tooltip and the popover:
- On track: "Likely to finish by the target date: the 85% forecast is on or before it."
- At risk: "The 85% forecast is up to 10% of the schedule past the target date."
- Off track: "The 85% forecast is more than 10% of the schedule past the target date."
- Stale: "Nothing in this project has changed for 6 days."
- No data yet: "Add tasks or log a check-in to see progress."

## 9. Shape: spacing, radius, lines, elevation

**Spacing** (4 px base): Tailwind's default spacing scale. Groups are separated by 24–40 px of whitespace; rows by a hairline and 16 px of padding.

**Radius.** Small and quiet, because almost nothing has an outline.

| Token | Value | Used by |
|---|---|---|
| `--radius-xs` | 2 px | Kbd, chips, skeleton bars |
| `--radius-sm` | 4 px | Buttons, inputs, selects, tooltips |
| `--radius-md` | 6 px | Popovers, toasts, user menu |
| `--radius-lg` | 8 px | Dialogs, sheets, command palette |
| `rounded-full` | | Avatars, the dial, dial skeleton, the floating search pill |

**Lines.** 1 px only. `--line` for row separators, overlay borders and chart gridlines; `--line-strong` for outlines of secondary buttons, chips, avatars, skeletons and the dial track; `--line-input` for input borders; `--ink` for the primary button and the active state. The only 2 px line is the active-tab underline.

**Elevation.** Nothing at rest has a shadow. Floating layers only:

`--shadow-1/2/3` are all `none`: overlays are separated by their hairline. The single exception is the floating top bar once scrolled (`0 10px 30px −12px black/90%`, invisible on the canvas, visible over content passing under it).

**Focus ring.** One ring everywhere: `outline: 2px solid var(--ink); outline-offset: 2px`, via `:focus-visible`. 18:1 on black (WCAG 2.4.13 target). `scroll-margin-block: 80px` on focusable elements so the sticky header never hides focus (2.4.11).

**Targets.** Minimum 28 × 28 px on desktop (WCAG 2.5.8 asks for 24), 44 × 44 on phone for primary actions, check-in controls and the dial.

## 10. Layout and wireframes

- **Desktop (≥ 1180).** Sidebar 240 px (no fill, no border; whitespace separates it), content max 1180 px with 32 px side padding. From 768 px the top bar is a **floating pill** at the top right (search, plus the demo badge when shown): `rounded-full`, 1 px hairline, transparent at the top of the page, black 72% veil + `backdrop-blur-xl` once scrolled (§17). The strip around it is transparent and lets clicks through. Phone keeps a solid 56 px bar with the logo and a hairline.
- **Rail (768–1179).** Icon rail 64 px.
- **Phone (< 768).** Bottom bar with 4 targets (Projects, Check in, Score, More), canvas with a hairline above, 44 px targets. 16 px side padding.

Active navigation item: ink text and weight 600, icon in ink. Inactive: ink-2. No pill, no fill, no bar behind it.

### Dashboard, desktop 1440: a list, not cards

```
┌──────────┬───────────────────────────────────────────────────────────────────────┐
│ Reckon   │                                              [⌕ Search        Ctrl K] │
│          ├───────────────────────────────────────────────────────────────────────┤ ← hairline
│ Projects │ Projects                                              [+ New project] │
│ My score │ 7 active, 2 at risk, 3 due this week. As of 11 Dec, 09:40             │ ← text-sm ink-2
│ Activity │ Health: All ▾   Owner: All ▾   Sort: Forecast vs due ▾                │ ← ghost selects
│          │                                                                       │
│          │        Project                 Due      Likely       Against plan  People   ← text-sm ink-3
│          │ ───────────────────────────────────────────────────────────────────── │ ← hairline
│          │   ╭──╮                                                                │
│          │  │ 62 │ Checkout rebuild       12 Dec   18–24 Dec    8 pts behind  AK RS +2│
│          │   ╰──╯ ▲ At risk                                                       │
│          │ ───────────────────────────────────────────────────────────────────── │
│          │   ╭──╮                                                                │
│          │  │ 38 │ Mobile app v2          30 Jan   22–29 Jan    3 pts ahead   ML JT  │
│          │   ╰──╯ ✓ On track                                                      │
│          │ ───────────────────────────────────────────────────────────────────── │
│ Settings │  (dial 88 px; row ≈ 120 px; columns 88 / 2fr / 1fr / 1fr / 1fr / 96)  │
└──────────┴───────────────────────────────────────────────────────────────────────┘
```
Row anatomy: dial (88 px, `size="card" px={88}`), name (`text-md` 500) with the health chip under it (plus the stale chip if stale), due date, likely range in italic, distance from plan ("8 pts behind" / "3 pts ahead" / "On plan"), avatar stack. The whole row is one link; hover underlines the name, nothing else changes. The dial carries `layoutId` for the dashboard → detail transition. The column header row is `text-sm` ink-3 with a hairline under it; it is hidden on phone. Reference implementation: `ProjectList` in `/design-lab`.

### Dashboard, phone 390

```
┌──────────────────────────────┐
│ ◔ Reckon                 [⌕] │
├──────────────────────────────┤ ← hairline
│ Projects        [+ New]      │
│ 7 active, 2 at risk          │
│ Health ▾  Sort ▾             │
│ ──────────────────────────── │
│ ╭──╮ Checkout rebuild        │
│ │62│ ▲ At risk               │  dial 64 px, row ≈ 96 px
│ ╰──╯ Likely 18–24 Dec        │
│ ──────────────────────────── │
│ ╭──╮ Mobile app v2           │
│ │38│ ✓ On track              │
│ ╰──╯ Likely 22–29 Jan        │
│ ──────────────────────────── │
├──────────────────────────────┤ ← hairline
│ Projects  Check in  Score  ⋯ │  bottom bar, 44 px targets
└──────────────────────────────┘
```

### Project detail, desktop

```
┌──────────┬───────────────────────────────────────────────────────────────────────┐
│ sidebar  │ Projects / Checkout rebuild                    [Share] [Log check-in] │
│          │                                                                       │
│          │    ╭───────╮   Checkout rebuild                                       │
│          │   │   62%  │   ▲ At risk    ◷ No change in 6 days                     │
│          │   │  done  │                                                        │
│          │    ╰───────╯   Planned finish   Forecast finish      Behind plan      │
│          │    200 px      12 Dec           18–24 Dec            8 points         │
│          │                (?)              70% chance by 12 Dec (?)   (?)        │
│          │                As of 11 Dec, 09:40. Monte Carlo, 5,000 runs           │
│          │                                                                       │
│          │ Overview  Tasks 41  Contributors 4  PRD  Activity  Settings           │
│          │ ━━━━━━━━───────────────────────────────────────────────────────────── │ ← 2 px ink under active tab, hairline under the list
│          │ Burn-up (8 col)                            Chance by date (4 col)     │
│          │ points                         As of …     ●●●●●●●●●●●●●│○○○○○○       │
│          │  ─ scope   ── done   - - baseline           14 of 20 by 12 Dec        │
│          │                                                                       │
│          │ Milestones                                                            │
│          │ Design      ─────────── planned │ ◇ forecast                          │
│          │ ───────────────────────────────────────────────────────────────────── │
│          │ Risks and signals (6 col)          Contributors (6 col)               │
└──────────┴───────────────────────────────────────────────────────────────────────┘
```
No header box: the dial and the three numbers sit on the canvas. Sections are separated by whitespace and a section title; a hairline only where two sections would otherwise run together. Phone: dial 200 px centred, then the three numbers as a three-row list with hairlines, tabs scroll horizontally, charts go full width with the dot plot under the burn-up.

### Share page (public, own layout, no app chrome)

```
Desktop                                              Phone
┌───────────────────────────────────────────────┐   ┌───────────────────────┐
│ Checkout rebuild              Shared by Acme  │   │ Checkout rebuild      │
│ Read-only view. As of 11 Dec, 09:40           │   │ As of 11 Dec, 09:40   │
│                                               │   │       ╭─────╮         │
│        ╭───────────╮    Planned   12 Dec      │   │      │ 62% │  240 px  │
│       │    62%     │    Likely    18–24 Dec   │   │       ╰─────╯         │
│       │    done    │    Health    ▲ At risk   │   │ ▲ At risk             │
│        ╰───────────╯                          │   │ Planned 12 Dec        │
│           280 px                              │   │ Likely 18–24 Dec      │
│ Milestones                                    │   │ Milestones …          │
│ ───────────────────────────────────────────── │   └───────────────────────┘
│ ✓ Design        Done 2 Dec                    │
│ ───────────────────────────────────────────── │
│ ◐ Payments      74%   likely 15 Dec           │
│ ───────────────────────────────────────────── │
│ ○ Launch        0%    likely 24 Dec           │
│                                               │
│ Made with Reckon                              │
└───────────────────────────────────────────────┘
```
Max width 720, centred on the canvas. No frame, no radius. Respects the link's options (hidden names → "Contributor 1, 2…"; "dial and milestones only" hides the rest).

### PRD review screen

```
┌──────────┬───────────────────────────────────────────────────────────────────────┐
│ sidebar  │ Review plan: Checkout PRD v3                  41 tasks proposed       │
│          │ 41 tasks, 118 points. At your usual pace this finishes about 6 days   │ ← sticky line on canvas,
│          │ after 12 Dec.        [Reject checked] [Accept checked] [Create project]│   hairline under it
│          │ ───────────────────────────────────────────────────────────────────── │
│          │ Plan (7 col)                          PRD excerpt (5 col)             │
│          │ ▾ Payments                            │ §3.2 Saved cards              │ ← 1 px hairline at the
│          │   ☑ Store card token     M 3   92%    │ "Users can save a card…"      │   left of the excerpt
│          │   ☑ Delete saved card    S 2   88%    │                               │
│          │   ☐ Retry failed pay…    M 3   54% ▲ Check this                       │
│          │ ▸ Launch                              │                               │
│          │ Questions for the PRD owner (3)       │                               │
└──────────┴───────────────────────────────────────────────────────────────────────┘
```
Rows separated by hairlines; the focused or selected row gets a 2 px ink side mark at its left edge, not a fill. The quoted excerpt is marked by a 1 px hairline at its left, not a tinted block. Confidence below 70% shows the at-risk icon and "Check this" in the at-risk text colour; those rows are not pre-checked. Phone: tree full width, excerpt opens in a bottom sheet.

### Score page

```
┌──────────┬───────────────────────────────────────────────────────────────────────┐
│ sidebar  │ My score                                        November 2026 ▾       │
│          │ 74 / 100   up 6 from October     Based on 23 tasks across 3 projects  │
│          │                                                                       │
│          │ Components (8 col)                           Trend (4 col)            │
│          │ Delivery       40%  ─────────────────●  82   6-month line, 0–100      │
│          │ Reliability    25%  ────────────●       68   As of 30 Nov             │
│          │ Estimates      10%  ─────────●          55                            │
│          │ Quality        15%  ───────────────────●90                            │
│          │ Collaboration  10%  ──────────●         61                            │
│          │ ───────────────────────────────────────────────────────────────────── │
│          │ Tasks counted (table, hairline rows)                                  │
│          │ Top three movers. Late tasks and why                                  │
└──────────┴───────────────────────────────────────────────────────────────────────┘
```
Component values are drawn as a 2 px stem from 0 to the value with a 7 px dot at the end, on a shared 0–100 scale with a 1 px hairline track; the value sits at the dot. A thin-data note ("Fewer than 5 tasks this month, so this score can swing a lot") sits above the number when it applies.

## 11. Signature component: the dial

### Geometry

Viewbox equals the rendered size in px, so strokes stay crisp. Start at 12 o'clock, clockwise. Centred at `c = size / 2`.

| | card | header | share |
|---|---|---|---|
| Size | 120 px (dashboard rows use 88 desktop / 64 phone, same proportions) | 200 px | 280 px (240 on phone) |
| Arc stroke `w` | 4 (3.3%) | 6 (3%) | 8 (2.9%) |
| Track | 1 px `--line-strong` circle at the arc radius | same | same |
| Milestone / stale ring stroke `m` | 1 | 1 | 1.25 |
| Gap arc ↔ milestone ring | 4 | 6 | 7 |
| Ring radius `r` | `c − m − gap − w/2` | same | same |
| Graduations | none | none | none |
| Planned tick | 1 px ink, spans `w + 6` | 1 px, `w + 8` | 1.25 px, `w + 10` |
| Centre number | 28 px | 46 px | 64 px (Switzer 500, tabular, −0.03em) |
| "%" sign | 40% of the number (min 9 px), ink-3 | same | same |
| Sub-label ("done") | none | `--text-sm` ink-2 | `--text-base` ink-2 |

When `px` scales the dial down, the arc never drops below 2.5 px and hairlines stay 1 px.

Layers, back to front:
1. **Track**: 1 px hairline circle in `--line-strong`. No fill behind the dial, ever.
2. **Arc**: actual progress, health arc colour, **butt caps** (round caps would add w/2 at each end and overstate progress).
3. **Milestone ring** (optional): outer hairline. Each milestone `{start, end}` is a segment with a small gap at each end. Finished parts in `--ink-3`, the rest `--line-strong`.
4. **Planned tick**: a short radial ink line at `planned%`, with a canvas-coloured halo 1 px each side so it reads over the arc. Hidden when `planned` is undefined or the project is done.
5. **Centre**: number + "%", then sub-label.

### Display rounding (the engine's job, not the dial's)

The dial does not format progress. Real screens pass what `@reckon/metrics` returns (MATH_SPEC §1.1):
- `text`: the engine's `progress.text` ("62%", "<1%", "99%", "—"), shown exactly. A trailing "%" is drawn as the smaller ink-3 unit; "—" is shown without one.
- `bp`: basis points 0–10000, integer, for the arc length (`bp / 10000` of the circle).
- `done`: `health.level === "done"`. **This is the only way into the done state.** Every point finished but an open zero-point task gives bp 9999, "99%", not done: arc almost full, tick still shown, no check.
- `value` (0–100 float) remains for the design lab and older call sites: it sets the arc when `bp` is absent and the centre when `text` is absent (floor, "<1" under 1%). It never makes the dial done.
- The count-up animation's in-between frames use floor and never exceed the final value; when the spring lands, the centre shows `text` exactly.
- Behind or ahead (screen-reader text only): `planned − actual`, rounded half away from zero to whole percentage points.

### States

| State | Ring | Centre | Notes |
|---|---|---|---|
| Normal | Track + arc + tick | `62%` | |
| Loading | Track only, opacity breathing 0.55 ↔ 1 (paused under reduced motion) | Outlined skeleton bar, 40% of the ring width | Same size as the real dial, so nothing shifts |
| No data | Track dashed (2 on, 4 off), no arc, no tick | "—" in ink-3, sub-label "No tasks yet" | Health "No data yet" |
| Manual | Arc as normal | Number, then pencil icon + "Manual" in ink-2 (no tag box) at header/share; pencil only at card size | Popover says "Set by hand on 3 Dec" |
| Done (`done` prop) | Full ring in on-track colour, tick hidden | "100%" and "Done" with a check, in on-track text colour | |
| Stale | Arc unchanged; a dashed outer hairline in the stale colour replaces the milestone ring | | The chip carries the word |

### Accessibility

`role="img"` on the wrapper, `aria-label` built as "62 percent done, 8 percentage points behind plan. At risk." Variants: "ahead of plan", "on plan" (within 0.5 points), "Progress set by hand." The visible number is `aria-hidden` so screen readers don't hear the ticking.

### Motion (values in MOTION_SPEC.md)

Arc length (stroke-dashoffset) and the centre number use `springs.dial` / `springs.ticker` from `lib/motion.ts`: 0 → value on first view (when scrolled into view), old → new on update, interruptible. Reduced motion: values set instantly, the arc fades in.

## 12. Charts

Hand-built SVG on d3-scale/d3-shape. All charts sit directly on the canvas: no chart frame, no plot-area tint.

- **Zero baselines** for bars, areas and stems. Line charts of a quantity that can be 0 start at 0. Only time axes don't.
- **One y-axis.** No dual axes.
- **Units on the axis title** ("points", "tasks", "days") and **an as-of stamp** on every chart, `--text-xs` ink-3, top right.
- **Marks.** Lines 1.5–2 px, round joins. Markers ≥ 7 px with a 1.5 px canvas halo. Bars at most 12 px thick, square ends. Decorative area washes under lines are dropped; a fill is used only when it encodes data (the forecast cone, filled quantile dots).
- **Grid and axes.** 1 px `--line`, horizontal only. Tick labels `--text-xs` ink-2 with `tnum`. Reference lines (target date, baseline) 1 px dashed (4/4) in ink-2, with name and value at the end.
- **Text never wears a series colour.** Labels use ink tokens; a short coloured line key sits beside the text.
- **Legend** for 2+ series, plus direct end labels when there are 4 or fewer and they don't collide.
- **Hover layer**: 1 px ink-3 crosshair + tooltip (canvas, hairline) on lines; per-mark tooltip on bars and dots. Every chart has a "Show as table" toggle.

Chart palette (categorical, fixed order, never cycled; ≥ 3:1 on both canvases):

| Slot | Value | on #000 |
|---|---|---|
| `--series-1` blue | 0.66 0.13 252 | 6.8 |
| `--series-2` rose | 0.68 0.16 355 | 6.7 |
| `--series-3` ochre | 0.69 0.13 100 | 7.6 |
| `--series-4` cyan | 0.66 0.11 205 | 7.1 |
| `--series-other` | ink-3 | |

A fifth series folds into "Other". Health colours are reserved for health.

**Burn-up.** x = dates, y = points from 0. "Total scope" = ink-2 1.5 px step line (each step has a tooltip with what was added). "Done" = `--series-1`, 2 px, no area wash. "Baseline plan" = dashed reference line in ink-2. Today = 1 px `--line-strong` vertical with "Today". **Forecast cone** from today's done value: outer band P50–P95 at 8% of series-1, inner band P50–P85 at 14%; P50 line 1.5 px solid; P85 line 1 px dashed, labelled "85%". Labels in italic. Fallback method: no cone, one dashed line labelled "Rough estimate, not enough history yet".

**Predicted and actual work.** Two lines on one scale, nothing else drawn as data. Actual = `--series-1`, 2 px, solid, ending in a dot today. Predicted = ink-2, 1.5 px, dashed (6/4), ending in a hollow dot. Up to today it shows the points that would be done if every started task had taken its P50 length from the trained model; after today it runs straight to the even-chance finish. Today and the target are reference lines. It replaced the quantile dot plot (owner, 26 Dec 2026).

**Score components.** Stem-and-dot on a shared 0–100 scale (§10 score page).

**Milestone timeline.** Planned span as a 1 px ink-3 line with 1 px end ticks; forecast finish as a 7 px hollow diamond; P85 whisker 1 px; blockers as the off-track icon at the date.

## 13. Primitives

| Component | Look |
|---|---|
| Button | `primary`: 1 px ink border, ink text, weight 500; hover adds a hairline underline to the label. `secondary`: 1 px `--line-strong` border, ink-2 text; hover border ink-3, text ink. `ghost`: text only, ink-2 → ink. `danger`: danger border and text. All: press = 1 px translate down. Sizes sm 28 / md 32 (default) / lg 40; icon buttons the same |
| IconButton | Square, ghost by default, requires `label` (aria-label + tooltip) |
| Chip | 1 px `--line-strong` outline, ink-2 text, radius 2. `accent` (selected filter) = ink outline + ink text |
| HealthChip | Icon + word in the health text colour. No box |
| Card / Surface | Draw nothing. `Card divider="top|bottom"` adds one hairline; `interactive` makes it a `group` so the title can underline on hover. `Surface tone="raised"` = canvas + hairline + shadow-2, for floating layers only |
| Input, Textarea, Select trigger | Transparent, 1 px `--line-input` border, hover ink-3, focus ring; error = off-track border + icon + text below |
| Select content, Popover, Tooltip, Toast, Dialog, Sheet, Command palette, User menu | Canvas + 1 px `--line`. Select and palette: highlighted item = ink text + 2 px ink side mark (select) or "›" marker (palette), rest ink-2 |
| Kbd | 1 px `--line-strong` outline, ink-3 text, `tnum` |
| Skeleton | 1 px `--line-strong` outline, no fill, opacity breathing; `rounded-full` for a dial |
| EmptyState | Heading (with an optional bare icon beside it), one line, actions. No box, no tile, no illustration |
| Avatar / AvatarStack | Initials in ink-2 inside a 1 px `--line-strong` circle on canvas; never images, never colour tints. Stack overlaps with a canvas ring; "+N" opens a tooltip |
| Tabs | Hairline under the list; active tab ink with a 2 px ink underline; counts in ink-3, no pill |
| Progress | SVG: 1 px `--line-strong` track, 2 px value line in health colour or ink-2 |
| ThemeSwitch | Removed (one theme) |
| PageHeader | h1 in `pageTitleClass` (`--text-title`, 600), a value-only meta line (`num text-sm` ink-3, e.g. "As of 13 Dec"), actions right, one hairline under the row |
| Table (`ui/Table.tsx`) | One table system: `Th` 32 px `text-xs` ink-3, `Td` 40 px `text-sm`, numbers right-aligned and tabular. Header sticks under the top bar (`--sticky-top`); below 1024 px the table scrolls sideways and the header stops sticking. Hover = 2 px `--line-strong` inset side mark, selected = 2 px ink mark. No zebra, no fills. `stack` turns rows into blocks on phones |
| Stat, StatRow (`ui/Stat.tsx`) | Label `text-xs` ink-3 with an optional (?) beside it, value `text-xl` tabular (italic when a forecast, health ink when it carries a state), one `text-xs` sub line. `StatRow` is a grid with hairlines between tiles: each tile draws its own left and top line and the wrapper clips the outer ones, so separators are right at every wrap. `cols` fixes the count from 768 px; without it `stat-grid` picks it from the tile count (never a lone tile on the last row) |
| SectionHead | `text-md` 600 title, count in ink-3, optional value meta, actions right; no sentence under it |

Radix styling: no shadcn look, no zinc palette, chevrons are our own icons, content animates with `presets.popover`.

## 14. Empty, loading, error, offline

**Empty** = heading (what's missing) + one sentence (what to do) + actions. No box, no illustration. **Loading** = outlined skeletons shaped like the final layout (dashboard: rows with a circle and two bars, hairline between); never a full-page spinner. **Error** = what happened, whether data is safe, one action; the heading may carry a bare danger-coloured icon; no apologies, no codes in the title (code in a "Details" disclosure). **Offline** = a slim line under the top bar with a hairline under it; edits queue and say so.

| Where | Title | Body | Action |
|---|---|---|---|
| Dashboard, no projects | No projects yet | Start from a PRD, a Notion database, or a blank project you update by hand. | New project |
| Dashboard, filters hide all | No projects match these filters | 3 projects are hidden by "At risk" and "Owner: Ravi". | Clear filters |
| Project, no tasks | No tasks in this project | Add tasks one per line, or paste a list. Progress appears once there is at least one task. | Add tasks |
| Burn-up, < 3 days of history | Not enough history to draw a trend | The chart appears after 3 days of snapshots. First snapshot: 9 Dec. | — |
| Forecast, thin history | Rough estimate, not enough history yet | Based on the last 6 working days. A range appears after 10 completed tasks. | How is this calculated? |
| Score, no tasks this month | No score for November | You had no tasks due or finished this month. | See October |
| Activity, nothing yet | No activity yet | Changes to tasks, dates and check-ins will be listed here. | — |
| Load error (project) | Couldn't load this project | Your data is safe. The server didn't answer in 10 seconds. | Try again |
| Save error (inline) | Not saved | The task title wasn't saved. Your text is still here. | Retry |
| Notion sync error | Notion sync stopped at 09:12 | Notion says the integration lost access to "Roadmap". Reconnect it in Notion, then sync again. | Sync again |
| Offline line | You're offline | Changes are saved on this device and will sync when you reconnect. 2 changes waiting. | — |
| Share link revoked | This link no longer works | The person who shared it has turned it off. Ask them for a new link. | — |
| Undo toast | Task moved to Done | — | Undo |

## 15. Where motion appears (parameters: MOTION_SPEC.md)

- Dial arc and centre number (first view and updates).
- Dashboard → detail: shared-element dial (`layoutId`), rest of the header and sections fade in.
- List rows entering, leaving and reordering; board card drop.
- Popover, tooltip, menu, select open and close; dialog and sheet.
- Toasts in and out.
- Skeleton breathing (opacity only).
- Entrances (`enter`, E4): dashboard rows rise 12 px, 30 ms apart; the project title and share title rise once; the sign-in statement rises line by line. CSS, so server HTML animates on first paint.
- Press (`press`, E4): buttons scale to 0.97 and clickable rows to 0.99 while pressed, back on the micro spring on release.
- Tabs (E4): the 2 px underline slides to the new tab (`list` spring, no overshoot); the new panel rises 6 px and fades in.
- `Reveal` fade and 8 px rise on first scroll into view; the change ticker (pausable); the top bar's veil fading in on scroll.
Nothing else moves on its own. Only transform, opacity and stroke-dashoffset are animated. Reduced motion: movement becomes a short opacity fade, never removal.

## 16. Notes for future passes

- If a reviewer asks for "a bit of colour" in chrome, say no and point at §0.5: colour is data here. Add weight or whitespace instead.
- Don't bring pictures back (owner, 13 Dec). If a screen "needs more", it needs whitespace, a larger light headline, or the dial.
- Never put `enter` on an element that holds the shared dial (the project header dial, the skeleton dial): its rise would fight the view transition. Put it on the text beside the dial.
- The dial track is `--line-strong`, not `--line`; on `--line` the unfilled part of the ring vanished at card size in the specimen.
- Don't reintroduce graduations. At 1 px they read as noise next to the 4 px arc.
- Switzer has no width axis, so the dial no longer narrows its numerals. "100%" is about 1.8 em wide: 37 px inside the 64 px phone dial (inner diameter about 50 px) and 50 px inside the 88 px row dial. If a future face has wider digits, check the 64 px dial first.

## 17. Type and motion pieces (tickets U4 and E4)

U4 (11 Dec) added generated terrain covers, image panels, frosted labels and a pixel reveal after tirus.app. E4 (13 Dec) deleted all of them at the owner's request: no pictures anywhere. What stayed is type and motion. Components live in `apps/web/src/components/visual/` (barrel `@/components/visual`); the reference is `/design-lab#visual`.

| Component | Props | Use |
|---|---|---|
| `SectionIntro` | `title`, `description?`, `actions?`, `as?`, `id?` | Heading left (32 px, weight 400), one or two lines right from 1024 px; stacked below |
| `Reveal` | `as?`, `delay?` (≤ 0.18 s) | Fade + 8 px rise on first scroll into view, once, IntersectionObserver, `stagger` spring. Never hides content on the server or blocks already on screen at load. Reduced motion: 150 ms fade |
| `StatBlock` | `value`, `unit?`, `label`, `forecast?`, `estimate?` (value is a forecast → italic), `size?` | Large light tabular figure (300, 48 px), label above, italic forecast line below. Takes display strings; never formats |
| `ChangeTicker` | `items: { id, text, when?, icon?, href? }[]`, `label?` ("Since your last visit"), `secondsPerItem?` (7) | Slow transform-only marquee; pauses on hover, focus within and with its pause button (WCAG 2.2.2). Reduced motion or ≤ 2 items: static list. Screen readers get the list once |
| `PageHeader` / `pageTitleClass` | | Page titles: Switzer 400, 40 px (30 on phone), −0.032em |

Utilities in `globals.css`: `text-title`, `text-hero`, `text-stat`, `text-headline` (weight 400), `link-slide` (1 px underline slides in from the left, transform only), `animate-marquee`, and from E4 `enter` and `press` (MOTION_SPEC §3).

### Where they appear (E4)

- **Sign-in**: two columns from 1024 px, split by a full-height hairline. Left: "Know where every project really stands." in light type up to 92 px, bottom-left, with the one-line description under it; right: the form. Below 1024 px the statement sits above the form with a hairline under it. The statement is a `<p>`; the form owns the h1.
- **Project header**: the name as h1 in light `text-hero` (32 px on phone) with owner, target and "Demo data" under it, the dial (120 px, 72 px on phone) on the right, one hairline under the row (`HEADER_ROW` / `HEADER_TITLE` in `DialTransition.tsx`, shared with the skeleton so nothing shifts).
- **Share page**: the same title treatment, then the 280 px dial and the facts.
- **Dashboard rows**: dial, then text columns; no thumbnail. Grid `88px minmax(0,2.4fr) …`.

## 18. Notification centre (N1, 13 Dec 2026)

`components/app/NotificationBell.tsx`, text helpers in `notification-text.ts`. Studied Linear's inbox, GitHub's notification triage, Slack's activity tabs and community "Vercel-style" popovers (`research/ui-ux.md`, N1); the look is our own.

- **Bell.** No floating badge: the unread count sits beside the bell as tabular text (`9+` above nine), so it never collides with the glyph; the bell turns ink while anything is unread.
- **Panel.** Desktop: a 420 px popover anchored to the bell, canvas with a 1 px hairline, radius 6, max height `min(600px, 100dvh − 96px)` with its own scroll. Phone (< 768 px): a sheet filling the screen under the 56 px top bar, edge to edge, modal. No title: the filter row (All · Unread n · Mentions, 2 px sliding underline) is the header, with "Mark all read" on the right.
- **Row.** Initials in a 28 px hairline circle (a bell glyph when the actor is unknown), one sentence with the actor and object at weight 500 in ink and the verb in ink-2 (two lines at most), one muted snippet line, and a fixed 40 px right column with a compact time ("4m", "3h", "2d", "12 Dec") and a 6 px ink dot when unread. Read rows: no dot, weight 400, ink-2/ink-3. No accent bar, no tinted unread background. Grouped Today / Yesterday / Earlier (`text-xs`, ink-3).
- **Interaction.** Hover draws a 1 px `--line` outline round the row; keyboard focus a 1 px ink-3 outline (rows sit inside a scroll box, so the global 2 px offset ring would clip). On hover or focus the time column swaps for one action in the same box, so nothing moves: a check (mark read) on unread rows, a hollow dot (mark unread) on read rows. ↑/↓ move between rows (↓ from the filters enters the list), Home/End jump, Enter opens and marks read, `e` marks read, `u` marks unread, Esc closes. Filters are server-side: each filter loads its own pages. The avatar uses the DTO's `actorInitials`. `g i` and the palette's "Open notifications" open whichever bell is on screen.
- **States.** Loading: four outlined skeleton rows. Empty: one line per filter ("No notifications", "You’re all caught up", "No mentions"). Error: one line with Retry.
- **Motion.** The panel uses `presets.popover` from the bell's corner (from the top edge on phone); rows that arrive after the first load use `enter` with the 30 ms stagger; reduced motion keeps the fades only.

## 19. Professional pass (UI1, 13 Dec 2026)

Audit and removals: `research/ui1-audit.md`. Screens: `research/screens/ui1/`.

- **Dashboard is a command centre.** Page header (title, as-of), a `StatRow` that shares the header's rule (Active projects, At risk or off track, Due this week, Tasks done this week, then the org tiles), "Waiting on you" (up to six 40 px rows), then the portfolio table: Progress (bare 28 px ring and percent), Project, Health, Due, Forecast, Against plan, Owner, People. Fixed order (health, then due, then name); the sort control is gone. The table needs 1024 px; below that each project is a stacked row. Rows reorder with `layout="position"` on `move.list`.
- **Project header is compact.** A 64 px dial beside the name, health chip and stale chip; one meta line (status, owner, target, points done, demo, check-in chip); a 4-tile `StatRow` (planned finish, forecast finish, against plan, chance by target); as-of on the left and "All forecasts" in a popover on the right. Tabs start about 390 px from the top at 1440.
- **Check-in** is a header button at every width (icon only below 768 px). The full-width phone bar is gone.
- **Task list** is one grid at every width: status, title, people, points, due, plus size and menu from 768 px. The key has a fixed width so titles line up; blocked and request notes take a second line inside the title cell. The column header sticks under the top bar. Keyboard: j/k or arrows, Enter renames, 1–6 status, o opens, Delete.
- **Team, leaderboard, settings.** Team page: people and project-assignment lists use the table grid, with short loads ("13 days") and the full sentence in a tooltip and the (?) popover. Leaderboard: one ranked table with an interval bar (0–100, track, 80% range, score tick) per person. Settings: two panes, a scroll-spy section list (180 px, from 900 px) and the sections.
- **Logo.** The planned tick sits exactly at 9 o'clock (75%) and runs from inside the ring to the outer edge of the arc, never past it. `app/icon.svg` matches; `favicon.ico` and `apple-icon.png` still carry the old 76% tick and need re-exporting.
- **Palette and keys.** New: Open notifications (`g i`), Connect GitHub (`/settings#github`), Raise a blocker (`b`, on a project: opens Requests with the composer on Blocker), and Go to Tasks, Requests, Team, Leaderboard, Milestones and Risks on a project.

