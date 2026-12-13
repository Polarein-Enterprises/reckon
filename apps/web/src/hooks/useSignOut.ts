"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";
import { authClient } from "@/lib/auth-client";

/** Ends the session, then goes to sign-in. */
export function useSignOut(): () => Promise<void> {
  const router = useRouter();
  return useCallback(async () => {
    await authClient.signOut();
    router.replace("/sign-in");
    router.refresh();
  }, [router]);
}
