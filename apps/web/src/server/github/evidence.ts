import { TASK_KEY_PREFIX } from "../../db/schema/tasks";
import type { GhCommit, GhFile, GhPull } from "./client";

/** Lines that a person did not write by hand: lockfiles, vendored code, minified bundles, snapshots, build output, generated files. */
const GENERATED_PATHS: RegExp[] = [
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|deno\.lock|Cargo\.lock|Gemfile\.lock|poetry\.lock|Pipfile\.lock|uv\.lock|composer\.lock|go\.sum|mix\.lock|pubspec\.lock|Podfile\.lock|packages\.lock\.json|flake\.lock)$/i,
  /(^|\/)(vendor|vendored|third_party|node_modules|bower_components)\//i,
  /\.min\.(js|mjs|cjs|css)$/i,
  /\.(js|mjs|cjs|css)\.map$/i,
  /(^|\/)__snapshots__\//,
  /\.snap$/i,
  /(^|\/)dist\//,
  /(^|\/)[^/]+\.generated\.[^/]+$/i,
];

export const isGeneratedPath = (path: string): boolean => GENERATED_PATHS.some((re) => re.test(path));

const KEY_RE = new RegExp(`\\b${TASK_KEY_PREFIX}-(\\d{1,9})\\b`, "i");

/** The first task number named as RK-<n> in the text, or null. */
export function findTaskNumber(text: string | null | undefined): number | null {
  const m = text ? KEY_RE.exec(text) : null;
  return m ? Number(m[1]) : null;
}

/**
 * The task a merged PR counts for: the key in its branch name, else its title, else the first commit message naming
 * one. ponytail: one task per PR; a PR naming several tasks counts only for the first, split the PR to count both.
 */
export function taskNumberForPull(pr: GhPull, commits: GhCommit[]): number | null {
  return findTaskNumber(pr.head.ref) ?? findTaskNumber(pr.title) ?? commits.map((c) => findTaskNumber(c.commit.message)).find((n) => n !== null) ?? null;
}

export interface FileTotals {
  additions: number;
  deletions: number;
  files: number;
  generatedLines: number;
}

/** Hand-written lines and files vs lines in generated paths (excluded from evidence). */
export function fileTotals(files: GhFile[]): FileTotals {
  const t: FileTotals = { additions: 0, deletions: 0, files: 0, generatedLines: 0 };
  for (const f of files) {
    if (isGeneratedPath(f.filename)) t.generatedLines += f.additions + f.deletions;
    else {
      t.additions += f.additions;
      t.deletions += f.deletions;
      t.files += 1;
    }
  }
  return t;
}

export interface GitIdentity {
  kind: "login" | "email";
  value: string;
  displayName: string | null;
  /** The commit email seen with a login, used to auto-match the login to a member. */
  email: string | null;
}

/** A commit's author: the GitHub login when GitHub linked one, else the commit email. Null when neither is there. */
export function commitIdentity(c: GhCommit): GitIdentity | null {
  const email = c.commit.author?.email?.trim().toLowerCase() || null;
  const name = c.commit.author?.name?.trim() || null;
  if (c.author?.login) return { kind: "login", value: c.author.login.toLowerCase(), displayName: name, email };
  if (email) return { kind: "email", value: email, displayName: name, email };
  return null;
}
