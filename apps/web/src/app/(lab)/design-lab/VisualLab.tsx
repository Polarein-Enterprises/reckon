"use client";

import { useState, type CSSProperties } from "react";
import { Dial } from "@/components/dial/Dial";
import { Button, HealthChip, IconAtRisk, IconOffTrack, IconOnTrack, IconStale } from "@/components/ui";
import { ChangeTicker, Reveal, SectionIntro, StatBlock } from "@/components/visual";

/* Demo values only. */
const ROWS = [
  { name: "Checkout rebuild", health: "at-risk" as const, bp: 6240, text: "62%", planned: 70 },
  { name: "Mobile app v2", health: "on-track" as const, bp: 3800, text: "38%", planned: 35 },
  { name: "Data export", health: "off-track" as const, bp: 4100, text: "41%", planned: 60 },
];

const CHANGES = [
  { id: "1", icon: <IconAtRisk size={15} className="text-at-risk-ink" />, text: "Checkout rebuild moved to at risk", when: "2 h ago", href: "#visual" },
  { id: "2", icon: <IconOnTrack size={15} className="text-on-track-ink" />, text: "Mobile app v2: 6 tasks done", when: "Yesterday", href: "#visual" },
  { id: "3", icon: <IconOffTrack size={15} className="text-off-track-ink" />, text: "Data export forecast slipped 4 days", when: "Yesterday", href: "#visual" },
  { id: "4", icon: <IconStale size={15} className="text-stale-ink" />, text: "Billing migration has no change in 6 days", when: "Mon", href: "#visual" },
  { id: "5", text: "Website relaunch: Ravi logged a check-in", when: "Mon", href: "#visual" },
];

function Caption({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-ink-3">{children}</p>;
}

export function VisualLab() {
  const [replay, setReplay] = useState(0);
  return (
    <div className="flex flex-col gap-16">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Caption>Row entrance and press (MOTION_SPEC §3 enter, press): rows rise 12 px, 30 ms apart; pressing a row scales it to 0.99. Reduced motion: fade only, press dims.</Caption>
          <Button size="sm" onClick={() => setReplay((n) => n + 1)}>
            Replay
          </Button>
        </div>
        <ul key={replay} className="flex flex-col border-t border-line">
          {ROWS.map((r, i) => (
            <li key={r.name} className="enter border-b border-line" style={{ "--i": i } as CSSProperties}>
              <a href="#visual" className="press group grid grid-cols-[64px_minmax(0,1fr)] items-center gap-x-4 py-4 [--press-scale:0.99] min-[768px]:grid-cols-[88px_minmax(0,1fr)] min-[768px]:gap-x-6">
                <span className="min-[768px]:hidden">
                  <Dial bp={r.bp} text={r.text} planned={r.planned} health={r.health} size="card" px={64} />
                </span>
                <span className="hidden min-[768px]:block">
                  <Dial bp={r.bp} text={r.text} planned={r.planned} health={r.health} size="card" px={88} />
                </span>
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="link-slide self-start text-md font-medium text-ink">{r.name}</span>
                  <HealthChip health={r.health} size="sm" />
                </span>
              </a>
            </li>
          ))}
        </ul>
      </div>

      <Reveal className="flex flex-col gap-6">
        <Caption>Section intro: heading left, one or two lines right from 1024 px; stacked on phone. This block uses Reveal (fade and 8 px rise, once).</Caption>
        <SectionIntro
          title="Where every project will likely land"
          description="Each forecast comes from the project’s own pace over the last 60 working days. Ranges, not promises."
        />
      </Reveal>

      <Reveal className="flex flex-col gap-6">
        <Caption>Stat blocks: large light figure, label, italic forecast line.</Caption>
        <div className="grid grid-cols-2 gap-x-8 gap-y-8 min-[1024px]:grid-cols-4">
          <StatBlock label="Done" value="62" unit="%" />
          <StatBlock label="Behind plan" value="8" unit="points" />
          <StatBlock label="Likely finish" value="18–24 Dec" estimate forecast="70% chance by 12 Dec" className="col-span-2 min-[1024px]:col-span-1" />
          <StatBlock label="Active projects" value="7" forecast="2 at risk, 1 off track" />
        </div>
      </Reveal>

      <div className="flex flex-col gap-4">
        <Caption>What changed since your last visit: a slow ticker that pauses on hover, on focus and with its button. Reduced motion shows a static list.</Caption>
        <ChangeTicker items={CHANGES} />
      </div>
    </div>
  );
}
