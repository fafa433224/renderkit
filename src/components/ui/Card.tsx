import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/cn";

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /** hover affordance for clickable cards */
  interactive?: boolean;
  selected?: boolean;
  padding?: "none" | "sm" | "md";
  as?: "div" | "article" | "section" | "button";
}

/** Surface card: #0e0e11 on zinc-800, 12px radius, optional hover/selected states. */
export function Card({ interactive, selected, padding = "md", className, children, ...rest }: CardProps) {
  return (
    <div
      className={cn(
        "rounded-xl border border-line bg-surface text-ink",
        padding === "sm" ? "p-3" : padding === "md" ? "p-4" : "",
        interactive && "cursor-pointer border-line transition-[border-color,background-color,transform,box-shadow] duration-150 hover:border-line-2 hover:bg-surface-2",
        selected && "border-accent/60 bg-accent/[0.05] ring-1 ring-accent/25",
        interactive && selected && "hover:border-accent/70",
        className,
      )}
      aria-selected={selected || undefined}
      {...rest}
    >
      {children}
    </div>
  );
}

export function CardHeader({ title, description, action, className }: { title: ReactNode; description?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex items-start justify-between gap-3", className)}>
      <div className="min-w-0">
        <h3 className="text-sm font-semibold leading-[1.25] text-ink">{title}</h3>
        {description && <p className="mt-0.5 text-xs leading-[1.35] text-ink-3">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function Divider({ className }: { className?: string }) {
  return <hr className={cn("border-line", className)} />;
}
