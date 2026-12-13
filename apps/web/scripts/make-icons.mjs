// Draws the Reckon mark (dial ring, progress arc, planned tick) and writes the app icons.
// Run: node scripts/make-icons.mjs   (needs the Playwright Chromium that `pnpm e2e` uses)
import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const BG = "#131f2c"; // dark canvas token
const TRACK = "#2a3a4b";
const ARC = "#f080b8"; // dark accent token
const INK = "#e5edf1";

const R = 130;
const W = 44;
const C = 2 * Math.PI * R;
const tick = (pct, r) => {
  const a = (pct / 100) * 2 * Math.PI;
  return [256 + r * Math.sin(a), 256 - r * Math.cos(a)].map((n) => Math.round(n * 10) / 10);
};

function svg({ rounded }) {
  const [x1, y1] = tick(76, R - W * 0.78);
  const [x2, y2] = tick(76, R + W * 0.78);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <rect width="512" height="512" ${rounded ? 'rx="112"' : ""} fill="${BG}"/>
  <circle cx="256" cy="256" r="${R}" fill="none" stroke="${TRACK}" stroke-width="${W}"/>
  <circle cx="256" cy="256" r="${R}" fill="none" stroke="${ARC}" stroke-width="${W}" stroke-dasharray="${Math.round(0.62 * C * 10) / 10} ${Math.round(C * 10) / 10}" transform="rotate(-90 256 256)"/>
  <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${INK}" stroke-width="14"/>
</svg>`;
}

mkdirSync(path.join(root, "public/icons"), { recursive: true });
writeFileSync(path.join(root, "src/app/icon.svg"), svg({ rounded: true }));

const browser = await chromium.launch();
const page = await browser.newPage();
async function png(markup, size, file) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${markup}`);
  const buf = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
  writeFileSync(file, buf);
  return buf;
}
await png(svg({ rounded: true }), 192, path.join(root, "public/icons/icon-192.png"));
await png(svg({ rounded: true }), 512, path.join(root, "public/icons/icon-512.png"));
await png(svg({ rounded: false }), 512, path.join(root, "public/icons/icon-maskable-512.png"));
await png(svg({ rounded: false }), 180, path.join(root, "src/app/apple-icon.png"));
const small = await png(svg({ rounded: true }), 48, path.join(root, "public/icons/icon-48.png"));
await browser.close();

// favicon.ico: an ICO container with one 48x48 PNG image.
const head = Buffer.alloc(22);
head.writeUInt16LE(0, 0);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(1, 4);
head.writeUInt8(48, 6);
head.writeUInt8(48, 7);
head.writeUInt16LE(1, 12);
head.writeUInt16LE(32, 14);
head.writeUInt32LE(small.length, 14 + 4);
head.writeUInt32LE(22, 18);
writeFileSync(path.join(root, "src/app/favicon.ico"), Buffer.concat([head, small]));
console.log("icons written");
