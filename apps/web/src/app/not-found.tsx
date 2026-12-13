import Link from "next/link";
import { LogoMark } from "@/components/app/Logo";
import { Button } from "@/components/ui/Button";
import { Empty } from "@/components/app/Empty";

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col justify-center gap-8 px-5 py-12">
      <LogoMark size={32} />
      <Empty
        titleAs="h1"
        title="We can’t find that page"
        action={
          <Button asChild variant="primary">
            <Link href="/projects">Go to projects</Link>
          </Button>
        }
      >
        The link may be old, or the project may have been deleted or unshared. Check the address, or head back to your projects.
      </Empty>
    </main>
  );
}
