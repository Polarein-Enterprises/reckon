import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic auth redirect (Next docs: authentication -> "optimistic checks with proxy").
 * It only looks for the session cookie, so it is cheap and can be wrong (an expired or revoked
 * session still has a cookie). The real check is `requireWorkspace()` in `app/(app)/layout.tsx`.
 */
export function proxy(request: NextRequest) {
  if (!getSessionCookie(request)) {
    const url = new URL("/sign-in", request.url);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    "/projects/:path*",
    "/score/:path*",
    "/portfolio/:path*",
    "/workload/:path*",
    "/activity/:path*",
    "/settings/:path*",
  ],
};
