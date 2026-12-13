"use client";

import { emailOTPClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

/**
 * Browser-side Better Auth client. The base URL is the current origin, so it works the same
 * on localhost, previews and production. Server-side session reads use `src/server/session.ts`.
 */
export const authClient = createAuthClient({
  plugins: [emailOTPClient()],
});
