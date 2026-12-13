import "server-only";
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { listWorkspaceIds, withWorkspace, type Tx } from "../../db/rls";
import { githubIntegrations, githubRepos, githubSeenCommits, githubUserConnections, projects, taskCodeStats, tasks } from "../../db/schema";
import { decrypt } from "../crypto";
import { log } from "../log";
import {
  createGithubClient,
  ghCommit,
  ghFile,
  ghPull,
  GithubError,
  type FetchLike,
  type GhCommit,
  type GhFile,
  type GhPull,
  type GithubClient,
} from "./client";
import { commitIdentity, fileTotals, findTaskNumber, taskNumberForPull, type GitIdentity } from "./evidence";
import { ensureIdentity, tokenAad, userTokenAad } from "./service";

/** A first poll looks this far back. */
export const BACKFILL_DAYS = 90;
/** Closed-PR list pages read per repo and run (100 each). */
const MAX_LIST_PAGES = 10;
/** Merged PRs applied per repo and run; the rest follow on the next run (the cursor keeps the place). */
const MAX_PRS_PER_RUN = 200;
/** Default-branch commit list pages read per repo and run (100 each). */
const MAX_COMMIT_PAGES = 10;
/** Default-branch commits applied per repo and run (one request each for its files). */
const MAX_COMMITS_PER_RUN = 200;
/** The commit cursor stays this far behind the newest commit applied: commits land out of date order. */
const COMMIT_OVERLAP_MS = 2 * 86_400_000;

/**
 * GH2: a rebase merge rewrites each PR commit (new sha, new committer) but keeps its author email, author date and
 * message. This fingerprint, stored next to the shas in github_seen_commits, lets the default-branch pass skip them.
 * Null when GitHub gives no author date (then only the sha dedupes).
 */
export function commitFingerprint(c: GhCommit): string | null {
  const d = Date.parse(c.commit.author?.date ?? "");
  if (!Number.isFinite(d)) return null;
  const email = c.commit.author?.email?.trim().toLowerCase() ?? "";
  return `fp:${createHash("sha256").update(`${email}\n${new Date(d).toISOString()}\n${c.commit.message}`).digest("hex")}`;
}

/**
 * The live task numbered `number`. A repo read with a member's own token (no workspace token) is not vetted by an
 * admin, so its keys only reach tasks of the project it is linked to: a member cannot push evidence onto tasks of
 * projects they may not edit by naming their keys in a repo of their own.
 */
async function findTask(tx: Tx, workspaceId: string, repo: RepoRow, number: number | null): Promise<{ id: string; projectId: string } | undefined> {
  if (number === null) return undefined;
  const scope = repo.userConnectionId === null ? undefined : repo.projectId ? eq(tasks.projectId, repo.projectId) : sql`false`;
  const [task] = await tx
    .select({ id: tasks.id, projectId: tasks.projectId })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.number, number), isNull(tasks.deletedAt), scope));
  return task;
}

/** A default-branch commit as the list returns it: parents (merge commits are skipped) and the committer date. */
const ghBranchCommit = ghCommit.extend({
  commit: ghCommit.shape.commit.extend({
    committer: z.object({ date: z.string() }).nullish(),
  }),
  parents: z.array(z.object({ sha: z.string() })).default([]),
});
const ghCommitDetail = ghBranchCommit.extend({
  files: z.array(ghFile).default([]),
});
export type GhBranchCommit = z.infer<typeof ghCommitDetail>;

export interface GithubPollSummary {
  workspaces: number;
  repos: number;
  pullsApplied: number;
  /** Applied PRs that counted for a task or, in a project-linked repo, for the project. */
  pullsLinked: number;
  /** Default-branch commits outside any applied PR, counted on their own. */
  commitsApplied: number;
  failed: number;
}

export interface PollOpts {
  fetch?: FetchLike;
  now?: () => Date;
}

/**
 * github.poll: for every workspace with a GitHub connection, every selected repo. GitHub is called with no database
 * transaction open; each merged PR is applied in its own short transaction that also moves the repo's cursor, so a
 * run that stops halfway (rate limit, crash) resumes where it stopped and never counts a PR twice.
 */
export async function runGithubPoll(opts: PollOpts = {}): Promise<GithubPollSummary> {
  const summary: GithubPollSummary = {
    workspaces: 0,
    repos: 0,
    pullsApplied: 0,
    pullsLinked: 0,
    commitsApplied: 0,
    failed: 0,
  };
  for (const workspaceId of await listWorkspaceIds()) {
    try {
      await pollWorkspace(workspaceId, opts, summary);
    } catch (err) {
      summary.failed += 1;
      log.error("github.poll: workspace failed", { workspaceId, err });
    }
  }
  return summary;
}

type RepoRow = typeof githubRepos.$inferSelect;

/**
 * One workspace. Each repo is read with the workspace token when there is one, else with the token of the member who
 * linked it. A token that GitHub rejects or that runs out of requests stops only the repos read with it.
 */
export async function pollWorkspace(workspaceId: string, opts: PollOpts = {}, summary?: GithubPollSummary): Promise<void> {
  const sys = { workspaceId, userId: null };
  const state = await withWorkspace(sys, async (tx) => ({
    integration: (await tx.select().from(githubIntegrations).limit(1))[0] ?? null,
    connections: await tx.select().from(githubUserConnections),
    repos: await tx.select().from(githubRepos),
  }));
  if (!state.repos.length) return;
  if (summary) summary.workspaces += 1;
  const now = opts.now ?? (() => new Date());
  const { integration } = state;

  const clients = new Map<string, GithubClient>();
  const clientFor = (repo: RepoRow): { key: string; client: GithubClient } | null => {
    const key = integration ? "workspace" : repo.userConnectionId;
    if (!key) return null;
    let client = clients.get(key);
    if (!client) {
      const token = integration
        ? decrypt(integration.encryptedToken, { aad: tokenAad(integration.id) })
        : (() => {
            const c = state.connections.find((x) => x.id === key);
            return c ? decrypt(c.encryptedToken, { aad: userTokenAad(c.id) }) : null;
          })();
      if (!token) return null;
      client = createGithubClient(token, { fetch: opts.fetch });
      clients.set(key, client);
    }
    return { key, client };
  };

  const stopped = new Map<string, GithubError>();
  for (const repo of state.repos) {
    if (summary) summary.repos += 1;
    const c = clientFor(repo);
    if (!c) {
      await withWorkspace(sys, (tx) =>
        tx
          .update(githubRepos)
          .set({
            lastError: "No GitHub token can read this repository. Connect GitHub for the workspace, or link the repo again from a connected account.",
            lastPolledAt: now(),
          })
          .where(eq(githubRepos.id, repo.id)),
      );
      continue;
    }
    if (stopped.has(c.key)) continue;
    try {
      const r = await pollRepo(sys, c.client, repo, now());
      if (summary) {
        summary.pullsApplied += r.applied;
        summary.pullsLinked += r.linked;
        summary.commitsApplied += r.commits;
      }
    } catch (err) {
      if (summary) summary.failed += 1;
      const message = err instanceof GithubError ? err.message : "The poll failed; it is retried on the next run.";
      if (!(err instanceof GithubError))
        log.error("github.poll: repo failed", {
          workspaceId,
          repo: repo.fullName,
          err,
        });
      await withWorkspace(sys, (tx) => tx.update(githubRepos).set({ lastError: message, lastPolledAt: now() }).where(eq(githubRepos.id, repo.id)));
      if (err instanceof GithubError && (err.code === "bad_token" || err.code === "rate_limited")) stopped.set(c.key, err);
    }
  }

  await withWorkspace(sys, async (tx) => {
    const ws = stopped.get("workspace");
    if (integration) {
      await tx
        .update(githubIntegrations)
        .set({
          status: ws?.code === "bad_token" ? "error" : "active",
          lastError: ws?.message ?? null,
          lastPolledAt: now(),
          updatedAt: now(),
        })
        .where(eq(githubIntegrations.id, integration.id));
    }
    for (const conn of state.connections) {
      if (!clients.has(conn.id)) continue;
      const err = stopped.get(conn.id);
      await tx
        .update(githubUserConnections)
        .set({
          status: err?.code === "bad_token" ? "error" : "active",
          lastError: err?.message ?? null,
          updatedAt: now(),
        })
        .where(eq(githubUserConnections.id, conn.id));
    }
  });
}

const after = (pr: GhPull, at: Date, number: number) => {
  const m = Date.parse(pr.merged_at ?? "");
  return m > at.getTime() || (m === at.getTime() && pr.number > number);
};

async function pollRepo(
  sys: { workspaceId: string; userId: null },
  client: GithubClient,
  repo: RepoRow,
  now: Date,
): Promise<{ applied: number; linked: number; commits: number }> {
  const cursorAt = repo.cursorMergedAt ?? new Date(now.getTime() - BACKFILL_DAYS * 86_400_000);
  const cursorNo = repo.cursorPrNumber ?? 0;
  const base = `/repos/${repo.fullName}/pulls`;
  const pulls = z.array(ghPull);

  // Closed PRs, most recently updated first, back to the cursor (merged_at <= updated_at, so nothing merged after the
  // cursor is older than that). Unchanged since the last complete run: 304, which GitHub does not count.
  const first = await client.get(`${base}?state=closed&sort=updated&direction=desc&per_page=100`, pulls, { etag: repo.cursorMergedAt ? repo.etag : null });
  if (first.status === 304) {
    await withWorkspace(sys, (tx) => tx.update(githubRepos).set({ lastPolledAt: now, lastError: null }).where(eq(githubRepos.id, repo.id)));
    return { applied: 0, linked: 0, commits: 0 };
  }
  const seen: GhPull[] = [];
  let page = first;
  let reachedCursor = false;
  for (let n = 1; ; n++) {
    for (const pr of page.data ?? []) {
      if (Date.parse(pr.updated_at) < cursorAt.getTime()) {
        reachedCursor = true;
        break;
      }
      seen.push(pr);
    }
    if (reachedCursor || !page.next || n >= MAX_LIST_PAGES) break;
    page = await client.get(page.next, pulls);
  }
  // List cut short (more than MAX_LIST_PAGES pages updated since the cursor): everything merged at or after the oldest
  // update seen was listed, older merges may not have been. Only the complete part counts, so a first backfill of a
  // very busy repo covers its latest ~1,000 closed PRs rather than the full BACKFILL_DAYS.
  const listed = reachedCursor || !page.next;
  const floor = listed ? -Infinity : Math.min(...seen.map((p) => Date.parse(p.updated_at)));
  const pending = seen
    .filter((p) => p.merged_at && after(p, cursorAt, cursorNo) && Date.parse(p.merged_at) >= floor)
    .sort((a, b) => Date.parse(a.merged_at ?? "") - Date.parse(b.merged_at ?? "") || a.number - b.number);

  let applied = 0;
  let linked = 0;
  for (const pr of pending.slice(0, MAX_PRS_PER_RUN)) {
    const commits = (await client.all(`${base}/${pr.number}/commits?per_page=100`, ghCommit, 3)).items;
    const files = (await client.all(`${base}/${pr.number}/files?per_page=100`, ghFile, 30)).items;
    const r = await withWorkspace(sys, (tx) => applyPull(tx, sys.workspaceId, repo, pr, commits, files));
    if (r !== "skipped") applied += 1;
    if (r === "linked" || r === "project") linked += 1;
  }
  const complete = pending.length <= MAX_PRS_PER_RUN;
  // Direct commits only once every merged PR listed is applied, so a PR's commits are known before they are read.
  // ponytail: they are read when the PR list changed (every run in a repo with no merged PR yet), so a push straight to
  // the default branch of a quiet PR-based repo waits for the next PR activity; an ETag'd commit list per run if that matters.
  const commits = complete ? await pollCommits(sys, client, repo, now) : 0;
  await withWorkspace(sys, (tx) =>
    tx
      .update(githubRepos)
      .set({
        etag: complete ? first.etag : null,
        lastPolledAt: now,
        lastError: null,
      })
      .where(eq(githubRepos.id, repo.id)),
  );
  return { applied, linked, commits };
}

/**
 * Commits on the default branch (GitHub's commit list without `sha`) since the commit cursor and up to `now`, oldest
 * first. Merge commits and commits already counted (part of an applied PR, or applied before) are skipped. Each is
 * applied in its own transaction that records its sha, so a stopped run never counts one twice.
 * A rebase-merged PR's rewritten commits are recognised by their fingerprint (commitFingerprint); squash and merge
 * commits by sha.
 */
async function pollCommits(sys: { workspaceId: string; userId: null }, client: GithubClient, repo: RepoRow, now: Date): Promise<number> {
  const since = repo.cursorCommitAt ?? new Date(now.getTime() - BACKFILL_DAYS * 86_400_000);
  let listed: { items: z.infer<typeof ghBranchCommit>[]; truncated: boolean };
  try {
    listed = await client.all(
      `/repos/${repo.fullName}/commits?since=${since.toISOString()}&until=${now.toISOString()}&per_page=100`,
      ghBranchCommit,
      MAX_COMMIT_PAGES,
    );
  } catch (err) {
    // An empty repository answers 409, a repo without a default branch 404: nothing to read, not a failure.
    if (err instanceof GithubError && (err.code === "not_found" || err.status === 409)) return 0;
    throw err;
  }
  const candidates = listed.items.filter((c) => c.parents.length <= 1);
  const seen = candidates.length
    ? await withWorkspace(sys, (tx) =>
        tx
          .select({ sha: githubSeenCommits.sha })
          .from(githubSeenCommits)
          .where(
            and(
              eq(githubSeenCommits.repoId, repo.id),
              inArray(githubSeenCommits.sha, [...candidates.map((c) => c.sha), ...candidates.map(commitFingerprint).filter((f): f is string => f !== null)]),
            ),
          ),
      )
    : [];
  const done = new Set(seen.map((r) => r.sha));
  const dateOf = (c: z.infer<typeof ghBranchCommit>) => Date.parse(c.commit.committer?.date ?? "") || now.getTime();
  const fresh = candidates.filter((c) => !done.has(c.sha) && !done.has(commitFingerprint(c) ?? "")).sort((a, b) => dateOf(a) - dateOf(b));

  let applied = 0;
  let newest = since.getTime();
  for (const c of fresh.slice(0, MAX_COMMITS_PER_RUN)) {
    const detail = await client.get(`/repos/${repo.fullName}/commits/${c.sha}`, ghCommitDetail);
    const r = await withWorkspace(sys, (tx) => applyCommit(tx, sys.workspaceId, repo, detail.data ?? { ...c, files: [] }));
    if (r !== "skipped") applied += 1;
    newest = Math.max(newest, dateOf(c));
  }
  // All listed commits handled: move the cursor (kept behind by the overlap; the seen SHAs make re-reads free of double
  // counting). Cut short by the per-run cap: keep it, the next run continues from the same place.
  if (fresh.length <= MAX_COMMITS_PER_RUN) {
    const next = new Date(Math.max(since.getTime(), Math.min(newest, now.getTime()) - COMMIT_OVERLAP_MS));
    await withWorkspace(sys, (tx) => tx.update(githubRepos).set({ cursorCommitAt: next }).where(eq(githubRepos.id, repo.id)));
  }
  return applied;
}

interface Acc {
  ident: GitIdentity;
  additions: number;
  deletions: number;
  files: number;
  commits: number;
  prsMerged: number;
  generatedLines: number;
  lastSha: string | null;
}

/**
 * One merged PR, in one transaction: move the repo cursor past it (compare-and-set: a PR another run already applied
 * is skipped), find its task, and add its numbers per git identity. Lines, files and the merged PR count for the PR
 * author; each commit counts for its own author. ponytail: lines are not split between co-authors of one PR (that needs
 * a request per commit).
 */
export async function applyPull(
  tx: Tx,
  workspaceId: string,
  repo: RepoRow,
  pr: GhPull,
  commits: GhCommit[],
  files: GhFile[],
): Promise<"skipped" | "unlinked" | "linked" | "project"> {
  const mergedAt = new Date(pr.merged_at ?? "").toISOString();
  const moved = await tx
    .update(githubRepos)
    .set({ cursorMergedAt: new Date(mergedAt), cursorPrNumber: pr.number })
    .where(
      and(
        eq(githubRepos.id, repo.id),
        sql`(${githubRepos.cursorMergedAt} is null or (${githubRepos.cursorMergedAt}, coalesce(${githubRepos.cursorPrNumber}, 0)) < (${mergedAt}::timestamptz, ${pr.number}::int))`,
      ),
    )
    .returning({ id: githubRepos.id });
  if (!moved.length) return "skipped";
  // This PR's commits and its merge commit are counted here, never again as default-branch commits; the fingerprints
  // also catch the rewritten copies a rebase merge puts on the default branch (GH2).
  const fps = commits.map(commitFingerprint).filter((f): f is string => f !== null);
  const shas = [...new Set([...commits.map((c) => c.sha), ...(pr.merge_commit_sha ? [pr.merge_commit_sha] : []), ...fps])];
  if (shas.length) {
    await tx
      .insert(githubSeenCommits)
      .values(shas.map((sha) => ({ workspaceId, repoId: repo.id, sha })))
      .onConflictDoNothing();
  }

  // The task named by the PR; else, in a repo linked to a project, the project itself (task_id null).
  const task = await findTask(tx, workspaceId, repo, taskNumberForPull(pr, commits));
  const target = task ? { taskId: task.id, projectId: task.projectId } : repo.projectId ? { taskId: null, projectId: repo.projectId } : null;
  if (!target) return "unlinked";

  const acc = new Map<string, Acc>();
  const slot = (ident: GitIdentity) => {
    const key = `${ident.kind}:${ident.value}`;
    let a = acc.get(key);
    if (!a)
      acc.set(
        key,
        (a = {
          ident,
          additions: 0,
          deletions: 0,
          files: 0,
          commits: 0,
          prsMerged: 0,
          generatedLines: 0,
          lastSha: null,
        }),
      );
    else a.ident.email ??= ident.email;
    return a;
  };
  for (const c of commits) {
    const ident = commitIdentity(c);
    if (!ident) continue;
    const a = slot(ident);
    a.commits += 1;
    a.lastSha = c.sha;
  }
  const login = pr.user?.login?.toLowerCase();
  if (login) {
    const email = commits.map(commitIdentity).find((i) => i?.kind === "login" && i.value === login)?.email ?? null;
    const a = slot({ kind: "login", value: login, displayName: null, email });
    const t = fileTotals(files);
    a.additions += t.additions;
    a.deletions += t.deletions;
    a.files += t.files;
    a.generatedLines += t.generatedLines;
    a.prsMerged += 1;
    a.lastSha ??= pr.merge_commit_sha ?? null;
  }

  for (const a of acc.values()) await addStats(tx, workspaceId, repo, target, a, pr.number);
  // Same cache key the Notion sync bumps, so project views recompute with the new evidence.
  await tx.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, target.projectId));
  return target.taskId ? "linked" : "project";
}

/** Adds one identity's counts to the evidence row of (project, task, identity, repo). */
async function addStats(tx: Tx, workspaceId: string, repo: RepoRow, target: { taskId: string | null; projectId: string }, a: Acc, prNumber: number | null) {
  const ident = await ensureIdentity(tx, workspaceId, a.ident);
  const { ident: _ignored, ...counts } = a;
  await tx
    .insert(taskCodeStats)
    .values({
      workspaceId,
      ...target,
      identityId: ident.id,
      personId: ident.personId,
      repo: repo.fullName,
      ...counts,
      lastPrNumber: prNumber,
    })
    .onConflictDoUpdate({
      target: [taskCodeStats.workspaceId, taskCodeStats.projectId, taskCodeStats.taskId, taskCodeStats.identityId, taskCodeStats.repo],
      set: {
        additions: sql`${taskCodeStats.additions} + excluded.additions`,
        deletions: sql`${taskCodeStats.deletions} + excluded.deletions`,
        files: sql`${taskCodeStats.files} + excluded.files`,
        commits: sql`${taskCodeStats.commits} + excluded.commits`,
        prsMerged: sql`${taskCodeStats.prsMerged} + excluded.prs_merged`,
        generatedLines: sql`${taskCodeStats.generatedLines} + excluded.generated_lines`,
        personId: sql`excluded.person_id`,
        lastSha: sql`coalesce(excluded.last_sha, ${taskCodeStats.lastSha})`,
        lastPrNumber: sql`coalesce(excluded.last_pr_number, ${taskCodeStats.lastPrNumber})`,
        updatedAt: sql`now()`,
      },
    });
}

/**
 * One default-branch commit that is in no applied PR, in one transaction: record its sha (a commit already recorded
 * is skipped), then count it for its author on the task its message names (RK-<n>), else, in a repo linked to a
 * project, for the project. Lines in generated paths go to generated_lines as for PRs.
 */
export async function applyCommit(tx: Tx, workspaceId: string, repo: RepoRow, c: GhBranchCommit): Promise<"skipped" | "unlinked" | "linked" | "project"> {
  const fresh = await tx
    .insert(githubSeenCommits)
    .values({ workspaceId, repoId: repo.id, sha: c.sha })
    .onConflictDoNothing()
    .returning({ sha: githubSeenCommits.sha });
  if (!fresh.length) return "skipped";
  // A rebase-merged PR's commit: same fingerprint as one already counted with its PR (GH2).
  const fp = commitFingerprint(c);
  if (fp) {
    const firstCopy = await tx.insert(githubSeenCommits).values({ workspaceId, repoId: repo.id, sha: fp }).onConflictDoNothing().returning({ sha: githubSeenCommits.sha });
    if (!firstCopy.length) return "skipped";
  }
  const ident = commitIdentity(c);
  const task = await findTask(tx, workspaceId, repo, findTaskNumber(c.commit.message));
  const target = task ? { taskId: task.id, projectId: task.projectId } : repo.projectId ? { taskId: null, projectId: repo.projectId } : null;
  if (!target || !ident) return "unlinked";
  const t = fileTotals(c.files);
  await addStats(tx, workspaceId, repo, target, { ident, ...t, commits: 1, prsMerged: 0, lastSha: c.sha }, null);
  await tx.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, target.projectId));
  return target.taskId ? "linked" : "project";
}
