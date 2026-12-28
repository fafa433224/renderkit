/**
 * Studio-side palette colours for the 17 PALETTE_IDS from edge/lib/config.js.
 *
 * The render runtime's own palette table lives on the machine (worker/), not in
 * this repo, so these values are the Studio preview's interpretation of each
 * palette: they drive the swatches in the Scene panel and the in-browser canvas
 * preview. Swap this table when the runtime publishes its exact colours.
 */
import { shiftHue } from "./color";

export interface Palette {
  bg: string;
  /** 5 colours, index 0 is the primary accent. */
  colors: string[];
}

export const PALETTES: Record<string, Palette> = {
  ember: { bg: "#0b0705", colors: ["#ff6b35", "#f2b705", "#ff3d00", "#ffb347", "#8a2b00"] },
  neon: { bg: "#05060e", colors: ["#00f0ff", "#ff00e5", "#b537f2", "#39ff14", "#ffee00"] },
  ocean: { bg: "#03121f", colors: ["#0ea5e9", "#22d3ee", "#1e3a8a", "#67e8f9", "#0f766e"] },
  aurora: { bg: "#030b0a", colors: ["#34d399", "#22d3ee", "#a3e635", "#818cf8", "#2dd4bf"] },
  sunset: { bg: "#140810", colors: ["#fb7185", "#f472b6", "#fbbf24", "#f59e0b", "#c026d3"] },
  mono: { bg: "#09090b", colors: ["#f4f4f5", "#a1a1aa", "#52525b", "#e4e4e7", "#3f3f46"] },
  candy: { bg: "#120612", colors: ["#f9a8d4", "#a5b4fc", "#fde68a", "#fbcfe8", "#93c5fd"] },
  forest: { bg: "#050c07", colors: ["#4ade80", "#16a34a", "#a3e635", "#166534", "#86efac"] },
  ice: { bg: "#060b14", colors: ["#bae6fd", "#7dd3fc", "#e0f2fe", "#38bdf8", "#f0f9ff"] },
  gold: { bg: "#0d0a04", colors: ["#fbbf24", "#f59e0b", "#fcd34d", "#fef3c7", "#b45309"] },
  blood: { bg: "#0c0404", colors: ["#dc2626", "#7f1d1d", "#f87171", "#450a0a", "#ef4444"] },
  synth: { bg: "#0a0514", colors: ["#8b5cf6", "#ec4899", "#06b6d4", "#f472b6", "#a78bfa"] },
  pastel: { bg: "#0f0f12", colors: ["#fbcfe8", "#bae6fd", "#bbf7d0", "#fde68a", "#ddd6fe"] },
  cyber: { bg: "#020505", colors: ["#00ffd5", "#ff2a6d", "#05d9e8", "#d1d9e6", "#ffd003"] },
  earth: { bg: "#0b0805", colors: ["#d6b892", "#8b6b4a", "#c98f5d", "#5c4033", "#e5d0b0"] },
  noir: { bg: "#050505", colors: ["#e5e5e5", "#8a8a8a", "#f2b705", "#bdbdbd", "#404040"] },
  royal: { bg: "#070514", colors: ["#6d28d9", "#c084fc", "#f2b705", "#8b5cf6", "#e9d5ff"] },
};

export const DEFAULT_PALETTE = "ember";

export function paletteIds(): string[] {
  return Object.keys(PALETTES);
}

/** Resolve a palette by id (unknown ids fall back to the default) with an optional hue rotation. */
export function getPalette(id: string | null | undefined, hueShift = 0): Palette {
  const base = (id && PALETTES[id]) || PALETTES[DEFAULT_PALETTE];
  return { bg: base.bg, colors: hueShift ? base.colors.map((c) => shiftHue(c, hueShift)) : base.colors };
}
