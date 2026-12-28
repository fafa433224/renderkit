import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Info, X, XCircle, Zap } from "lucide-react";
import type { Tone } from "./cn";
import { cn } from "./cn";
import { TONE_TEXT } from "./toneClass";

export interface ToastInput {
  title: string;
  description?: string;
  tone?: Tone;
  /** ms before auto-dismiss (default 4200). */
  duration?: number;
  action?: { label: string; onClick: () => void };
}
interface Toast extends ToastInput {
  id: string;
  leaving?: boolean;
}
interface ToastApi {
  push: (t: ToastInput) => string;
  dismiss: (id: string) => void;
  /** Convenience: copy to clipboard and toast. */
  copied: (what?: string) => void;
}
const ToastCtx = createContext<ToastApi | null>(null);

const ICON: Record<Tone, typeof Info> = {
  neutral: Info, accent: Zap, violet: Zap, ok: CheckCircle2, warn: AlertTriangle, err: XCircle, info: Info,
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const idRef = useRef(0);
  const timers = useRef(new Map<string, number>());

  const dismiss = useCallback((id: string) => {
    const t = timers.current.get(id);
    if (t) window.clearTimeout(t);
    timers.current.delete(id);
    setToasts((all) => all.map((x) => (x.id === id ? { ...x, leaving: true } : x)));
    window.setTimeout(() => setToasts((all) => all.filter((x) => x.id !== id)), 180);
  }, []);

  const push = useCallback((t: ToastInput) => {
    const id = `t${++idRef.current}`;
    const toast: Toast = { ...t, id };
    setToasts((all) => [...all.slice(-4), toast]);
    const dur = t.duration ?? 4200;
    if (dur > 0) timers.current.set(id, window.setTimeout(() => dismiss(id), dur));
    return id;
  }, [dismiss]);

  const copied = useCallback((what = "Copied to clipboard") => push({ title: what, tone: "ok", duration: 2200 }), [push]);

  useEffect(() => {
    const map = timers.current;
    return () => map.forEach((t) => window.clearTimeout(t));
  }, []);

  const api = useMemo(() => ({ push, dismiss, copied }), [push, dismiss, copied]);

  return (
    <ToastCtx.Provider value={api}>
      {children}
      {/* viewport: bottom-right on desktop, above the mobile tab bar on phones */}
      <div aria-live="polite" aria-atomic="false" className="pointer-events-none fixed inset-x-0 bottom-[4.75rem] z-[70] flex flex-col items-center gap-2 px-4 md:inset-x-auto md:right-5 md:bottom-5 md:w-[360px] md:items-end md:px-0">
        {toasts.map((t) => {
          const Icon = ICON[(t.tone ?? "neutral") as Tone] ?? Info;
          const tone = t.tone ?? "neutral";
          return (
            <div
              key={t.id}
              role="status"
              className={cn(
                "pointer-events-auto flex w-full max-w-[360px] items-start gap-3 rounded-xl border border-line bg-surface-2/95 p-3 shadow-[0_12px_40px_-12px_rgba(0,0,0,0.8)] backdrop-blur animate-toast-in",
                t.leaving && "animate-toast-out",
              )}
            >
              <Icon className={cn("mt-0.5 size-4 shrink-0", TONE_TEXT[tone] ?? TONE_TEXT.neutral)} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium leading-[1.25] text-ink">{t.title}</p>
                {t.description && <p className="mt-1 text-xs leading-snug text-ink-2">{t.description}</p>}
                {t.action && (
                  <button
                    type="button"
                    className="mt-2 text-xs font-semibold text-accent hover:text-accent-hi"
                    onClick={() => { t.action?.onClick(); dismiss(t.id); }}
                  >
                    {t.action.label}
                  </button>
                )}
              </div>
              <button type="button" aria-label="Dismiss" onClick={() => dismiss(t.id)} className="rounded p-0.5 text-ink-3 hover:text-ink">
                <X className="size-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastCtx);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}
