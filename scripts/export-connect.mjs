/**
 * Builds `@reckon/connect` into one folder that another app can copy in and import, with nothing to install.
 *
 *   node scripts/export-connect.mjs <target folder>
 *
 * index.js      server: recognise() and buildReport(), with the engine; loads models/*.js
 * types.js      light: the types and the badge text, for any page
 * react/        the renderer, if it exists: compiled, react left to the host
 *
 * The same sources always give the same files: VERSION holds a hash of the content and no date.
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(import.meta.url), "../..");
const pkg = join(root, "packages/connect");
const require = createRequire(join(pkg, "package.json"));
const { build } = require("esbuild");
const tsc = require.resolve("typescript/bin/tsc");

const target = process.argv[2] ? resolve(process.argv[2]) : null;
const fail = (text) => {
  console.error(text);
  process.exit(1);
};
if (!target) fail("Usage: node scripts/export-connect.mjs <target folder>");
// Only a folder this script made is replaced; anything else must be empty.
if (existsSync(target) && readdirSync(target).length > 0 && !(existsSync(join(target, "VERSION")) && readFileSync(join(target, "VERSION"), "utf8").startsWith("reckon-connect"))) {
  fail(`${target} is not empty and was not made by this script.`);
}

const out = mkdtempSync(join(tmpdir(), "reckon-connect-"));
const write = (name, text) => {
  mkdirSync(join(out, name, ".."), { recursive: true });
  writeFileSync(join(out, name), text);
};
const read = (name) => readFileSync(join(pkg, name), "utf8");
const common = { absWorkingDir: root, bundle: true, format: "esm", platform: "neutral", target: "es2022", charset: "utf8", legalComments: "none", logLevel: "warning", mainFields: ["module", "main"], conditions: ["import"] };

/* ---- server: the engine in one readable file, each model in its own */
const models = {
  name: "models",
  setup(b) {
    b.onResolve({ filter: /\.json$/ }, (a) => {
      const name = basename(a.path, ".json");
      write(`models/${name}.js`, `/** Model coefficients. Source and licence: THIRD_PARTY_NOTICES.md */\nexport default JSON.parse(${JSON.stringify(JSON.stringify(JSON.parse(readFileSync(resolve(a.resolveDir, a.path), "utf8"))))});\n`);
      return { path: `./models/${name}.js`, external: true };
    });
  },
};
const entry = (contents) => ({ stdin: { contents, resolveDir: join(pkg, "src"), loader: "ts" } });
await build({ ...common, ...entry('export * from "./types"; export { recognise } from "./recognise"; export { buildReport } from "./report";'), outfile: join(out, "index.js"), plugins: [models] });
await build({ ...common, ...entry('export * from "./types";'), outfile: join(out, "types.js") });
const EXPORTS = ["recognise", "buildReport", "FIELDS", "RECKON_ABOUT", "RECKON_LABELS"];
write("browser.js", `/** What a page gets when it imports the server half by its package name. */
const stop = () => {
  throw new Error("reckon-connect: build the report on the server and send it to the page. In a page, import reckon-connect/types or reckon-connect/react.");
};
stop();
${EXPORTS.map((x) => `export const ${x} = undefined;`).join("\n")}
`);
write("index.d.ts", `import type { Recognition, ReckonReport, SheetInput } from "./types.js";

export * from "./types.js";
/** Which column is which. No AI, no network. */
export declare function recognise(input: SheetInput): Recognition;
/** Everything Reckon can work out from the sheet. Run it on the server. */
export declare function buildReport(input: SheetInput): ReckonReport;
`);

/** Declarations by the TypeScript compiler, with full file names in the imports. */
function declare(config, files, outDir) {
  const temp = mkdtempSync(join(tmpdir(), "reckon-dts-"));
  const r = spawnSync(process.execPath, [tsc, "-p", config, "--declaration", "--emitDeclarationOnly", "--noEmit", "false", "--allowImportingTsExtensions", "false", "--rootDir", join(root, "packages"), "--outDir", temp], { encoding: "utf8" });
  if (r.status !== 0) fail(`Type declarations failed:\n${r.stdout}${r.stderr}`);
  for (const [from, to] of files(temp)) write(join(outDir, to), readFileSync(from, "utf8").replace(/((?:from|import\()\s*["'])(\.{1,2}\/[^"']+?)(["'])/g, "$1$2.js$3"));
  rmSync(temp, { recursive: true });
}
declare(join(pkg, "tsconfig.json"), (t) => [[join(t, "connect/src/types.d.ts"), "types.d.ts"]], ".");

/* ---- browser: the renderer */
const react = existsSync(join(pkg, "src/react/index.ts"));
if (react) {
  await build({ ...common, entryPoints: [join(pkg, "src/react/index.ts")], outfile: join(out, "react/index.js"), jsx: "automatic", external: ["react", "react-dom", "react/jsx-runtime"], banner: { js: '"use client";' } });
  const css = "src/react/styles.css";
  if (existsSync(join(pkg, css))) cpSync(join(pkg, css), join(out, "react/styles.css"));
  // Its last section is about the demo and the tests, which stay here.
  if (existsSync(join(pkg, "src/react/README.md"))) write("react/README.md", `${read("src/react/README.md").split("\n## Checking it")[0].replaceAll("@reckon/connect", "reckon-connect").trimEnd()}\n`);
  declare(join(pkg, "src/react/tsconfig.json"), (t) => {
    const dir = join(t, "connect/src/react");
    return readdirSync(dir).filter((f) => f.endsWith(".d.ts") && !f.includes(".test.")).map((f) => [join(dir, f), f]);
  }, "react");
}

/* ---- papers */
const { version } = JSON.parse(read("package.json"));
write("package.json", `${JSON.stringify({
  name: "reckon-connect", version, private: true, type: "module", sideEffects: ["*.css"], main: "./index.js", types: "./index.d.ts",
  exports: { ".": { types: "./index.d.ts", browser: "./browser.js", default: "./index.js" }, "./types": { types: "./types.d.ts", default: "./types.js" }, ...(react ? { "./react": { types: "./react/index.d.ts", default: "./react/index.js" }, "./react/styles.css": "./react/styles.css" } : {}) },
  peerDependencies: { react: ">=19" }, peerDependenciesMeta: { react: { optional: true } },
}, null, 2)}\n`);
write("THIRD_PARTY_NOTICES.md", `# Third-party notices

This folder contains no third-party code.

The files in \`models/\` hold numbers fitted on public data: The Public Jira Dataset, version 7, by Lloyd Montgomery, Clara Lüders and Walid Maalej, "An Alternative Issue Tracking Dataset of Public Jira Repositories", MSR 2022. Zenodo record 15719919, https://doi.org/10.5281/zenodo.15719919, licence CC BY 4.0, https://creativecommons.org/licenses/by/4.0/.

Changes made: statistical models were fitted on counts and dates taken from the dataset. Only their coefficients are included; no issue text, no names and no other records of the dataset are.
`);
if (existsSync(join(pkg, "README.md"))) cpSync(join(pkg, "README.md"), join(out, "README.md"));

/* ---- checks */
const walk = (dir) => readdirSync(dir).sort().flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
const files = walk(out);
const problems = [];
for (const f of files) {
  const text = readFileSync(f, "utf8");
  const name = relative(out, f);
  if (/\/home\/|\/tmp\/|\/root\//.test(text)) problems.push(`${name}: holds a local path`);
  if (/[\w.+-]+@(?!types|media|reckon|keyframes)[\w-]+\.[a-z]{2,}/i.test(text)) problems.push(`${name}: holds an e-mail address`);
  if (/@reckon\/metrics["']/.test(text) && !name.endsWith(".md")) problems.push(`${name}: still imports the workspace`);
  if ((name === "index.js" || name === "types.js" || name === "browser.js" || name.startsWith("models/")) && /\bnode:|\brequire\(|\bprocess\.|\bDate\.now\b|\bnew Date\(\)|\bfetch\(|\bMath\.random\b|\bXMLHttpRequest\b|\beval\(/.test(text)) problems.push(`${name}: uses the clock, the network, chance or a Node API`);
  if (name.startsWith("react/") && /models\//.test(text)) problems.push(`${name}: the page part must not load the models`);
}
if (problems.length > 0) fail(problems.join("\n"));

const hash = createHash("sha256");
for (const f of files) hash.update(relative(out, f)).update("\0").update(readFileSync(f)).update("\0");
const engine = /SPEC_VERSION = "([^"]+)"/.exec(readFileSync(join(out, "index.js"), "utf8"))?.[1] ?? "unknown";
write("VERSION", `reckon-connect ${version}\nengine ${engine}\nsha256 ${hash.digest("hex")}\n`);

rmSync(target, { recursive: true, force: true });
cpSync(out, target, { recursive: true });
rmSync(out, { recursive: true });
for (const f of walk(target)) console.log(`${(statSync(f).size / 1024).toFixed(1).padStart(9)} KB  ${relative(target, f)}`);
console.log(readFileSync(join(target, "VERSION"), "utf8").trim());
