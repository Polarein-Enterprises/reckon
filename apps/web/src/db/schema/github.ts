import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, unique, uuid } from "drizzle-orm/pg-core";
import { createdAt, pk, tstz, updatedAt, user, workspaceId, wsKey } from "./base";
import { projects } from "./projects";
import { tasks } from "./tasks";
import { people } from "./workspace";

/**
 * One GitHub connection per workspace: a fine-grained personal access token, AES-256-GCM encrypted
 * (server/crypto.ts, bound to the row id). The token is never selected into a DTO.
 */
export const githubIntegrations = pgTable(
  "github_integrations",
  {
    workspaceId: workspaceId(),
    id: pk(),
    encryptedToken: text("encrypted_token").notNull(),
    /** The GitHub login the token belongs to (GET /user). */
    accountLogin: text("account_login").notNull(),
    /** active | error (the last poll failed; last_error says why). Disconnecting deletes the row. */
    status: text("status").$type<"active" | "error">().notNull().default("active"),
    lastError: text("last_error"),
    lastPolledAt: tstz("last_polled_at"),
    createdByUserId: uuid("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    wsKey("github_integrations", t),
    unique("github_integrations_workspace_key").on(t.workspaceId),
    check("github_integrations_status_check", sql`${t.status} in ('active', 'error')`),
  ],
);

/**
 * A member's own GitHub account (fine-grained personal access token, encrypted like the workspace one). RLS: the app
 * role reads and writes only the signed-in user's own row (jobs, with no user, read all); admins see that a connection
 * exists through app_github_user_connections(), which never returns the token or the emails.
 */
export const githubUserConnections = pgTable(
  "github_user_connections",
  {
    workspaceId: workspaceId(),
    id: pk(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    personId: uuid("person_id").notNull(),
    encryptedToken: text("encrypted_token").notNull(),
    githubLogin: text("github_login").notNull(),
    /** Verified emails from GET /user/emails, lower case ([] when the token may not read them). */
    verifiedEmails: jsonb("verified_emails").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    status: text("status").$type<"active" | "error">().notNull().default("active"),
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    wsKey("github_user_connections", t),
    foreignKey({
      name: "github_user_connections_person_fk",
      columns: [t.workspaceId, t.personId],
      foreignColumns: [people.workspaceId, people.id],
    }).onDelete("cascade"),
    unique("github_user_connections_user_key").on(t.workspaceId, t.userId),
    check("github_user_connections_status_check", sql`${t.status} in ('active', 'error')`),
  ],
);

/**
 * Repositories polled. Read with the workspace token when there is one, else with the token of the member who linked
 * it (user_connection_id). project_id links the repo to a project: its merged PRs that name no task still count as
 * that project's code evidence. The cursor is (merged_at, number) of the last merged PR applied.
 */
export const githubRepos = pgTable(
  "github_repos",
  {
    workspaceId: workspaceId(),
    id: pk(),
    /** owner/name */
    fullName: text("full_name").notNull(),
    projectId: uuid("project_id"),
    /** The member connection that linked the repo; null = selected by an admin with the workspace token. */
    userConnectionId: uuid("user_connection_id"),
    cursorMergedAt: tstz("cursor_merged_at"),
    cursorPrNumber: integer("cursor_pr_number"),
    /** ETag of the first page of the closed-PR list after a complete run; sent as If-None-Match. */
    etag: text("etag"),
    /** Default-branch commits are read from here on (committer date; migration 0017). */
    cursorCommitAt: tstz("cursor_commit_at"),
    lastPolledAt: tstz("last_polled_at"),
    lastError: text("last_error"),
    createdAt: createdAt(),
  },
  (t) => [
    wsKey("github_repos", t),
    foreignKey({
      name: "github_repos_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "github_repos_user_connection_fk",
      columns: [t.workspaceId, t.userConnectionId],
      foreignColumns: [githubUserConnections.workspaceId, githubUserConnections.id],
    }),
    unique("github_repos_workspace_full_name_key").on(t.workspaceId, t.fullName),
  ],
);

/**
 * A git author seen in a selected repo (commit email or GitHub login, lower case) and the person it
 * is. person_id null = not matched yet: listed for an admin to map. Auto-matched by member email;
 * mapped_by_user_id set = an admin chose it (auto-matching never overrides that).
 */
export const personIdentities = pgTable(
  "person_identities",
  {
    workspaceId: workspaceId(),
    id: pk(),
    kind: text("kind").$type<"email" | "login">().notNull().default("email"),
    value: text("value").notNull(),
    personId: uuid("person_id"),
    /** Name from the commit or PR, for the admin's list. */
    displayName: text("display_name"),
    mappedByUserId: uuid("mapped_by_user_id").references(() => user.id, { onDelete: "set null" }),
    lastSeenAt: tstz("last_seen_at").notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    wsKey("person_identities", t),
    foreignKey({
      name: "person_identities_person_fk",
      columns: [t.workspaceId, t.personId],
      foreignColumns: [people.workspaceId, people.id],
    }).onDelete("cascade"),
    unique("person_identities_value_key").on(t.workspaceId, t.kind, t.value),
    check("person_identities_kind_check", sql`${t.kind} in ('email', 'login')`),
    check("person_identities_value_check", sql`${t.value} = lower(${t.value}) and char_length(${t.value}) between 1 and 320`),
    index("person_identities_person_idx").on(t.workspaceId, t.personId),
  ],
);

/**
 * GitHub evidence per project, task, git identity and repo (summed over merged PRs). task_id null = PRs in a repo linked
 * to the project that name no task (project-level evidence). person_id mirrors person_identities.person_id (null while
 * the identity is unmatched; set when it is mapped), so readers sum rows by (project_id, task_id, person_id) and skip
 * null persons. Lines in generated paths (lockfiles, vendored, minified, snapshots, dist/, *.generated.*) are in
 * generated_lines only. project_id gives the table the standard guest_project_scope policy.
 */
export const taskCodeStats = pgTable(
  "task_code_stats",
  {
    workspaceId: workspaceId(),
    id: pk(),
    projectId: uuid("project_id").notNull(),
    taskId: uuid("task_id"),
    identityId: uuid("identity_id").notNull(),
    personId: uuid("person_id"),
    /** owner/name; kept as text so evidence survives disconnecting the repo. */
    repo: text("repo").notNull(),
    additions: integer("additions").notNull().default(0),
    deletions: integer("deletions").notNull().default(0),
    files: integer("files").notNull().default(0),
    commits: integer("commits").notNull().default(0),
    prsMerged: integer("prs_merged").notNull().default(0),
    generatedLines: integer("generated_lines").notNull().default(0),
    lastSha: text("last_sha"),
    lastPrNumber: integer("last_pr_number"),
    updatedAt: updatedAt(),
  },
  (t) => [
    wsKey("task_code_stats", t),
    foreignKey({
      name: "task_code_stats_project_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_code_stats_task_fk",
      columns: [t.workspaceId, t.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_code_stats_identity_fk",
      columns: [t.workspaceId, t.identityId],
      foreignColumns: [personIdentities.workspaceId, personIdentities.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "task_code_stats_person_fk",
      columns: [t.workspaceId, t.personId],
      foreignColumns: [people.workspaceId, people.id],
    }).onDelete("cascade"),
    unique("task_code_stats_evidence_key").on(t.workspaceId, t.projectId, t.taskId, t.identityId, t.repo).nullsNotDistinct(),
    check(
      "task_code_stats_counts_check",
      sql`${t.additions} >= 0 and ${t.deletions} >= 0 and ${t.files} >= 0 and ${t.commits} >= 0 and ${t.prsMerged} >= 0 and ${t.generatedLines} >= 0`,
    ),
    index("task_code_stats_person_idx").on(t.workspaceId, t.personId),
    index("task_code_stats_task_idx").on(t.workspaceId, t.taskId),
  ],
);

/**
 * Commit SHAs already counted for a repo (migration 0017): every commit of an applied merged PR plus its merge commit,
 * and every default-branch commit counted on its own. A default-branch commit already here is not counted again.
 */
export const githubSeenCommits = pgTable(
  "github_seen_commits",
  {
    workspaceId: workspaceId(),
    repoId: uuid("repo_id").notNull(),
    sha: text("sha").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "github_seen_commits_pk", columns: [t.workspaceId, t.repoId, t.sha] }),
    foreignKey({
      name: "github_seen_commits_repo_fk",
      columns: [t.workspaceId, t.repoId],
      foreignColumns: [githubRepos.workspaceId, githubRepos.id],
    }).onDelete("cascade"),
  ],
);
