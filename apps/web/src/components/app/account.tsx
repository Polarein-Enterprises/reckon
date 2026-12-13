"use client";

import { createContext, use, type ReactNode } from "react";

/** Serialisable account info for the frame (see `getAccount` in server/session.ts). */
export interface AccountInfo {
  user: { id: string; name: string; email: string };
  workspace: { id: string; name: string; role: string; phase2?: boolean } | null;
}

const AccountContext = createContext<Promise<AccountInfo | null> | null>(null);

/** Receives the (unawaited) account promise from the server layout. */
export function AccountProvider({ account, children }: { account: Promise<AccountInfo | null>; children: ReactNode }) {
  return <AccountContext value={account}>{children}</AccountContext>;
}

/** Suspends until the account is known. Use only under a <Suspense> boundary. Null when signed out. */
export function useAccount(): AccountInfo | null {
  const p = use(AccountContext);
  if (!p) throw new Error("useAccount must be used inside <AccountProvider>");
  return use(p);
}
