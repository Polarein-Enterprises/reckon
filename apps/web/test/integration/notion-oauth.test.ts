import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import * as s from "../../src/db/schema";
import { decrypt } from "../../src/server/crypto";
import { tokenAad } from "../../src/server/notion/client";
import { NotionConnectError, oauthCallback, oauthStart, verifyOAuthState } from "../../src/server/notion/connect";
import { createMockNotion } from "../support/notion-mock";
import { dbUrl, inWorkspace } from "../support/notion-harness";
import { closeDb, seedWorkspace } from "./helpers";

process.env.NOTION_OAUTH_CLIENT_ID = "client-id";
process.env.NOTION_OAUTH_CLIENT_SECRET = "client-secret";

afterAll(closeDb);

const input = { workspaceId: "0b0b0b0b-0000-4000-8000-000000000001", userId: "0b0b0b0b-0000-4000-8000-000000000002", url: dbUrl };

describe("oauth state", () => {
  it("builds the authorize URL with a signed state and a nonce for the cookie", () => {
    const { authorizeUrl, nonce } = oauthStart(input);
    const u = new URL(authorizeUrl);
    expect(u.origin + u.pathname).toBe("https://api.notion.com/v1/oauth/authorize");
    expect(u.searchParams.get("client_id")).toBe("client-id");
    expect(u.searchParams.get("redirect_uri")).toBe("http://localhost:3000/api/notion/oauth/callback");
    const st = verifyOAuthState(u.searchParams.get("state"), nonce);
    expect(st).toMatchObject({ w: input.workspaceId, u: input.userId, url: dbUrl });
  });

  it("rejects a tampered state, a different cookie nonce, an expired state and a missing cookie", () => {
    const { authorizeUrl, nonce } = oauthStart(input, Date.now());
    const state = new URL(authorizeUrl).searchParams.get("state")!;
    const [body, mac] = state.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), w: "other" })).toString("base64url");
    expect(() => verifyOAuthState(`${forged}.${mac}`, nonce)).toThrow(NotionConnectError);
    expect(() => verifyOAuthState(state, "another-nonce")).toThrow(NotionConnectError);
    expect(() => verifyOAuthState(state, undefined)).toThrow(NotionConnectError);
    expect(() => verifyOAuthState(state, nonce, Date.now() + 11 * 60_000)).toThrow(NotionConnectError);
  });
});

describe("oauth callback (mocked Notion)", () => {
  it("exchanges the code with Basic auth and stores both tokens encrypted", async () => {
    const A = await seedWorkspace("notion-oauth");
    const mock = createMockNotion();
    const state = verifyOAuthState(...(() => {
      const r = oauthStart({ workspaceId: A.workspaceId, userId: A.userId, url: dbUrl });
      return [new URL(r.authorizeUrl).searchParams.get("state"), r.nonce] as const;
    })());
    const r = await inWorkspace(A, (tx) => oauthCallback(tx, { code: "good-code", state, fetch: mock.fetch }));
    const [row] = await inWorkspace(A, (tx) => tx.select().from(s.integrations).where(eq(s.integrations.id, r.integrationId)));
    expect(row.authType).toBe("oauth");
    expect(decrypt(row.encryptedAccessToken!, { aad: tokenAad(row.id) })).toBe(mock.state.validToken);
    expect(decrypt(row.encryptedRefreshToken!, { aad: tokenAad(row.id) })).toBe("refresh_abc_123456");
    await expect(inWorkspace(A, (tx) => oauthCallback(tx, { code: "bad-code", state, fetch: mock.fetch }))).rejects.toThrow(/did not accept/);
  });
});
