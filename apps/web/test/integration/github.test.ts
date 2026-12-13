import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { Tx } from "../../src/db/rls";
import * as s from "../../src/db/schema";
import { decrypt } from "../../src/server/crypto";
import { createGithubClient, GithubError } from "../../src/server/github/client";
import { fileTotals, findTaskNumber, isGeneratedPath } from "../../src/server/github/evidence";
import { applyPull, pollWorkspace, runGithubPoll } from "../../src/server/github/poll";
import {
  connectGithub,
  connectMyGithub,
  disconnectMyGithub,
  getGithubStatus,
  getMyGithub,
  linkRepo,
  listIdentities,
  listMemberConnections,
  mapIdentity,
  selectRepos,
  tokenAad,
} from "../../src/server/github/service";
import { extractTaskFields } from "../../src/server/notion/extract";
import { ServiceError } from "../../src/server/result";
import type { Ctx } from "../../src/server/services/types";
import { closeDb, pgError } from "./helpers";
import { newFixture, newProject, userEmail, type Fixture } from "./svc-helpers";

/* ------------------------------------------------------------ fake GitHub (no network) */

interface Pull {
  number: number;
  title: string;
  updated_at: string;
  merged_at: string | null;
  user: { login: string } | null;
  head: { ref: string };
  merge_commit_sha: string | null;
}
interface Commit {
  sha: string;
  commit: { message: string; author: { name: string; email: string } };
  author: { login: string } | null;
}
interface File {
  filename: string;
  additions: number;
  deletions: number;
}
interface FakeRepo {
  pulls: Pull[];
  commits: Record<number, Commit[]>;
  files: Record<number, File[]>;
}
interface Account {
  login: string;
  emails?: { email: string; verified: boolean }[] | "forbidden";
}

function fakeGithub(accounts: Record<string, Account>, repos: Record<string, FakeRepo>) {
  const calls: { url: string; auth: string | null }[] = [];
  const state = { remaining: 5000 };
  const etagOf = (r: FakeRepo) => `"${r.pulls.length}-${r.pulls.map((p) => p.updated_at).join()}"`;
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const h = new Headers(init?.headers);
    const auth = h.get("authorization");
    calls.push({ url: url.toString(), auth });
    const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-ratelimit-remaining": String(state.remaining), ...extra } });
    const acct = accounts[(auth ?? "").replace(/^Bearer /, "")];
    if (!acct) return json({ message: "Bad credentials" }, 401);
    const p = url.pathname;
    if (p === "/user") return json({ login: acct.login });
    if (p === "/user/emails") return acct.emails === "forbidden" ? json({ message: "Resource not accessible" }, 403) : json(acct.emails ?? []);
    if (p === "/user/repos") return json(Object.keys(repos).map((full_name) => ({ full_name, private: true })));
    const m = /^\/repos\/([^/]+\/[^/]+)(?:\/pulls(?:\/(\d+)\/(commits|files))?)?$/.exec(p);
    const repo = m ? repos[m[1]] : undefined;
    if (!m || !repo) return json({ message: "Not Found" }, 404);
    if (!p.includes("/pulls")) return json({ full_name: m[1], private: true });
    if (!m[2]) {
      const etag = etagOf(repo);
      if (h.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { etag } });
      return json([...repo.pulls].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)), 200, { etag });
    }
    return json(m[3] === "commits" ? (repo.commits[Number(m[2])] ?? []) : (repo.files[Number(m[2])] ?? []));
  };
  return { fetch: fetch as typeof globalThis.fetch, calls, state };
}

const pull = (number: number, o: Partial<Pull> & { merged?: string | null; login?: string }): Pull => ({
  number,
  title: o.title ?? `Change ${number}`,
  merged_at: o.merged === undefined ? `2026-12-0${Math.min(number, 9)}T10:00:00Z` : o.merged,
  updated_at: o.updated_at ?? `2026-12-0${Math.min(number, 9)}T11:00:00Z`,
  user: { login: o.login ?? "Alice" },
  head: o.head ?? { ref: `change-${number}` },
  merge_commit_sha: `m${number}`,
});
const commit = (sha: string, message: string, email: string, login: string | null): Commit => ({ sha, commit: { message, author: { name: login ?? email, email } }, author: login ? { login } : null });

const TOKEN = `github_pat_${"A".repeat(40)}`;
const TOKEN_M = `github_pat_${"M".repeat(40)}`;
const TOKEN_N = `github_pat_${"N".repeat(40)}`;
const NOW = () => new Date("2026-12-12T00:00:00Z");

let A: Fixture;
let B: Fixture;
let aProject: { id: string };
let t1: { id: string; number: number };
let t2: { id: string; number: number };
let alicePerson: string;
let aliceEmail: string;

const addTask = (f: Fixture, projectId: string, title: string) =>
  f.run(async (tx, ctx) => (await tx.insert(s.tasks).values({ workspaceId: ctx.workspaceId, projectId, title }).returning({ id: s.tasks.id, number: s.tasks.number }))[0]);
const statsOf = (f: Fixture) => f.run((tx) => tx.select().from(s.taskCodeStats));

beforeAll(async () => {
  A = await newFixture("gh-a");
  B = await newFixture("gh-b");
  aProject = await newProject(A);
  t1 = await addTask(A, aProject.id, "Login");
  t2 = await addTask(A, aProject.id, "Signup");
  aliceEmail = (await userEmail(A.ctx.userId))!;
  alicePerson = (await A.run((tx) => tx.select().from(s.people).where(eq(s.people.userId, A.ctx.userId))))[0].id;
});
afterAll(closeDb);

describe("task numbers and contract columns (migration 0016)", () => {
  it("numbers tasks per workspace, in order", async () => {
    expect(t2.number).toBe(t1.number + 1);
    const bProject = await newProject(B);
    const b1 = await addTask(B, bProject.id, "first in B");
    const b2 = await addTask(B, bProject.id, "second in B");
    expect(b2.number).toBe(b1.number + 1);
    expect(findTaskNumber(`feature/rk-${t1.number}-login`)).toBe(t1.number);
    expect(findTaskNumber("RK-12a")).toBeNull();
  });

  it("checks difficulty, source, AI leverage and revisions", async () => {
    const set = (v: Partial<typeof s.tasks.$inferInsert>) => A.run((tx) => tx.update(s.tasks).set(v).where(eq(s.tasks.id, t1.id)));
    const ok = { scope: 3, novelty: 2, skill: 4, iteration: 1, coordination: 5, risk: 2 };
    await set({ difficulty: ok, difficultySource: "lead", aiLeverage: "partial", revisions: 2, difficultySetBy: A.ctx.userId, difficultySetAt: new Date() });
    expect(await pgError(set({ difficulty: { ...ok, risk: 6 } }))).toMatch(/tasks_difficulty_check/);
    expect(await pgError(set({ difficulty: { ...ok, extra: 1 } as never }))).toMatch(/tasks_difficulty_check/);
    expect(await pgError(set({ difficulty: { ...ok, risk: 1.5 } }))).toMatch(/tasks_difficulty_check/);
    const { risk: _r, ...five } = ok;
    expect(await pgError(set({ difficulty: five as never }))).toMatch(/tasks_difficulty_check/);
    expect(await pgError(set({ difficultySource: null }))).toMatch(/tasks_difficulty_has_source_check/);
    expect(await pgError(set({ difficultySource: "boss" as never }))).toMatch(/tasks_difficulty_source_check/);
    expect(await pgError(set({ aiLeverage: "total" as never }))).toMatch(/tasks_ai_leverage_check/);
    expect(await pgError(set({ revisions: -1 }))).toMatch(/tasks_revisions_check/);
    await set({ difficulty: null, difficultySource: null, aiLeverage: null, revisions: null });
  });
});

describe("Notion mapping for revisions and AI leverage", () => {
  const page = (props: Record<string, unknown>) => ({ id: "p1", created_time: "", last_edited_time: "", properties: { Name: { id: "title", type: "title", title: [{ plain_text: "T" }] }, ...props } }) as never;
  const mapping = { title: { id: "title", name: "Name" }, revisions: { id: "rev", name: "Rounds" }, aiLeverage: { id: "ai", name: "AI" } };
  it("reads a whole number of rounds and a none/partial/heavy select", () => {
    const t = extractTaskFields(page({ Rounds: { id: "rev", type: "number", number: 3 }, AI: { id: "ai", type: "select", select: { name: "Heavy" } } }), mapping, {});
    expect([t.revisions, t.aiLeverage]).toEqual([3, "heavy"]);
    const u = extractTaskFields(page({ Rounds: { id: "rev", type: "number", number: 2.5 }, AI: { id: "ai", type: "select", select: { name: "Some help" } } }), mapping, {});
    expect([u.revisions, u.aiLeverage]).toEqual([null, "partial"]);
    expect(extractTaskFields(page({}), { title: mapping.title }, {}).revisions).toBeNull();
  });
});

describe("Notion sync writes revisions and AI leverage through the bulk update", () => {
  it("sets them when given and keeps them when omitted", async () => {
    const { bulkUpdateTasks } = await import("../../src/db/task-bulk");
    const read = () => A.run(async (tx) => (await tx.select().from(s.tasks).where(eq(s.tasks.id, t1.id)))[0]);
    const row = await read();
    const base = { id: row.id, title: row.title, status: row.status, priority: row.priority, size: row.size, estimatePoints: row.estimatePoints, dueDate: row.dueDate, milestoneId: row.milestoneId, startedAt: row.startedAt, completedAt: row.completedAt, reopenCount: row.reopenCount, deletedAt: row.deletedAt, updatedAt: new Date() };
    await A.run((tx, ctx) => bulkUpdateTasks(tx, ctx.workspaceId, [{ ...base, revisions: 4, aiLeverage: "heavy" }]));
    expect(await read()).toMatchObject({ revisions: 4, aiLeverage: "heavy" });
    await A.run((tx, ctx) => bulkUpdateTasks(tx, ctx.workspaceId, [base]));
    expect(await read()).toMatchObject({ revisions: 4, aiLeverage: "heavy" });
    await A.run((tx, ctx) => bulkUpdateTasks(tx, ctx.workspaceId, [{ ...base, revisions: null, aiLeverage: null }]));
    expect(await read()).toMatchObject({ revisions: null, aiLeverage: null });
  });
});

describe("generated lines", () => {
  it("excludes lockfiles, vendored, minified, snapshots, dist/ and *.generated.*", () => {
    for (const f of ["pnpm-lock.yaml", "a/package-lock.json", "go.sum", "vendor/x/y.go", "web/app.min.js", "web/app.js.map", "src/__snapshots__/a.test.ts.snap", "dist/index.js", "pkg/dist/a.css", "src/api.generated.ts"]) {
      expect(isGeneratedPath(f), f).toBe(true);
    }
    for (const f of ["src/index.ts", "distance.ts", "src/lockfile.ts", "docs/minimal.md", "generated.md"]) expect(isGeneratedPath(f), f).toBe(false);
    expect(fileTotals([{ filename: "src/a.ts", additions: 10, deletions: 2 }, { filename: "pnpm-lock.yaml", additions: 500, deletions: 100 }])).toEqual({ additions: 10, deletions: 2, files: 1, generatedLines: 600 });
  });
});

describe("workspace token, polling and linking", () => {
  let gh: ReturnType<typeof fakeGithub>;
  const repo: FakeRepo = { pulls: [], commits: {}, files: {} };

  beforeAll(() => {
    const key = (n: number) => `RK-${n}`;
    repo.pulls = [
      pull(1, { head: { ref: `feature/${key(t1.number).toLowerCase()}-login` } }),
      pull(2, { title: `Fix signup (${key(t2.number)})`, login: "carol" }),
      pull(3, {}),
      pull(4, {}),
      pull(5, { merged: null }),
      pull(6, { title: "RK-999999 does not exist" }),
    ];
    repo.commits = {
      1: [commit("a1", "login form", aliceEmail, "Alice"), commit("b1", "tests", "bob@outside.test", null)],
      2: [commit("c2", "signup", "carol@outside.test", "carol")],
      3: [commit("a3", `follow-up for ${key(t1.number)}`, aliceEmail, "Alice")],
      4: [commit("a4", "no key here", aliceEmail, "Alice")],
      5: [commit("a5", key(t1.number), aliceEmail, "Alice")],
    };
    repo.files = {
      1: [
        { filename: "src/login.ts", additions: 10, deletions: 2 },
        { filename: "src/login.test.ts", additions: 5, deletions: 0 },
        { filename: "pnpm-lock.yaml", additions: 500, deletions: 100 },
        { filename: "dist/login.js", additions: 50, deletions: 0 },
        { filename: "web/app.min.js", additions: 5, deletions: 5 },
        { filename: "src/__snapshots__/login.test.ts.snap", additions: 7, deletions: 0 },
        { filename: "src/types.generated.ts", additions: 30, deletions: 0 },
        { filename: "vendor/lib/x.go", additions: 9, deletions: 0 },
      ],
      2: [{ filename: "src/signup.ts", additions: 20, deletions: 4 }],
      3: [{ filename: "src/login.ts", additions: 3, deletions: 1 }],
      4: [{ filename: "src/other.ts", additions: 8, deletions: 0 }],
    };
    gh = fakeGithub({ [TOKEN]: { login: "acme-bot" } }, { "acme/app": repo });
  });

  it("refuses a token that is not fine-grained, and a token GitHub rejects, without echoing it", async () => {
    await expect(connectGithub(A.ctx, "ghp_classic_token_1234567890", { fetch: gh.fetch })).rejects.toBeInstanceOf(ServiceError);
    const bad = `github_pat_${"Z".repeat(40)}`;
    const err = await connectGithub(A.ctx, bad, { fetch: gh.fetch }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GithubError);
    expect((err as GithubError).code).toBe("bad_token");
    expect(String((err as Error).message)).not.toContain(bad);
  });

  it("stores the token encrypted and never returns it", async () => {
    const status = await connectGithub(A.ctx, TOKEN, { fetch: gh.fetch });
    expect(status).toMatchObject({ connected: true, accountLogin: "acme-bot", status: "active" });
    expect(JSON.stringify(status)).not.toContain(TOKEN);
    const [row] = await A.run((tx) => tx.select().from(s.githubIntegrations));
    expect(row.encryptedToken).not.toContain(TOKEN);
    expect(row.encryptedToken.startsWith("v1.")).toBe(true);
    expect(decrypt(row.encryptedToken, { aad: tokenAad(row.id) })).toBe(TOKEN);
    expect(() => decrypt(row.encryptedToken, { aad: tokenAad(randomUUID()) })).toThrow();
    expect(gh.calls.every((c) => c.url.startsWith("https://api.github.com/"))).toBe(true);
  });

  it("never sends the token to another host", async () => {
    const seen: string[] = [];
    const evil = (async (input: string | URL | Request) => {
      seen.push(String(input));
      return new Response("[]", { status: 200, headers: { link: '<https://evil.example/steal?page=2>; rel="next"' } });
    }) as typeof fetch;
    await expect(createGithubClient(TOKEN, { fetch: evil }).all("/user/repos", z.unknown(), 5)).rejects.toBeInstanceOf(GithubError);
    expect(seen).toEqual(["https://api.github.com/user/repos"]);
  });

  it("selects only repos the token can read", async () => {
    await expect(selectRepos(A.ctx, ["acme/secret"], { fetch: gh.fetch })).rejects.toBeInstanceOf(ServiceError);
    const st = await selectRepos(A.ctx, ["acme/app"], { fetch: gh.fetch });
    expect(st.repos.map((r) => r.fullName)).toEqual(["acme/app"]);
  });

  it("polls merged PRs, links them to tasks by key and keeps generated lines out", async () => {
    const summary = await runGithubPoll({ fetch: gh.fetch, now: NOW });
    expect(summary.pullsApplied).toBe(5); // #5 was closed without merging
    expect(summary.pullsLinked).toBe(3); // #1 branch, #2 title, #3 commit message; #4 no key, #6 unknown task
    const stats = await statsOf(A);
    const aliceT1 = stats.filter((r) => r.taskId === t1.id && r.personId === alicePerson);
    expect(aliceT1).toHaveLength(1);
    expect(aliceT1[0]).toMatchObject({ projectId: aProject.id, repo: "acme/app", additions: 18, deletions: 3, files: 3, prsMerged: 2, commits: 2, generatedLines: 706 });
    const bob = stats.find((r) => r.taskId === t1.id && r.personId === null);
    expect(bob).toMatchObject({ commits: 1, additions: 0, prsMerged: 0 });
    expect(stats.find((r) => r.taskId === t2.id)).toMatchObject({ additions: 20, deletions: 4, prsMerged: 1, personId: null });
    expect(stats.some((r) => r.taskId === null)).toBe(false); // the repo is not linked to a project
  });

  it("matches authors by member email and lists the rest for an admin", async () => {
    const ids = await listIdentities(A.ctx);
    expect(ids.find((i) => i.kind === "login" && i.value === "alice")).toMatchObject({ personId: alicePerson, mappedByAdmin: false });
    expect(ids.find((i) => i.kind === "email" && i.value === aliceEmail.toLowerCase())).toBeUndefined(); // commits with a login count under the login
    const unmatched = ids.filter((i) => i.personId === null).map((i) => i.value);
    expect(unmatched).toEqual(expect.arrayContaining(["bob@outside.test", "carol"]));
    expect(ids.slice(0, unmatched.length).every((i) => i.personId === null)).toBe(true);

    const carolPerson = (await A.run((tx, ctx) => tx.insert(s.people).values({ workspaceId: ctx.workspaceId, displayName: "Carol" }).returning()))[0].id;
    const carol = ids.find((i) => i.value === "carol")!;
    await mapIdentity({ ...A.ctx }, carol.id, carolPerson);
    expect((await statsOf(A)).find((r) => r.taskId === t2.id)?.personId).toBe(carolPerson);
  });

  it("is idempotent: an unchanged list is a 304 and an applied PR is never counted twice", async () => {
    const before = await statsOf(A);
    const calls = gh.calls.length;
    await pollWorkspace(A.workspaceId, { fetch: gh.fetch, now: NOW });
    expect(gh.calls.length).toBe(calls + 1);
    const [repoRow] = await A.run((tx) => tx.select().from(s.githubRepos));
    expect(repoRow.cursorPrNumber).toBe(6);
    expect(await A.run((tx) => applyPull(tx, A.workspaceId, repoRow, { ...repo.pulls[0] }, repo.commits[1].map((c) => ({ ...c })), repo.files[1].map((f) => ({ ...f }))))).toBe("skipped");
    expect(await statsOf(A)).toEqual(before);
  });

  it("stops at the rate limit and resumes on the next poll", async () => {
    repo.pulls.push(pull(7, { title: `More RK-${t1.number}`, updated_at: "2026-12-10T12:00:00Z", merged: "2026-12-10T11:00:00Z" }));
    repo.files[7] = [{ filename: "src/login.ts", additions: 1, deletions: 0 }];
    gh.state.remaining = 10;
    await pollWorkspace(A.workspaceId, { fetch: gh.fetch, now: NOW });
    const [r1] = await A.run((tx) => tx.select().from(s.githubRepos));
    expect(r1.cursorPrNumber).toBe(6);
    expect(r1.lastError).toMatch(/limit/);
    gh.state.remaining = 5000;
    await pollWorkspace(A.workspaceId, { fetch: gh.fetch, now: NOW });
    const [r2] = await A.run((tx) => tx.select().from(s.githubRepos));
    expect([r2.cursorPrNumber, r2.lastError]).toEqual([7, null]);
    const aliceT1 = (await statsOf(A)).find((r) => r.taskId === t1.id && r.personId === alicePerson);
    expect(aliceT1).toMatchObject({ additions: 19, prsMerged: 3 });
  });

  it("counts PRs without a task key for the project once the repo is linked to it", async () => {
    await linkRepo(A.ctx, "acme/app", aProject.id, { fetch: gh.fetch });
    repo.pulls.push(pull(8, { updated_at: "2026-12-11T12:00:00Z", merged: "2026-12-11T11:00:00Z" }));
    repo.commits[8] = [commit("a8", "tidy", aliceEmail, "Alice")];
    repo.files[8] = [{ filename: "src/x.ts", additions: 4, deletions: 1 }];
    await pollWorkspace(A.workspaceId, { fetch: gh.fetch, now: NOW });
    const projectLevel = (await statsOf(A)).filter((r) => r.taskId === null);
    expect(projectLevel).toHaveLength(1);
    expect(projectLevel[0]).toMatchObject({ projectId: aProject.id, personId: alicePerson, additions: 4, commits: 1, prsMerged: 1 });
  });
});

describe("members' own GitHub accounts", () => {
  let C: Fixture;
  let M: Ctx;
  let N: Ctx;
  let G: Ctx;
  let cProject: { id: string };
  let gh: ReturnType<typeof fakeGithub>;
  const repo: FakeRepo = { pulls: [], commits: {}, files: {} };

  beforeAll(async () => {
    C = await newFixture("gh-c");
    M = await C.addMember("member");
    N = await C.addMember("member");
    G = await C.addMember("guest");
    cProject = await newProject(C);
    await C.run((tx, ctx) => tx.insert(s.projectMembers).values({ workspaceId: ctx.workspaceId, projectId: cProject.id, userId: M.userId, role: "editor" }));
    gh = fakeGithub(
      {
        [TOKEN_M]: { login: "Mira", emails: [{ email: "Mira@Corp.test", verified: true }, { email: "old@corp.test", verified: false }] },
        [TOKEN_N]: { login: "nils", emails: "forbidden" },
      },
      { "corp/web": repo },
    );
  });

  it("connects a member's account and claims their login and verified emails", async () => {
    const mine = await connectMyGithub(M, TOKEN_M, { fetch: gh.fetch });
    expect(mine).toEqual({ connected: true, githubLogin: "Mira", verifiedEmails: ["mira@corp.test"], status: "active", lastError: null });
    expect(JSON.stringify(mine)).not.toContain(TOKEN_M);
    expect((await connectMyGithub(N, TOKEN_N, { fetch: gh.fetch })).verifiedEmails).toEqual([]);
    const mPerson = (await C.run((tx) => tx.select().from(s.people).where(eq(s.people.userId, M.userId))))[0].id;
    const ids = await listIdentities(C.ctx);
    expect(ids.filter((i) => i.personId === mPerson).map((i) => `${i.kind}:${i.value}`).sort()).toEqual(["email:mira@corp.test", "login:mira"]);
    expect(ids.find((i) => i.value === "old@corp.test")).toBeUndefined();
  });

  it("a member never reads or changes another member's connection", async () => {
    const asM = <T>(fn: (tx: Tx) => Promise<T>) => C.run(fn, M);
    const seen = await asM((tx) => tx.select().from(s.githubUserConnections));
    expect(seen.map((r) => r.userId)).toEqual([M.userId]);
    const raw = await asM((tx) => tx.execute(sql`select encrypted_token from github_user_connections where user_id = ${N.userId}`));
    expect(Array.from(raw)).toHaveLength(0);
    const upd = await asM((tx) => tx.update(s.githubUserConnections).set({ githubLogin: "pwned" }).where(eq(s.githubUserConnections.userId, N.userId)).returning());
    expect(upd).toHaveLength(0);
    const del = await asM((tx) => tx.delete(s.githubUserConnections).where(eq(s.githubUserConnections.userId, N.userId)).returning());
    expect(del).toHaveLength(0);
    const nPerson = (await C.run((tx) => tx.select().from(s.people).where(eq(s.people.userId, N.userId))))[0].id;
    expect(
      await pgError(asM((tx) => tx.insert(s.githubUserConnections).values({ workspaceId: C.workspaceId, userId: N.userId, personId: nPerson, encryptedToken: "x", githubLogin: "fake" }))),
    ).toMatch(/row-level security/);
    expect(await getMyGithub(M)).toMatchObject({ githubLogin: "Mira" });
    expect(await getMyGithub(N)).toMatchObject({ githubLogin: "nils" });
  });

  it("admins see who connected, never a token or an email; members see nothing", async () => {
    const list = await listMemberConnections(C.ctx);
    expect(list.map((c) => c.githubLogin).sort()).toEqual(["Mira", "nils"]);
    expect(Object.keys(list[0]).sort()).toEqual(["connectedAt", "githubLogin", "personId", "status", "userId"]);
    expect(JSON.stringify(list)).not.toMatch(/github_pat_|v1\.|@corp/);
    expect(await listMemberConnections(M)).toEqual([]);
  });

  it("guests see no GitHub settings, identities, repos or connections", async () => {
    await linkRepo(M, "corp/web", cProject.id, { fetch: gh.fetch });
    const counts = await C.run(
      async (tx) => ({
        integrations: (await tx.select().from(s.githubIntegrations)).length,
        identities: (await tx.select().from(s.personIdentities)).length,
        repos: (await tx.select().from(s.githubRepos)).length,
        connections: (await tx.select().from(s.githubUserConnections)).length,
      }),
      G,
    );
    expect(counts).toEqual({ integrations: 0, identities: 0, repos: 0, connections: 0 });
  });

  it("polls a member-linked repo with that member's token; unkeyed PRs count for the project", async () => {
    const [linked] = await C.run((tx) => tx.select().from(s.githubRepos));
    expect(linked.userConnectionId).not.toBeNull();
    expect(linked.projectId).toBe(cProject.id);
    repo.pulls = [pull(1, { login: "mira" }), pull(2, { login: "nils" })];
    repo.commits = { 1: [commit("m1", "work", "mira@corp.test", "Mira")], 2: [commit("n1", "work", "nils@corp.test", "nils")] };
    repo.files = { 1: [{ filename: "src/a.ts", additions: 6, deletions: 1 }], 2: [{ filename: "src/b.ts", additions: 2, deletions: 0 }] };
    const before = gh.calls.length;
    await pollWorkspace(C.workspaceId, { fetch: gh.fetch, now: NOW });
    expect(gh.calls.slice(before).every((c) => c.auth === `Bearer ${TOKEN_M}`)).toBe(true);
    const stats = await C.run((tx) => tx.select().from(s.taskCodeStats).where(isNull(s.taskCodeStats.taskId)));
    const mPerson = (await C.run((tx) => tx.select().from(s.people).where(eq(s.people.userId, M.userId))))[0].id;
    const nPerson = (await C.run((tx) => tx.select().from(s.people).where(eq(s.people.userId, N.userId))))[0].id;
    expect(stats.find((r) => r.personId === mPerson)).toMatchObject({ projectId: cProject.id, additions: 6, prsMerged: 1 });
    expect(stats.find((r) => r.personId === nPerson)).toMatchObject({ projectId: cProject.id, additions: 2, prsMerged: 1 });
  });

  it("a member cannot link a repo to a project they cannot edit", async () => {
    const other = await newProject(C, { name: "Not M's" });
    await expect(linkRepo(M, "corp/web", other.id, { fetch: gh.fetch })).rejects.toBeInstanceOf(ServiceError);
  });

  it("R5: keys in a member-token repo never credit tasks of another project", async () => {
    const other = await newProject(C, { name: "Payroll" });
    const foreign = await addTask(C, other.id, "Payroll export");
    repo.pulls.push(pull(3, { login: "mira", title: `Fix RK-${foreign.number}` }));
    repo.commits[3] = [commit("m3", `work on RK-${foreign.number}`, "mira@corp.test", "Mira")];
    repo.files[3] = [{ filename: "src/c.ts", additions: 50, deletions: 0 }];
    await pollWorkspace(C.workspaceId, { fetch: gh.fetch, now: NOW });
    const all = await C.run((tx) => tx.select().from(s.taskCodeStats));
    expect(all.filter((r) => r.taskId === foreign.id || r.projectId === other.id)).toEqual([]);
    const mPerson = (await C.run((tx) => tx.select().from(s.people).where(eq(s.people.userId, M.userId))))[0].id;
    expect(all.find((r) => r.personId === mPerson && r.taskId === null)).toMatchObject({ projectId: cProject.id, additions: 56, prsMerged: 2 });
  });

  it("disconnecting leaves the repo without a token until someone links it again", async () => {
    expect((await disconnectMyGithub(M)).connected).toBe(false);
    await pollWorkspace(C.workspaceId, { fetch: gh.fetch, now: NOW });
    const st = await getGithubStatus(C.ctx);
    expect(st.repos[0]).toMatchObject({ fullName: "corp/web", viaMemberToken: false });
    expect(st.repos[0].lastError).toMatch(/No GitHub token/);
  });
});

describe("cross-workspace isolation of the new tables", () => {
  it("workspace B cannot see or write A's GitHub rows", async () => {
    const tables = [s.githubIntegrations, s.githubRepos, s.githubUserConnections, s.personIdentities, s.taskCodeStats];
    for (const t of tables) {
      const own = await A.run((tx) => tx.select().from(t as typeof s.githubRepos));
      const fromB = await B.run((tx) => tx.select().from(t as typeof s.githubRepos).where(eq((t as typeof s.githubRepos).workspaceId, A.workspaceId)));
      expect(fromB, "B reads A's rows").toHaveLength(0);
      expect(own.length + 0, "A has rows to steal").toBeGreaterThanOrEqual(t === s.githubUserConnections ? 0 : 1);
    }
    expect(await pgError(B.run((tx) => tx.insert(s.personIdentities).values({ workspaceId: A.workspaceId, kind: "login", value: "intruder" })))).toMatch(/row-level security/);
    expect(await pgError(B.run((tx) => tx.insert(s.taskCodeStats).values({ workspaceId: A.workspaceId, projectId: aProject.id, identityId: randomUUID(), repo: "x/y" })))).toMatch(/row-level security|violates foreign key/);
    const touched = await B.run((tx) => tx.update(s.githubRepos).set({ etag: "x" }).where(and(eq(s.githubRepos.workspaceId, A.workspaceId))).returning());
    expect(touched).toHaveLength(0);
  });
});
