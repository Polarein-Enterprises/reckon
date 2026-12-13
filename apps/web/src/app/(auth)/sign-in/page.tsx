import type { Metadata } from "next";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Logo } from "@/components/app/Logo";
import { Skeleton } from "@/components/ui/Skeleton";
import { getEnv } from "@/server/env";
import { getSession } from "@/server/session";
import { GoogleButton, SignInForm } from "./SignInForm";

export const metadata: Metadata = { title: "Sign in" };

/** Someone who is already signed in has no reason to be here. */
async function SignedInRedirect() {
  const session = await getSession();
  if (session) redirect("/projects");
  return null;
}

/** Read at request time so the page can stay static but still follow the server's configuration. */
async function GoogleSlot() {
  await connection();
  const env = getEnv();
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return null;
  return (
    <div className="flex flex-col gap-5">
      <p className="text-center text-sm text-ink-3" aria-hidden>
        or
      </p>
      <GoogleButton />
    </div>
  );
}

export default function SignInPage() {
  return (
    <>
      <Logo />
      <SignInForm />
      <Suspense fallback={<Skeleton className="h-px w-full" />}>
        <GoogleSlot />
        <SignedInRedirect />
      </Suspense>
    </>
  );
}
