import Link from "next/link";
import { Button } from "@/components/ui/Button";

/** "Connect Notion" for the /projects/new header: opens the import wizard. */
export function ConnectNotionLink() {
  return (
    <Button asChild variant="secondary">
      <Link href="/projects/new/notion">Connect Notion</Link>
    </Button>
  );
}
