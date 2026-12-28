/**
 * RenderKit v2 — palette single source of truth (worker + Studio import the same module).
 * Every id in PALETTE_IDS (edge/lib/config.js) is defined here with a designed set:
 *   bg        background
 *   ink       readable text / line colour on bg
 *   primary   hero colour
 *   secondary supporting colour
 *   accent    highlight / "pop" colour
 *   colors    5+ colours used by procedural scenes (RK.pal(i))
 */
export const DEFAULT_PALETTE_ID = "ember";

export const PALETTES = {
  ember: { bg: "#140b08", ink: "#fde8d6", primary: "#ff6b2c", secondary: "#ffb347", accent: "#ffe66d", colors: ["#ff3d1f", "#ff7a1a", "#ffb347", "#ffd166", "#ff8c69"] },
  neon: { bg: "#0a0612", ink: "#f2eeff", primary: "#ff2fb3", secondary: "#29f5ff", accent: "#b7ff2a", colors: ["#ff2fb3", "#29f5ff", "#7a5cff", "#b7ff2a", "#ff7ad9"] },
  ocean: { bg: "#04101f", ink: "#e3f4ff", primary: "#2ec4ff", secondary: "#1b7fd6", accent: "#ffd166", colors: ["#2ec4ff", "#1b7fd6", "#0f4c81", "#7fe3ff", "#ffd166"] },
  aurora: { bg: "#06120f", ink: "#eafcf4", primary: "#3dfc9a", secondary: "#38bdf8", accent: "#c084fc", colors: ["#3dfc9a", "#38bdf8", "#22d3ee", "#a78bfa", "#f472b6"] },
  sunset: { bg: "#1b0a2a", ink: "#fff1e0", primary: "#ff5e5b", secondary: "#ffb400", accent: "#8338ec", colors: ["#ff5e5b", "#ff8a5b", "#ffb400", "#d94f9e", "#8338ec"] },
  mono: { bg: "#0b0b0c", ink: "#f3f3f1", primary: "#ffffff", secondary: "#a3a3a3", accent: "#d4d4d4", colors: ["#ffffff", "#d9d9d9", "#a6a6a6", "#737373", "#404040"] },
  candy: { bg: "#1f1026", ink: "#fff6fb", primary: "#ff5fa2", secondary: "#ffd166", accent: "#70e000", colors: ["#ff5fa2", "#ffd166", "#70e000", "#5fd0ff", "#c77dff"] },
  forest: { bg: "#07130c", ink: "#e9f7ec", primary: "#5bd67a", secondary: "#a3e635", accent: "#f59e0b", colors: ["#5bd67a", "#2f855a", "#a3e635", "#f59e0b", "#38bdf8"] },
  ice: { bg: "#0a1420", ink: "#f0f7ff", primary: "#9fd8ff", secondary: "#4aa8ff", accent: "#ffffff", colors: ["#9fd8ff", "#4aa8ff", "#2b6cb0", "#e0f2fe", "#63b3ed"] },
  gold: { bg: "#1a1206", ink: "#fdf3d8", primary: "#f5c542", secondary: "#d4941e", accent: "#fff1b8", colors: ["#f5c542", "#d4941e", "#fff1b8", "#b8760f", "#fff8e1"] },
  blood: { bg: "#150404", ink: "#fde8e8", primary: "#e5383b", secondary: "#a4161a", accent: "#f5f3f4", colors: ["#e5383b", "#a4161a", "#660708", "#f5f3f4", "#ba181b"] },
  synth: { bg: "#10062b", ink: "#f5ecff", primary: "#ff4fd8", secondary: "#00e5ff", accent: "#ffe74c", colors: ["#ff4fd8", "#00e5ff", "#7b2ff7", "#ffe74c", "#ff8a3d"] },
  pastel: { bg: "#f6eef5", ink: "#2d2438", primary: "#e8799f", secondary: "#7bb8e8", accent: "#c98a12", colors: ["#f4a6c1", "#a6d8f4", "#ffe285", "#c9b6f0", "#a8e6b6"] },
  cyber: { bg: "#050d0f", ink: "#d6fffb", primary: "#00ffd0", secondary: "#0092b8", accent: "#ff0055", colors: ["#00ffd0", "#0092b8", "#ff0055", "#00b3ff", "#7cffcb"] },
  earth: { bg: "#17100a", ink: "#f3eadb", primary: "#d08a4a", secondary: "#8a5a2b", accent: "#c9d3a2", colors: ["#d08a4a", "#8a5a2b", "#c9d3a2", "#5f6f3a", "#b0613d"] },
  noir: { bg: "#0a0a0a", ink: "#f0f0f0", primary: "#ffffff", secondary: "#9b9b9b", accent: "#d64545", colors: ["#ffffff", "#c4c4c4", "#9b9b9b", "#5a5a5a", "#d64545"] },
  royal: { bg: "#0b0722", ink: "#f1ecff", primary: "#7b2ff7", secondary: "#ffd166", accent: "#4cc9f0", colors: ["#7b2ff7", "#4cc9f0", "#ffd166", "#c77dff", "#3a0ca3"] },
};

export const PALETTE_IDS = Object.keys(PALETTES);

/** Palette by id (falls back to ember). Never returns a shared mutable reference's aliasing surprises: a shallow copy. */
export function getPalette(id) {
  const p = PALETTES[id] || PALETTES[DEFAULT_PALETTE_ID];
  return { ...p, colors: p.colors.slice() };
}

function hexToRgb(hex) {
  const n = parseInt(String(hex).replace("#", ""), 16);
  return Number.isFinite(n) ? [(n >> 16) & 255, (n >> 8) & 255, n & 255] : [255, 255, 255];
}

function rgbToHex(r, g, b) {
  const h = (v) => Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, "0");
  return "#" + h(r) + h(g) + h(b);
}

/** Rotate the hue of a #rrggbb colour by `deg` degrees (keeps HSL lightness/saturation). */
export function hueShiftHex(hex, deg) {
  let [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  h = (((h + deg / 360) % 1) + 1) % 1;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const chan = (t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return rgbToHex(chan(h + 1 / 3) * 255, chan(h) * 255, chan(h - 1 / 3) * 255);
}

/** Resolve palette id + optional hueShift + bg override into a plain colour object. */
export function resolvePalette(paletteId, hueShift = 0, bgOverride = null) {
  const base = getPalette(paletteId);
  const shift = Number(hueShift) || 0;
  const h = (c) => (shift ? hueShiftHex(c, shift) : c);
  return {
    bg: bgOverride || base.bg,
    ink: base.ink,
    primary: h(base.primary),
    secondary: h(base.secondary),
    accent: h(base.accent),
    colors: base.colors.map(h),
  };
}
