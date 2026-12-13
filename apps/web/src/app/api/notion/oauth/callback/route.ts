import { NextResponse, type NextRequest } from "next/server";
import { withWorkspace } from "@/db/rls";
import { appUrl } from "@/server/env";
import { log } from "@/server/log";
import { NotionConnectError, OAUTH_COOKIE, oauthCallback, verifyOAuthState } from "@/server/notion/connect";
import { getWorkspaceAccess } from "@/server/session";

/** Same rule as the Notion server actions (src/server/actions/notion.ts). */
const MANAGE_ROLES: ReadonlySet<string> = new Set(["founder", "admin"]);

/** The connect wizard (RF10). It reads `step`, `integration` and `error` from the query. */
const WIZARD_PATH = "/projects/new/notion";

/**
 * Error codes the wizard turns into plain sentences (components/notion/copy.ts). Codes, not
 * messages, so nobody can put their own text on our page through this URL.
 */
export type OAuthErrorCode = "denied" | "expired" | "wrong_user" | "forbidden" | "no_access" | "not_configured" | "failed";

function back(req: NextRequest, params: Record<string, string>) {
  const url = new URL(WIZARD_PATH, appUrl());
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = NextResponse.redirect(url);
  res.cookies.delete({ name: OAUTH_COOKIE, path: "/api/notion/oauth" });
  return res;
}

/** GET /api/notion/oauth/callback?code&state. Reads the session and the cookie, so it is always dynamic. */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  if (q.get("error")) return back(req, { error: q.get("error") === "access_denied" ? "denied" : "failed" });
  try {
    const access = await getWorkspaceAccess();
    if (!access) return NextResponse.redirect(new URL("/sign-in", appUrl()));
    const state = verifyOAuthState(q.get("state"), req.cookies.get(OAUTH_COOKIE)?.value);
    if (state.u !== access.userId) return back(req, { error: "wrong_user" satisfies OAuthErrorCode });
    // The state was signed when an admin started; check again now (a role can change in 10 minutes).
    if (state.w !== access.workspaceId || !MANAGE_ROLES.has(access.role)) return back(req, { error: "forbidden" satisfies OAuthErrorCode });
    const code = q.get("code");
    if (!code) return back(req, { error: "failed" satisfies OAuthErrorCode });
    const result = await withWorkspace({ workspaceId: state.w, userId: state.u }, (tx) => oauthCallback(tx, { code, state }));
    return back(req, { step: "mapping", integration: result.integrationId });
  } catch (e) {
    if (e instanceof NotionConnectError) {
      // verifyOAuthState throws "oauth" for a bad, expired or replayed state (the cookie is single use).
      const code: OAuthErrorCode =
        e.code === "oauth" ? "expired" : e.code === "config" ? "not_configured" : e.code === "no_access" || e.code === "not_found" ? "no_access" : "failed";
      return back(req, { error: code });
    }
    log.error("notion oauth callback failed", { err: e });
    return back(req, { error: "failed" satisfies OAuthErrorCode });
  }
}
