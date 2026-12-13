import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as s from "../../src/db/schema";
import { applyCommit, pollWorkspace, type GhBranchCommit } from "../../src/server/github/poll";
import { connectGithub, linkRepo, selectRepos } from "../../src/server/github/service";
import { closeDb } from "./helpers";
import { newFixture, newProject, userEmail, type Fixture } from "./svc-helpers";

// Default-branch commits that are not part of an applied merged PR (dedupe by sha), with a mocked GitHub.

const TOKEN = `github_pat_${"C".repeat(40)}`;
const NOW = () => new Date("2026-12-12T00:00:00Z");

interface C {
  sha: string;
  message: string;
  email: string;
  login: string | null;
  date: string;
  /** Author date (kept by a rebase); defaults to `date`. */
  authorDate?: string;
  parents?: number;
  files?: { filename: string; additions: number; deletions: number }[];
}
const state = {
  pulls: [] as { number: number; title: string; updated_at: string; merged_at: string; user: { login: string }; head: { ref: string }; merge_commit_sha: string }[],
  prCommits: {} as Record<number, C[]>,
  prFiles: {} as Record<number, { filename: string; additions: number; deletions: number }[]>,
  branch: [] as C[],
  calls: [] as string[],
};
const asApi = (c: C) => ({
  sha: c.sha,
  commit: { message: c.message, author: { name: c.login ?? c.email, email: c.email, date: c.authorDate ?? c.date }, committer: { date: c.date } },
  author: c.login ? { login: c.login } : null,
  parents: Array.from({ length: c.parents ?? 1 }, (_, i) => ({ sha: `${c.sha}-p${i}` })),
});

const fetchFake = (async (input: string | URL | Request) => {
  const url = new URL(String(input));
  state.calls.push(url.pathname);
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", "x-ratelimit-remaining": "4000" } });
  const p = url.pathname;
  if (p === "/user") return json({ login: "acme-bot" });
  if (p === "/user/repos") return json([{ full_name: "acme/svc", private: true }]);
  if (p === "/repos/acme/svc") return json({ full_name: "acme/svc", private: true });
  if (p === "/repos/acme/svc/pulls") return json(state.pulls);
  let m = /^\/repos\/acme\/svc\/pulls\/(\d+)\/(commits|files)$/.exec(p);
  if (m) return json(m[2] === "commits" ? (state.prCommits[Number(m[1])] ?? []).map(asApi) : (state.prFiles[Number(m[1])] ?? []));
  if (p === "/repos/acme/svc/commits") {
    const since = Date.parse(url.searchParams.get("since")!);
    const until = Date.parse(url.searchParams.get("until")!);
    const list = state.branch.filter((c) => Date.parse(c.date) >= since && Date.parse(c.date) <= until).sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    return json(list.map(asApi));
  }
  m = /^\/repos\/acme\/svc\/commits\/([^/]+)$/.exec(p);
  if (m) {
    const c = state.branch.find((x) => x.sha === m![1]);
    return c ? json({ ...asApi(c), files: c.files ?? [] }) : json({ message: "Not Found" }, 404);
  }
  return json({ message: "Not Found" }, 404);
}) as typeof fetch;

let A: Fixture;
let projectId: string;
let task: { id: string; number: number };
let aliceEmail: string;

beforeAll(async () => {
  A = await newFixture("gh-commits");
  projectId = (await newProject(A)).id;
  task = (await A.run((tx, ctx) => tx.insert(s.tasks).values({ workspaceId: ctx.workspaceId, projectId, title: "API" }).returning({ id: s.tasks.id, number: s.tasks.number })))[0];
  aliceEmail = (await userEmail(A.ctx.userId))!;
  await connectGithub(A.ctx, TOKEN, { fetch: fetchFake });
  await selectRepos(A.ctx, ["acme/svc"], { fetch: fetchFake });
  await linkRepo(A.ctx, "acme/svc", projectId, { fetch: fetchFake });
});
afterAll(closeDb);

const stats = () => A.run((tx) => tx.select().from(s.taskCodeStats));

describe("default-branch commits outside merged PRs", () => {
  it("counts direct commits once, by key or for the project, and skips PR, squash and merge commits", async () => {
    const key = `RK-${task.number}`;
    state.pulls = [{ number: 1, title: `Add endpoint ${key}`, updated_at: "2026-12-05T11:00:00Z", merged_at: "2026-12-05T10:00:00Z", user: { login: "alice" }, head: { ref: "endpoint" }, merge_commit_sha: "sq1" }];
    state.prCommits[1] = [{ sha: "pr1a", message: "endpoint", email: aliceEmail, login: "alice", date: "2026-12-04T10:00:00Z" }];
    state.prFiles[1] = [{ filename: "src/api.ts", additions: 30, deletions: 2 }];
    state.branch = [
      { sha: "sq1", message: `Add endpoint ${key} (#1)`, email: aliceEmail, login: "alice", date: "2026-12-05T10:00:00Z", files: [{ filename: "src/api.ts", additions: 30, deletions: 2 }] },
      { sha: "d1", message: `fix typo ${key}`, email: aliceEmail, login: "alice", date: "2026-12-06T09:00:00Z", files: [{ filename: "src/api.ts", additions: 1, deletions: 1 }, { filename: "pnpm-lock.yaml", additions: 40, deletions: 0 }] },
      { sha: "d2", message: "chore: bump", email: "bob@outside.test", login: null, date: "2026-12-07T09:00:00Z", files: [{ filename: "README.md", additions: 2, deletions: 0 }] },
      { sha: "mg", message: "Merge branch 'x'", email: aliceEmail, login: "alice", date: "2026-12-08T09:00:00Z", parents: 2 },
      { sha: "late", message: `after now ${key}`, email: aliceEmail, login: "alice", date: "2026-12-13T09:00:00Z" },
    ];
    await pollWorkspace(A.workspaceId, { fetch: fetchFake, now: NOW });

    const rows = await stats();
    const onTask = rows.filter((r) => r.taskId === task.id);
    expect(onTask).toHaveLength(1);
    // PR: 1 commit, 30/2, 1 PR; direct d1: 1 commit, 1/1, its lockfile lines excluded.
    expect(onTask[0]).toMatchObject({ commits: 2, additions: 31, deletions: 3, files: 2, prsMerged: 1, generatedLines: 40, lastPrNumber: 1 });
    const project = rows.filter((r) => r.taskId === null);
    expect(project).toHaveLength(1);
    expect(project[0]).toMatchObject({ projectId, commits: 1, additions: 2, prsMerged: 0 });
    const details = state.calls.filter((c) => c.startsWith("/repos/acme/svc/commits/"));
    expect(details.sort()).toEqual(["/repos/acme/svc/commits/d1", "/repos/acme/svc/commits/d2"]);
    const [repo] = await A.run((tx) => tx.select().from(s.githubRepos));
    expect(repo.cursorCommitAt).not.toBeNull();
    expect(repo.lastError).toBeNull();
  });

  it("never counts a commit twice: re-reads and a later poll skip it", async () => {
    const before = await stats();
    const [repo] = await A.run((tx) => tx.select().from(s.githubRepos));
    const d1 = state.branch.find((c) => c.sha === "d1")!;
    expect(await A.run((tx) => applyCommit(tx, A.workspaceId, repo, { ...asApi(d1), files: d1.files ?? [] } as GhBranchCommit))).toBe("skipped");
    // A new PR changes the list, so the commits are read again from the (overlapping) cursor.
    state.pulls.push({ number: 2, title: "docs", updated_at: "2026-12-10T11:00:00Z", merged_at: "2026-12-10T10:00:00Z", user: { login: "alice" }, head: { ref: "docs" }, merge_commit_sha: "sq2" });
    state.prCommits[2] = [{ sha: "pr2a", message: "docs", email: aliceEmail, login: "alice", date: "2026-12-09T10:00:00Z" }];
    state.prFiles[2] = [{ filename: "docs/a.md", additions: 5, deletions: 0 }];
    state.branch.push({ sha: "sq2", message: "docs (#2)", email: aliceEmail, login: "alice", date: "2026-12-10T10:00:00Z" });
    state.calls.length = 0;
    await pollWorkspace(A.workspaceId, { fetch: fetchFake, now: NOW });
    expect(state.calls.filter((c) => c.startsWith("/repos/acme/svc/commits/"))).toEqual([]);
    const after = await stats();
    expect(after.find((r) => r.taskId === task.id)).toMatchObject({ commits: before.find((r) => r.taskId === task.id)!.commits });
    const projectLevel = after.filter((r) => r.taskId === null);
    const sum = (k: "commits" | "prsMerged" | "additions") => projectLevel.reduce((n, r) => n + r[k], 0);
    expect([sum("commits"), sum("prsMerged"), sum("additions")]).toEqual([2, 1, 7]); // d2 (bob) + PR #2 (alice), sq2 skipped
  });

  it("R5/GH2: a rebase-merged PR's rewritten commits are not counted again as direct commits", async () => {
    const before = await stats();
    const total = (rows: Awaited<ReturnType<typeof stats>>) => rows.reduce((n, r) => n + r.commits, 0);
    state.pulls.push({ number: 3, title: "rebased", updated_at: "2026-12-11T11:00:00Z", merged_at: "2026-12-11T10:00:00Z", user: { login: "alice" }, head: { ref: "rb" }, merge_commit_sha: "rb2-new" });
    state.prCommits[3] = [
      { sha: "rb1-old", message: "step one", email: aliceEmail, login: "alice", date: "2026-12-09T08:00:00Z" },
      { sha: "rb2-old", message: "step two", email: aliceEmail, login: "alice", date: "2026-12-09T09:00:00Z" },
    ];
    state.prFiles[3] = [{ filename: "src/rb.ts", additions: 9, deletions: 0 }];
    // Rebase merge: new shas and committer dates, same author, author date and message.
    state.branch.push(
      { sha: "rb1-new", message: "step one", email: aliceEmail, login: "alice", date: "2026-12-11T10:00:00Z", authorDate: "2026-12-09T08:00:00Z", files: [{ filename: "src/rb.ts", additions: 4, deletions: 0 }] },
      { sha: "rb2-new", message: "step two", email: aliceEmail, login: "alice", date: "2026-12-11T10:00:00Z", authorDate: "2026-12-09T09:00:00Z", files: [{ filename: "src/rb.ts", additions: 5, deletions: 0 }] },
      { sha: "d3", message: "direct fix", email: aliceEmail, login: "alice", date: "2026-12-11T12:00:00Z", files: [{ filename: "src/x.ts", additions: 1, deletions: 0 }] },
    );
    await pollWorkspace(A.workspaceId, { fetch: fetchFake, now: NOW });
    // PR #3 adds its 2 commits once; d3 adds 1; rb1-new / rb2-new add nothing.
    expect(total(await stats()) - total(before)).toBe(3);
  });
});
