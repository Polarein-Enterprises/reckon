/** The browser half the engine serves at /ui.js: Reckon draws its own parts into places another app gives it. Brings its own React. */
import { createElement, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { ReckonBadge, ReckonColumns, ReckonReport } from "../src/react/index";

const PARTS = { report: ReckonReport, badge: ReckonBadge, columns: ReckonColumns } as unknown as Record<string, ComponentType<object>>;

let styles: Promise<void> | null = null;
/** The stylesheet from the same address, once per page. Nothing is drawn before it is there. */
const withStyles = () =>
  (styles ??= new Promise<void>((done, failed) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = new URL("ui.css", import.meta.url).href;
    link.onload = () => done();
    link.onerror = () => {
      styles = null;
      link.remove();
      failed(new Error("Reckon's stylesheet could not be loaded."));
    };
    document.head.append(link);
  }));

export interface Mounted {
  update(props: object): void;
  unmount(): void;
}

/** Draws one part ("report", "badge" or "columns") into `el`. Props as in src/react/README.md. */
export async function mount(part: string, el: HTMLElement, props: object): Promise<Mounted> {
  const Part = Object.hasOwn(PARTS, part) ? PARTS[part] : undefined;
  if (!Part) throw new Error(`Reckon has no part named "${part}".`);
  await withStyles();
  const root = createRoot(el);
  root.render(createElement(Part, props));
  return { update: (next) => root.render(createElement(Part, next)), unmount: () => root.unmount() };
}
