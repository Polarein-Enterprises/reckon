"use client";

/**
 * Motion lab: every motion token, played by motion/react, sampled every
 * frame and compared with the closed-form spring in src/lib/motion.ts.
 * Internal tool. Readouts are exposed as data-result JSON for Playwright.
 */
import {
  animate,
  motion,
  MotionConfig,
  preloadFeatures,
  useMotionValue,
  useTransform,
  type AnimationPlaybackControlsWithThen,
  type MotionValue,
} from "motion/react";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  dampingRatio,
  finishTime,
  motionClasses,
  omega0,
  peakOvershoot,
  peakVelocity,
  restTime,
  settleTime,
  springResponse,
  springs,
  useMotionTokens,
  type MotionClass,
} from "@/lib/motion";

/* ---------------------------------------------------------------- */
/* Measurement                                                       */
/* ---------------------------------------------------------------- */

interface Sample {
  /** Animation clock (ms since this animation started), as Motion evaluated the spring. */
  anim: number;
  /** Wall clock (ms since the button was pressed). */
  wall: number;
  x: number;
  v: number;
}

interface Result {
  token: MotionClass;
  mode: "replay" | "interrupt";
  frames: number;
  /** Settle to threshold, measured on Motion's animation clock (frame-quantised), ms. */
  settleAnim: number | null;
  /** Same on the wall clock, including start latency, ms. */
  settleWall: number | null;
  /** When Motion reported the animation finished (rest check passed), ms wall clock. */
  doneWall: number | null;
  peakVelocity: number;
  overshoot: number;
  /** max |x_measured − x_closed_form(t)| over samples, in value units. */
  maxModelError: number;
  analytic: { settle: number; rest: number; finish: number; peakVelocity: number; overshoot: number };
  interrupt?: {
    at: number;
    vBefore: number;
    /** Motion's getVelocity() on the first frame after the retarget (a backward difference). */
    vAfter: number;
    /** The same backward difference computed from the closed form with v0 = vBefore. */
    vAfterModel: number;
    x: number;
    analyticSettle: number;
  };
}

/** First sample time after which every later sample is within the threshold. */
function settleFrom(samples: Sample[], target: number, threshold: number, key: "anim" | "wall") {
  let lastOut = -1;
  samples.forEach((s, i) => {
    if (Math.abs(s.x - target) > threshold) lastOut = i;
  });
  if (lastOut === samples.length - 1) return null;
  return samples[lastOut + 1][key];
}

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

function useMeasuredSpring(token: MotionClass, from: number, to: number) {
  const spec = motionClasses[token];
  const mv = useMotionValue(from);
  const ctl = useRef<AnimationPlaybackControlsWithThen | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [running, setRunning] = useState(false);

  const run = useCallback(
    (mode: "replay" | "interrupt") => {
      ctl.current?.stop();
      mv.jump(from);
      const transition = springs[token];
      const samples: Sample[] = [];
      const t0 = performance.now();
      let segmentStart = 0; // index of first sample of the current segment
      let target = to;
      let interrupt: Result["interrupt"];
      let doneWall: number | null = null;
      setRunning(true);
      setResult(null);

      const start = (dest: number) => {
        const c = animate(mv, dest, transition);
        ctl.current = c;
        void c.then(() => {
          if (ctl.current !== c) return;
          doneWall = performance.now() - t0;
          // Give Motion one more frame to emit its final snapped value.
          requestAnimationFrame(() => finish());
        });
        return c;
      };

      const unsubscribe = mv.on("change", (x) => {
        const c = ctl.current;
        const anim = c ? c.time * 1000 : 0;
        const wall = performance.now() - t0;
        const v = mv.getVelocity();
        samples.push({ anim, wall, x, v });
        if (mode === "interrupt" && !interrupt && Math.abs(x - from) >= Math.abs(to - from) / 2) {
          // Retarget back to the start halfway through. Motion reads the value's
          // current velocity and starts the new spring from it.
          const vNow = v;
          target = from;
          // Analytic settle from this state: displacement x − target, velocity vNow.
          interrupt = {
            at: wall,
            vBefore: vNow,
            vAfter: NaN,
            vAfterModel: NaN,
            x,
            analyticSettle: settleTime(spec.params, x - from, spec.threshold, vNow) * 1000,
          };
          segmentStart = samples.length;
          start(from);
        } else if (interrupt && Number.isNaN(interrupt.vAfter) && samples.length > segmentStart) {
          interrupt.vAfter = v;
          const t1 = anim / 1000;
          if (t1 > 0) {
            const x1 = springResponse(spec.params, interrupt.x - from, interrupt.vBefore, t1).x + from;
            interrupt.vAfterModel = (x1 - interrupt.x) / t1;
          }
        }
      });

      const finish = () => {
        unsubscribe();
        setRunning(false);
        const seg = samples.slice(segmentStart);
        const x0 = mode === "interrupt" && interrupt ? interrupt.x : from;
        const v0 = mode === "interrupt" && interrupt ? interrupt.vBefore : 0;
        const travel = x0 - target;
        // Compare every sample with the closed form evaluated at Motion's own clock.
        // The last sample is Motion's snap to the target (≤ restDelta away), so it is left out.
        let maxModelError = 0;
        for (const s of seg.slice(0, -1)) {
          const model = target + springResponse(spec.params, travel, v0, s.anim / 1000).x;
          maxModelError = Math.max(maxModelError, Math.abs(model - s.x));
        }
        const dir = Math.sign(target - x0) || 1;
        const overshoot = Math.max(0, ...seg.map((s) => (s.x - target) * dir)) / Math.abs(travel || 1);
        const settleWall = settleFrom(seg, target, spec.threshold, "wall");
        setResult({
          token,
          mode,
          frames: samples.length,
          settleAnim: settleFrom(seg, target, spec.threshold, "anim"),
          settleWall: settleWall !== null && interrupt ? settleWall - interrupt.at : settleWall,
          doneWall: doneWall !== null && interrupt ? doneWall - interrupt.at : doneWall,
          peakVelocity: Math.max(...seg.map((s) => Math.abs(s.v))),
          overshoot,
          maxModelError,
          analytic: {
            settle: settleTime(spec.params, travel, spec.threshold, v0) * 1000,
            rest: restTime(spec.params, travel, spec.restDelta, spec.restSpeed, v0) * 1000,
            finish: finishTime(spec.params, travel, spec.restDelta, spec.restSpeed, v0) * 1000,
            peakVelocity: peakVelocity(spec.params, travel, v0),
            overshoot: mode === "replay" ? peakOvershoot(spec.params) : NaN,
          },
          interrupt,
        });
      };

      start(to);
    },
    [from, to, mv, spec, token],
  );

  useEffect(() => () => ctl.current?.stop(), []);
  return { mv, run, result, running };
}

/* ---------------------------------------------------------------- */
/* Demo elements                                                     */
/* ---------------------------------------------------------------- */

const RING_R = 120;
const RING_C = 2 * Math.PI * RING_R; // 754 px, the detail-header dial

function DialDemo({ mv }: { mv: MotionValue<number> }) {
  const offset = useTransform(mv, (p) => RING_C * (1 - p));
  const label = useTransform(mv, (p) => `${Math.round(p * 100)}`);
  return (
    <svg width={140} height={140} viewBox="0 0 280 280" role="img" aria-label="Dial demo">
      <circle cx={140} cy={140} r={RING_R} fill="none" stroke="var(--lab-line)" strokeWidth={16} />
      <motion.circle
        cx={140}
        cy={140}
        r={RING_R}
        fill="none"
        stroke="var(--lab-accent)"
        strokeWidth={16}
        strokeLinecap="round"
        strokeDasharray={RING_C}
        style={{ strokeDashoffset: offset, rotate: -90, transformOrigin: "50% 50%" }}
      />
      <motion.text x={140} y={152} textAnchor="middle" fontSize={40} fill="var(--lab-fg)">
        {label}
      </motion.text>
    </svg>
  );
}

function TickerDemo({ mv }: { mv: MotionValue<number> }) {
  const text = useTransform(mv, (v) => `${Math.round(v)}%`);
  return (
    <motion.span style={{ fontSize: 40, fontVariantNumeric: "tabular-nums", minWidth: "4ch", display: "inline-block" }}>
      {text}
    </motion.span>
  );
}

function TranslateDemo({ mv, axis, track }: { mv: MotionValue<number>; axis: "x" | "y"; track: number }) {
  const style: CSSProperties =
    axis === "x"
      ? { position: "relative", width: track + 40, height: 40 }
      : { position: "relative", width: 40, height: track + 40 };
  return (
    <div style={{ ...style, background: "var(--lab-track)", borderRadius: 8 }}>
      <motion.div
        style={{
          [axis]: mv,
          width: 40,
          height: 40,
          borderRadius: 8,
          background: "var(--lab-accent)",
          position: "absolute",
          top: 0,
          left: 0,
        }}
      />
    </div>
  );
}

interface RowDef {
  token: MotionClass;
  from: number;
  to: number;
  demo: (mv: MotionValue<number>) => ReactNode;
}

const rows: RowDef[] = [
  { token: "dial", from: 0, to: 1, demo: (mv) => <DialDemo mv={mv} /> },
  { token: "ticker", from: 0, to: 62, demo: (mv) => <TickerDemo mv={mv} /> },
  { token: "micro", from: 0, to: 20, demo: (mv) => <TranslateDemo mv={mv} axis="x" track={20} /> },
  { token: "popover", from: 8, to: 0, demo: (mv) => <TranslateDemo mv={mv} axis="y" track={8} /> },
  { token: "list", from: 0, to: 96, demo: (mv) => <TranslateDemo mv={mv} axis="y" track={96} /> },
  { token: "drop", from: 0, to: 120, demo: (mv) => <TranslateDemo mv={mv} axis="x" track={120} /> },
  { token: "layout", from: 0, to: 600, demo: (mv) => <TranslateDemo mv={mv} axis="x" track={600} /> },
  { token: "stagger", from: 12, to: 0, demo: (mv) => <TranslateDemo mv={mv} axis="y" track={12} /> },
  { token: "toast", from: 64, to: 0, demo: (mv) => <TranslateDemo mv={mv} axis="y" track={64} /> },
];

function fmt(n: number | null | undefined, d = 1) {
  return n === null || n === undefined || Number.isNaN(n) ? "–" : String(round(n, d));
}

function TokenRow({ def }: { def: RowDef }) {
  const spec = motionClasses[def.token];
  const { mv, run, result, running } = useMeasuredSpring(def.token, def.from, def.to);
  const z = dampingRatio(spec.params);
  return (
    <section
      data-testid={`row-${def.token}`}
      data-result={result ? JSON.stringify(result) : ""}
      data-running={running ? "1" : "0"}
      style={{ borderTop: "1px solid var(--lab-line)", padding: "16px 0", display: "grid", gap: 8 }}
    >
      <header style={{ display: "flex", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>springs.{def.token}</h2>
        <span style={{ opacity: 0.7 }}>{spec.use}</span>
      </header>
      <p style={{ margin: 0, fontVariantNumeric: "tabular-nums" }}>
        m {spec.params.mass} · k {spec.params.stiffness} · c {spec.params.damping} · ζ {round(z, 3)} · ω0{" "}
        {round(omega0(spec.params), 2)} rad/s · travel {spec.travel} {spec.unit} · threshold {spec.threshold} · restDelta{" "}
        {spec.restDelta} · restSpeed {spec.restSpeed}
      </p>
      <div style={{ display: "flex", gap: 24, alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ minHeight: 48, display: "flex", alignItems: "center" }}>{def.demo(mv)}</div>
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" data-action="replay" onClick={() => run("replay")} style={buttonStyle}>
            Replay
          </button>
          <button type="button" data-action="interrupt" onClick={() => run("interrupt")} style={buttonStyle}>
            Interrupt mid-flight
          </button>
        </div>
      </div>
      {result && (
        <table style={{ borderCollapse: "collapse", fontVariantNumeric: "tabular-nums", fontSize: 14 }}>
          <thead>
            <tr>
              <th style={cell}>{result.mode === "interrupt" ? "After retarget" : "Replay"}</th>
              <th style={cell}>Analytic</th>
              <th style={cell}>Measured</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td style={cell}>Settle to threshold (ms)</td>
              <td style={cell}>{fmt(result.analytic.settle)}</td>
              <td style={cell}>
                {fmt(result.settleAnim)} anim clock · {fmt(result.settleWall)} wall clock
              </td>
            </tr>
            <tr>
              <td style={cell}>Motion finished promise (ms)</td>
              <td style={cell}>
                {fmt(result.analytic.finish)} (rest check first passes at {fmt(result.analytic.rest)})
              </td>
              <td style={cell}>{fmt(result.doneWall)} wall clock</td>
            </tr>
            <tr>
              <td style={cell}>Peak velocity ({spec.unit}/s)</td>
              <td style={cell}>{fmt(result.analytic.peakVelocity, 3)}</td>
              <td style={cell}>{fmt(result.peakVelocity, 3)}</td>
            </tr>
            {result.mode === "replay" && (
              <tr>
                <td style={cell}>Overshoot (% of travel)</td>
                <td style={cell}>{fmt(result.analytic.overshoot * 100, 2)}</td>
                <td style={cell}>{fmt(result.overshoot * 100, 2)}</td>
              </tr>
            )}
            {result.interrupt && (
              <tr>
                <td style={cell}>Velocity at retarget ({spec.unit}/s)</td>
                <td style={cell}>
                  {fmt(result.interrupt.vBefore, 3)} before; {fmt(result.interrupt.vAfterModel, 3)} expected first frame after
                </td>
                <td style={cell}>{fmt(result.interrupt.vAfter, 3)} first frame after</td>
              </tr>
            )}
            <tr>
              <td style={cell}>Max deviation from closed form</td>
              <td style={cell}>0</td>
              <td style={cell}>
                {result.maxModelError.toExponential(2)} {spec.unit} over {result.frames} frames
              </td>
            </tr>
          </tbody>
        </table>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------- */
/* Shared element (layoutId) and stress test                         */
/* ---------------------------------------------------------------- */

function LayoutIdDemo() {
  const [open, setOpen] = useState(false);
  const [log, setLog] = useState<string>("");
  const samplesRef = useRef<{ t: number; r: DOMRect }[]>([]);
  const t0 = useRef(0);
  const raf = useRef(0);

  const toggle = () => {
    // A local function declaration can schedule itself; the sampler runs until the box stops moving.
    function sample() {
      const el = document.querySelector<HTMLElement>("[data-lab-shared]");
      if (el) samplesRef.current.push({ t: performance.now() - t0.current, r: el.getBoundingClientRect() });
      const s = samplesRef.current;
      const n = s.length;
      const still =
        n > 10 &&
        [1, 2, 3, 4, 5].every(
          (i) => Math.abs(s[n - i].r.left - s[n - i - 1].r.left) < 0.01 && Math.abs(s[n - i].r.top - s[n - i - 1].r.top) < 0.01,
        );
      if (still || (n > 0 && s[n - 1].t > 3000)) {
        const end = s[n - 1].r;
        const dist = (r: DOMRect) =>
          Math.max(Math.abs(r.left - end.left), Math.abs(r.top - end.top), Math.abs(r.width - end.width), Math.abs(r.height - end.height));
        let lastOut = -1;
        s.forEach((x, i) => {
          if (dist(x.r) > 0.5) lastOut = i;
        });
        const travel = dist(s[0].r);
        const p = motionClasses.layout.params;
        const res = {
          travel: round(travel, 1),
          settle: lastOut >= 0 && lastOut + 1 < n ? round(s[lastOut + 1].t, 1) : null,
          analyticSettle: round(settleTime(p, travel, 0.5) * 1000, 1),
          frames: n,
        };
        setLog(JSON.stringify(res));
        return;
      }
      raf.current = requestAnimationFrame(sample);
    }
    cancelAnimationFrame(raf.current);
    samplesRef.current = [];
    t0.current = performance.now();
    setOpen((o) => !o);
    raf.current = requestAnimationFrame(sample);
  };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const box = (big: boolean) => (
    <motion.div
      layoutId="lab-shared"
      data-lab-shared
      transition={{ layout: springs.layout }}
      style={{
        width: big ? 240 : 64,
        height: big ? 240 : 64,
        borderRadius: big ? 120 : 32,
        background: "var(--lab-accent)",
      }}
    />
  );

  return (
    <section data-testid="row-layoutid" data-result={log} style={{ borderTop: "1px solid var(--lab-line)", padding: "16px 0" }}>
      <h2 style={{ margin: 0, fontSize: 18 }}>layoutId: dial card → detail header (springs.layout)</h2>
      <button type="button" data-action="toggle" onClick={toggle} style={{ ...buttonStyle, margin: "8px 0" }}>
        {open ? "Back to dashboard" : "Open detail"}
      </button>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 24, minHeight: 260 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 64px)", gap: 12, alignContent: "end" }}>
          {[0, 1, 2].map((i) => (
            <div key={i} style={{ width: 64, height: 64, borderRadius: 32, background: "var(--lab-track)" }} />
          ))}
          {!open && box(false)}
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end" }}>{open && box(true)}</div>
      </div>
      <pre style={{ fontSize: 13 }}>{log}</pre>
    </section>
  );
}

/** Twelve dials animating together, as on a dashboard, for frame-budget checks. */
function DialGrid() {
  const [gen, setGen] = useState(0);
  return (
    <section data-testid="row-dialgrid" style={{ borderTop: "1px solid var(--lab-line)", padding: "16px 0" }}>
      <h2 style={{ margin: 0, fontSize: 18 }}>Dashboard stress: 12 dials, 0 → value</h2>
      <button type="button" data-action="grid" onClick={() => setGen((g) => g + 1)} style={{ ...buttonStyle, margin: "8px 0" }}>
        Animate 12 dials
      </button>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 140px)", gap: 12 }}>
        {Array.from({ length: 12 }, (_, i) => (
          <GridDial key={i} target={(((i * 37) % 90) + 8) / 100} gen={gen} />
        ))}
      </div>
    </section>
  );
}

/** Mounted once; each run restarts from 0 so the measurement is the animation, not React mounting. */
function GridDial({ target, gen }: { target: number; gen: number }) {
  const mv = useMotionValue(0);
  useEffect(() => {
    if (gen === 0) return;
    mv.jump(0);
    const c = animate(mv, target, springs.dial);
    return () => c.stop();
  }, [mv, target, gen]);
  return <DialDemo mv={mv} />;
}

/** Reduced-motion path: the same entry preset the app uses, sampled every frame. */
function ReducedMotionCheck() {
  const tokens = useMotionTokens();
  const [gen, setGen] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const [report, setReport] = useState("");

  useEffect(() => {
    if (gen === 0) return;
    const t0 = performance.now();
    let maxShift = 0;
    let fadeFrames = 0;
    let id = 0;
    const tick = () => {
      const el = ref.current;
      if (el) {
        const cs = getComputedStyle(el);
        const m = new DOMMatrixReadOnly(cs.transform === "none" ? undefined : cs.transform);
        maxShift = Math.max(maxShift, Math.abs(m.m42), Math.abs(m.m41), Math.abs(1 - m.a) * 100);
        const o = Number(cs.opacity);
        if (o > 0.01 && o < 0.99) fadeFrames++;
      }
      if (performance.now() - t0 < 600) id = requestAnimationFrame(tick);
      else setReport(JSON.stringify({ reduced: tokens.reduced, maxShiftPx: round(maxShift, 2), fadeFrames }));
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [gen, tokens.reduced]);

  return (
    <section data-testid="row-reduced" data-result={report} style={{ borderTop: "1px solid var(--lab-line)", padding: "16px 0" }}>
      <h2 style={{ margin: 0, fontSize: 18 }}>Reduced motion</h2>
      <p style={{ margin: "4px 0" }}>
        prefers-reduced-motion is <strong data-testid="reduced-flag">{tokens.reduced ? "on" : "off"}</strong>. Entry uses{" "}
        {tokens.reduced ? "an opacity fade only" : "a 12 px rise with a fade"}.
      </p>
      <button type="button" data-action="enter" onClick={() => setGen((g) => g + 1)} style={buttonStyle}>
        Replay entry
      </button>
      <div style={{ height: 64, marginTop: 8 }}>
        {gen > 0 && (
          <motion.div
            key={gen}
            ref={ref}
            initial={tokens.presets.enter.initial}
            animate={tokens.presets.enter.animate}
            transition={tokens.transition.stagger}
            style={{ width: 200, height: 48, borderRadius: 8, background: "var(--lab-accent)" }}
          />
        )}
      </div>
      <pre style={{ fontSize: 13 }}>{report}</pre>
    </section>
  );
}

/* ---------------------------------------------------------------- */

const buttonStyle: CSSProperties = {
  font: "inherit",
  padding: "6px 12px",
  borderRadius: 6,
  border: "1px solid var(--lab-line)",
  background: "transparent",
  color: "inherit",
  cursor: "pointer",
};
const cell: CSSProperties = { border: "1px solid var(--lab-line)", padding: "4px 8px", textAlign: "left" };

export default function MotionLabPage() {
  useEffect(() => {
    // Layout features load on demand in motion/react v15; fetch them now so the first layoutId move animates.
    void preloadFeatures();
  }, []);
  return (
    <MotionConfig reducedMotion="user">
      <main
        style={
          {
            "--lab-fg": "var(--foreground, currentColor)",
            "--lab-accent": "var(--accent, var(--foreground, currentColor))",
            "--lab-line": "color-mix(in oklab, var(--foreground, currentColor) 20%, transparent)",
            "--lab-track": "color-mix(in oklab, var(--foreground, currentColor) 8%, transparent)",
            padding: 24,
            maxWidth: 1100,
            margin: "0 auto",
            display: "grid",
            gap: 8,
          } as CSSProperties
        }
      >
        <h1 style={{ margin: 0 }}>Motion lab</h1>
        <p style={{ margin: 0, opacity: 0.8 }}>
          Each token is played by motion/react and sampled on every change. Analytic values come from the closed-form
          spring in src/lib/motion.ts. Settle means staying within 0.5 px (0.1 % for the dial, half a digit for the ticker).
        </p>
        {rows.map((r) => (
          <TokenRow key={r.token} def={r} />
        ))}
        <LayoutIdDemo />
        <DialGrid />
        <ReducedMotionCheck />
      </main>
    </MotionConfig>
  );
}
