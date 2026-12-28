import type { ReactNode } from "react";
import { Info } from "lucide-react";
import { cn } from "../../lib/cn";

export interface FieldProps {
  label?: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  error?: ReactNode;
  /** right-aligned label content (e.g. live value) */
  trailing?: ReactNode;
  /** tooltip shown next to the label */
  tooltip?: string;
  children: ReactNode;
  className?: string;
  inline?: boolean;
}

/** Labelled control wrapper: 12px labels with 1.25 line-height, hint or error below. */
export function Field({ label, htmlFor, hint, error, trailing, tooltip, children, className, inline }: FieldProps) {
  const body = <>{children}{error ? <p role="alert" className="text-xs leading-[1.25] text-err">{error}</p> : hint ? <p className="text-xs leading-[1.35] text-ink-3">{hint}</p> : null}</>;
  if (!label) return <div className={cn("min-w-0 space-y-1.5", className)}>{body}</div>;
  return (
    <div className={cn("min-w-0", inline ? "space-y-1.5" : "space-y-1.5", className)}>
      <div className="flex min-h-5 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <label htmlFor={htmlFor} className="truncate text-xs font-medium leading-[1.25] text-ink-2">
            {label}
          </label>
          {tooltip && (
            <span className="rk-tip inline-flex text-ink-4" data-tip={tooltip} aria-label={tooltip} role="img">
              <Info className="size-3" aria-hidden />
            </span>
          )}
        </div>
        {trailing && <span className="shrink-0 text-xs leading-[1.25] text-ink-3 tabular">{trailing}</span>}
      </div>
      {body}
    </div>
  );
}

export interface SectionProps {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  /** collapsible */
  defaultOpen?: boolean;
}
/** Grouped panel section with an uppercase eyebrow title. */
export function Section({ title, description, action, children, className, defaultOpen = true }: SectionProps) {
  const head = (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        {title && <h3 className="text-[11px] font-semibold uppercase leading-[1.25] tracking-[0.08em] text-ink-3">{title}</h3>}
        {description && <p className="mt-0.5 text-xs leading-[1.35] text-ink-4">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
  return (
    <section className={cn("space-y-3", className)}>
      {title || action ? head : null}
      <div className="space-y-3">{children}</div>
    </section>
  );
}

/** Two-column grid for compact controls. */
export function FieldGrid({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("grid grid-cols-2 gap-x-3 gap-y-3", className)}>{children}</div>;
}
