/**
 * Studio palettes come from the SAME module the render runtime uses
 * (worker/lib/palettes.js), so swatches and the live preview always match the
 * colours a render will actually produce.
 */
import { shiftHue } from "./color";
import { DEFAULT_PALETTE_ID as RUNTIME_DEFAULT, PALETTES as RUNTIME_PALETTES } from "../../worker/lib/palettes.js";

export interface Palette {
  bg: string;
  ink: string;
  primary: string;
  secondary: string;
  accent: string;
  /** 5 colours, index 0 is the primary accent. */
  colors: string[];
}

type RuntimePalette = { bg: string; ink: string; primary: string; secondary: string; accent: string; colors: string[] };

function toStudio(p: RuntimePalette): Palette {
  return {
    bg: p.bg, ink: p.ink, primary: p.primary, secondary: p.secondary, accent: p.accent,
    colors: [p.primary, ...p.colors.filter((c) => c !== p.primary)].slice(0, 5),
  };
}

export const PALETTES: Record<string, Palette> = Object.fromEntries(Object.entries(RUNTIME_PALETTES).map(([id, p]) => [id, toStudio(p as RuntimePalette)]));
export const PALETTE_IDS = Object.keys(PALETTES);
export const DEFAULT_PALETTE = RUNTIME_DEFAULT;

export function paletteIds(): string[] {
  return PALETTE_IDS;
}

/** Resolve a palette by id (unknown ids fall back to the default) with an optional hue rotation. */
export function getPalette(id: string | null | undefined, hueShift = 0): Palette {
  const base = (id && PALETTES[id]) || PALETTES[DEFAULT_PALETTE] || PALETTES[PALETTE_IDS[0]];
  const shift = (c: string) => (hueShift ? shiftHue(c, hueShift) : c);
  return { ...base, colors: base.colors.map(shift), primary: shift(base.primary), secondary: shift(base.secondary), accent: shift(base.accent) };
}
