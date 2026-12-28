/**
 * RenderKit v2 — built-in scene presets (single source of truth).
 * A scene preset is procedural code running on a 2D canvas (or WebGL for `glsl`),
 * driven by RenderKit's deterministic virtual clock. Scenes never load assets.
 *
 * Fields:
 *   desc     human description (shown in tools/list + manual)
 *   cost     relative per-pixel render cost multiplier (1 = cheap) used by estimates
 *   webgl    requires SwiftShader WebGL (slower)
 *   text     "required" | "optional" | false — uses spec.text.lines / captions
 *   params   scene params: type, default, min/max and help
 *
 * Common params available on every scene (defined here, documented in the manual):
 *   palette, bg, speed, intensity, hueShift, glow, zoom, kaleido, fade
 */
export const COMMON_SCENE_PARAMS = {
  palette: { type: "string", default: "ember", help: "Palette name: ember, neon, ocean, aurora, sunset, mono, candy, forest, ice, gold, blood, synth, pastel, cyber, earth, noir, royal" },
  bg: { type: "string", default: null, help: "Background colour (hex). Defaults to the palette's background." },
  speed: { type: "number", default: 1, min: 0.1, max: 6, help: "Animation speed multiplier." },
  intensity: { type: "number", default: 1, min: 0, max: 2, help: "How strongly audio events (kicks, hits) push the visuals." },
  hueShift: { type: "number", default: 0, min: -180, max: 180, help: "Rotate the palette hue (degrees)." },
  glow: { type: "number", default: 1, min: 0, max: 3, help: "Bloom-like glow strength." },
  zoom: { type: "number", default: 1, min: 0.3, max: 4, help: "Zoom around the centre." },
  kaleido: { type: "integer", default: 1, min: 1, max: 12, help: "Mirror symmetry sectors (1 = off, 2..12)." },
};

/** @type {Record<string,object>} */
export const SCENES = {
  "neon-wireframe": { desc: "3D wireframe sculptures (torus knot, icosphere, Möbius strip, helix, gyroid mesh…) rotating in depth fog with additive neon glow.", cost: 1.6, text: "optional",
    params: { shape: { type: "string", default: "torus-knot", help: "torus-knot | icosphere | mobius | helix | gyroid | grid | wave-surface | lissajous | superquadric" }, density: { type: "integer", default: 1, min: 0, max: 2, help: "Segment detail level" }, fog: { type: "number", default: 0.6, min: 0, max: 1 }, trails: { type: "number", default: 0, min: 0, max: 0.95, help: "Motion trail persistence" } } },
  "particle-field": { desc: "Thousands of glowing particles advected through a curl-noise flow field; audio events trigger bursts.", cost: 1.2, text: "optional",
    params: { count: { type: "integer", default: 1400, min: 100, max: 5000 }, size: { type: "number", default: 2.2, min: 0.6, max: 8 }, curl: { type: "number", default: 1, min: 0.1, max: 4, help: "Flow field strength" }, trailFade: { type: "number", default: 0.22, min: 0.02, max: 0.95 }, sprite: { type: "string", default: "glow", help: "glow | dot | spark | ring" }, burst: { type: "number", default: 1, min: 0, max: 3, help: "Explosion strength on hits" } } },
  "kinetic-type": { desc: "Full-bleed kinetic typography: words slam, roll, wipe and mask in sync with cuts and beats.", cost: 0.6, text: "required",
    params: { motion: { type: "string", default: "slam", help: "slam | roll | wipe | mask | stack | zoom" }, font: { type: "string", default: "Bricolage Grotesque", help: "Bricolage Grotesque | Plus Jakarta Sans | JetBrains Mono" }, weight: { type: "integer", default: 800, min: 300, max: 900 }, case: { type: "string", default: "upper", help: "upper | title | lower | none" }, align: { type: "string", default: "center", help: "center | left | right" }, accent: { type: "string", default: "index", help: "index | last | first | none | all | odd — which words get the accent colour" }, cadence: { type: "number", default: 1, min: 0.25, max: 4, help: "Words per second multiplier" }, outline: { type: "number", default: 0, min: 0, max: 1, help: "Outline-only text amount" }, stretch: { type: "number", default: 0, min: 0, max: 1, help: "Vertical squash/stretch on impact" } } },
  "typography-card": { desc: "Editorial typography layouts: headline, subline and numbered lines with elegant reveals — titles, quotes, chapters, lists.", cost: 0.5, text: "required",
    params: { layout: { type: "string", default: "editorial", help: "editorial | quote | chapter | numbered | split | minimal" }, font: { type: "string", default: "Plus Jakarta Sans" }, reveal: { type: "string", default: "mask", help: "mask | fade | slide | blur | line" }, rule: { type: "number", default: 1, min: 0, max: 1, help: "Decorative rule lines" }, number: { type: "number", default: null, help: "Chapter number to display" } } },
  "liquid-blobs": { desc: "Organic colour blobs blending like liquid ink, soft focus and grain.", cost: 1.1, text: "optional",
    params: { count: { type: "integer", default: 7, min: 2, max: 24 }, softness: { type: "number", default: 0.75, min: 0.1, max: 1 }, warp: { type: "number", default: 0.5, min: 0, max: 2, help: "Organic wobble" }, blend: { type: "string", default: "screen", help: "screen | lighter | multiply | overlay" } } },
  "geo-grid": { desc: "Animated geometric tiling: Truchet arcs, hexagons, dot matrix, mosaic, triangles and stripes reacting to the beat.", cost: 1.0, text: "optional",
    params: { pattern: { type: "string", default: "truchet", help: "truchet | hex | dots | mosaic | triangles | stripes | weave | circuit" }, scale: { type: "number", default: 1, min: 0.3, max: 4 }, wave: { type: "number", default: 0.5, min: 0, max: 1, help: "Travelling wave strength" } } },
  "waveform": { desc: "Audio waveform and spectrum visualiser driven by the actual rendered mix (bass/mid/high energy per frame).", cost: 0.8, text: "optional",
    params: { style: { type: "string", default: "bars", help: "bars | line | mirror | dots | mirrored-line | fill" }, smooth: { type: "number", default: 0.6, min: 0, max: 1 }, history: { type: "integer", default: 96, min: 16, max: 240, help: "Scrolled history (line modes)" } } },
  "spectrum-ring": { desc: "Radial spectrum ring: frequency bands arranged in a circle around a centre title.", cost: 0.9, text: "optional",
    params: { bands: { type: "integer", default: 96, min: 24, max: 240 }, radius: { type: "number", default: 0.32, min: 0.1, max: 0.6 }, mirror: { type: "boolean", default: true } } },
  "starfield": { desc: "Hyperspace starfield with a soft nebula backdrop; warp speed follows the audio energy.", cost: 0.7, text: "optional",
    params: { density: { type: "integer", default: 700, min: 100, max: 4000 }, warp: { type: "number", default: 1, min: 0, max: 3 }, nebula: { type: "number", default: 0.7, min: 0, max: 1 } } },
  "sunset-drive": { desc: "Synthwave horizon: striped sun, ridge mountains and a perspective grid road scrolling to the beat.", cost: 1.0, text: "optional",
    params: { sun: { type: "number", default: 0.35, min: 0, max: 1, help: "Sun vertical position (0..1)" }, grid: { type: "number", default: 1, min: 0.1, max: 3 }, stripes: { type: "number", default: 0.5, min: 0, max: 1 } } },
  "topography": { desc: "Line landscapes: layered ridge lines and flowing contour fields from 3D value noise.", cost: 1.3, text: "optional",
    params: { lines: { type: "integer", default: 48, min: 8, max: 160 }, amplitude: { type: "number", default: 1, min: 0.2, max: 3 }, mode: { type: "string", default: "ridge", help: "ridge | contour | dots | wire" } } },
  "orbitals": { desc: "Stylised orbital system: glowing bodies on elliptical orbits with trails around a central star.", cost: 0.7, text: "optional",
    params: { bodies: { type: "integer", default: 6, min: 1, max: 16 }, eccentric: { type: "number", default: 0.35, min: 0, max: 0.8 }, tilt: { type: "number", default: 0.5, min: 0, max: 1 } } },
  "data-story": { desc: "Animated data storytelling: bar races, line charts, donut gauges and count-up statistics with labels.", cost: 0.5, text: "optional",
    params: { data: { type: "object", help: "bars:[{label,value}] | line:[{label,value}] | donut:[{label,value}] | stat:{value,label,prefix,suffix,decimals}" }, mode: { type: "string", default: "bars", help: "bars | line | donut | stat | combo" }, labels: { type: "boolean", default: true }, animate: { type: "string", default: "grow", help: "grow | rise | sweep | count" } } },
  "ink-smoke": { desc: "Ink in water: domain-warped noise rendered soft and dreamy, drifting slowly.", cost: 0.9, text: "optional",
    params: { density: { type: "number", default: 0.55, min: 0.1, max: 1 }, contrast: { type: "number", default: 0.5, min: 0.1, max: 1 }, flow: { type: "number", default: 0.6, min: 0, max: 2 } } },
  "bokeh": { desc: "Dreamy floating bokeh lights with dust motes on a soft gradient.", cost: 0.9, text: "optional",
    params: { count: { type: "integer", default: 90, min: 10, max: 500 }, size: { type: "number", default: 1, min: 0.3, max: 3 }, depth: { type: "number", default: 0.6, min: 0, max: 1 } } },
  "matrix-rain": { desc: "Glyph rain on a dark terminal backdrop; characters come from text.lines or a default set.", cost: 0.8, text: "optional",
    params: { glyphs: { type: "string", default: null, help: "Characters to rain (defaults to katakana + digits)" }, columns: { type: "integer", default: 70, min: 20, max: 200 }, rate: { type: "number", default: 1, min: 0.2, max: 4 } } },
  "paper-cutout": { desc: "Layered paper-cut landscape with soft shadows, parallax and a sun or moon.", cost: 0.6, text: "optional",
    params: { layers: { type: "integer", default: 7, min: 3, max: 12 }, drift: { type: "number", default: 1, min: 0, max: 3 }, celestial: { type: "string", default: "sun", help: "sun | moon | none" } } },
  "radial-tunnel": { desc: "Rushing concentric tunnel with rays and rings, pulsing to the kick.", cost: 0.7, text: "optional",
    params: { shape: { type: "integer", default: 0, min: 0, max: 10, help: "0 = circle, 3..10 = polygon sides" }, rings: { type: "integer", default: 24, min: 6, max: 80 }, rays: { type: "integer", default: 18, min: 0, max: 72 } } },
  "ascii-field": { desc: "ASCII art of a flowing noise field — retro terminal aesthetic.", cost: 0.7, text: "optional",
    params: { charset: { type: "string", default: " .:-=+*#%@" }, cell: { type: "integer", default: 12, min: 6, max: 32 }, invert: { type: "boolean", default: false } } },
  "circuit-flow": { desc: "Circuit-board traces with travelling data pulses and glowing nodes.", cost: 0.9, text: "optional",
    params: { spacing: { type: "integer", default: 72, min: 32, max: 200 }, pulses: { type: "integer", default: 60, min: 5, max: 300 }, split: { type: "number", default: 0.4, min: 0, max: 1 } } },
  "glsl": { desc: "Your own GLSL fragment shader (pass `shader` or legacy `visual.scene`). Uniforms: u_time, u_resolution, u_energy, u_beat, u_cut, u_seed, u_bass, u_mid, u_high, u_progress.", cost: 8, webgl: true, text: false,
    params: {} },
};

export const SCENE_IDS = Object.keys(SCENES);

/** Renders provided DOM/CSS/JS code (no preset). */
export const CUSTOM_SCENE_ID = "custom";

export function describeScenes() {
  return SCENE_IDS.map((id) => {
    const s = SCENES[id];
    const params = Object.keys(s.params);
    return `${id.padEnd(16)} cost x${s.cost}${s.webgl ? ", WebGL" : ""}${s.text ? `, text: ${s.text}` : ""} — ${s.desc}${params.length ? ` Params: ${params.join(", ")}` : ""}`;
  }).join("\n");
}
