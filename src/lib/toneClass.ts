import type { Tone } from "./cn";

/** Explicit class maps (Tailwind only sees full class names at build time). */
export const TONE_TEXT: Record<Tone, string> = {
  neutral: "text-ink-2",
  accent: "text-accent",
  violet: "text-violet",
  ok: "text-ok",
  warn: "text-warn",
  err: "text-err",
  info: "text-info",
};

export const TONE_BADGE: Record<Tone, string> = {
  neutral: "bg-surface-3 text-ink-2 border-line",
  accent: "bg-accent/10 text-accent border-accent/25",
  violet: "bg-violet/15 text-violet border-violet/30",
  ok: "bg-ok/10 text-ok border-ok/25",
  warn: "bg-warn/10 text-warn border-warn/25",
  err: "bg-err/10 text-err border-err/25",
  info: "bg-info/10 text-info border-info/25",
};

export const TONE_DOT: Record<Tone, string> = {
  neutral: "bg-ink-3",
  accent: "bg-accent",
  violet: "bg-violet",
  ok: "bg-ok",
  warn: "bg-warn",
  err: "bg-err",
  info: "bg-info",
};

/** Solid background + dark ink (progress bars). */
export const TONE_SOLID: Record<Tone, string> = {
  neutral: "bg-zinc-500",
  accent: "bg-accent",
  violet: "bg-violet",
  ok: "bg-ok",
  warn: "bg-warn",
  err: "bg-err",
  info: "bg-info",
};
