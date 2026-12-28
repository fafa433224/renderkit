import { useEffect, useId, useState, type ReactNode } from "react";
import { Info } from "lucide-react";
import { cn, num } from "../../lib/cn";
import { inputBase } from "./styles";

export interface SliderProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (v: number) => void;
  /** fired on pointer-up / key release (for expensive updates) */
  onCommit?: (v: number) => void;
  label?: ReactNode;
  hint?: ReactNode;
  tooltip?: string;
  format?: (v: number) => string;
  disabled?: boolean;
  /** violet fill (audio controls) */
  violet?: boolean;
  /** hide the editable number box */
  bare?: boolean;
  ariaLabel?: string;
  className?: string;
  suffix?: string;
  error?: ReactNode;
}

/** Range slider + editable numeric box (mono, tabular). */
export function Slider({
  value, min = 0, max = 1, step = 0.01, onChange, onCommit, label, hint, tooltip, format, disabled, violet, bare, ariaLabel, className, suffix, error,
}: SliderProps) {
  const id = useId();
  const clamped = Math.min(max, Math.max(min, num(value, min)));
  const pct = max > min ? ((clamped - min) / (max - min)) * 100 : 0;
  const digits = step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step)));
  const plain = (v: number) => v.toFixed(digits).replace(/\.?0+$/, "");
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => { if (draft !== null) setDraft(null); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = draft ?? plain(clamped);

  const commit = () => {
    if (draft === null) return;
    const n = Number(draft);
    setDraft(null);
    if (Number.isFinite(n)) onChange(Math.min(max, Math.max(min, n)));
  };

  const control = (
    <div className="flex items-center gap-2.5">
      <input
        id={id}
        type="range"
        role="slider"
        className={cn("rk-range", violet && "violet")}
        min={min}
        max={max}
        step={step}
        value={clamped}
        disabled={disabled}
        aria-label={ariaLabel || (typeof label === "string" ? label : undefined)}
        aria-valuetext={format ? format(clamped) : undefined}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={() => onCommit?.(clamped)}
        onKeyUp={() => onCommit?.(clamped)}
        style={{ ["--p" as string]: `${pct}%` }}
      />
      {!bare && (
        <div className="relative flex w-[68px] shrink-0 items-center">
          <input
            type="number"
            inputMode="decimal"
            className={cn(inputBase, "h-7 px-2 pr-6 text-right font-mono text-[11px]", error && "border-err/70")}
            value={shown}
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            aria-label={ariaLabel ? `${ariaLabel} value` : undefined}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => { if (e.key === "Enter") { commit(); (e.target as HTMLInputElement).blur(); } }}
          />
          {suffix && <span className="pointer-events-none absolute right-2 font-mono text-[10px] text-ink-4">{suffix}</span>}
        </div>
      )}
    </div>
  );
  if (!label) {
    return (
      <div className={className}>
        {control}
        {error ? <p className="text-xs text-err">{error}</p> : null}
      </div>
    );
  }
  return (
    <div className={cn("space-y-1.5", className)}>
      <div className="flex min-h-5 items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <label htmlFor={id} className="truncate text-xs font-medium leading-[1.25] text-ink-2">{label}</label>
          {tooltip && (
            <span className="rk-tip inline-flex text-ink-4" data-tip={tooltip} aria-label={tooltip} role="img">
              <Info className="size-3" aria-hidden />
            </span>
          )}
        </div>
        {format && <span className="shrink-0 font-mono text-[10px] text-ink-4 tabular">{format(clamped)}</span>}
      </div>
      {control}
      {error ? <p className="text-xs text-err">{error}</p> : hint ? <p className="text-xs leading-[1.35] text-ink-3">{hint}</p> : null}
    </div>
  );
}
