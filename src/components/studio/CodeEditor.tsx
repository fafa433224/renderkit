import { useEffect, useId, useRef, type ReactNode } from "react";
import { cn } from "../../lib/cn";

export interface CodeEditorProps {
  value: string;
  onChange: (v: string) => void;
  label?: ReactNode;
  hint?: ReactNode;
  language?: string;
  error?: ReactNode;
  minLines?: number;
  maxLines?: number;
  disabled?: boolean;
  placeholder?: string;
}

/** Monospace textarea with a line-number gutter (scroll-synced), Tab = two spaces. */
export function CodeEditor({ value, onChange, label, hint, language, error, minLines = 6, maxLines = 22, disabled, placeholder }: CodeEditorProps) {
  const id = useId();
  const ta = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLPreElement>(null);
  const lines = value.split("\n").length;
  const rowH = 18;
  const rows = Math.min(maxLines, Math.max(minLines, lines + 1));
  useEffect(() => { if (gutter.current) gutter.current.scrollTop = ta.current?.scrollTop ?? 0; }, [value]);
  const onScroll = (e: React.UIEvent<HTMLTextAreaElement>) => { if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop; };
  const control = (
    <div className={cn("flex overflow-hidden rounded-lg border bg-[#0a0a0c] text-[11.5px] leading-[18px]", error ? "border-err/60" : "border-line", "focus-within:border-accent/60 focus-within:ring-[3px] focus-within:ring-accent/10")}>
      <pre ref={gutter} aria-hidden className="rk-code-gutter select-none overflow-hidden border-r border-line bg-surface-2 py-2 text-right text-ink-4" style={{ width: 34, height: rows * rowH + 16 }}>
        {Array.from({ length: Math.max(lines, rows) }, (_, i) => i + 1).join("\n")}
      </pre>
      <textarea
        id={id}
        ref={ta}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        wrap="off"
        aria-label={typeof label === "string" ? label : "Code editor"}
        aria-invalid={error ? true : undefined}
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        rows={rows}
        onChange={(e) => onChange(e.target.value)}
        onScroll={onScroll}
        onKeyDown={(e) => {
          if (e.key === "Tab") {
            e.preventDefault();
            const el = e.currentTarget;
            const { selectionStart: s, selectionEnd: en } = el;
            onChange(`${value.slice(0, s)}  ${value.slice(en)}`);
            requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = s + 2; });
          }
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); el_blur(e.currentTarget); }
        }}
        className="flex-1 resize-none bg-transparent py-2 pr-2 font-mono text-ink-2 outline-none placeholder:text-ink-4 disabled:opacity-50"
        style={{ height: rows * rowH + 16 }}
      />
    </div>
  );
  if (!label) return control;
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex min-h-5 items-center justify-between gap-2">
        <label htmlFor={id} className="text-xs font-medium leading-[1.25] text-ink-2">{label}</label>
        <span className="font-mono text-[10px] uppercase tracking-wider text-ink-4">{language}</span>
      </div>
      {control}
      {error ? <p className="text-xs text-err">{error}</p> : hint ? <p className="text-xs leading-[1.35] text-ink-3">{hint}</p> : null}
    </div>
  );
}
function el_blur(el: HTMLElement) { el.blur(); }
