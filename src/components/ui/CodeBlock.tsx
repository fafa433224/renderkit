import { useMemo, useState, type ReactNode } from "react";
import { Check, ChevronDown, Copy } from "lucide-react";
import { copyText } from "../../lib/copy";
import { cn } from "../../lib/cn";

export interface CodeBlockProps {
  code: string;
  lang?: string;
  title?: ReactNode;
  copyable?: boolean;
  /** max height in px before scrolling */
  maxHeight?: number;
  lineNumbers?: boolean;
  /** show only the first N lines until expanded */
  initialLines?: number;
  className?: string;
  /** compact (no header) */
  bare?: boolean;
  onCopy?: () => void;
}

const JSON_RE = /("(?:[^"\\]|\\.)*")(\s*:)?|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b(?:true|false|null)\b/g;

export function highlightJson(code: string): ReactNode {
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  JSON_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = JSON_RE.exec(code))) {
    if (m.index > last) out.push(code.slice(last, m.index));
    const tok = m[0];
    const key = `j${i++}`;
    if (tok.startsWith('"')) out.push(<span key={key} className={m[2] ? "text-[#c4b5fd]" : "text-[#86efac]"}>{tok}</span>);
    else if (/^-?\d/.test(tok)) out.push(<span key={key} className="text-[#fcd34d]">{tok}</span>);
    else out.push(<span key={key} className="text-[#7dd3fc]">{tok}</span>);
    last = m.index + tok.length;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

/** Monospace code block with copy + collapse, JSON syntax colouring. */
export function CodeBlock({ code, lang = "json", title, copyable = true, maxHeight, lineNumbers, initialLines, className, bare, onCopy }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const lines = useMemo(() => code.replace(/\n$/, "").split("\n"), [code]);
  const collapsed = !expanded && initialLines && lines.length > initialLines;
  const shown = collapsed ? lines.slice(0, initialLines) : lines;
  const text = collapsed ? shown.join("\n") : code;
  const highlighted = useMemo(() => (lang === "json" ? highlightJson(text) : text), [lang, text]);

  const copy = async () => {
    const ok = await copyText(code);
    setCopied(ok);
    onCopy?.();
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className={cn("overflow-hidden rounded-xl border border-line bg-[#0a0a0c]", className)}>
      {!bare && (title || copyable) && (
        <div className="flex items-center justify-between gap-3 border-b border-line bg-surface px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-ink-3">{lang}</span>
            {title && <span className="truncate text-xs text-ink-2">{title}</span>}
            <span className="hidden font-mono text-[10px] text-ink-4 sm:inline">{lines.length} lines</span>
          </div>
          {copyable && (
            <button type="button" onClick={copy} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink" aria-label="Copy code">
              {copied ? <Check className="size-3 text-ok" /> : <Copy className="size-3" />}
              {copied ? "Copied" : "Copy"}
            </button>
          )}
        </div>
      )}
      <div className="relative overflow-auto" style={maxHeight ? { maxHeight } : undefined}>
        <pre className={cn("min-w-max py-3 font-mono text-[11.5px] leading-[1.6] text-ink-2", bare ? "px-3" : "px-4")} role="figure" aria-label={typeof title === "string" ? title : "code"}>
          {lineNumbers ? (
            <code>
              {shown.map((l, i) => (
                <div key={i} className="flex">
                  <span className="w-8 shrink-0 select-none pr-3 text-right text-ink-4">{i + 1}</span>
                  {lang === "json" ? <span>{(highlightJson(l) as ReactNode[])}</span> : <span>{l}</span>}
                </div>
              ))}
            </code>
          ) : (
            <code>{highlighted}</code>
          )}
        </pre>
        {collapsed && (
          <div className="absolute inset-x-0 bottom-0 flex items-center justify-center bg-gradient-to-t from-[#0a0a0c] via-[#0a0a0c]/90 to-transparent pt-12 pb-2">
            <button type="button" onClick={() => setExpanded(true)} className="inline-flex items-center gap-1 rounded-md border border-line bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-ink-2 hover:text-ink">
              <ChevronDown className="size-3" /> Show all {lines.length} lines
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
