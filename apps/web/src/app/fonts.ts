import localFont from "next/font/local";

/*
 * The product typeface, in one place (DESIGN.md §5).
 *
 * Switzer by Jérémie Hornus for Indian Type Foundry, from Fontshare, under the ITF Free Font
 * License 2.0 (./fonts/switzer/FFL.txt): free for commercial use and self-hosting, but the files
 * must not be modified (no subsetting, no format conversion) and must not be redistributed, so
 * they are served exactly as downloaded.
 *
 * Two variable files (wght 100–900): roman and italic. Italic is used for forecasts.
 * Switzer's figures are tabular by default (every digit 0.576 em), so `.num` columns line up.
 *
 * To swap in another face (for example a licensed Söhne or Neue Haas Unica): put its WOFF2 files
 * and licence in ./fonts/<family>/, change the `src` paths below and nothing else. Keep
 * `variable: "--font-reckon-sans"`: globals.css reads that name. Then re-check the dial "100%" fit
 * and the tracking tokens in globals.css (DESIGN.md §5–6).
 */
export const reckonSans = localFont({
  src: [
    { path: "./fonts/switzer/Switzer-Variable.woff2", weight: "100 900", style: "normal" },
    { path: "./fonts/switzer/Switzer-VariableItalic.woff2", weight: "100 900", style: "italic" },
  ],
  variable: "--font-reckon-sans",
  display: "swap",
  // Metric-matched Arial fallback (size-adjust, ascent/descent overrides) so text doesn't move when the face loads.
  adjustFontFallback: "Arial",
});

/** Class names that declare the font CSS variables; put on <html>. */
export const fontVariables = reckonSans.variable;
