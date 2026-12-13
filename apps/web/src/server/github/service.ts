import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { withWorkspace, type Tx } from "../../db/rls";
import { activityLog, githubIntegrations, githubRepos, githubUserConnections, people, personIdentities, taskCodeStats, user } from "../../db/schema";
import { decrypt, encrypt } from "../crypto";
import { invalid, notFound } from "../result";
import { assertCan } from "../services/authz";
import type { Ctx } from "../services/types";
import { createGithubClient, GithubError, ghRepo, ghUser, type FetchLike } from "./client";
import type { GitIdentity } from "./evidence";

/** Who is acting. Jobs pass userId null. */
export interface GithubCtx {
  workspaceId: string;
  userId: string | null;
}
export interface GithubOpts {
  /** Test seam: replaces global fetch for GitHub calls. */
  fetch?: FetchLike;
}

/* ------------------------------------------------------------------- DTOs */

export interface GithubRepoDTO {
  fullName: string;
  /** The project the repo is linked to: its merged PRs that name no task count for that project. */
  projectId: string | null;
  /** Read with the token of the member who linked it (no workspace token). */
  viaMemberToken: boolean;
  lastPolledAt: string | null;
  lastError: string | null;
}
export interface GithubStatusDTO {
  /** A workspace token is stored. */
  connected: boolean;
  accountLogin: string | null;
  status: "active" | "error" | null;
  lastError: string | null;
  lastPolledAt: string | null;
  repos: GithubRepoDTO[];
}
export interface GithubIdentityDTO {
  id: string;
  kind: "email" | "login";
  value: string;
  displayName: string | null;
  personId: string | null;
  personName: string | null;
  /** True when someone chose the mapping (an admin, or the member connecting their own account); auto-matching leaves it alone. */
  mappedByAdmin: boolean;
  lastSeenAt: string;
}
export interface AvailableRepoDTO {
  fullName: string;
  private: boolean;
  selected: boolean;
}
/** The signed-in member's own connection. */
export interface MyGithubDTO {
  connected: boolean;
  githubLogin: string | null;
  verifiedEmails: string[];
  status: "active" | "error" | null;
  lastError: string | null;
}
/** What an admin sees of members' connections: no token, no emails. */
export interface MemberGithubConnectionDTO {
  userId: string;
  personId: string;
  githubLogin: string;
  status: "active" | "error";
  connectedAt: string;
}

/* ------------------------------------------------------------------ token */

/** Fine-grained personal access tokens only: they can be limited to chosen repos and read-only access. */
const TOKEN_RE = /^github_pat_[A-Za-z0-9_]{20,255}$/;
export const tokenAad = (integrationId: string) => `github_integrations:${integrationId}`;
export const userTokenAad = (connectionId: string) => `github_user_connections:${connectionId}`;

function checkTokenShape(raw: string): string {
  const token = raw.trim();
  if (!TOKEN_RE.test(token)) throw invalid("Paste a fine-grained personal access token (it starts with github_pat_).", { token: "Not a fine-grained token" });
  return token;
}

/** The decrypted workspace token (in memory only), or null when the workspace has none. */
export async function loadToken(tx: Tx): Promise<{ integrationId: string; token: string } | null> {
  const [row] = await tx.select({ id: githubIntegrations.id, enc: githubIntegrations.encryptedToken }).from(githubIntegrations).limit(1);
  return row ? { integrationId: row.id, token: decrypt(row.enc, { aad: tokenAad(row.id) }) } : null;
}

async function requireToken(ctx: GithubCtx) {
  const t = await withWorkspace(ctx, loadToken);
  if (!t) throw notFound("The GitHub connection");
  return t;
}

/* ------------------------------------------------------ workspace connect */

/** Checks the token with GitHub (GET /user, outside any transaction), then stores it encrypted. Never returns it. */
export async function connectGithub(ctx: GithubCtx, rawToken: string, opts: GithubOpts = {}): Promise<GithubStatusDTO> {
  const token = checkTokenShape(rawToken);
  const me = (await createGithubClient(token, opts).get("/user", ghUser)).data;
  if (!me) throw invalid("GitHub did not return the token's account.");
  await withWorkspace(ctx, async (tx) => {
    const [existing] = await tx.select({ id: githubIntegrations.id }).from(githubIntegrations).limit(1);
    const id = existing?.id ?? randomUUID();
    const values = { encryptedToken: encrypt(token, { aad: tokenAad(id) }), accountLogin: me.login, status: "active" as const, lastError: null, updatedAt: new Date() };
    if (existing) await tx.update(githubIntegrations).set(values).where(eq(githubIntegrations.id, id));
    else await tx.insert(githubIntegrations).values({ ...values, id, workspaceId: ctx.workspaceId, createdByUserId: ctx.userId });
    await tx.insert(activityLog).values({ workspaceId: ctx.workspaceId, actorUserId: ctx.userId, action: "github.connected", entityType: "integration", entityId: id, details: { account: me.login } });
  });
  return getGithubStatus(ctx);
}

/**
 * Deletes the workspace token and the repos read with it. Repos linked by members with their own tokens stay, and so
 * do identities and the evidence already collected.
 */
export async function disconnectGithub(ctx: GithubCtx): Promise<GithubStatusDTO> {
  await withWorkspace(ctx, async (tx) => {
    const gone = await tx.delete(githubIntegrations).returning({ id: githubIntegrations.id });
    await tx.delete(githubRepos).where(isNull(githubRepos.userConnectionId));
    if (gone[0]) await tx.insert(activityLog).values({ workspaceId: ctx.workspaceId, actorUserId: ctx.userId, action: "github.disconnected", entityType: "integration", entityId: gone[0].id });
  });
  return getGithubStatus(ctx);
}

export async function getGithubStatus(ctx: GithubCtx): Promise<GithubStatusDTO> {
  return withWorkspace(
    ctx,
    async (tx) => {
      const [i] = await tx
        .select({ accountLogin: githubIntegrations.accountLogin, status: githubIntegrations.status, lastError: githubIntegrations.lastError, lastPolledAt: githubIntegrations.lastPolledAt })
        .from(githubIntegrations)
        .limit(1);
      const repos = (
        await tx
          .select({ fullName: githubRepos.fullName, projectId: githubRepos.projectId, conn: githubRepos.userConnectionId, lastPolledAt: githubRepos.lastPolledAt, lastError: githubRepos.lastError })
          .from(githubRepos)
          .orderBy(asc(githubRepos.fullName))
      ).map((r) => ({ fullName: r.fullName, projectId: r.projectId, viaMemberToken: r.conn !== null, lastPolledAt: r.lastPolledAt?.toISOString() ?? null, lastError: r.lastError }));
      return {
        connected: Boolean(i),
        accountLogin: i?.accountLogin ?? null,
        status: i?.status ?? null,
        lastError: i?.lastError ?? null,
        lastPolledAt: i?.lastPolledAt?.toISOString() ?? null,
        repos,
      };
    },
    { readOnly: true },
  );
}

/* ------------------------------------------------------------------ repos */

const MAX_REPO_PAGES = 10;
export const MAX_SELECTED_REPOS = 50;

async function reposVisibleTo(token: string, opts: GithubOpts) {
  return (await createGithubClient(token, opts).all("/user/repos?per_page=100&sort=full_name", ghRepo, MAX_REPO_PAGES)).items;
}

/** Repositories the workspace token can read (live from GitHub), with the current selection. */
export async function listAvailableRepos(ctx: GithubCtx, opts: GithubOpts = {}): Promise<AvailableRepoDTO[]> {
  const { token } = await requireToken(ctx);
  const repos = await reposVisibleTo(token, opts);
  const selected = new Set((await withWorkspace(ctx, (tx) => tx.select({ n: githubRepos.fullName }).from(githubRepos))).map((r) => r.n));
  return repos.map((r) => ({ fullName: r.full_name, private: r.private, selected: selected.has(r.full_name) }));
}

/**
 * Admin: replaces the workspace-wide selection (repos read with the workspace token and not linked to a project).
 * Every name must be a repo the token can read. New repos backfill on the next poll.
 */
export async function selectRepos(ctx: GithubCtx, fullNames: string[], opts: GithubOpts = {}): Promise<GithubStatusDTO> {
  const wanted = [...new Set(fullNames)];
  if (wanted.length > MAX_SELECTED_REPOS) throw invalid(`Select at most ${MAX_SELECTED_REPOS} repositories.`);
  const { token } = await requireToken(ctx);
  if (wanted.length) {
    const visible = new Set((await reposVisibleTo(token, opts)).map((r) => r.full_name));
    const unknown = wanted.filter((n) => !visible.has(n));
    if (unknown.length) throw invalid(`The token cannot read ${unknown.join(", ")}.`);
  }
  await withWorkspace(ctx, async (tx) => {
    const unmanaged = and(isNull(githubRepos.projectId), isNull(githubRepos.userConnectionId));
    await tx.delete(githubRepos).where(wanted.length ? and(unmanaged, notInArray(githubRepos.fullName, wanted)) : unmanaged);
    if (wanted.length) {
      await tx
        .insert(githubRepos)
        .values(wanted.map((fullName) => ({ workspaceId: ctx.workspaceId, fullName })))
        .onConflictDoNothing();
    }
  });
  return getGithubStatus(ctx);
}

/**
 * Links a repo to a project (projectId null: unlinks it, which needs no token). Allowed to whoever may edit the
 * project. The repo must be readable with the workspace token, or, when the caller cannot read that token (anyone but
 * founders and admins, migration 0018) or there is none, with the caller's own GitHub connection, which is then the
 * token the poller reads it with (unless the repo is already read with another token).
 */
export async function linkRepo(ctx: Ctx, fullName: string, projectId: string | null, opts: GithubOpts = {}): Promise<GithubStatusDTO> {
  const source = await withWorkspace(ctx, async (tx) => {
    const [current] = await tx.select({ projectId: githubRepos.projectId }).from(githubRepos).where(eq(githubRepos.fullName, fullName));
    if (!current && !projectId) return "nothing";
    if (current?.projectId) await assertCan(tx, ctx, "project.edit", current.projectId);
    if (!projectId) {
      await tx.update(githubRepos).set({ projectId: null }).where(eq(githubRepos.fullName, fullName));
      return "nothing";
    }
    await assertCan(tx, ctx, "project.edit", projectId);
    const ws = await loadToken(tx);
    if (ws) return { token: ws.token, connectionId: null };
    const [own] = await tx.select({ id: githubUserConnections.id, enc: githubUserConnections.encryptedToken }).from(githubUserConnections).where(eq(githubUserConnections.userId, ctx.userId));
    return own ? { token: decrypt(own.enc, { aad: userTokenAad(own.id) }), connectionId: own.id } : null;
  });
  if (source === "nothing") return getGithubStatus(ctx);
  if (!source) throw invalid("Connect your GitHub account first.");
  if (projectId) await createGithubClient(source.token, opts).get(`/repos/${fullName}`, ghRepo);
  await withWorkspace(ctx, (tx) =>
    tx
      .insert(githubRepos)
      .values({ workspaceId: ctx.workspaceId, fullName, projectId, userConnectionId: source.connectionId })
      .onConflictDoUpdate({
        target: [githubRepos.workspaceId, githubRepos.fullName],
        set: { projectId: sql`excluded.project_id`, userConnectionId: sql`coalesce(${githubRepos.userConnectionId}, excluded.user_connection_id)` },
      }),
  );
  return getGithubStatus(ctx);
}

/* ------------------------------------------------------- member connect */

const ghEmails = z.array(z.object({ email: z.string(), verified: z.boolean() }).passthrough());

/**
 * Any member connects their own GitHub account: the token is checked with GET /user and GET /user/emails (outside a
 * transaction), stored encrypted on the member's own row, and the login and verified emails become identities of the
 * member's person, overriding earlier mappings: GitHub has verified they are this member's. A token that may not read
 * emails (no "Email addresses" permission) still connects, with the login only.
 */
export async function connectMyGithub(ctx: GithubCtx & { userId: string }, rawToken: string, opts: GithubOpts = {}): Promise<MyGithubDTO> {
  const token = checkTokenShape(rawToken);
  const client = createGithubClient(token, opts);
  const me = (await client.get("/user", ghUser)).data;
  if (!me) throw invalid("GitHub did not return the token's account.");
  let emails: string[] = [];
  try {
    emails = (await client.get("/user/emails", ghEmails)).data?.filter((e) => e.verified).map((e) => e.email.trim().toLowerCase()) ?? [];
  } catch (e) {
    if (!(e instanceof GithubError && (e.code === "forbidden" || e.code === "not_found"))) throw e;
  }
  emails = [...new Set(emails)].filter((e) => e.length <= 320).slice(0, 20);
  const login = me.login.toLowerCase();

  await withWorkspace(ctx, async (tx) => {
    let [person] = await tx.select({ id: people.id }).from(people).where(eq(people.userId, ctx.userId));
    if (!person) {
      const [u] = await tx.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, ctx.userId));
      [person] = await tx.insert(people).values({ workspaceId: ctx.workspaceId, userId: ctx.userId, displayName: u?.name || me.login, email: u?.email ?? null }).returning({ id: people.id });
    }
    const [existing] = await tx.select({ id: githubUserConnections.id }).from(githubUserConnections).where(eq(githubUserConnections.userId, ctx.userId));
    const id = existing?.id ?? randomUUID();
    const values = { personId: person.id, encryptedToken: encrypt(token, { aad: userTokenAad(id) }), githubLogin: me.login, verifiedEmails: emails, status: "active" as const, lastError: null, updatedAt: new Date() };
    if (existing) await tx.update(githubUserConnections).set(values).where(eq(githubUserConnections.id, id));
    else await tx.insert(githubUserConnections).values({ ...values, id, workspaceId: ctx.workspaceId, userId: ctx.userId });
    const claims: { kind: "login" | "email"; value: string }[] = [{ kind: "login", value: login }, ...emails.map((value) => ({ kind: "email" as const, value }))];
    for (const c of claims) {
      const [row] = await tx
        .insert(personIdentities)
        .values({ workspaceId: ctx.workspaceId, kind: c.kind, value: c.value, personId: person.id, mappedByUserId: ctx.userId })
        .onConflictDoUpdate({ target: [personIdentities.workspaceId, personIdentities.kind, personIdentities.value], set: { lastSeenAt: sql`now()` } })
        .returning({ id: personIdentities.id });
      await setIdentityPerson(tx, row.id, person.id, ctx.userId);
    }
    await tx.insert(activityLog).values({ workspaceId: ctx.workspaceId, actorUserId: ctx.userId, action: "github.member_connected", entityType: "integration", entityId: id, details: { account: me.login } });
  });
  return getMyGithub(ctx);
}

/** Deletes the member's own connection. Repos they linked stay linked (read with the workspace token if there is one); identities stay. */
export async function disconnectMyGithub(ctx: GithubCtx & { userId: string }): Promise<MyGithubDTO> {
  await withWorkspace(ctx, async (tx) => {
    const [own] = await tx.select({ id: githubUserConnections.id }).from(githubUserConnections).where(eq(githubUserConnections.userId, ctx.userId));
    if (!own) return;
    await tx.update(githubRepos).set({ userConnectionId: null }).where(eq(githubRepos.userConnectionId, own.id));
    await tx.delete(githubUserConnections).where(eq(githubUserConnections.id, own.id));
    await tx.insert(activityLog).values({ workspaceId: ctx.workspaceId, actorUserId: ctx.userId, action: "github.member_disconnected", entityType: "integration", entityId: own.id });
  });
  return getMyGithub(ctx);
}

export async function getMyGithub(ctx: GithubCtx & { userId: string }): Promise<MyGithubDTO> {
  const [c] = await withWorkspace(
    ctx,
    (tx) =>
      tx
        .select({ login: githubUserConnections.githubLogin, emails: githubUserConnections.verifiedEmails, status: githubUserConnections.status, lastError: githubUserConnections.lastError })
        .from(githubUserConnections)
        .where(eq(githubUserConnections.userId, ctx.userId)),
    { readOnly: true },
  );
  return c
    ? { connected: true, githubLogin: c.login, verifiedEmails: c.emails, status: c.status, lastError: c.lastError }
    : { connected: false, githubLogin: null, verifiedEmails: [], status: null, lastError: null };
}

/** Founders and admins: which members have connected (app_github_user_connections returns nothing to anyone else). */
export async function listMemberConnections(ctx: GithubCtx): Promise<MemberGithubConnectionDTO[]> {
  const rows = await withWorkspace(ctx, (tx) =>
    tx.execute<{ user_id: string; person_id: string; github_login: string; status: "active" | "error"; created_at: string | Date }>(sql`select * from app_github_user_connections()`),
  );
  return Array.from(rows).map((r) => ({ userId: r.user_id, personId: r.person_id, githubLogin: r.github_login, status: r.status, connectedAt: new Date(r.created_at).toISOString() }));
}

/* ------------------------------------------------------------- identities */

/** Unmatched first, then most recently seen. */
export async function listIdentities(ctx: GithubCtx): Promise<GithubIdentityDTO[]> {
  const rows = await withWorkspace(
    ctx,
    (tx) =>
      tx
        .select({ i: personIdentities, personName: people.displayName })
        .from(personIdentities)
        .leftJoin(people, and(eq(people.workspaceId, personIdentities.workspaceId), eq(people.id, personIdentities.personId)))
        .orderBy(sql`${personIdentities.personId} is not null`, desc(personIdentities.lastSeenAt))
        .limit(500),
    { readOnly: true },
  );
  return rows.map(({ i, personName }) => ({
    id: i.id,
    kind: i.kind,
    value: i.value,
    displayName: i.displayName,
    personId: i.personId,
    personName: personName ?? null,
    mappedByAdmin: i.mappedByUserId !== null,
    lastSeenAt: i.lastSeenAt.toISOString(),
  }));
}

/** Points an identity (and the evidence already collected for it) at a person, or at nobody (null). */
export async function setIdentityPerson(tx: Tx, identityId: string, personId: string | null, byUserId: string | null): Promise<void> {
  await tx.update(personIdentities).set({ personId, mappedByUserId: byUserId }).where(eq(personIdentities.id, identityId));
  await tx.update(taskCodeStats).set({ personId, updatedAt: new Date() }).where(eq(taskCodeStats.identityId, identityId));
}

/** Admin mapping. personId null = "not one of ours": stays unmatched and auto-matching leaves it alone. */
export async function mapIdentity(ctx: GithubCtx & { userId: string }, identityId: string, personId: string | null): Promise<void> {
  await withWorkspace(ctx, async (tx) => {
    const [ident] = await tx.select({ id: personIdentities.id }).from(personIdentities).where(eq(personIdentities.id, identityId));
    if (!ident) throw notFound("That git identity");
    if (personId) {
      const [p] = await tx.select({ id: people.id }).from(people).where(eq(people.id, personId));
      if (!p) throw notFound("That person");
    }
    await setIdentityPerson(tx, identityId, personId, ctx.userId);
  });
}

/**
 * Upserts the identity seen in a commit or PR. A new or unmatched (and not decided by anyone) identity is matched to the
 * one person whose own email or member account email equals the commit email; several candidates leave it for an admin.
 */
export async function ensureIdentity(tx: Tx, workspaceId: string, g: GitIdentity): Promise<{ id: string; personId: string | null }> {
  const value = g.value.slice(0, 320);
  const [row] = await tx
    .insert(personIdentities)
    .values({ workspaceId, kind: g.kind, value, displayName: g.displayName })
    .onConflictDoUpdate({
      target: [personIdentities.workspaceId, personIdentities.kind, personIdentities.value],
      set: { lastSeenAt: sql`now()`, displayName: sql`coalesce(excluded.display_name, ${personIdentities.displayName})` },
    })
    .returning({ id: personIdentities.id, personId: personIdentities.personId, mappedBy: personIdentities.mappedByUserId });
  if (row.personId || row.mappedBy) return { id: row.id, personId: row.personId };
  const emails = [...new Set([g.kind === "email" ? value : null, g.email].filter((e): e is string => !!e))];
  if (!emails.length) return { id: row.id, personId: null };
  const found = await tx
    .selectDistinct({ id: people.id })
    .from(people)
    .leftJoin(user, eq(user.id, people.userId))
    .where(or(inArray(sql`lower(${people.email})`, emails), inArray(sql`lower(${user.email})`, emails)))
    .limit(2);
  if (found.length !== 1) return { id: row.id, personId: null };
  await setIdentityPerson(tx, row.id, found[0].id, null);
  return { id: row.id, personId: found[0].id };
}
