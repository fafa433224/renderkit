import { defaultMusic, defaultSpec, sceneParamDefaultValues, type StudioSpec } from "./spec";

export const GLSL_TEMPLATE = `#version 300 es
// RenderKit GLSL fragment shader (GLSL ES 3.00). Uniforms are set every frame:
//   u_time (s)  u_resolution (px)  u_progress (0..1)  u_seed (0..1)
//   u_energy  u_beat  u_cut  u_bass  u_mid  u_high  (0..1, from the rendered mix)
precision highp float;
uniform float u_time;
uniform vec2 u_resolution;
uniform float u_progress;
uniform float u_seed;
uniform float u_bass;
uniform float u_beat;
out vec4 outColor;

void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_resolution.xy) / u_resolution.y;
  float t = u_time * 0.6 + u_seed * 10.0;
  // interference field
  float v = sin(p.x * 6.0 + t) * cos(p.y * 5.0 - t * 1.3);
  float w = 0.5 + 0.5 * sin(length(p) * 12.0 - t * 2.0);
  vec3 amber  = vec3(0.95, 0.72, 0.02);
  vec3 violet = vec3(0.55, 0.36, 0.96);
  vec3 col = mix(amber, violet, 0.5 + 0.5 * v) * (0.30 + 0.70 * w);
  col += u_bass * 0.3 * exp(-abs(sin(p.x * 24.0 + u_time)) * 5.0);
  col *= 1.0 + 0.25 * u_beat;
  col *= smoothstep(1.25, 0.35, length(p));           // vignette
  outColor = vec4(col, 1.0);
}`;

export const HTML_TEMPLATE = `<canvas id="c"></canvas>
<div id="badge">RenderKit custom scene</div>`;

export const CSS_TEMPLATE = `html, body { margin: 0; background: #0b0705; overflow: hidden; }
canvas { display: block; width: 100vw; height: 100vh; }
#badge {
  position: fixed; left: 4%; bottom: 6%;
  font: 600 3vmin/1.2 "Plus Jakarta Sans", system-ui, sans-serif;
  color: #F4F4F5; letter-spacing: 0.02em;
}`;

export const JS_TEMPLATE = `// RenderKit custom scene — deterministic, no external assets.
// RenderKit calls window.renderFrame(time, frame, rk) for every frame on a
// virtual clock (never Date.now()/requestAnimationFrame timing for visuals).
// window.__RK__  = { width, height, fps, duration, aspect, seed, frame, time }
// window.__EVENTS__ = [{ time, type, freq, amp }]  (the SFX timeline)
// window.__CUTS__   = [t1, t2, ...]                (rhythm cuts)
const c = document.getElementById("c");
const ctx = c.getContext("2d");
let w = 0, h = 0;
function size(rk) {
  w = c.width = rk.width;
  h = c.height = rk.height;
}
size(window.__RK__ || { width: 1280, height: 720 });
const events = window.__EVENTS__ || [];
const lastHit = (t) => events.reduce((m, e) => (e.time <= t && e.time > m ? e.time : m), -1);

window.renderFrame = (time, frame, rk) => {
  if (w !== rk.width || h !== rk.height) size(rk);
  const t = time;
  ctx.fillStyle = "#0b0705";
  ctx.fillRect(0, 0, w, h);
  const hit = Math.max(0, 1 - (t - lastHit(t)) * 4); // decays 250ms after each SFX hit
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2 + t * 0.35;
    const r = Math.min(w, h) * (0.22 + 0.06 * Math.sin(t * 1.3 + i)) * (1 + 0.4 * hit);
    ctx.beginPath();
    ctx.arc(w / 2 + Math.cos(a) * w * 0.3, h / 2 + Math.sin(a) * h * 0.3, r * 0.12, 0, Math.PI * 2);
    ctx.fillStyle = \`hsla(\${(i * 26 + t * 40) % 360} 90% 60% / 0.85)\`;
    ctx.fill();
  }
  ctx.fillStyle = "#F4F4F5";
  ctx.font = \`700 \${Math.round(h * 0.05)}px "Plus Jakarta Sans", sans-serif\`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("Custom scene · frame " + frame, w / 2, h * 0.9);
};`;

// ------------------------------------------------------------------ Studio templates
const set = (s: StudioSpec, patch: Partial<StudioSpec>): StudioSpec => ({ ...s, ...patch });

export interface StudioTemplate { id: string; name: string; desc: string; tags: string[]; build: () => StudioSpec }
export const STUDIO_TEMPLATES: StudioTemplate[] = [
  {
    id: "kinetic", name: "Kinetic launch", desc: "Slam-in typography, synthwave beat, voiceover + captions", tags: ["16:9", "text", "voice"],
    build: () => defaultSpec(),
  },
  {
    id: "trailer", name: "Cinematic trailer", desc: "Neon wireframe sculpture, braams + riser, letterboxed", tags: ["16:9", "trailer"],
    build: () => {
      const s = defaultSpec();
      s.title = "Neon Wireframe — Trailer"; s.concept = "A braam, a riser, a torus knot: the trailer cut."; s.tags = ["trailer", "wireframe"];
      s.scene = { id: "neon-wireframe", params: { ...sceneParamDefaultValues("neon-wireframe"), trails: 0.6 }, shader: "", html: "", css: "", js: "" };
      s.common = { ...s.common, palette: "synth", glow: 1.6, hueShift: 20 };
      s.text = { lines: [], headline: "", subline: "" };
      s.duration = 10; s.post = { ...s.post, vignette: 0.55, grain: 0.14, letterbox: 0.09, fadeIn: 0.5, fadeOut: 0.8 };
      s.audio = { ...s.audio, musicStyle: "trailer", music: defaultMusic("trailer"), sfx: [
        { type: "riser", time: 0, dur: 2, freq: 90, amp: 0.5, pan: 0 },
        { type: "hit", time: 2, dur: 1.6, freq: 55, amp: 0.85, pan: 0, detune: 0.02, growl: 0.5 },
        { type: "whoosh", time: 5.8, dur: 0.7, freq: 300, amp: 0.55, pan: -0.4 },
        { type: "sub_drop", time: 6.5, dur: 1.4, freq: 70, amp: 0.9, pan: 0 },
        { type: "ui_click", time: 8.9, dur: 0.03, freq: 2600, amp: 0.4, pan: 0.3 },
      ] };
      s.voice = { ...s.voice, on: false };
      s.captions = { ...s.captions, enabled: "off" };
      s.rhythm = { cuts: [2, 4, 6, 6.5], beatLock: true, accelerando: true, acc: { start: 6.5, end: 9.5, from: 0.5, to: 0.12 } };
      return s;
    },
  },
  {
    id: "quote", name: "Lofi quote · 9:16", desc: "Editorial quote card, chillhop, British voice, boxed captions", tags: ["9:16", "voice"],
    build: () => {
      const s = defaultSpec();
      s.title = "Quote Card — Make it obvious"; s.concept = "A short editorial quote with an elegant mask reveal."; s.tags = ["quote", "lofi"];
      s.aspect = "9:16"; s.resolution = "base";
      s.scene = { id: "typography-card", params: { ...sceneParamDefaultValues("typography-card"), layout: "quote", number: null }, shader: "", html: "", css: "", js: "" };
      s.common = { ...s.common, palette: "pastel", speed: 0.8 };
      s.text = { lines: ["Simplicity is the ultimate sophistication.", "— Leonardo da Vinci"], headline: "Quote", subline: "Chapter 01" };
      s.duration = 10;
      s.audio = { ...s.audio, musicStyle: "lofi", music: defaultMusic("lofi"), sfx: [{ type: "ui_pop", time: 0.4, dur: 0.12, freq: 600, amp: 0.4, pan: 0 }] };
      s.voice = { ...s.voice, on: true, mode: "text", voice: "bf_isabella", text: "Simplicity is the ultimate sophistication. Leonardo da Vinci." };
      s.captions = { enabled: "on", style: "boxed", position: "bottom", scale: 1, maxChars: 36, align: "center" };
      s.rhythm = { cuts: [3.5], beatLock: true, accelerando: false, acc: { start: 0.5, end: 10, from: 0.8, to: 0.15 } };
      return s;
    },
  },
  {
    id: "data", name: "Data story", desc: "Bar-race statistics with labels, corporate bed, lower-third captions", tags: ["16:9", "data"],
    build: () => {
      const s = defaultSpec();
      s.title = "Data Story — Why RenderKit"; s.concept = "Four numbers that explain the platform."; s.tags = ["data", "business"];
      s.scene = { id: "data-story", params: { mode: "bars", labels: true, animate: "grow", data: { bars: [{ label: "Scenes", value: 21 }, { label: "SFX", value: 89 }, { label: "Music styles", value: 15 }, { label: "Voices", value: 12 }] } }, shader: "", html: "", css: "", js: "" };
      s.common = { ...s.common, palette: "ocean" };
      s.text = { lines: [], headline: "", subline: "" };
      s.duration = 12;
      s.audio = { ...s.audio, musicStyle: "corporate", music: defaultMusic("corporate"), sfx: [0.4, 3, 5.6, 8.2].map((t) => ({ type: "ui_blip", time: t, dur: 0.12, freq: 1040, amp: 0.35, pan: 0 })) };
      s.voice = { ...s.voice, on: true, mode: "segments", segments: [
        { time: 0.3, text: "Twenty-one procedural scenes.", voice: null, gap: 0.25 },
        { time: 3, text: "Eighty-nine synthesized sound effects.", voice: null, gap: 0.25 },
        { time: 5.6, text: "Fifteen music styles, twelve voices.", voice: null, gap: 0.25 },
        { time: 9, text: "All from a single URL.", voice: null, gap: 0.25 },
      ] };
      s.captions = { enabled: "on", style: "lower-third", position: "bottom", scale: 1, maxChars: 42, align: "left" };
      s.rhythm = { cuts: [3, 5.6, 8.2], beatLock: false, accelerando: false, acc: { start: 0.5, end: 12, from: 0.8, to: 0.15 } };
      return s;
    },
  },
  {
    id: "blobs", name: "Ambient blobs · 1:1", desc: "Liquid ink loop with an ambient bed, no voice", tags: ["1:1", "loop"],
    build: () => {
      const s = defaultSpec();
      s.title = "Liquid Ink — Ambient Loop"; s.concept = "Organic colour blobs blending like liquid ink."; s.tags = ["ambient", "loop"];
      s.aspect = "1:1"; s.resolution = "base";
      s.scene = { id: "liquid-blobs", params: { ...sceneParamDefaultValues("liquid-blobs"), count: 9, softness: 0.85 }, shader: "", html: "", css: "", js: "" };
      s.common = { ...s.common, palette: "aurora", speed: 0.7, glow: 1.3 };
      s.text = { lines: [], headline: "", subline: "" };
      s.duration = 12;
      s.audio = { ...s.audio, musicStyle: "ambient", music: defaultMusic("ambient"), sfx: [{ type: "bell", time: 1, dur: 1.8, freq: 440, amp: 0.3, pan: -0.3 }, { type: "bell", time: 6.5, dur: 1.8, freq: 660, amp: 0.25, pan: 0.3 }] };
      s.voice = { ...s.voice, on: false };
      s.captions = { ...s.captions, enabled: "off" };
      s.rhythm = { cuts: [], beatLock: true, accelerando: false, acc: { start: 0.5, end: 12, from: 0.8, to: 0.15 } };
      return s;
    },
  },
  {
    id: "glsl", name: "GLSL plasma", desc: "Custom fragment shader, techno bed, 9:16", tags: ["9:16", "glsl"],
    build: () => {
      const s = defaultSpec();
      s.title = "GLSL — Interference"; s.concept = "A hand-written fragment shader driven by bass energy."; s.tags = ["glsl", "shader"];
      s.aspect = "9:16"; s.resolution = "base";
      s.scene = { id: "glsl", params: {}, shader: GLSL_TEMPLATE, html: "", css: "", js: "" };
      s.common = { ...s.common, palette: "neon" };
      s.text = { lines: [], headline: "", subline: "" };
      s.duration = 8;
      s.audio = { ...s.audio, musicStyle: "techno", music: defaultMusic("techno"), sfx: [{ type: "impact", time: 0, dur: 0.9, freq: 55, amp: 0.9, pan: 0 }] };
      s.voice = { ...s.voice, on: false };
      s.captions = { ...s.captions, enabled: "off" };
      s.rhythm = { cuts: [4], beatLock: true, accelerando: false, acc: { start: 0.5, end: 8, from: 0.8, to: 0.15 } };
      return s;
    },
  },
];
