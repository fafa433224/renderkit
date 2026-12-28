import { useId, type ReactNode } from "react";
import { Loader2, type LucideIcon } from "lucide-react";
import { cn, type Tone } from "../../lib/cn";
import { TONE_SOLID } from "../../lib/toneClass";

/** Shimmering placeholder block. */
export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("rk-shimmer rounded-md", className)} aria-hidden />;
}

export function ProgressBar({ value, tone = "accent", size = "md", className, label, indeterminate }: {
  value: number; tone?: Tone; size?: "sm" | "md" | "lg"; className?: string; label?: string; indeterminate?: boolean;
}) {
  const pct = Math.max(0, Math.min(100, indeterminate ? 100 : value));
  return (
    <div className={cn("w-full overflow-hidden rounded-full bg-surface-3", size === "sm" ? "h-1" : size === "lg" ? "h-2.5" : "h-1.5", className)}
      role="progressbar" aria-valuenow={indeterminate ? undefined : Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <div className={cn("h-full rounded-full transition-[width] duration-500 ease-out", TONE_SOLID[tone], indeterminate && "w-1/3 animate-bar-slide")} style={indeterminate ? undefined : { width: `${pct}%` }} />
    </div>
  );
}

export function Spinner({ className, size = 16 }: { className?: string; size?: number }) {
  return <Loader2 className={cn("animate-spin text-ink-3", className)} style={{ width: size, height: size }} aria-label="Loading" />;
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={cn("inline-flex h-5 min-w-5 items-center justify-center rounded border border-line-2 bg-surface-2 px-1.5 font-mono text-[10px] text-ink-2", className)}>{children}</kbd>;
}

export function Chip({ children, onRemove, tone = "neutral", className, onClick, active }: {
  children: ReactNode; onRemove?: () => void; tone?: Tone; className?: string; onClick?: () => void; active?: boolean;
}) {
  const Comp = onClick ? "button" : "span";
  return (
    <Comp type={onClick ? "button" : undefined} onClick={onClick} className={cn("inline-flex h-6 max-w-full items-center gap-1 rounded-md border px-2 text-[11px] font-medium leading-none", tone === "violet" ? "border-violet/30 bg-violet/15 text-violet" : active ? "border-accent/50 bg-accent/10 text-accent" : "border-line bg-surface-3 text-ink-2", onClick && "transition-colors hover:border-line-2 hover:text-ink", className)}>
      <span className="truncate">{children}</span>
      {onRemove && (
        <button type="button" onClick={(e) => { e.stopPropagation(); onRemove(); }} aria-label="Remove" className="-mr-1 rounded p-0.5 text-ink-4 hover:text-err">
          ×
        </button>
      )}
    </Comp>
  );
}

export interface TabItem<T extends string> { id: T; label: ReactNode; icon?: LucideIcon; count?: number; badge?: ReactNode }
export function Tabs<T extends string>({ items, value, onChange, variant = "underline", className, ariaLabel, size = "sm" }: {
  items: TabItem<T>[]; value: T; onChange: (v: T) => void; variant?: "underline" | "pills" | "enclosed"; className?: string; ariaLabel?: string; size?: "xs" | "sm" | "md";
}) {
  const id = useId();
  return (
    <div role="tablist" aria-label={ariaLabel} id={id} className={cn("flex items-center gap-1 overflow-x-auto", variant === "underline" && "gap-4 border-b border-line", className)}>
      {items.map((it) => {
        const active = it.id === value;
        const Icon = it.icon;
        return (
          <button
            key={it.id}
            type="button"
            role="tab"
            id={`${id}-${it.id}`}
            aria-selected={active}
            aria-controls={`${id}-panel`}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(it.id)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              e.preventDefault();
              const i = items.findIndex((x) => x.id === value);
              const next = items[(i + (e.key === "ArrowRight" ? 1 : -1) + items.length) % items.length];
              onChange(next.id);
              document.getElementById(`${id}-${next.id}`)?.focus();
            }}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-medium transition-colors",
              size === "xs" ? "h-7 text-[11px]" : size === "md" ? "h-10 text-sm" : "h-8 text-xs",
              variant === "underline" && cn("border-b-2 border-transparent px-0.5", active ? "border-accent text-ink" : "text-ink-3 hover:text-ink"),
              variant === "pills" && cn("rounded-lg px-3", active ? "bg-surface-4 text-ink" : "text-ink-3 hover:bg-surface-3 hover:text-ink"),
              variant === "enclosed" && cn("rounded-t-lg border border-b-0 border-line px-3", active ? "border-line-2 bg-surface-2 text-ink" : "text-ink-3 hover:text-ink"),
            )}
          >
            {Icon && <Icon className="size-3.5" aria-hidden />}
            {it.label}
            {it.count !== undefined && <span className={cn("rounded px-1 font-mono text-[10px] tabular", active ? "bg-accent/15 text-accent" : "bg-surface-3 text-ink-3")}>{it.count}</span>}
            {it.badge}
          </button>
        );
      })}
    </div>
  );
}

export function SpinnerButton({ label, className }: { label: string; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 text-xs text-ink-3", className)}>
      <Spinner size={14} /> {label}
    </span>
  );
}
