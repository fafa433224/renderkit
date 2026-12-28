import { useId, type ReactNode } from "react";
import { cn } from "../../lib/cn";

export interface SwitchProps {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  /** right-aligned switch when a label is given (default) */
  reverse?: boolean;
  size?: "sm" | "md";
  className?: string;
  ariaLabel?: string;
  /** stretch and push the toggle to the right edge (default); false = compact label + toggle */
  block?: boolean;
}

export function Switch({ checked, onChange, label, description, disabled, reverse = true, size = "sm", className, ariaLabel, block = true }: SwitchProps) {
  const id = useId();
  const track = size === "sm" ? "h-[18px] w-8" : "h-5 w-9";
  const knob = size === "sm" ? "size-3.5" : "size-4";
  const offset = size === "sm" ? "translate-x-[15px]" : "translate-x-[18px]";
  const control = (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex shrink-0 items-center rounded-full border transition-[background-color,border-color] duration-150 disabled:opacity-50",
        track,
        checked ? "border-accent/40 bg-accent" : "border-line-2 bg-surface-4",
        !disabled && !checked && "hover:border-zinc-500 hover:bg-surface-3",
      )}
    >
      <span className={cn("absolute left-[2px] rounded-full transition-transform duration-150", knob, checked ? `${offset} bg-zinc-950` : "translate-x-0 bg-ink-2")} />
    </button>
  );
  if (!label) return control;
  return (
    <div className={cn("flex items-start gap-3", block && "w-full justify-between", className)}>
      <div className={cn("min-w-0 cursor-pointer", block && "flex-1")} onClick={() => !disabled && onChange(!checked)}>
        <label htmlFor={id} className="block text-xs font-medium leading-[1.25] text-ink-2">{label}</label>
        {description && <p className="mt-0.5 text-xs leading-[1.35] text-ink-3">{description}</p>}
      </div>
      {control}
    </div>
  );
}
