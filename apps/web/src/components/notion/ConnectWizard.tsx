"use client";

import { AnimatePresence, motion } from "motion/react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMotionTokens } from "@/lib/motion";
import type { ConnectResult } from "@/server/notion/connect";
import { ConnectStep } from "./ConnectStep";
import { ImportStep } from "./ImportStep";
import { MappingStep, type MappingState } from "./MappingStep";
import { Steps, type WizardStep } from "./Steps";

export interface WizardSource {
  integrationId: string;
  title: string;
  dataSources: { id: string; name: string }[];
}

/** Keeps the step and the connection in the address, so a refresh or the OAuth return lands in place. */
function writeUrl(step: WizardStep, src: WizardSource | null, dataSourceId: string | null) {
  const q = new URLSearchParams();
  if (step !== "connect" && src) {
    q.set("step", step === "import" ? "mapping" : step);
    q.set("integration", src.integrationId);
    if (dataSourceId) q.set("source", dataSourceId);
  }
  const qs = q.toString();
  window.history.replaceState(null, "", `/projects/new/notion${qs ? `?${qs}` : ""}`);
}

/**
 * Connect → map → import. The connection (token checked and stored encrypted) happens in step 1,
 * the project is only created in step 3. The import is not kept in the URL: it is a button, not a
 * place.
 */
export function ConnectWizard({
  oauthEnabled,
  serverToken,
  initialSource,
  initialDataSourceId,
  initialError,
}: {
  oauthEnabled: boolean;
  serverToken: boolean;
  initialSource: WizardSource | null;
  initialDataSourceId: string | null;
  initialError: string | null;
}) {
  const router = useRouter();
  const t = useMotionTokens();
  const [source, setSource] = useState<WizardSource | null>(initialSource);
  const [step, setStep] = useState<WizardStep>(initialSource ? "mapping" : "connect");
  const [dataSourceId, setDataSourceId] = useState<string | null>(
    initialSource ? (initialSource.dataSources.find((d) => d.id === initialDataSourceId)?.id ?? initialSource.dataSources[0]?.id ?? null) : null,
  );
  const [mapping, setMapping] = useState<MappingState | null>(null);

  const go = (next: WizardStep, src = source, ds = dataSourceId) => {
    setStep(next);
    writeUrl(next, src, ds);
    window.scrollTo({ top: 0 });
  };

  const onConnected = (r: ConnectResult) => {
    const src: WizardSource = {
      integrationId: r.integrationId,
      title: r.title,
      dataSources: r.dataSources.map((d) => ({ id: d.id, name: d.name })),
    };
    const ds = src.dataSources[0]?.id ?? null;
    setSource(src);
    setDataSourceId(ds);
    setMapping(null);
    go("mapping", src, ds);
  };

  const sourceName = source?.dataSources.find((d) => d.id === dataSourceId)?.name ?? source?.title ?? "Notion project";

  return (
    <div className="flex flex-col gap-8">
      <Steps current={step} />
      {step !== "connect" && source ? (
        <p className="-mt-3 text-sm text-ink-2" data-testid="connected-source">
          Connected to <span className="font-medium text-ink">{sourceName}</span>.{" "}
          <button type="button" className="text-ink-2 underline decoration-line-strong underline-offset-4 hover:text-ink hover:decoration-ink-3" onClick={() => go("connect")}>
            Use a different link
          </button>
        </p>
      ) : null}
      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={step} initial={t.presets.enter.initial} animate={t.presets.enter.animate} exit={{ opacity: 0 }} transition={t.transition.stagger}>
          {step === "connect" ? (
            <ConnectStep oauthEnabled={oauthEnabled} serverToken={serverToken} initialError={initialError} onConnected={onConnected} />
          ) : null}
          {step === "mapping" && source && dataSourceId ? (
            <MappingStep
              key={dataSourceId}
              integrationId={source.integrationId}
              dataSources={source.dataSources}
              dataSourceId={dataSourceId}
              initial={mapping}
              onSourceChange={(id) => {
                setDataSourceId(id);
                setMapping(null);
                writeUrl("mapping", source, id);
              }}
              onBack={() => go("connect")}
              onContinue={(s) => {
                setMapping(s);
                go("import");
              }}
            />
          ) : null}
          {step === "mapping" && source && !dataSourceId ? (
            <p role="alert" className="text-sm text-off-track-ink">
              Notion found no tables at that link that the integration can read. Share the database itself with the integration and try again.
            </p>
          ) : null}
          {step === "import" && source && mapping ? (
            <ImportStep
              integrationId={source.integrationId}
              defaultName={sourceName}
              state={mapping}
              onBack={() => go("mapping")}
              onImported={(r) => router.push(`/projects/${r.projectId}`)}
            />
          ) : null}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
