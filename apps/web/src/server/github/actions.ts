"use server";

import "server-only";
import { z } from "zod";
import { log } from "../log";
import { ServiceError, type ActionError, type Result } from "../result";
import { requireWorkspace, type WorkspaceAccess } from "../session";
import { GithubError } from "./client";
import {
  connectGithub as connect,
  connectMyGithub as connectMine,
  disconnectGithub as disconnect,
  disconnectMyGithub as disconnectMine,
  getGithubStatus,
  getMyGithub as getMine,
  linkRepo,
  listAvailableRepos,
  listIdentities,
  listMemberConnections,
  mapIdentity,
  MAX_SELECTED_REPOS,
  selectRepos,
  type AvailableRepoDTO,
  type GithubIdentityDTO,
  type GithubStatusDTO,
  type MemberGithubConnectionDTO,
  type MyGithubDTO,
} from "./service";

/**
 * GitHub settings: the workspace token, repo selection and identity mapping are for founders and admins; every member
 * except guests connects their own account and links repos to projects they may edit. Each action does its GitHub
 * calls outside a database transaction (the services open short ones). Tokens go in, never out.
 */
const MANAGE_ROLES = new Set<WorkspaceAccess["role"]>(["founder", "admin"]);

const fail = (code: ActionError["code"], message: string, fields?: Record<string, string>): Result<never> => ({ ok: false, error: { code, message, ...(fields ? { fields } : {}) } });

async function guard<T>(fn: (a: WorkspaceAccess) => Promise<T>, who: "admin" | "member" = "admin"): Promise<Result<T>> {
  try {
    const access = await requireWorkspace();
    if (who === "admin" && !MANAGE_ROLES.has(access.role)) return fail("forbidden", "Only workspace admins can manage the GitHub connection.");
    if (who === "member" && access.role === "guest") return fail("forbidden", "Guests cannot connect GitHub to this workspace.");
    return { ok: true, data: await fn(access) };
  } catch (e) {
    if (e instanceof z.ZodError) return fail("validation", e.issues.map((i) => i.message).join("; "));
    if (e instanceof ServiceError) return fail(e.code, e.message, e.fields);
    if (e instanceof GithubError) return fail(e.code === "not_found" ? "not_found" : e.code === "rate_limited" ? "conflict" : "validation", e.message);
    // NEXT_REDIRECT from requireWorkspace must pass through.
    if (e && typeof e === "object" && "digest" in e && String((e as { digest: unknown }).digest).startsWith("NEXT_")) throw e;
    log.error("github action failed", { err: e });
    return fail("internal", "Something went wrong talking to GitHub. Try again in a minute.");
  }
}

export interface GithubSettings {
  status: GithubStatusDTO;
  identities: GithubIdentityDTO[];
  /** Members who connected their own account (no tokens, no emails). */
  members: MemberGithubConnectionDTO[];
}

export async function getGithubSettings(): Promise<Result<GithubSettings>> {
  return guard(async (a) => ({ status: await getGithubStatus(a), identities: await listIdentities(a), members: await listMemberConnections(a) }));
}

/* ----------------------------------------------------------- any member */

const tokenSchema = z.object({ token: z.string().min(1).max(300) });

/** The signed-in member's own GitHub connection. */
export async function getMyGithub(): Promise<Result<MyGithubDTO>> {
  return guard((a) => getMine(a), "member");
}

/** Connects the member's own account (PAT checked with GET /user and /user/emails); their login and verified emails become their identities. */
export async function connectMyGithub(input: { token: string }): Promise<Result<MyGithubDTO>> {
  return guard((a) => connectMine(a, tokenSchema.parse(input).token), "member");
}

export async function disconnectMyGithub(): Promise<Result<MyGithubDTO>> {
  return guard((a) => disconnectMine(a), "member");
}

/** owner/name; "." and ".." segments would resolve to other GitHub API paths (requested with the workspace token). */
const repoName = z
  .string()
  .regex(/^[\w.-]+\/[\w.-]+$/, "Not a repository name")
  .refine((v) => v.split("/").every((seg) => seg !== "." && seg !== ".."), "Not a repository name");
const linkSchema = z.object({ fullName: repoName, projectId: z.uuid().nullable() });

/** Links a repo to a project (null unlinks); needs edit rights on the project. */
export async function linkGithubRepo(input: z.input<typeof linkSchema>): Promise<Result<GithubStatusDTO>> {
  return guard((a) => {
    const v = linkSchema.parse(input);
    return linkRepo(a, v.fullName, v.projectId);
  }, "member");
}

/** Validates the fine-grained token with GitHub and stores it encrypted. */
export async function connectGithub(input: { token: string }): Promise<Result<GithubStatusDTO>> {
  return guard((a) => connect(a, tokenSchema.parse(input).token));
}

export async function disconnectGithub(): Promise<Result<GithubStatusDTO>> {
  return guard((a) => disconnect(a));
}

export async function listGithubRepos(): Promise<Result<AvailableRepoDTO[]>> {
  return guard((a) => listAvailableRepos(a));
}

const selectSchema = z.object({ fullNames: z.array(repoName).max(MAX_SELECTED_REPOS) });

export async function selectGithubRepos(input: z.input<typeof selectSchema>): Promise<Result<GithubStatusDTO>> {
  return guard((a) => selectRepos(a, selectSchema.parse(input).fullNames));
}

const mapSchema = z.object({ identityId: z.uuid(), personId: z.uuid().nullable() });

/** personId null marks the identity as nobody in this workspace. */
export async function mapGithubIdentity(input: z.input<typeof mapSchema>): Promise<Result<GithubIdentityDTO[]>> {
  return guard(async (a) => {
    const v = mapSchema.parse(input);
    await mapIdentity(a, v.identityId, v.personId);
    return listIdentities(a);
  });
}
