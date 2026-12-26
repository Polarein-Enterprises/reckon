"use client";

import { useEffect, useId, useRef, useState } from "react";
import { sayWith, type Labels } from "./labels";
import { ReckonMark } from "./ReckonMark";
import { placeTip, useHover } from "./Tip";

/**
 * The logo for a page's heading. Hover or keyboard focus says what Reckon is; a click calls `onClick` (go to the
 * report). A finger has no hover, so a tap opens the text, and the text holds the way to the report.
 */
export function ReckonBadge({ onClick, labels, className = "" }: { onClick?: () => void; labels?: Labels; className?: string }) {
  const say = sayWith(labels);
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLSpanElement>(null);
  const touched = useRef(false);
  const [open, setOpen] = useState<false | "hover" | "tap">(false);
  const hover = useHover((o) => setOpen(o ? "hover" : false));
  useEffect(() => {
    if (open) return placeTip(btn.current, pop.current, () => setOpen(false));
  }, [open]);
  return (
    <span className={`rk-badge ${className}`}>
      <button
        ref={btn}
        type="button"
        aria-label={say("reckon")}
        aria-describedby={id}
        onPointerDown={(e) => void (touched.current = e.pointerType !== "mouse")}
        {...hover}
        onKeyDown={() => void (touched.current = false)}
        onFocus={() => !touched.current && setOpen("hover")}
        onBlur={(e) => !pop.current?.contains(e.relatedTarget as Node | null) && setOpen(false)}
        onClick={() => {
          if (touched.current || !onClick) return setOpen((o) => (o === "tap" ? false : "tap"));
          setOpen(false);
          onClick();
        }}
      >
        <ReckonMark size={20} />
      </button>
      <span ref={pop} popover="manual" className="rk-pop" {...hover}>
        <span id={id} role="tooltip">
          {say("about")}
        </span>
        {open === "tap" && onClick ? (
          <button type="button" className="rk-pop-go" onClick={() => (setOpen(false), onClick())}>
            {say("showReport")}
          </button>
        ) : null}
      </span>
    </span>
  );
}
