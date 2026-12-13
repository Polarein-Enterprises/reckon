# Motion spec

Owner: physicist. Tokens: `apps/web/src/lib/motion.ts`. Lab: `/motion-lab` (`apps/web/src/app/(lab)/motion-lab/page.tsx`). Research and sources: `research/motion.md`.

## 1. Model

Every animated quantity is the displacement x(t) = value − target of a damped harmonic oscillator

    m·x'' + c·x' + k·x = 0,    ω0 = √(k/m),    ζ = c / (2·√(m·k))

with x(0) = x0 (the travel) and x'(0) = v0 (the inherited velocity, 0 from rest). `motion/react` v15 evaluates the closed form at each frame's elapsed time (it does not step the ODE), so playback is frame-rate independent. A frame drop skips ahead; it never adds error. Mass is 1 for every token, so stiffness is ω0².

**Underdamped (ζ < 1).** With ω_d = ω0·√(1−ζ²):
x(t) = e^(−ζω0t)·[x0·cos ω_d t + (v0 + ζω0x0)/ω_d · sin ω_d t].
From rest, the first overshoot peaks at t_p = π/ω_d, with relative size **M = exp(−πζ/√(1−ζ²))**. Settle time to |x| ≤ ε is bounded by the envelope: t_s ≲ ln(x0 / (ε·√(1−ζ²))) / (ζω0).

**Critical (ζ = 1).** x(t) = e^(−ω0t)·[x0 + (v0 + ω0x0)·t]. From rest, settling to ε solves e^(−u)(1+u) = ε/x0 with u = ω0·t. Peak speed is x0·ω0/e, reached at t = 1/ω0. There is no overshoot.

**Overdamped (ζ > 1).** The roots are r₁,₂ = −ω0(ζ ∓ √(ζ²−1)), and x(t) = A·e^(r₁t) + B·e^(r₂t) with A = (v0 − r₂x0)/(r₁ − r₂), B = x0 − A. The slow root dominates: t_s ≈ ln(x0·|r₂| / ((|r₂|−|r₁|)·ε)) / |r₁|. There is no overshoot from rest.

`settleTime()` uses no approximation. It scans the closed form, then bisects the last threshold crossing (accuracy about 1 µs). The approximations above serve only as cross-checks. For example, for layout the approximation gives 498 ms and `settleTime` gives 498 ms; for micro the envelope bound gives 199 ms against an exact 137 ms.

**Interruption.** The solution is a semigroup. Restarting from any mid-flight state (x, v) continues the same curve, and retargeting just shifts x by the target change while keeping v. Motion does this with `value.getVelocity()`. Unit tests cover the semigroup property, and the lab measures it.

## 2. Settle thresholds and rest

- **"Settled"** means staying within **0.5 px** of the target for good. The dial uses **0.1 %** of a full sweep: 0.75 px of arc on the 754 px detail ring. The ticker uses half a digit, which is the point where the displayed integer stops changing.
- **Motion's rest check:** a frame counts as done when |x| ≤ restDelta **and** |v| ≤ restSpeed, and the value then snaps to the target. Defaults are chosen per token in screen pixels:
  - restDelta 0.25 px: the final snap is a quarter pixel at most, so text and edges do not visibly tick;
  - restSpeed 5 px/s: the last frame moves 0.08 px at 60 Hz, so there is no sub-pixel crawl spending frames on motion nobody can see.
  - Dial: restDelta 0.0005 (0.38 px of arc), restSpeed 0.01/s (7.5 px/s of arc, 0.13 px per frame).
- **Do not reuse a px token on a value in other units.** Scale and opacity move by less than 1, so a 0.25 restDelta would end them on the first frame. Use `inUnits(spring, pxPerUnit)` for scale (pxPerUnit = half the element width for a centre origin; `scalePx` per class is preset in `transition[k].scale`). Opacity always uses a tween.
- **Finish:** Motion's `finished` promise resolves on a **50 ms grid**, at the first multiple of 50 ms where the rest check holds (`calcGeneratorDuration`). `finishTime()` models this. The value itself is already on target from the rest time.

## 3. Tokens

All springs: `type: "spring"`, mass 1. Times are analytic, from rest, for the typical travel. Settle uses the 0.5 px / 0.1 % rule; "95 %" is the time to come within 5 % of the travel (or 0.5 px if that is larger).

| Token | Use | k | c | ζ | ω0 (rad/s) | Travel | 95 % (ms) | Settle (ms) | Rest check (ms) | `finished` (ms) | Overshoot | Peak velocity | restDelta / restSpeed | Reduced-motion substitute |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `dial` | Arc fill, 0→value, old→new | 361 | 38 | 1.000 | 19.00 | 1 (full sweep) | 250 | **486** | 526 | 550 | 0 | 6.99 /s | 0.0005 / 0.01 | Arc set instantly, 200 ms opacity cross-fade |
| `ticker` | Centre number | 361 | 38 | 1.000 | 19.00 | 62 % | 250 | 362 (digit stops) | 499 | 500 | 0 | 433 %/s | 0.05 / 1 | Number set instantly, 200 ms cross-fade |
| `micro` | Press, toggle, chip | 700 | 42 | 0.794 | 26.46 | 20 px | 127 | **137** | 229 | 250 | 1.66 % (0.33 px) at 195 ms | 225 px/s | 0.25 / 5 | Press dims to opacity 0.7; toggle thumb jumps; 120 ms fade |
| `popover` | Popover, tooltip, menu (6 px rise, scale 0.96→1) | 500 | 40 | 0.894 | 22.36 | 8 px | 170 | **170** | 211 | 250 | 0.19 % (0.015 px), cut off by the rest snap | 71 px/s | 0.25 / 5 | 150 ms fade |
| `list` | Row enter/exit, reorder | 484 | 44 | 1.000 | 22.00 | 96 px | 216 | **336** | 371 | 400 | 0 | 777 px/s | 0.25 / 5 | Reorder jumps; enter/exit 150 ms fade |
| `drop` | Board card released into its slot (keeps pointer velocity) | 500 | 36 | 0.805 | 22.36 | 120 px | 153 | **331** | 376 | 400 | 1.41 % (1.7 px) at 237 ms | 1133 px/s | 0.25 / 5 | Card placed instantly, 150 ms fade |
| `layout` | Shared element dial → detail header (`layoutId`) | 576 | 53 | 1.104 | 24.00 | 600 px | 230 | **498** | 544 | 550 | 0 | 4952 px/s | 0.25 / 5* | Instant swap (MotionConfig), header content fades 200 ms |
| `stagger` | Page sections entering (12 px rise, 30 ms apart, last starts by 180 ms) | 324 | 36 | 1.000 | 18.00 | 12 px | 264 | **276** | 321 | 350 | 0 | 79 px/s | 0.25 / 5 | 150 ms fade, no rise, no stagger delay |
| `toast` | Toast enters from the bottom edge | 380 | 33 | 0.846 | 19.49 | 64 px | 188 | **230** | 372 | 400 | 0.68 % (0.43 px) at 303 ms | 511 px/s | 0.25 / 5 | 150 ms fade |

\* A layout animation drives a 0–1000 progress value, so its restDelta of 0.25 means 0.025 % of the move: 0.15 px on a 600 px move, and stricter on smaller ones.

How each class meets the brief:

- **Dial (ζ = 1).** A full sweep settles in 486 ms, and even Motion's 50 ms finish grid lands at 550 ms, inside the brief's 600 ms. Critical damping is the fastest response with no overshoot, so the arc never passes its value and then retreats (which would misstate progress for a moment).
- **Micro-interactions (ζ ≈ 0.79).** These have a 1.7 % overshoot. It is visible as "give" on a 20 px toggle (0.33 px) but not as wobble, and the 0.5 px settle comes at 137 ms.
- **Drop and toast (ζ ≈ 0.80–0.85).** A dropped card should feel like it landed, so it keeps the pointer's release velocity and overshoots by 1.4 %.
- **Large layout moves (ζ ≈ 1.10, overdamped).** An overshoot on a 600 px move would be 10 px or more of wobble on a whole header. The overdamped response gives none, and it still reaches 95 % in 230 ms.
- **UI timing.** All UI classes reach 95 % within 127–264 ms and settle to 0.5 px within 137–336 ms, inside the brief's 150–350 ms. The shared-element move is the deliberate exception at 498 ms, because it moves 600 px.

### 3.1 CSS tokens (E4, 13 Dec 2026)

The owner asked for click feedback and for cards to "appear exceptionally well". These tokens reuse the springs above; CSS plays them through `linear()` easings sampled from the closed form (26 steps, in `globals.css`), so server-rendered HTML animates on first paint without waiting for JavaScript. Nothing here overshoots on data.

| Token | Where | Spring (k / c / ζ) | Travel | Duration | Settle to 0.5 px | Overshoot | Reduced motion |
|---|---|---|---|---|---|---|---|
| `enter` (utility) | Dashboard rows, project and share titles, sign-in statement, tab panels | `stagger`: 324 / 36 / 1.000 for the rise; opacity is a separate 200 ms ease-out | 12 px (tab panels 6 px, via `--enter-rise`) | 350 ms rise (`--duration-spring-stagger`), 200 ms fade | 276 ms | 0 | 150 ms fade, no rise, no delay |
| `enter` delay | Set `--i` per item | | | 30 ms × `--i`, capped at 180 ms, so the last of any list starts by 180 ms and settles by 456 ms | | | none |
| `press` (utility) | Every `Button`; dashboard rows (`--press-scale: 0.99`) | Down: 90 ms ease-out. Release: `micro` 700 / 42 / 0.794 over 250 ms (`--ease-spring-micro`) | scale 1 → 0.97 (buttons), 1 → 0.99 (rows) | 90 ms down, 250 ms back | 137 ms at 20 px travel; a 120 px button moves 1.8 px at its edge, so it is within 0.5 px at 81 ms | 1.66 % of travel: 0.03 px on a 120 px button | Dims to opacity 0.7 over 120 ms, no scale |
| Tab underline | `Tabs` (ui) | `list` 484 / 44 / 1.000 through a shared `layoutId` | the distance between tabs (165 px measured) | about 370 ms rest check | 336 ms at 96 px | 0 | Jumps (MotionConfig `reducedMotion="user"`) |
| Dial count-up | `Dial` (unchanged) | `ticker` = `dial` 361 / 38 / 1.000 | 0 → value | 486 ms | 362 ms (digit stops) | 0 | Number set at once, 200 ms cross-fade |

Rules:
- The dial's centre number counts up with the arc. In-between frames show the floor of the arc's value, never above the final number, and the last frame shows the engine's own text (`progressText`), so no wrong number is ever on screen at rest.
- `enter` runs once, when the element is inserted. It uses `backwards` fill, so once finished it stops applying and `press` can drive `transform` again.
- Never put `enter` on an element that contains the shared dial (the header dial or the skeleton dial): its rise would fight the view transition.
- The global reduced-motion reset in `globals.css` zeroes every CSS animation and transition. `enter` and `press` restate their reduced fades with `!important` inside `@layer utilities`; layered important declarations outrank the unlayered reset, so the fade survives.

Measured in the browser (Playwright, headless Chromium, dev build, 13 Dec):
- Sign-in: `reckon-rise` 350 ms and `reckon-fade-in` 200 ms on the two headline lines (delays 0 and 30 ms) and the description (90 ms).
- Pressed dashboard row: `matrix(0.99, 0, 0, 0.99, 0, 0)`; pressed button: `matrix(0.97, …)`. With reduced motion, both `transform: none; opacity: 0.7`.
- Tab underline x, sampled every 40 ms after a click from 272 px: 273, 318, 360, 403, 419, 430, 436, 437 (target 439): monotonic, no overshoot. With reduced motion it is at 439 on the first sample.

## 4. Reduced motion

- Wrap the app in `<MotionConfig reducedMotion="user">`. Motion then makes positional keys (x, y, scale, rotate, size) and layout animations instant, while opacity and colour keep animating.
- `useMotionTokens()` returns:
  - `move[k]`: the spring, or `{ type: false }` when reduced;
  - `fade[k]`: an opacity tween of 120–200 ms in both modes;
  - `transition[k]`: `move[k]` with `opacity` and `scale` overrides;
  - `presets`: `enter`, `popover`, `toast` and `press`. Reduced presets keep the fade and drop the movement; the press dims instead of shrinking.
- The hook uses `useSyncExternalStore` on the media query, so it updates live and renders `false` during hydration. Motion's `useReducedMotion` reads once and caused a hydration mismatch in the lab.
- CSS tokens (§3.1): `enter` becomes a 150 ms fade with no rise or delay; `press` dims to 0.7 opacity over 120 ms.
- Dial in reduced mode: set the arc and the number to the final value instantly and cross-fade them in (opacity 0→1, 200 ms). The arc sweep itself is motion animation in the WCAG 2.3.3 sense (it changes perceived shape), so it is removed rather than shortened.

## 5. Frame budget rules

1. Animate **transform and opacity only.** Motion v15 can hand from-rest springs on these to WAAPI (compositor), using a `linear()` easing traced from the spring. Never animate width/height/top/left/margin; use `layout`/`layoutId`, which turns layout changes into transforms.
2. **Dial arc: stroke-dashoffset is kept.** It repaints the SVG, but the paint is small and the cost was measured (§6): with 12 dials animating together at 4× CPU throttling, Paint averaged about 2.7 ms per frame and the whole rendering pipeline about 8.5 ms per frame, with no dropped frames during the animation. A rotate/mask alternative was rejected because round caps and arcs over 180° need two clipped halves or an `@property` conic-gradient, and the gradient repaints too. Rules for the dial component:
   - give the dial's wrapper `contain: layout paint` so its repaint never invalidates neighbours;
   - put the centre number in a fixed-width box with `font-variant-numeric: tabular-nums` (text changes caused 24 layout passes in the 12-dial trace);
   - drive the arc and the number from one motion value through `useTransform`, so React does not re-render per frame;
   - do not animate stroke colour together with the sweep (health colour changes cross-fade).
3. Drive frequently updated numbers with motion values rendered as motion children (`useTransform`), never with `setState` per frame.
4. Layout: preload Motion's async layout feature (`preloadFeatures()`) on the dashboard, so the first dial→detail transition is not lost while the feature loads.
5. Keep at most about 12 simultaneously animating dials in view. Off-screen dials start their animation on view (`whileInView` / IntersectionObserver), not on mount.

## 6. Measured in the browser

Setup: Playwright 1.63 with headless Chromium (software raster), `next dev` (development React), viewport 1280×900, lab at `/motion-lab`. Each token was replayed 3× from rest and interrupted 2×. "Settle" is the first frame after which every frame stays within the threshold, read on Motion's animation clock (`controls.time`), so it is quantised to 16.7 ms frames. The wall clock from the button press agreed to under 1 ms.

| Token | Settle analytic | Settle measured (min–max) | `finished` analytic | `finished` measured | Peak v analytic | Peak v measured | Overshoot analytic | Overshoot measured | Max deviation from closed form |
|---|---|---|---|---|---|---|---|---|---|
| dial | 486 ms | 486–502 ms | 550 | 555 | 6.99 /s | 6.94 /s | 0 | 0 | 2e-16 |
| ticker | 362 | 363–376 | 500 | 509 | 433 | 437 | 0 | 0 | 1e-14 |
| micro | 137 | 138–143 | 250 | 257 | 225 | 225 | 1.66 % | 1.64 % | 7e-15 px |
| popover | 170 | 176–177 | 250 | 260 | 70.8 | 71.1 | 0.19 % | 0 (cut by the rest snap at 211 ms, before the peak at 314 ms) | 9e-16 px |
| list | 336 | 341–343 | 400 | 410 | 777 | 783 | 0 | 0 | 1e-14 px |
| drop | 331 | 338–344 | 400 | 408 | 1133 | 1126 | 1.41 % | 1.40 % | 1e-14 px |
| layout (x) | 498 | 506–509 | 550 | 558 | 4952 | 4939 | 0 | 0 | 1e-13 px |
| stagger | 276 | 276–291 | 350 | 360 | 79.5 | 79.8 | 0 | 0 | 2e-15 px |
| toast | 230 | 242–244 | 400 | 410 | 511 | 513 | 0.68 % | 0.67 % | 7e-15 px |

- Measured settle is never earlier than analytic and is late by 0–17 ms, which is one frame of quantisation. Measured `finished` is 5–10 ms after the 50 ms grid point, because the promise resolves on the next frame.
- Motion's values equal the closed form to floating-point precision (≤ 1e-13), so the formulas in `motion.ts` are exactly what users see.
- **Interruption (velocity kept).** The lab retargets back to the start once the value has passed half its travel. Motion's `getVelocity()` on the first frame after the retarget matched the closed form started from the pre-interrupt velocity:

  | Token | v before | v after, measured | v after, closed form |
  |---|---|---|---|
  | dial | 6.19 | 3.14 | 3.17 |
  | micro | 216 | 103.5 | 104.2 |
  | list | 707 | 332 | 328 |
  | drop | 1040 | 560 | 571 |
  | layout | 4317 | 2080 | 2006 |
  | toast | −456 | −242 | −240 |

  ("v after" is a one-frame backward difference, which is why it is about half of "v before" for these stiff springs.) Settle after the retarget matched analytic within one frame, for example dial 475 → 483 ms and layout 475 → 480–484 ms. In 1 of the 18 interrupt runs (toast), one frame deviated by 0.25 px, from clock alignment on the first retargeted frame. Every other interrupt run deviated by ≤ 1e-13.
- **layoutId (real shared-element move, 584 px plus a 64→240 px resize).** Measured settle from the click was 522–529 ms (4 runs) against an analytic 497 ms. The extra 25–32 ms is the React commit plus Motion's layout snapshot before the animation starts: about 2 frames.
- **Reduced motion** (Playwright `reducedMotion: 'reduce'`):
  - the entry preset moved **0 px** and faded over 8 frames (≈ 150 ms);
  - the layoutId move travelled **0 px** (an instant swap);
  - with motion allowed, the same preset rose 11.96 px.
- **Frame budget** (`PerformanceObserver('long-animation-frame')`, rAF intervals, CDP `Emulation.setCPUThrottlingRate`):

  | Scenario | 1× dropped frames | 4× dropped frames | 4× long animation frames |
  |---|---|---|---|
  | Single dial | 0 | 2 | 1 (53–64 ms) |
  | 12 dials together | 0 | 2 | 1 (55–59 ms) |
  | layoutId move | 0 | 1 (one 33 ms frame) | 0 |
  | Idle | 0 | 0 | 0 |

  - LoAF script attribution puts the single long frame on the **click dispatch in development React** (35–39 ms at 4×). Motion's own frame batch took 5 ms. No frame dropped while the springs were running.
  - Chrome trace of the 12-dial run at 4×, per animation frame: Paint ≈ 2.7 ms, Layout + style ≈ 2.2 ms, rAF callbacks ≈ 1.5 ms, Commit + Layerize ≈ 1.5 ms. Including PrePaint (≈ 0.5 ms), the total of about 8.5 ms fits the 16.7 ms budget even at 4× throttling.
  - These are pessimistic numbers: dev build, no GPU raster. Re-check on a production build in slice 11.

## 7. How to re-run

```
pnpm --filter @reckon/web exec vitest run src/lib/motion.test.ts
pnpm --filter @reckon/web exec next dev -p 3200   # then open /motion-lab
```

Each lab row exposes its last result as JSON in `data-result` (`[data-testid=row-<token>]`). The Playwright scripts used for §6 click Replay or Interrupt and read those attributes.
