"use client";

import { Popover as RP } from "radix-ui";
import { Popover } from "@/components/ui/Popover";
import { IconClose } from "@/components/ui/icons";
import type { SharedProjectView } from "@/server/services/shared-view";
import { humanizeDates } from "./format";

/** "How is this calculated?" in plain words, from the engine's own explanation strings. */
export function ShareExplain({ view: v }: { view: SharedProjectView }) {
  const e = v.explain;
  const h = (t: string) => humanizeDates(t, v.asOfDate);
  return (
    <Popover
      className="w-96"
      trigger={
        <button type="button" className="text-sm text-ink-2 underline decoration-line-strong decoration-1 underline-offset-4 hover:text-ink">
          How is this calculated?
        </button>
      }
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-base font-medium">How these numbers are worked out</p>
        <RP.Close aria-label="Close" className="-mt-1 -mr-1 inline-flex size-7 items-center justify-center rounded-sm text-ink-3 hover:text-ink">
          <IconClose size={14} />
        </RP.Close>
      </div>
      <div className="mt-3 flex flex-col gap-3 text-sm text-ink-2">
        <div>
          <p className="font-medium text-ink">Progress, {v.dial.text}</p>
          <p>{h(e.progressFormula)}</p>
          {e.progressNotes.map((n) => <p key={n} className="mt-1">{h(n)}</p>)}
        </div>
        <div>
          <p className="font-medium text-ink">Forecast</p>
          <p>{h(e.forecastSentence)}</p>
        </div>
        <div>
          <p className="font-medium text-ink">Health</p>
          <p>{h(e.healthSentence)}</p>
        </div>
        <p className="border-t border-line pt-2.5 text-xs text-ink-3">{h(e.asOfNote)}</p>
      </div>
    </Popover>
  );
}
