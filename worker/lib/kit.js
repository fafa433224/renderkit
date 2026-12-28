/**
 * RenderKit v2 — page runtime kit.
 *
 * buildKitSource(ctx) returns the JS source evaluated in every scene page (and in custom /
 * glsl pages). It defines the documented contract:
 *   window.__RK__   virtual clock / job context (see edge/lib/manual.js "Custom scene contract")
 *   window.__SEEK__ per-frame entry point used by the renderer: pause + seek WAAPI animations,
 *                   set time, await window.renderFrame(time, frame, rk), update caption overlay
 *   window.RK      helper kit: rng, noise, easing, colour, palette, sprites, draw, audio helpers
 * Everything is a pure function of (time, frame): no Math.random / Date / timers.
 *
 * ctx fields: { width, height, fps, duration, aspect, seed, cuts:number[], events:[{t,kind,amp}],
 *               voRanges:[[s,e]], audio:{fps, frames:[{rms,bass,mid,high}]}|null, bpm,
 *               paletteId, hueShift, bg, hasVoiceover }
 */
import { resolvePalette } from "./palettes.js";

const round3 = (v) => Math.round(Number(v) * 1000) / 1000;

export function buildKitSource(ctx = {}) {
  const width = Number(ctx.width) || 1280;
  const height = Number(ctx.height) || 720;
  const fps = Number(ctx.fps) || 30;
  const duration = Number(ctx.duration) || 5;
  const aspect = ctx.aspect || (height > width ? "9:16" : width === height ? "1:1" : "16:9");
  const seed = (Number.isFinite(Number(ctx.seed)) ? Math.abs(Math.floor(Number(ctx.seed))) : 7) >>> 0;
  const cuts = (Array.isArray(ctx.cuts) ? ctx.cuts : []).map(Number).filter(Number.isFinite).map(round3).sort((a, b) => a - b);
  const events = (Array.isArray(ctx.events) ? ctx.events : [])
    .map((e) => [round3(+e.t || 0), String(e.kind || "hit"), Math.min(2, +e.amp || 0.8)])
    .sort((a, b) => a[0] - b[0]);
  const voRanges = (Array.isArray(ctx.voRanges) ? ctx.voRanges : []).map((r) => [round3(+r[0] || 0), round3(+r[1] || 0)]);
  const palette = resolvePalette(ctx.paletteId, ctx.hueShift, ctx.bg);
  const audioIn = ctx.audio && Array.isArray(ctx.audio.frames) && ctx.audio.frames.length ? ctx.audio : null;
  const audio = audioIn
    ? { fps: Number(audioIn.fps) || fps, data: audioIn.frames.map((f) => [num01(f.rms), num01(f.bass), num01(f.mid), num01(f.high)]) }
    : null;
  const bpm = Math.min(300, Math.max(20, Number(ctx.bpm) || 120));
  const hasVoiceover = !!ctx.hasVoiceover;

  // Page source: plain ES2018, no backticks, no regex — safe inside this template literal.
  return `(function () {
"use strict";
var W = ${width}, H = ${height}, FPS = ${fps}, DUR = ${duration};
var SEED = ${seed};
var CUTS = ${JSON.stringify(cuts)};
var EVENTS = ${JSON.stringify(events)};
var VO_RANGES = ${JSON.stringify(voRanges)};
var AUDIO = ${audio ? JSON.stringify(audio) : "null"};
var BPM = ${bpm};
var TOTAL = Math.max(1, Math.round(FPS * DUR));
var TAU = Math.PI * 2;
var PORTRAIT = H > W;

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function lerp(a, b, t) { return a + (b - a) * t; }
function mulberry32(a) {
  var t = (a >>> 0) || 1;
  return function () {
    t += 0x6d2b79f5;
    var r = t;
    r = Math.imul(r ^ (r >>> 15), r | 1);
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}
function hash2(a, b) {
  var n = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(SEED | 0, 1442695041);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function hash3(a, b, c) {
  var n = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 2147483647) + Math.imul(SEED | 0, 1442695041);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function smooth(t) { return t * t * (3 - 2 * t); }
function noise2(x, y) {
  var ix = Math.floor(x), iy = Math.floor(y);
  var ux = smooth(x - ix), uy = smooth(y - iy);
  var v00 = hash2(ix, iy), v10 = hash2(ix + 1, iy), v01 = hash2(ix, iy + 1), v11 = hash2(ix + 1, iy + 1);
  return lerp(lerp(v00, v10, ux), lerp(v01, v11, ux), uy) * 2 - 1;
}
function noise3(x, y, z) {
  var ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  var ux = smooth(x - ix), uy = smooth(y - iy), uz = smooth(z - iz);
  var v000 = hash3(ix, iy, iz), v100 = hash3(ix + 1, iy, iz), v010 = hash3(ix, iy + 1, iz), v110 = hash3(ix + 1, iy + 1, iz);
  var v001 = hash3(ix, iy, iz + 1), v101 = hash3(ix + 1, iy, iz + 1), v011 = hash3(ix, iy + 1, iz + 1), v111 = hash3(ix + 1, iy + 1, iz + 1);
  var x00 = lerp(v000, v100, ux), x10 = lerp(v010, v110, ux), x01 = lerp(v001, v101, ux), x11 = lerp(v011, v111, ux);
  return lerp(lerp(x00, x10, uy), lerp(x01, x11, uy), uz) * 2 - 1;
}
function fbm(x, y, oct, lac, gain) {
  var o = oct || 4, l = lac || 2, g = gain === undefined ? 0.5 : gain;
  var a = 0.5, f = 1, s = 0, n = 0;
  for (var i = 0; i < o; i++) { s += a * noise2(x * f, y * f); n += a; a *= g; f *= l; }
  return s / n;
}
var ease = {
  linear: function (t) { return t; },
  inQuad: function (t) { return t * t; },
  outQuad: function (t) { return 1 - (1 - t) * (1 - t); },
  inOutQuad: function (t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; },
  inCubic: function (t) { return t * t * t; },
  outCubic: function (t) { return 1 - Math.pow(1 - t, 3); },
  inOutCubic: function (t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; },
  outQuart: function (t) { return 1 - Math.pow(1 - t, 4); },
  inOutQuart: function (t) { return t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2; },
  outQuint: function (t) { return 1 - Math.pow(1 - t, 5); },
  inExpo: function (t) { return t <= 0 ? 0 : Math.pow(2, 10 * t - 10); },
  outExpo: function (t) { return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t); },
  inOutSine: function (t) { return -(Math.cos(Math.PI * t) - 1) / 2; },
  outSine: function (t) { return Math.sin((t * Math.PI) / 2); },
  outBack: function (t) { var c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); },
  outElastic: function (t) { if (t <= 0) return 0; if (t >= 1) return 1; return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * ((TAU) / 3)) + 1; },
  inOutExpo: function (t) { return t <= 0 ? 0 : t >= 1 ? 1 : t < 0.5 ? Math.pow(2, 20 * t - 10) / 2 : (2 - Math.pow(2, -20 * t + 10)) / 2; },
};
function env(t, keys) {
  if (!keys || !keys.length) return 0;
  if (t <= keys[0][0]) return keys[0][1];
  for (var i = 1; i < keys.length; i++) {
    if (t <= keys[i][0]) {
      var t0 = keys[i - 1][0], v0 = keys[i - 1][1], t1 = keys[i][0], v1 = keys[i][1];
      var u = clamp((t - t0) / Math.max(1e-6, t1 - t0), 0, 1);
      return lerp(v0, v1, u * u * (3 - 2 * u));
    }
  }
  return keys[keys.length - 1][1];
}

// ---- colour
function hexToRgb(hex) {
  var n = parseInt(String(hex).replace("#", ""), 16);
  return Number.isFinite(n) ? [(n >> 16) & 255, (n >> 8) & 255, n & 255] : [255, 255, 255];
}
function rgbToHex(r, g, b) {
  function h(v) { return clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0"); }
  return "#" + h(r) + h(g) + h(b);
}
function mix(c1, c2, t) { var a = hexToRgb(c1), b = hexToRgb(c2); return rgbToHex(lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)); }
function rgba(hex, a) { var c = hexToRgb(hex); return "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + clamp(+a || 0, 0, 1) + ")"; }
function hsl(h, s, l, a) {
  var hh = ((h % 360) + 360) % 360 / 360, ll = clamp(l, 0, 100) / 100, ss = clamp(s, 0, 100) / 100;
  var q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss, p = 2 * ll - q;
  var chan = function (t) { if (t < 0) t += 1; if (t > 1) t -= 1; if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < 0.5) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; };
  var r = Math.round(chan(hh + 1 / 3) * 255), g = Math.round(chan(hh) * 255), b = Math.round(chan(hh - 1 / 3) * 255);
  return a === undefined ? rgbToHex(r, g, b) : "rgba(" + r + "," + g + "," + b + "," + clamp(a, 0, 1) + ")";
}
function hueShift(hex, deg) {
  var c = hexToRgb(hex).map(function (v) { return v / 255; });
  var max = Math.max(c[0], c[1], c[2]), min = Math.min(c[0], c[1], c[2]);
  var h = 0, s = 0, l = (max + min) / 2, d = max - min;
  if (d) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === c[0]) h = ((c[1] - c[2]) / d + (c[1] < c[2] ? 6 : 0)) / 6;
    else if (max === c[1]) h = ((c[2] - c[0]) / d + 2) / 6;
    else h = ((c[0] - c[1]) / d + 4) / 6;
  }
  return hsl((h + (deg || 0) / 360) * 360, s * 100, l * 100);
}

// ---- timeline / rhythm
function energy(time, decay) {
  var d = decay || 0.28, e = 0;
  for (var i = 0; i < EVENTS.length; i++) {
    var dt = time - EVENTS[i][0];
    if (dt < 0) break;
    if (dt < d * 6) e += EVENTS[i][2] * Math.exp(-dt / d);
  }
  return Math.min(1.5, e);
}
function pulse(time, decay) { return energy(time, decay || 0.12); }
function beatPhase(t) { var b = (t * BPM) / 60; return b - Math.floor(b); }
function beatPulse(t) { var p = beatPhase(t); return (1 - p) * (1 - p); }
function beatBar(t) { return Math.floor(((t * BPM) / 60) / 4); }
function cutIndex(time) { var n = 0; while (n < CUTS.length && CUTS[n] <= time + 1e-6) n++; return n; }
function sinceCut(time) { var i = cutIndex(time) - 1; return i >= 0 ? time - CUTS[i] : time; }
function nextCut(time) { for (var i = 0; i < CUTS.length; i++) if (CUTS[i] > time + 1e-6) return CUTS[i]; return DUR; }

// ---- audio (real mix energies when available, otherwise a synthetic envelope from events + beat)
var AUDIO_TABLE = null;
var SILENT = { rms: 0, bass: 0, mid: 0, high: 0 };
function buildAudioTable() {
  var tbl = new Array(TOTAL), i, f;
  if (AUDIO) {
    var n = AUDIO.data.length, afps = AUDIO.fps || FPS, sm = new Array(n);
    for (i = 0; i < n; i++) {
      var p = AUDIO.data[Math.max(0, i - 1)], v = AUDIO.data[i], q = AUDIO.data[Math.min(n - 1, i + 1)];
      sm[i] = [(p[0] + 2 * v[0] + q[0]) / 4, (p[1] + 2 * v[1] + q[1]) / 4, (p[2] + 2 * v[2] + q[2]) / 4, (p[3] + 2 * v[3] + q[3]) / 4];
    }
    for (f = 0; f < TOTAL; f++) {
      var pos = (f / FPS) * afps, i0 = clamp(Math.floor(pos), 0, n - 1), i1 = Math.min(n - 1, i0 + 1), u = pos - Math.floor(pos);
      var a = sm[i0], b = sm[i1];
      tbl[f] = { rms: lerp(a[0], b[0], u), bass: lerp(a[1], b[1], u), mid: lerp(a[2], b[2], u), high: lerp(a[3], b[3], u) };
    }
  } else {
    var scale = EVENTS.length ? 0.8 : 0.4;
    for (f = 0; f < TOTAL; f++) {
      var t = f / FPS, e = energy(t, 0.2), bp = beatPulse(t);
      tbl[f] = { rms: clamp((e * 0.7 + bp * 0.3) * scale, 0, 1), bass: clamp((e * 0.8 + bp * 0.5) * scale, 0, 1), mid: clamp(e * 0.5 * scale, 0, 1), high: clamp((e * 0.4 + (Math.floor(t * BPM / 30) % 2 ? 0.35 : 0.1)) * scale, 0, 1) };
    }
  }
  AUDIO_TABLE = tbl;
}
function audioAt(frame) {
  if (!AUDIO_TABLE) buildAudioTable();
  var f = Math.round(frame);
  return AUDIO_TABLE[clamp(f, 0, TOTAL - 1)];
}

// ---- canvas + sprites
var CANVAS = null;
function getCanvas() {
  if (CANVAS) return CANVAS;
  CANVAS = document.getElementById("rk-canvas");
  if (!CANVAS) {
    CANVAS = document.createElement("canvas");
    CANVAS.id = "rk-canvas";
    CANVAS.setAttribute("style", "position:absolute;left:0;top:0;width:" + W + "px;height:" + H + "px");
    (document.getElementById("rk-stage") || document.body).appendChild(CANVAS);
  }
  if (CANVAS.width !== W) CANVAS.width = W;
  if (CANVAS.height !== H) CANVAS.height = H;
  return CANVAS;
}
function ctx2d() { var c = getCanvas().getContext("2d"); c.imageSmoothingEnabled = true; c.imageSmoothingQuality = "high"; return c; }
function gl2() { var opts = { preserveDrawingBuffer: true, antialias: false, alpha: false, powerPreference: "low-power" }; return getCanvas().getContext("webgl2", opts) || getCanvas().getContext("webgl", opts); }
var SPRITES = {};
function glowSprite(color, size) {
  var s = Math.max(4, Math.round(size || 64)), key = color + "|" + s;
  var sp = SPRITES[key];
  if (sp) return sp;
  var cv = document.createElement("canvas");
  cv.width = cv.height = s;
  var c = cv.getContext("2d");
  var g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  var rgb = hexToRgb(color);
  g.addColorStop(0, "rgba(255,255,255,0.95)");
  g.addColorStop(0.18, "rgba(" + rgb.join(",") + ",0.85)");
  g.addColorStop(0.45, "rgba(" + rgb.join(",") + ",0.32)");
  g.addColorStop(1, "rgba(" + rgb.join(",") + ",0)");
  c.fillStyle = g;
  c.fillRect(0, 0, s, s);
  SPRITES[key] = cv;
  return cv;
}
function roundRect(c, x, y, w, h, r) {
  var rr = Math.min(typeof r === "number" ? r : 0, Math.abs(w) / 2, Math.abs(h) / 2);
  if (typeof r === "object") rr = [Math.min(r[0] || 0, Math.abs(w) / 2, Math.abs(h) / 2), Math.min(r[1] || 0, Math.abs(w) / 2, Math.abs(h) / 2), Math.min(r[2] || 0, Math.abs(w) / 2, Math.abs(h) / 2), Math.min(r[3] || 0, Math.abs(w) / 2, Math.abs(h) / 2)];
  c.beginPath();
  if (typeof rr === "number") {
    if (rr <= 0) { c.rect(x, y, w, h); return; }
    c.moveTo(x + rr, y); c.arcTo(x + w, y, x + w, y + h, rr); c.arcTo(x + w, y + h, x, y + h, rr); c.arcTo(x, y + h, x, y, rr); c.arcTo(x, y, x + w, y, rr);
  } else {
    c.moveTo(x + rr[0], y); c.lineTo(x + w - rr[1], y); c.arcTo(x + w, y, x + w, y + rr[1], rr[1]); c.lineTo(x + w, y + h - rr[2]); c.arcTo(x + w, y + h, x + w - rr[2], y + h, rr[2]); c.lineTo(x + rr[3], y + h); c.arcTo(x, y + h, x, y + h - rr[3], rr[3]); c.lineTo(x, y + rr[0]); c.arcTo(x, y, x + rr[0], y, rr[0]);
  }
  c.closePath();
}
function setTracking(c, tr) {
  if ("letterSpacing" in c) c.letterSpacing = (tr || 0) + "px";   // native letter spacing (per-glyph draws are slow)
}
function textWidth(c, str, tracking) {
  var tr = tracking || 0;
  if ("letterSpacing" in c) { setTracking(c, tr); return c.measureText(String(str)).width; }
  var chars = Array.from(String(str)), total = 0;
  for (var i = 0; i < chars.length; i++) total += c.measureText(chars[i]).width + tr;
  return chars.length ? total - tr : 0;
}
function drawText(c, str, x, y, o) {
  o = o || {};
  if (o.font) c.font = o.font;
  if (o.color) c.fillStyle = o.color;
  if (o.align) c.textAlign = o.align;
  if (o.baseline) c.textBaseline = o.baseline;
  var tr = o.tracking || 0;
  if ("letterSpacing" in c) {
    setTracking(c, tr);
    c.fillText(str, x, y);
    setTracking(c, 0);
    return c.measureText(str).width;
  }
  var chars = Array.from(String(str)), widths = [], total = 0, i;
  for (i = 0; i < chars.length; i++) { var w = c.measureText(chars[i]).width + tr; widths.push(w); total += w; }
  if (chars.length) total -= tr;
  if (!tr) { c.fillText(str, x, y); return total; }
  var prev = c.textAlign, cx = x;
  if (prev === "center") cx = x - total / 2; else if (prev === "right") cx = x - total;
  c.textAlign = "left";
  for (i = 0; i < chars.length; i++) { c.fillText(chars[i], cx, y); cx += widths[i]; }
  c.textAlign = prev;
  return total;
}
function wrapText(c, str, maxWidth) {
  var words = String(str).split(/\\s+/).filter(Boolean), lines = [], line = "";
  for (var i = 0; i < words.length; i++) {
    var test = line ? line + " " + words[i] : words[i];
    if (line && c.measureText(test).width > maxWidth) { lines.push(line); line = words[i]; } else line = test;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}
function fitFont(c, str, fontOf, maxW, size, minSize) {
  var s = size, lo = minSize || 10;
  while (s > lo) {
    c.font = fontOf(s);
    if (textWidth(c, str, 0) <= maxW) break;
    s -= Math.max(1, s * 0.04);
  }
  c.font = fontOf(Math.max(lo, s));
  return Math.max(lo, s);
}
function safeRect() {
  var top = PORTRAIT ? 0.09 : 0.05, bottom = HAS_VO ? (PORTRAIT ? 0.3 : 0.25) : (PORTRAIT ? 0.18 : 0.08);
  var side = PORTRAIT ? 0.07 : 0.05;
  return { x: W * side, y: H * top, w: W * (1 - 2 * side), h: H * (1 - top - bottom) };
}

var HAS_VO = ${hasVoiceover};
var RK = {
  W: W, H: H, fps: FPS, duration: DUR, seed: SEED, TAU: TAU, totalFrames: TOTAL,
  clamp: clamp, lerp: lerp, mix: mix, rgba: rgba, hsl: hsl, hueShift: hueShift,
  rng: function (i) { return mulberry32(Math.imul((i | 0) + 1, 0x9e3779b1) ^ (SEED >>> 0) ^ 0x5bd1e995); },
  pick: function (r, arr) { return arr[Math.floor(r * arr.length) % arr.length]; },
  hash2: hash2, hash3: hash3, noise2: noise2, noise3: noise3, fbm: fbm,
  ease: ease, env: env, smooth: smooth,
  palette: ${JSON.stringify(palette)},
  pal: function (i) { var cs = RK.palette.colors; return cs[((i % cs.length) + cs.length) % cs.length]; },
  glowSprite: glowSprite, roundRect: roundRect, text: drawText, textWidth: textWidth, wrapText: wrapText, fitFont: fitFont,
  ctx: ctx2d, gl: gl2, canvas: getCanvas,
  audio: audioAt, energy: energy, pulse: pulse,
  beatPhase: beatPhase, beat: beatPhase, beatPulse: beatPulse, beatBar: beatBar,
  cutIndex: cutIndex, sinceCut: sinceCut, nextCut: nextCut, cuts: CUTS, events: EVENTS, bpm: BPM,
  voRanges: VO_RANGES, hasVoiceover: HAS_VO, safe: safeRect, aspect: ${JSON.stringify(aspect)},
  FONT: { display: "'Bricolage Grotesque', 'Plus Jakarta Sans', sans-serif", ui: "'Plus Jakarta Sans', 'Bricolage Grotesque', sans-serif", mono: "'JetBrains Mono', monospace" },
  font: function (weight, size, family) { return (weight || 400) + " " + size + "px " + (family || RK.FONT.ui); },
};

window.RK = RK;
window.__RK__ = {
  width: W, height: H, fps: FPS, duration: DUR, aspect: ${JSON.stringify(aspect)}, seed: SEED,
  frame: 0, time: 0, palette: RK.palette, hasVoiceover: HAS_VO, cuts: CUTS, events: EVENTS,
};
window.__RK__.rk = RK;
window.__RK__.pal = RK.pal;

// ---- seeking
var ANIMS = [];
function seekAnims(time) {
  var live;
  try { live = document.getAnimations(); } catch (e) { live = []; }
  for (var i = 0; i < live.length; i++) if (ANIMS.indexOf(live[i]) < 0) ANIMS.push(live[i]);
  for (var j = 0; j < ANIMS.length; j++) {
    var a = ANIMS[j];
    try {
      a.pause();
      a.currentTime = time * 1000;
    } catch (e) { /* finished / cancelled animation: ignore */ }
  }
}
window.__SEEK__ = async function (frame) {
  var time = frame / FPS;
  window.__RK__.frame = frame;
  window.__RK__.time = time;
  seekAnims(time);
  if (typeof window.renderFrame === "function") {
    var p = window.renderFrame(time, frame, window.__RK__);
    if (p && typeof p.then === "function") await p;
  }
  seekAnims(time);
  if (window.__RK_CAPTIONS__) window.__RK_CAPTIONS__.update(time);
};
window.__RK_READY__ = true;
})();
`;
}

function num01(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
}

export default buildKitSource;
