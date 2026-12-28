import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { cn } from "../../lib/cn";

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** header-right slot (badges, actions) */
  headerExtra?: ReactNode;
  size?: "sm" | "md" | "lg" | "xl" | "2xl" | "full";
  /** hide the header chrome (custom layouts, e.g. players) */
  bare?: boolean;
  className?: string;
  /** close on backdrop click (default true) */
  dismissable?: boolean;
}

const SIZES = { sm: "max-w-[420px]", md: "max-w-[600px]", lg: "max-w-[780px]", xl: "max-w-[960px]", "2xl": "max-w-[1120px]", full: "max-w-[min(1400px,96vw)]" };

/** Accessible dialog: portal, Escape, backdrop click, scroll lock, focus return. */
export function Modal({ open, onClose, title, description, children, footer, headerExtra, size = "md", bare, className, dismissable = true }: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<Element | null>(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    returnFocus.current = document.activeElement;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dismissable) onClose();
      if (e.key === "Tab" && panelRef.current) {
        // keep focus inside the dialog
        const f = Array.from(panelRef.current.querySelectorAll<HTMLElement>("button:not([disabled]), a[href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex='-1'])")).filter((el) => el.offsetParent !== null || el === document.activeElement);
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener("keydown", onKey);
    // focus the first focusable element (or the panel)
    const t = window.setTimeout(() => {
      const el = panelRef.current?.querySelector<HTMLElement>("[data-autofocus], button:not([disabled]), a[href], input, select, textarea, [tabindex]:not([tabindex='-1'])");
      (el || panelRef.current)?.focus();
    }, 30);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
      (returnFocus.current as HTMLElement | null)?.focus?.();
    };
  }, [open, onClose, dismissable]);

  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center sm:p-6" role="presentation">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-[3px] animate-fade-in" onClick={() => dismissable && onClose()} aria-hidden />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        tabIndex={-1}
        className={cn(
          "relative flex max-h-[92dvh] w-full flex-col overflow-hidden border border-line bg-surface-2 shadow-[0_30px_80px_-20px_rgba(0,0,0,0.8)] outline-none animate-zoom-in sm:rounded-2xl",
          SIZES[size],
          className,
        )}
      >
        {!bare && (title || headerExtra) && (
          <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
            <div className="min-w-0">
              <h2 id={titleId} className="font-display text-base font-semibold leading-[1.2] tracking-tight text-ink">{title}</h2>
              {description && <p className="mt-1 text-xs leading-[1.35] text-ink-3">{description}</p>}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {headerExtra}
              <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink">
                <X className="size-4" />
              </button>
            </div>
          </div>
        )}
        {bare && (
          <button type="button" onClick={onClose} aria-label="Close" className="absolute right-3 top-3 z-10 rounded-lg bg-black/50 p-1.5 text-ink-2 backdrop-blur transition-colors hover:bg-black/70 hover:text-ink">
            <X className="size-4" />
          </button>
        )}
        <div className={cn("min-h-0 flex-1 overflow-y-auto", bare && "overflow-hidden")}>{children}</div>
        {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-surface px-5 py-3">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
