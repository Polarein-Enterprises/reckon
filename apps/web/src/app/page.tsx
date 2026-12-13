import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getSession } from "@/server/session";

/** Signed in -> projects, otherwise sign-in. The shell is empty; the decision streams in. */
async function Landing(): Promise<null> {
  const session = await getSession();
  redirect(session ? "/projects" : "/sign-in");
  return null;
}

export default function Home() {
  return (
    <Suspense fallback={null}>
      <Landing />
    </Suspense>
  );
}
