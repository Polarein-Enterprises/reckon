import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/Button";
import { Empty } from "@/components/app/Empty";
import { IconPlus } from "@/components/ui/icons";

export const metadata: Metadata = { title: "Portfolio" };

export default function PortfolioPage() {
  return (
    <>
      <PageHeader title="Portfolio" />
      <Empty
        title="Nothing to compare yet"
        action={
          <Button asChild variant="primary">
            <Link href="/projects/new">
              <IconPlus size={16} />
              New project
            </Link>
          </Button>
        }
      >
        The portfolio puts every project&rsquo;s planned and forecast finish on one timeline. It appears once you have a project.
      </Empty>
    </>
  );
}
