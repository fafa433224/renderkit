import { useId, useState, type ReactNode } from "react";
import { Minus, Plus } from "lucide-react";
import { cn } from "../../lib/cn";
import { inputBase } from "./styles";

export interface NumberInputProps {
  value: number | null;
  onChange: (v: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  /** allow an empty value (null) — e.g. optional "no number" params */
  nullable?: boolean;
  placeholder?: string;
  suffix?: string;
  disabled?: boolean;
  label?: ReactNode;
  hint?: ReactNode;
  ariaLabel?: string;
  className?: string;
  size?: "sm" | "md";
  integer?: boolean;
}

/** Integer/number stepper: − [ value ] +, with optional empty (null) state. */
export function NumberInput({
  value, onChange, min, max, step = 1, nullable, placeholder = nullable ? "none" : "0", suffix, disabled, label, hint, ariaLabel, className, size = "sm", integer,
}: NumberInputProps) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? (value === null || value === undefined ? "" : String(value));
  const clampV = (n: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, integer || step >= 1 ? Math.round(n) : n));
  const commit = () => {
    if (draft === null) return;
    const t = draft.trim();
    setDraft(null);
    if (t === "") { if (nullable) onChange(null); return; }
    const n = Number(t);
    if (Number.isFinite(n)) onChange(clampV(n));
  };
  const bump = (dir: 1 | -1) => {
    const base = value === null ? (min ?? 0) : value;
    let n = clampV(base + dir * step);
    if (max !== undefined && base + dir * step > max && value !== null) n = base;
    onChange(n);
  };
  const input = (
    <div className={cn("flex items-stretch", className)}>
      <button type="button" tabIndex={-1} aria-label="decrement" disabled={disabled || (value !== null && min !== undefined && value <= min)} onClick={() => bump(-1)}
        className="flex w-7 shrink-0 items-center justify-center rounded-l-md border border-line bg-surface-3 text-ink-3 transition-colors hover:text-ink disabled:opacity-40">
        <Minus className="size-3" />
      </button>
      <input
        id={id}
        type="number"
        inputMode={integer || step >= 1 ? "numeric" : "decimal"}
        aria-label={ariaLabel}
        disabled={disabled}
        min={min}
        max={max}
        step={step}
        placeholder={placeholder}
        value={shown}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") { commit(); (e.target as HTMLInputElement).blur(); }
          if (e.key === "ArrowUp") { e.preventDefault(); bump(1); }
          if (e.key === "ArrowDown") { e.preventDefault(); bump(-1); }
        }}
        className={cn(inputBase, "h-8 rounded-none border-x-0 text-center font-mono text-xs tabular", size === "sm" && "h-8")}
      />
      <button type="button" tabIndex={-1} aria-label="increment" disabled={disabled || (value !== null && max !== undefined && value >= max)} onClick={() => bump(1)}
        className="flex w-7 shrink-0 items-center justify-center rounded-r-md border border-line bg-surface-3 text-ink-3 transition-colors hover:text-ink disabled:opacity-40">
        <Plus className="size-3" />
      </button>
      {suffix && <span className="ml-2 self-center text-xs text-ink-3">{suffix}</span>}
    </div>
  );
  if (!label) return input;
  return (
    <div className="space-y-1.5">
      <div className="flex min-h-5 items-center justify-between">
        <label htmlFor={id} className="text-xs font-medium leading-[1.25] text-ink-2">{label}</label>
        {value !== null && min !== undefined && max !== undefined && <span className="font-mono text-[10px] text-ink-4 tabular">{min}–{max}</span>}
      </div>
      {input}
      {hint && <p className="text-xs text-ink-3">{hint}</p>}
    </div>
  );
}
