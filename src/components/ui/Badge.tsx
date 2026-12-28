import type { ReactNode } from "react";
import type { FilmState, JobState } from "../../types/renderkit";
import type { Tone } from "../../lib/cn";
import { cn } from "../../lib/cn";
import { JOB_STATE } from "../../lib/format";
import { TONE_BADGE, TONE_DOT } from "../../lib/toneClass";

export interface BadgeProps {
  tone?: Tone;
  size?: "xs" | "sm";
  dot?: boolean;
  pulse?: boolean;
  icon?: ReactNode;
  mono?: boolean;
  className?: string;
  children: ReactNode;
  title?: string;
}

export function Badge({ tone = "neutral", size = "sm", dot, pulse, icon, mono, className, children, title }: BadgeProps) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-md border font-medium leading-none",
        size === "xs" ? "h-[18px] px-1.5 text-[10px]" : "h-5 px-2 text-[11px]",
        TONE_BADGE[tone],
        mono && "font-mono tracking-tight",
        className,
      )}
    >
      {icon}
      {dot && <span className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[tone], pulse && "animate-pulse-soft")} />}
      <span className="truncate">{children}</span>
    </span>
  );
}

export function StateBadge({ state, size, className }: { state: JobState; size?: "xs" | "sm"; className?: string }) {
  const m = JOB_STATE[state] || { label: state, tone: "neutral" as Tone, active: false };
  return (
    <Badge tone={m.tone} dot pulse={m.active && state !== "queued"} size={size} className={className} title={m.label}>
      {m.label}
    </Badge>
  );
}

export const FILM_STATE: Record<FilmState, { label: string; tone: Tone; active: boolean }> = {
  pending: { label: "Pending", tone: "neutral", active: true },
  rendering: { label: "Rendering", tone: "accent", active: true },
  stitching: { label: "Stitching", tone: "violet", active: true },
  done: { label: "Done", tone: "ok", active: false },
  failed: { label: "Failed", tone: "err", active: false },
};

export function FilmStateBadge({ state, size, className }: { state: FilmState; size?: "xs" | "sm"; className?: string }) {
  const m = FILM_STATE[state] || { label: state, tone: "neutral" as Tone, active: false };
  return (
    <Badge tone={m.tone} dot pulse={m.active} size={size} className={className}>
      {m.label}
    </Badge>
  );
}

/** Minimal status dot (health, list rows). */
export function Dot({ tone, pulse, className }: { tone: Tone; pulse?: boolean; className?: string }) {
  return <span className={cn("inline-block size-2 shrink-0 rounded-full", TONE_DOT[tone], pulse && "animate-pulse-soft", className)} aria-hidden />;
}
