import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { APIErrorCode, extractNotionId, isNotionClientError } from "@notionhq/client";
import type { Client } from "@notionhq/client";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "../../db/rls";
import { integrations } from "../../db/schema";
import { encrypt } from "../crypto";
import { appUrl, getEnv } from "../env";
import { createNotionClient, decryptIntegrationToken, tokenAad } from "./client";
import { oauthStateSchema, parseBlockList, parseDataSource, parseDatabase, parseMe, parseOauthToken, type OAuthState } from "./types";

/* ------------------------------------------------------------------ URLs */

export class NotionConnectError extends Error {
  constructor(
    message: string,
    readonly code: "bad_url" | "bad_token" | "no_access" | "not_found" | "oauth" | "config",
  ) {
    super(message);
  }
}

/**
 * Pasted link or bare id → the Notion id. A database, a data source and a page all look the
 * same in a URL, so the kind is found out by asking the API (see discoverSource).
 */
export function parseNotionUrl(input: string): { id: string } {
  const trimmed = (input ?? "").trim();
  if (!trimmed) throw new NotionConnectError("Paste the link to your Notion database.", "bad_url");
  if (/^https?:\/\//i.test(trimmed)) {
    let host: string;
    try {
      host = new URL(trimmed).hostname;
    } catch {
      throw new NotionConnectError("That does not look like a link.", "bad_url");
    }
    if (!/(^|\.)notion\.(so|site)$/i.test(host) && !/(^|\.)notion\.com$/i.test(host)) {
      throw new NotionConnectError("That link is not from Notion (notion.so, notion.site).", "bad_url");
    }
  }
  const id = extractNotionId(trimmed);
  if (!id) throw new NotionConnectError("Could not find a Notion id in that link. Copy the link from the database's Share menu.", "bad_url");
  return { id };
}

/* -------------------------------------------------------------- discovery */

export interface DiscoveredSource {
  kind: "database" | "data_source" | "page";
  title: string;
  databaseId: string | null;
  /** Rows live in data sources. One entry usually; several when the database has multiple sources. */
  dataSources: { id: string; name: string; databaseId: string | null; databaseTitle: string | null }[];
}

const titleOf = (t: unknown): string =>
  typeof t === "string" ? t : Array.isArray(t) ? (t as { plain_text?: string }[]).map((x) => x.plain_text ?? "").join("").trim() : "";

function mapError(e: unknown): never {
  if (isNotionClientError(e)) {
    const code = (e as { code?: string }).code;
    if (code === APIErrorCode.Unauthorized) throw new NotionConnectError("Notion rejected the token. Check that you copied the whole secret.", "bad_token");
    if (code === APIErrorCode.RestrictedResource) throw new NotionConnectError("The integration cannot open that page. Share it with the integration in Notion (Connections menu).", "no_access");
    if (code === APIErrorCode.ObjectNotFound) throw new NotionConnectError("Notion cannot find that link, or it is not shared with the integration. In Notion: open the database, then ... > Connections > add your integration.", "not_found");
  }
  throw e;
}

const NOT_A_DATABASE = new Set<string>([APIErrorCode.ObjectNotFound, APIErrorCode.ValidationError, "invalid_request_url"]);
const isNotADatabase = (e: unknown) => isNotionClientError(e) && NOT_A_DATABASE.has((e as { code?: string }).code ?? "");

async function databaseSources(client: Client, databaseId: string): Promise<{ title: string; sources: DiscoveredSource["dataSources"] }> {
  const db = parseDatabase(await client.databases.retrieve({ database_id: databaseId }));
  const title = titleOf(db.title) || "Untitled database";
  return {
    title,
    sources: db.data_sources.map((s) => ({ id: s.id, name: s.name || title, databaseId, databaseTitle: title })),
  };
}

/**
 * Database URL → its data_sources; data source URL → itself; page URL → the child databases
 * on that page (each with its data sources). 2025-09-03+: databases are containers.
 */
export async function discoverSource(client: Client, id: string): Promise<DiscoveredSource> {
  try {
    const { title, sources } = await databaseSources(client, id);
    return { kind: "database", title, databaseId: id, dataSources: sources };
  } catch (e) {
    if (!isNotADatabase(e)) mapError(e);
  }
  try {
    const ds = parseDataSource(await client.dataSources.retrieve({ data_source_id: id }));
    const title = titleOf(ds.title) || "Untitled data source";
    return {
      kind: "data_source",
      title,
      databaseId: ds.parent?.database_id ?? null,
      dataSources: [{ id, name: title, databaseId: ds.parent?.database_id ?? null, databaseTitle: null }],
    };
  } catch (e) {
    if (!isNotADatabase(e)) mapError(e);
  }
  try {
    await client.pages.retrieve({ page_id: id, filter_properties: ["title"] } as never);
    const children: { id: string; title: string }[] = [];
    let cursor: string | undefined;
    do {
      const res = parseBlockList(await client.blocks.children.list({ block_id: id, start_cursor: cursor, page_size: 100 }));
      for (const b of res.results) if (b.type === "child_database") children.push({ id: b.id, title: b.child_database?.title ?? "Untitled database" });
      cursor = res.next_cursor ?? undefined;
    } while (cursor && children.length < 20);
    const dataSources: DiscoveredSource["dataSources"] = [];
    for (const c of children.slice(0, 20)) {
      try {
        const { title, sources } = await databaseSources(client, c.id);
        for (const s of sources) dataSources.push({ ...s, name: sources.length > 1 ? `${title}: ${s.name}` : title });
      } catch {
        // A child database the integration cannot read is simply not offered.
      }
    }
    if (!dataSources.length) {
      throw new NotionConnectError("That page has no databases the integration can read. Share the database itself with the integration.", "no_access");
    }
    return { kind: "page", title: "Page", databaseId: null, dataSources };
  } catch (e) {
    if (e instanceof NotionConnectError) throw e;
    mapError(e);
  }
}

/* ---------------------------------------------------------------- connect */

export interface ConnectInput {
  workspaceId: string;
  token: string;
  url: string;
  userId?: string | null;
  /** OAuth only. */
  refreshToken?: string | null;
  authType?: "internal_token" | "oauth";
  /** Test seam. */
  client?: Client;
}

export interface ConnectResult {
  integrationId: string;
  kind: DiscoveredSource["kind"];
  title: string;
  databaseId: string | null;
  dataSources: DiscoveredSource["dataSources"];
}

const connectInput = z.object({ token: z.string().min(10, "The token is too short."), url: z.string().min(1) });

/**
 * Validates the token against the pasted link, stores it encrypted on `integrations`
 * (AES-256-GCM, bound to the row id) and returns what was found. The token is never
 * returned. The notion_connections row is created later, by the mapping step, because it
 * belongs to a project.
 */
export async function connectWithToken(tx: Tx, input: ConnectInput): Promise<ConnectResult> {
  const { token, url } = connectInput.parse({ token: input.token, url: input.url });
  const { id } = parseNotionUrl(url);
  const client = input.client ?? createNotionClient({ token });

  let notionWorkspaceId: string | null = null;
  let notionWorkspaceName: string | null = null;
  try {
    const me = parseMe(await client.users.me({}));
    notionWorkspaceId = me.bot?.workspace_id ?? null;
    notionWorkspaceName = me.bot?.workspace_name ?? null;
  } catch (e) {
    mapError(e);
  }
  const found = await discoverSource(client, id);

  const authType = input.authType ?? "internal_token";
  const [existing] = notionWorkspaceId
    ? await tx
        .select()
        .from(integrations)
        .where(
          and(
            eq(integrations.workspaceId, input.workspaceId),
            eq(integrations.provider, "notion"),
            eq(integrations.externalWorkspaceId, notionWorkspaceId),
            eq(integrations.authType, authType),
          ),
        )
        .limit(1)
    : [];
  const integrationId = existing?.id ?? randomUUID();
  const aad = { aad: tokenAad(integrationId) };
  const config = { sourceUrl: url.trim(), databaseId: found.databaseId, kind: found.kind, dataSources: found.dataSources };
  const values = {
    displayName: notionWorkspaceName ?? found.title,
    externalWorkspaceId: notionWorkspaceId,
    encryptedAccessToken: encrypt(token, aad),
    encryptedRefreshToken: input.refreshToken ? encrypt(input.refreshToken, aad) : null,
    config,
    status: "active",
    updatedAt: new Date(),
  };
  if (existing) {
    await tx.update(integrations).set(values).where(eq(integrations.id, integrationId));
  } else {
    await tx.insert(integrations).values({
      ...values,
      id: integrationId,
      workspaceId: input.workspaceId,
      provider: "notion",
      authType,
      createdByUserId: input.userId ?? null,
    });
  }
  return { integrationId, kind: found.kind, title: found.title, databaseId: found.databaseId, dataSources: found.dataSources };
}

/** A client for a stored integration (decrypts the token in memory only). */
export async function clientForIntegration(tx: Tx, integrationId: string, extra: { fetch?: typeof fetch; client?: Client } = {}) {
  const [row] = await tx.select().from(integrations).where(eq(integrations.id, integrationId));
  if (!row || row.provider !== "notion" || row.status !== "active") {
    throw new NotionConnectError("That Notion connection is gone or disconnected.", "not_found");
  }
  const client = extra.client ?? createNotionClient({ token: decryptIntegrationToken(row), connectionKey: `integration:${row.id}`, fetch: extra.fetch });
  return { client, integration: row };
}

/* ------------------------------------------------------------------ OAuth */

export const OAUTH_COOKIE = "notion_oauth_nonce";
const STATE_TTL_MS = 10 * 60_000;

const stateKey = () => Buffer.from(getEnv().BETTER_AUTH_SECRET, "utf8");
const sign = (payload: string) => createHmac("sha256", stateKey()).update(payload).digest("base64url");

// OAuthState (types.ts): w = reckon workspace, u = reckon user, url = the database link the user
// pasted, n = nonce (also set as an httpOnly cookie, single use), exp = expiry.

export function oauthRedirectUri(): string {
  return `${appUrl().replace(/\/$/, "")}/api/notion/oauth/callback`;
}

export function oauthConfigured(): boolean {
  const e = getEnv();
  return Boolean(e.NOTION_OAUTH_CLIENT_ID && e.NOTION_OAUTH_CLIENT_SECRET);
}

/** Authorize URL plus the nonce the caller must set as an httpOnly cookie. */
export function oauthStart(input: { workspaceId: string; userId: string; url: string }, now = Date.now()) {
  const env = getEnv();
  if (!env.NOTION_OAUTH_CLIENT_ID || !env.NOTION_OAUTH_CLIENT_SECRET) {
    throw new NotionConnectError("Notion OAuth is not configured. Set NOTION_OAUTH_CLIENT_ID and NOTION_OAUTH_CLIENT_SECRET, or paste an internal integration token.", "config");
  }
  parseNotionUrl(input.url);
  const nonce = randomUUID();
  const body = Buffer.from(JSON.stringify({ w: input.workspaceId, u: input.userId, url: input.url, n: nonce, exp: now + STATE_TTL_MS } satisfies OAuthState)).toString("base64url");
  const state = `${body}.${sign(body)}`;
  const authorizeUrl = new URL("https://api.notion.com/v1/oauth/authorize");
  authorizeUrl.searchParams.set("client_id", env.NOTION_OAUTH_CLIENT_ID);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("owner", "user");
  authorizeUrl.searchParams.set("redirect_uri", oauthRedirectUri());
  authorizeUrl.searchParams.set("state", state);
  return { authorizeUrl: authorizeUrl.toString(), nonce };
}

export function verifyOAuthState(state: string | null, cookieNonce: string | undefined, now = Date.now()): OAuthState {
  const bad = () => new NotionConnectError("The Notion sign-in link is invalid or expired. Start again.", "oauth");
  if (!state || !cookieNonce) throw bad();
  const [body, mac] = state.split(".");
  if (!body || !mac) throw bad();
  const expected = Buffer.from(sign(body));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw bad();
  let parsed: OAuthState;
  try {
    parsed = oauthStateSchema.parse(JSON.parse(Buffer.from(body, "base64url").toString("utf8")));
  } catch {
    throw bad();
  }
  if (parsed.exp < now || parsed.n !== cookieNonce) throw bad();
  return parsed;
}

/**
 * Exchanges the code at https://api.notion.com/v1/oauth/token (Basic auth with the client id
 * and secret, done by the SDK) and stores the result like an internal token. The caller has
 * already run verifyOAuthState and checked state.u against the signed-in user.
 * Not exercised against live Notion.
 */
export async function oauthCallback(
  tx: Tx,
  input: { code: string; state: OAuthState; fetch?: typeof fetch },
): Promise<ConnectResult> {
  const env = getEnv();
  if (!env.NOTION_OAUTH_CLIENT_ID || !env.NOTION_OAUTH_CLIENT_SECRET) throw new NotionConnectError("Notion OAuth is not configured.", "config");
  const bare = createNotionClient({ token: "", fetch: input.fetch, retry: false });
  let tokens: { access_token: string; refresh_token?: string | null };
  try {
    tokens = parseOauthToken(await bare.oauth.token({
      client_id: env.NOTION_OAUTH_CLIENT_ID,
      client_secret: env.NOTION_OAUTH_CLIENT_SECRET,
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: oauthRedirectUri(),
    } as never));
  } catch {
    throw new NotionConnectError("Notion did not accept the sign-in. Start again.", "oauth");
  }
  return connectWithToken(tx, {
    workspaceId: input.state.w,
    userId: input.state.u,
    token: tokens.access_token,
    refreshToken: tokens.refresh_token,
    url: input.state.url,
    authType: "oauth",
    client: input.fetch ? createNotionClient({ token: tokens.access_token, fetch: input.fetch, retry: false }) : undefined,
  });
}
