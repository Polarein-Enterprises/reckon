import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/app/PageSkeleton";
import { PrdImport } from "@/components/prd/PrdImport";
import { withWorkspace } from "@/db/rls";
import { aiConfigFromEnv } from "@/server/prd/ai-plan";
import { ServiceError } from "@/server/result";
import { getPrdReview, getWorkspacePace, type PrdReviewDTO } from "@/server/services/prd-import";
import { requireWorkspace } from "@/server/session";

export const metadata: Metadata = { title: "Start from a PRD" };

/**
 * PRD import: upload -> streamed plan -> review -> create project. `?doc=<id>` reopens a document
 * and its saved draft, so a refresh keeps the review where it was.
 */
export default function PrdImportPage({ searchParams }: PageProps<"/projects/new/prd">) {
  return (
    <Suspense fallback={<PageSkeleton cards={1} />}>
      <PrdImportLoader searchParams={searchParams} />
    </Suspense>
  );
}

/** Reads the session, the document and the workspace pace; runs per request, under the page's Suspense. */
async function PrdImportLoader({ searchParams }: { searchParams: PageProps<"/projects/new/prd">["searchParams"] }) {
  const sp = await searchParams;
  const docId = typeof sp.doc === "string" ? sp.doc : null;
  const ctx = await requireWorkspace();
  const { review, pace } = await withWorkspace(
    ctx,
    async (tx) => {
      let review: PrdReviewDTO | null = null;
      if (docId) {
        try {
          review = await getPrdReview(tx, ctx, docId);
        } catch (err) {
          if (!(err instanceof ServiceError)) throw err;
        }
      }
      return { review, pace: await getWorkspacePace(tx, ctx) };
    },
    { readOnly: true },
  );
  if (review?.document.projectId) redirect(`/projects/${review.document.projectId}`);
  const ai = aiConfigFromEnv();
  return (
    <PrdImport
      key={review?.document.id ?? "new"}
      review={review}
      missingDoc={docId !== null && review === null}
      ai={{ enabled: ai.enabled, model: ai.config.model }}
      pace={pace.pace}
      calendar={{ working_weekdays: pace.calendar.working_weekdays, holidays: pace.calendar.holidays, today: pace.calendar.today }}
    />
  );
}
