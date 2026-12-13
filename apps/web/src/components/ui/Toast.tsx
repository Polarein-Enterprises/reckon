"use client";

import { AnimatePresence, motion } from "motion/react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useMotionTokens } from "@/lib/motion";
import { IconAtRisk, IconCheck, IconClose, IconUndo } from "./icons";
import { cx } from "./cx";

export interface ToastOptions {
  /** Past tense, matching the action's name: "Task moved to Done". */
  message: ReactNode;
  /** Usually "Undo". Runs and dismisses. */
  action?: { label: string; onAction: () => void };
  tone?: "neutral" | "error";
  /** ms; default 6000. Paused while hovered or focused. */
  duration?: number;
}

interface ToastItem extends ToastOptions {
  id: number;
}

interface ToastApi {
  show: (t: ToastOptions) => number;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}

/** The visual toast, usable on its own (e.g. in the design lab). */
export function ToastCard({
  message,
  action,
  tone = "neutral",
  onDismiss,
  className,
}: ToastOptions & { onDismiss?: () => void; className?: string }) {
  return (
    <div
      className={cx(
        "flex w-full max-w-sm items-center gap-3 rounded-md border border-line bg-canvas py-2 pr-2 pl-3.5 text-base text-ink shadow-2",
        className,
      )}
    >
      <span className={cx("shrink-0", tone === "error" ? "text-danger" : "text-ink-2")}>
        {tone === "error" ? <IconAtRisk size={16} /> : <IconCheck size={16} strokeWidth={1.8} />}
      </span>
      <span className="min-w-0 flex-1">{message}</span>
      {action ? (
        <button
          type="button"
          onClick={action.onAction}
          className="inline-flex h-8 items-center gap-1.5 rounded-sm px-2 text-sm font-medium text-ink underline decoration-line-input decoration-1 underline-offset-4 hover:decoration-ink"
        >
          <IconUndo size={14} />
          {action.label}
        </button>
      ) : null}
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="inline-flex size-8 items-center justify-center rounded-sm text-ink-3 hover:text-ink"
        >
          <IconClose size={14} />
        </button>
      ) : null}
    </div>
  );
}

function TimedToast({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  const t = useMotionTokens();
  const [paused, setPaused] = useState(false);
  const remaining = useRef(item.duration ?? 6000);
  useEffect(() => {
    if (paused) return;
    const started = Date.now();
    const timer = window.setTimeout(() => onDismiss(item.id), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current -= Date.now() - started;
    };
  }, [paused, item.id, onDismiss]);
  return (
    <motion.li
      layout
      initial={t.presets.toast.initial}
      animate={t.presets.toast.animate}
      exit={t.presets.toast.exit}
      transition={t.transition.toast}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <ToastCard
        message={item.message}
        tone={item.tone}
        action={
          item.action
            ? {
                label: item.action.label,
                onAction: () => {
                  item.action?.onAction();
                  onDismiss(item.id);
                },
              }
            : undefined
        }
        onDismiss={() => onDismiss(item.id)}
      />
    </motion.li>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const show = useCallback((opts: ToastOptions) => {
    const id = nextId.current++;
    setItems((xs) => [...xs.slice(-2), { ...opts, id }]);
    return id;
  }, []);
  const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);
  return (
    <ToastContext.Provider value={api}>
      {children}
      <ol
        aria-live="polite"
        aria-label="Notifications"
        className="pointer-events-none fixed inset-x-3 bottom-[calc(76px+env(safe-area-inset-bottom))] z-50 flex flex-col items-center gap-2 sm:right-auto sm:bottom-5 sm:left-5 sm:items-start [&>li]:pointer-events-auto [&>li]:w-full sm:[&>li]:w-auto"
      >
        <AnimatePresence initial={false}>
          {items.map((it) => (
            <TimedToast key={it.id} item={it} onDismiss={dismiss} />
          ))}
        </AnimatePresence>
      </ol>
    </ToastContext.Provider>
  );
}
