import { useId, type ReactNode, type SelectHTMLAttributes } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "../../lib/cn";
import { inputBase } from "./styles";

export interface SelectOption { value: string; label: ReactNode; group?: string; disabled?: boolean }
export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "onChange" | "value"> {
  value: string;
  onChange: (v: string) => void;
  options?: SelectOption[];
  label?: ReactNode;
  hint?: ReactNode;
  ariaLabel?: string;
  className?: string;
  /** compact height */
  compact?: boolean;
  error?: ReactNode;
  /** show the select as a bare inline control (no border) */
  bare?: boolean;
  /** violet focus ring (audio controls) */
  violet?: boolean;
}

/** Native select styled consistently; options can be grouped (renders <optgroup>). */
export function Select({ value, onChange, options, label, hint, ariaLabel, className, compact, error, bare, violet, children, disabled, id: idProp, ...rest }: SelectProps) {
  const auto = useId();
  const id = idProp ?? auto;
  const groups = new Map<string, SelectOption[]>();
  const loose: SelectOption[] = [];
  for (const o of options || []) {
    if (!o.group) { loose.push(o); continue; }
    if (!groups.has(o.group)) groups.set(o.group, []);
    groups.get(o.group)!.push(o);
  }

  const select = (
    <div className={cn("relative min-w-0", className)}>
      <select
        id={id}
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-invalid={error ? true : undefined}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          bare ? "appearance-none bg-transparent py-0.5 pr-5 text-xs text-ink-2 hover:text-ink outline-none" : inputBase,
          violet && "focus:border-violet/70 focus:ring-violet/15",
          compact && !bare && "h-7",
          "appearance-none pr-8",
          error && "border-err/70",
        )}
        {...rest}
      >
        {children || (
          <>
            {loose.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
            {[...groups.entries()].map(([g, list]) => (
              <optgroup key={g} label={g}>
                {list.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
              </optgroup>
            ))}
          </>
        )}
      </select>
      <ChevronDown className={cn("pointer-events-none absolute top-1/2 -translate-y-1/2 size-3.5 text-ink-3", bare ? "right-0.5" : "right-2")} aria-hidden />
    </div>
  );
  if (!label) return select;
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex min-h-5 items-center">
        <label htmlFor={id} className="truncate text-xs font-medium leading-[1.25] text-ink-2">{label}</label>
      </div>
      {select}
      {error ? <p className="text-xs text-err">{error}</p> : hint ? <p className="text-xs text-ink-3">{hint}</p> : null}
    </div>
  );
}
