/**
 * In-browser preview engines (TypeScript ports of the built-in scene presets' intent).
 * The real scenes run on the render machine (worker/); these lightweight canvas
 * implementations approximate the look for the Studio preview and honour the
 * same palette / text / common params. Unknown presets fall back to `generic`.
 */
import type { Palette } from "../palettes";
import type { SfxEvent } from "../../types/renderkit";

export interface PreviewInput {
  w: number;
  h: number;
  palette: Palette;
  /** resolved background (common.bg || palette.bg) */
  bg: string;
  /** readable text colour for the bg */
  ink: string;
  text: { lines: string[]; headline: string; subline: string };
  params: Record<string, unknown>;
  common: { speed: number; intensity: number; glow: number; zoom: number; kaleido: number };
  fps: number;
  duration: number;
  audio: { bpm: number; muted: boolean; hasMusic: boolean; sfx: SfxEvent[]; cuts: number[] };
  seed: number;
}

/** Per-frame timing + simulated audio pulses (0..1, already scaled by intensity; 0 when muted). */
export interface Frame {
  t: number;
  dt: number;
  frame: number;
  progress: number;
  beat: number;
  bar: number;
  bass: number;
  mid: number;
  high: number;
  /** nearest rhythm cut pulse */
  cut: number;
  /** most recent SFX hit pulse (weighted by amp) */
  sfx: number;
}

export interface SceneRenderer {
  /** called when the canvas size changes (rebuild buffers) */
  resize?(w: number, h: number): void;
  render(ctx: CanvasRenderingContext2D, I: PreviewInput, f: Frame): void;
  dispose?(): void;
}

// ------------------------------------------------------------------ math
export const TAU = Math.PI * 2;
export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const easeOutCubic = (x: number) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
export const easeOutQuart = (x: number) => 1 - Math.pow(1 - clamp(x, 0, 1), 4);
export const easeOutBack = (x: number) => { const c = clamp(x, 0, 1) - 1; return 1 + 2.70158 * c * c * c + 1.70158 * c * c; };
export const easeInOutSine = (x: number) => -(Math.cos(Math.PI * clamp(x, 0, 1)) - 1) / 2;
export const fract = (x: number) => x - Math.floor(x);

export function hash1(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}
export function hash2(x: number, y: number, seed = 0): number {
  let n = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1274126177);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}
/** Smooth 2D value noise in 0..1. */
export function noise2(x: number, y: number, seed = 0): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  return lerp(lerp(hash2(xi, yi, seed), hash2(xi + 1, yi, seed), u), lerp(hash2(xi, yi + 1, seed), hash2(xi + 1, yi + 1, seed), u), v);
}
export function fbm(x: number, y: number, seed = 0, octaves = 3): number {
  let a = 0.5, f = 1, s = 0, n = 0;
  for (let i = 0; i < octaves; i++) { s += a * noise2(x * f, y * f, seed + i * 17); n += a; a *= 0.5; f *= 2; }
  return s / n;
}
/** Deterministic PRNG (mulberry32). */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ text helpers
export const num = (v: unknown, def = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : def);
export const str = (v: unknown, def = ""): string => (typeof v === "string" ? v : def);
export const bool = (v: unknown, def = false): boolean => (typeof v === "boolean" ? v : def);
export const pick = <T extends string>(v: unknown, options: readonly T[], def: T): T => (typeof v === "string" && (options as readonly string[]).includes(v) ? (v as T) : def);

export const FONT_STACK: Record<string, string> = {
  "Bricolage Grotesque": '"Bricolage Grotesque", system-ui, sans-serif',
  "Plus Jakarta Sans": '"Plus Jakarta Sans", system-ui, sans-serif',
  "JetBrains Mono": '"JetBrains Mono", ui-monospace, monospace',
};
export const font = (name: string, weight: number | string, px: number) => `${weight} ${Math.max(6, Math.round(px))}px ${FONT_STACK[name] || name || FONT_STACK["Bricolage Grotesque"]}`;

/** Largest font size (px) at which every line fits maxWidth. */
export function fitFont(ctx: CanvasRenderingContext2D, lines: string[], template: (px: number) => string, maxWidth: number, startPx: number, minPx = 10): number {
  let size = startPx;
  ctx.textBaseline = "alphabetic";
  for (let i = 0; i < 24; i++) {
    ctx.font = template(size);
    const widest = Math.max(0, ...lines.map((l) => ctx.measureText(l || " ").width));
    if (widest <= maxWidth || size <= minPx) break;
    size *= 0.92;
  }
  return Math.max(minPx, size);
}

export function radial(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, inner = 0, a = 1): CanvasGradient {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  const [c1, c2] = [withAlpha(color, a), withAlpha(color, 0)];
  g.addColorStop(0, c1);
  g.addColorStop(inner, c1);
  g.addColorStop(1, c2);
  return g;
}

function hexRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
export function withAlpha(hex: string, a: number): string {
  if (hex.startsWith("rgb")) return hex;
  const [r, g, b] = hexRgb(hex);
  return `rgba(${r},${g},${b},${clamp(a, 0, 1)})`;
}
export function mixHex(a: string, b: string, t: number): string {
  const [r1, g1, b1] = hexRgb(a), [r2, g2, b2] = hexRgb(b);
  const to = (v: number) => Math.round(v).toString(16).padStart(2, "0");
  return `#${to(lerp(r1, r2, t))}${to(lerp(g1, g2, t))}${to(lerp(b1, b2, t))}`;
}
export function lighten(hex: string, t: number) { return mixHex(hex, "#ffffff", t); }
export function darken(hex: string, t: number) { return mixHex(hex, "#000000", t); }

const spriteCache = new Map<string, HTMLCanvasElement>();
/** Pre-rendered soft glow sprite (fast additive particles), memoized per colour. */
export function glowSprite(color: string, size = 32): HTMLCanvasElement {
  const key = `${color}:${size}`;
  const hit = spriteCache.get(key);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, withAlpha("#ffffff", 0.9));
  grad.addColorStop(0.25, withAlpha(color, 0.8));
  grad.addColorStop(1, withAlpha(color, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  spriteCache.set(key, c);
  return c;
}

export const applyCase = (s: string, mode: string) =>
  mode === "upper" ? s.toUpperCase() : mode === "title" ? s.replace(/\b\w/g, (c) => c.toUpperCase()) : mode === "lower" ? s.toLowerCase() : s;

export function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && cur) { lines.push(cur); cur = w; } else cur = test;
  }
  if (cur) lines.push(cur);
  return lines;
}
