import Link from "next/link";
import { Empty } from "@/components/app/Empty";
import { Button } from "@/components/ui/Button";

/**
 * Shown in place of a page the signed-in role may not open (for example team scores for a team lead).
 * Pages render it when `guardPage` reports `forbidden`; it replaces Next's experimental `forbidden()`.
 * It sits inside the app frame, so it has no logo or page shell of its own.
 */
export function ForbiddenScreen() {
  return (
    <Empty
      titleAs="h1"
      title="Your role cannot open this page"
      action={
        <Button asChild variant="primary">
          <Link href="/projects">Go to projects</Link>
        </Button>
      }
    >
      Ask a founder or admin if you need access. Nothing on this page was loaded.
    </Empty>
  );
}
