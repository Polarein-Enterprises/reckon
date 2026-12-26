# Drawing a Reckon report in your app

React 19 and one stylesheet. No other dependency, no request, no clock, nothing stored.

```tsx
import { ReckonBadge, ReckonColumns, ReckonReport, ReckonState } from "@reckon/connect/react";
import "@reckon/connect/react/styles.css";

<ReckonBadge onClick={() => reportRef.current?.scrollIntoView()} />   // in the page's heading
<ReckonReport report={report} onOpenRow={openRow} onCorrect={openColumns} />   // under the sheet
```

| Piece | What it does |
|---|---|
| `ReckonReport` | Draws every section, open to begin with, each foldable. `onOpenRow(rowId)`: task names become buttons. `onCorrect(field or null)`: open the corrections there. `busy`: a newer report is coming. `headingLevel`: 2, 3 or 4. It shows "not a task sheet" and "no tasks yet" itself. |
| `ReckonColumns` | Which column was read as what, and why. `onChange(overrides)` gives all corrections at once: store them and build the report again. Without `onChange` it is for reading only. `focusField` starts at one part, and moves the focus there each time it changes. |
| `ReckonState` | `loading`, `error` (with `onRetry`), `no_access`, `not_task_sheet`, `empty`. |
| `ReckonBadge` | The logo. Mouse and keyboard: the text shows on hover and focus, a click calls `onClick`. Touch: a tap opens the text, which holds the way to the report. Never makes the line taller. |
| `ReckonMark` | The logo alone. |

**Words.** Everything the renderer itself writes is in `RECKON_LABELS`. Pass your own with `labels`; keep the `{name}` holes. The sentences inside a report come from the engine, in English.

**Safety.** All text of a report is written as text, never as markup. Send the browser the report only, never the sheet, and import the engine (`@reckon/connect`) on the server only.

**Browsers.** Needs `light-dark()`, `subgrid`, container queries and the popover attribute: Chrome 123, Safari 17.5, Firefox 125 or later.

## Colours

Set these on any element around the pieces, or on `:root`. What you leave out has a default, light or dark by the CSS `color-scheme` in force.

`--reckon-surface` (behind the report) · `--reckon-overlay` (hover boxes) · `--reckon-ink`, `-ink-2` (soft text), `-ink-3` (grey marks) · `--reckon-line`, `-line-strong` · `--reckon-hover` · `--reckon-accent` · `--reckon-forecast` · `--reckon-good`, `-warning`, `-bad` (marks on the surface: 3:1 or more) · `--reckon-radius` · `--reckon-font`

### Ready for PBS

PBS's own tokens already change with its theme and accent, so this is all of it. The `-ink` colours are used for the marks because the plain ones are too pale on white.

```css
:root {
  --reckon-surface: var(--canvas);
  --reckon-overlay: var(--surface-overlay);
  --reckon-ink: var(--ink);
  --reckon-ink-2: var(--ink-3);
  --reckon-ink-3: var(--ink-3);
  --reckon-line: var(--line);
  --reckon-line-strong: var(--line-strong);
  --reckon-hover: var(--hover);
  --reckon-accent: var(--accent);
  --reckon-good: var(--success-ink);
  --reckon-warning: var(--warning-ink);
  --reckon-bad: var(--danger-ink);
  --reckon-radius: 12px;
}
```

## Checking it

`pnpm --filter @reckon/connect test` checks the markup. `node src/react/demo/shoot.cjs <folder> [report.json] [host.css]` drives the demo page in Chromium at 360 and 1280 px, light and dark, and saves pictures; it needs `playwright`. `demo/` and the test are not part of what a host needs.
