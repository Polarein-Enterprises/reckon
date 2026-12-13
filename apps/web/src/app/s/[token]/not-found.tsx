import { LogoMark } from "@/components/app/Logo";
import { Empty } from "@/components/app/Empty";

/** Same answer for unknown, revoked and expired links, so a link can't be probed. */
export default function ShareNotFound() {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[720px] flex-col justify-center gap-8 px-5 py-12">
      <LogoMark size={28} />
      <Empty titleAs="h1" title="This link doesn’t work">It may have been revoked or expired. Ask the person who sent it for a new link.</Empty>
    </main>
  );
}
