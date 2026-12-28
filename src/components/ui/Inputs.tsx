import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes, type KeyboardEvent } from "react";
import { cn } from "../../lib/cn";
import { inputBase, inputError } from "./styles";

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value" | "id"> {
  value: string;
  onChange: (v: string) => void;
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  maxLength?: number;
  showCount?: boolean;
  mono?: boolean;
  ariaLabel?: string;
  id?: string;
  /** commit on blur/enter instead of every keystroke */
  commitOnBlur?: boolean;
}

export function TextInput({ value, onChange, label, hint, error, maxLength, showCount, mono, ariaLabel, id: idProp, className, commitOnBlur, ...rest }: TextInputProps) {
  const auto = useId();
  const id = idProp ?? auto;
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => { if (draft !== null && draft !== value) setDraft(null); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = commitOnBlur ? (draft ?? value) : value;
  const commit = () => { if (draft !== null) { onChange(draft); setDraft(null); } };
  const input = (
    <input
      id={id}
      type="text"
      aria-label={ariaLabel}
      aria-invalid={error ? true : undefined}
      maxLength={maxLength}
      value={shown}
      onChange={(e) => (commitOnBlur ? setDraft(e.target.value) : onChange(e.target.value))}
      onBlur={commitOnBlur ? commit : undefined}
      onKeyDown={(e) => { if (e.key === "Enter") { commit(); (e.target as HTMLInputElement).blur(); } }}
      className={cn(inputBase, mono && "font-mono", error && inputError, className)}
      {...rest}
    />
  );
  if (!label) return input;
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex min-h-5 items-center justify-between gap-2">
        <label htmlFor={id} className="truncate text-xs font-medium leading-[1.25] text-ink-2">{label}</label>
        {showCount && maxLength && <span className={cn("font-mono text-[10px] tabular", (value || "").length > maxLength ? "text-err" : "text-ink-4")}>{(value || "").length}/{maxLength}</span>}
      </div>
      {input}
      {error ? <p className="text-xs text-err">{error}</p> : hint ? <p className="text-xs leading-[1.35] text-ink-3">{hint}</p> : null}
    </div>
  );
}

export interface TextAreaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange" | "value" | "id"> {
  value: string;
  onChange: (v: string) => void;
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  rows?: number;
  maxLength?: number;
  showCount?: boolean;
  mono?: boolean;
  autoFocus?: boolean;
  /** Enter inserts newline; Cmd/Ctrl+Enter commits via onSubmit */
  onSubmit?: () => void;
  id?: string;
}

/** Auto-growing textarea (rows = minimum). */
export function TextArea({ value, onChange, label, hint, error, rows = 3, maxLength, showCount, mono, onSubmit, className, id: idProp, ...rest }: TextAreaProps) {
  const auto = useId();
  const id = idProp ?? auto;
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(rows * 20, el.scrollHeight)}px`;
  }, [value, rows]);
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); onSubmit?.(); }
  };
  const area = (
    <textarea
      id={id}
      ref={ref}
      rows={rows}
      value={value}
      maxLength={maxLength}
      aria-invalid={error ? true : undefined}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKey}
      className={cn(inputBase, "h-auto resize-none py-2 leading-[1.45]", mono && "font-mono text-[11.5px] leading-[1.55]", error && inputError, className)}
      {...rest}
    />
  );
  if (!label) return area;
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex min-h-5 items-center justify-between gap-2">
        <label htmlFor={id} className="truncate text-xs font-medium leading-[1.25] text-ink-2">{label}</label>
        {showCount && maxLength && <span className={cn("font-mono text-[10px] tabular", (value || "").length > maxLength ? "text-err" : "text-ink-4")}>{(value || "").length}/{maxLength}</span>}
      </div>
      {area}
      {error ? <p className="text-xs text-err">{error}</p> : hint ? <p className="text-xs leading-[1.35] text-ink-3">{hint}</p> : null}
    </div>
  );
}

/** Tag editor: Enter/comma adds, Backspace removes the last, × removes. */
export function TagsInput({ value, onChange, label, hint, max = 8, maxLen = 24, placeholder = "Add tag…", id: idProp }: {
  value: string[]; onChange: (v: string[]) => void; label?: ReactNode; hint?: ReactNode; max?: number; maxLen?: number; placeholder?: string; id?: string;
}) {
  const auto = useId();
  const id = idProp ?? auto;
  const [draft, setDraft] = useState("");
  const add = (raw: string) => {
    const t = raw.trim().toLowerCase().replace(/,/g, "").slice(0, maxLen);
    if (!t) return;
    if (!value.includes(t) && value.length < max) onChange([...value, t]);
    setDraft("");
  };
  return (
    <div className="min-w-0 space-y-1.5">
      {label && <label htmlFor={id} className="block text-xs font-medium leading-[1.25] text-ink-2">{label}</label>}
      <div className={cn(inputBase, "flex h-auto min-h-8 flex-wrap items-center gap-1 py-1", "focus-within:border-accent/70 focus-within:ring-[3px] focus-within:ring-accent/15")}>
        {value.map((t) => (
          <span key={t} className="inline-flex h-5 items-center gap-1 rounded bg-surface-3 pl-2 pr-0.5 text-[11px] text-ink-2">
            {t}
            <button type="button" aria-label={`Remove ${t}`} onClick={() => onChange(value.filter((x) => x !== t))} className="rounded px-1 text-ink-4 hover:text-err">×</button>
          </span>
        ))}
        <input
          id={id}
          value={draft}
          maxLength={maxLen}
          placeholder={value.length >= max ? `${max} tags max` : placeholder}
          disabled={value.length >= max}
          onChange={(e) => (e.target.value.includes(",") ? add(e.target.value) : setDraft(e.target.value))}
          onBlur={() => add(draft)}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); add(draft); }
            if (e.key === "Backspace" && !draft && value.length) onChange(value.slice(0, -1));
          }}
          className="min-w-[100px] flex-1 bg-transparent text-xs text-ink placeholder:text-ink-4 outline-none disabled:cursor-not-allowed"
        />
      </div>
      {hint && <p className="text-xs text-ink-3">{hint}</p>}
    </div>
  );
}
