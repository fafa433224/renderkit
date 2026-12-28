export function cn(...parts: unknown[]): string {
  return parts.filter((p): p is string => typeof p === "string" && p !== "").join(" ");
}

/** Tone used across Badge / progress / toasts. */
export type Tone = "neutral" | "accent" | "violet" | "ok" | "warn" | "err" | "info";

/** clamp + lerp helpers shared by UI and preview engines. */
export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const roundTo = (v: number, step: number) => Math.round(v / step) * step;
export const num = (v: unknown, def = 0): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : def;
};
