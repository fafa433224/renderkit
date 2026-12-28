import { useId, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "../../lib/cn";

export interface SegmentedOption<T extends string = string> { value: T; label?: ReactNode; icon?: LucideIcon; title?: string; disabled?: boolean }
export interface SegmentedControlProps<T extends string> {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (v: T) => void;
  ariaLabel?: string;
  size?: "xs" | "sm";
  /** stretch items to fill the container */
  block?: boolean;
  disabled?: boolean;
  className?: string;
}

/** Radio-style segmented control (role=radiogroup, arrow keys supported). */
export function SegmentedControl<T extends string>({ options, value, onChange, ariaLabel, size = "sm", block, disabled, className }: SegmentedControlProps<T>) {
  const id = useId();
  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = (i + (e.key === "ArrowRight" ? 1 : -1) + options.length) % options.length;
    onChange(options[next].value);
    (e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
  };
  return (
    <div role="radiogroup" aria-label={ariaLabel} id={id} className={cn("inline-flex max-w-full rounded-lg border border-line bg-surface-2 p-0.5", block && "flex w-full", className)}>
      {options.map((o, i) => {
        const active = o.value === value;
        const Icon = o.icon;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={o.label ? undefined : o.title}
            title={o.title}
            disabled={disabled || o.disabled}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cn(
              "inline-flex min-w-0 items-center justify-center gap-1.5 rounded-[6px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow] duration-150 disabled:opacity-40",
              size === "xs" ? "h-6 px-2 text-[11px]" : "h-7 px-2.5 text-xs",
              block && "flex-1",
              active ? "bg-surface-4 text-ink shadow-[0_1px_0_0_rgba(0,0,0,0.4)]" : "text-ink-3 hover:text-ink",
            )}
          >
            {Icon && <Icon className={size === "xs" ? "size-3" : "size-3.5"} aria-hidden />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
