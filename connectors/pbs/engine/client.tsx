"use client";

import { useEffect, useRef, useState, type ComponentType } from "react";
import { useTranslations } from "next-intl";
import type { MappingOverrides, Recognition, ReckonReport, SheetColumn } from "../contract";

/** Reckon's own parts, coloured by the --reckon-* variables in ../reckon.css. */
export type ReckonParts = {
  ReckonReport: ComponentType<{ report: ReckonReport; onOpenRow?: (rowId: string) => void; onCorrect?: () => void }>;
  ReckonBadge: ComponentType<{ onClick?: () => void }>;
  ReckonColumns: ComponentType<{ recognition: Recognition; columns: SheetColumn[]; overrides?: MappingOverrides; onChange: (overrides: MappingOverrides) => void }>;
};

type Mounted = { update(props: object): void; unmount(): void };
type Drawing = { mount(part: string, el: HTMLElement, props: object): Promise<Mounted> };

/** Where the browser finds the Reckon service. Its drawing code is loaded from there when a report shows; none is kept in PBS. */
const url = process.env.NEXT_PUBLIC_RECKON_ENGINE_URL?.replace(/\/$/, "");

function part<P extends object>(name: string) {
  return function ReckonPart(props: P) {
    const t = useTranslations("reckon");
    const host = useRef<HTMLSpanElement>(null);
    const mounted = useRef<Mounted>(null);
    const latest = useRef(props);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
      latest.current = props;
      mounted.current?.update(props);
    });
    useEffect(() => {
      const el = document.createElement("div"); // a fresh place each time: React's development mode mounts twice
      host.current?.append(el);
      let gone = false;
      (import(/* webpackIgnore: true */ /* turbopackIgnore: true */ `${url}/ui.js`) as Promise<Drawing>)
        .then((d) => d.mount(name, el, latest.current))
        .then((m) => {
          if (gone) return m.unmount();
          mounted.current = m;
          m.update(latest.current);
        })
        .catch(() => gone || setFailed(true));
      return () => {
        gone = true;
        const m = mounted.current;
        mounted.current = null;
        queueMicrotask(() => (m?.unmount(), el.remove()));
      };
    }, []);
    return failed ? (name === "badge" ? null : <p>{t("failed")}</p>) : <span ref={host} className="block" />;
  };
}

/** null while NEXT_PUBLIC_RECKON_ENGINE_URL is not set: then the "/" item, the block and the badge show nothing. */
export const reckonParts: ReckonParts | null = url ? { ReckonReport: part("report"), ReckonBadge: part("badge"), ReckonColumns: part("columns") } : null;
