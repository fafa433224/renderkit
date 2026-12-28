/**
 * RenderKit v2 — built-in scene presets + glsl + custom page builder.
 *
 *   buildScenePage(spec, ctx) -> { html, webgl, cost }
 *
 * Every preset page is a closed document (fonts embedded as data URLs, no network) that
 * defines window.renderFrame(time, frame, rk) as a pure function of (time, frame). Presets
 * draw with the 2D canvas (pre-rendered sprites, low-res offscreen buffers, typed arrays).
 *
 * ctx fields: { captions:[{start,end,text,words}], voRanges, audio:{fps,frames}|null, events:[{t,kind,amp}],
 *               cuts:number[], seed, bpm, fontsDir (absolute dir with *.woff2), jobDir }
 */
import fs from "node:fs";
import path from "node:path";
import { SCENES } from "./scene_index.js";
import { buildKitSource } from "./kit.js";
import { resolvePalette } from "./palettes.js";
import { captionLayer, luminance } from "./captions.js";

const FONT_FILES = {
  "Bricolage Grotesque": { file: "bricolage-grotesque-var-latin.woff2", weight: "200 800" },
  "Plus Jakarta Sans": { file: "plus-jakarta-sans-var-latin.woff2", weight: "200 800" },
  "JetBrains Mono": { file: "jetbrains-mono-var-latin.woff2", weight: "100 800" },
};

const COMMON_DEFAULTS = { speed: 1, intensity: 1, glow: 1, zoom: 1, kaleido: 1 };

/** Enum options of a string param from its "a | b | c — help" text (trailing "— help" stripped). */
function helpOptions(def) {
  if (!def || !def.help || def.type !== "string") return null;
  const parts = String(def.help).split("|").map((x) => x.trim());
  if (parts.length < 2) return null;
  const last = parts[parts.length - 1].split(/\s+—\s+/)[0].trim();
  if (!last) return null;
  parts[parts.length - 1] = last;
  return parts.every((x) => /^[\w .+()-]+$/.test(x)) ? parts : null;
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Merge defaults + validated sceneParams + common params into a clean P object. */
export function sanitizeParams(id, raw = {}) {
  const def = SCENES[id] || { params: {} };
  const P = {};
  const r = raw && typeof raw === "object" ? raw : {};
  for (const [key, d] of Object.entries(def.params || {})) {
    const v = r[key];
    if (d.type === "object") { P[key] = v && typeof v === "object" && !Array.isArray(v) ? v : d.default || null; continue; }
    if (d.type === "boolean") { P[key] = typeof v === "boolean" ? v : !!d.default; continue; }
    if (d.type === "number" || d.type === "integer") {
      let n = typeof v === "number" && Number.isFinite(v) ? v : d.default;
      if (typeof n !== "number" || !Number.isFinite(n)) n = d.default ?? 0;
      if (d.min !== undefined && d.max !== undefined) n = clamp(n, d.min, d.max);
      P[key] = d.type === "integer" ? Math.round(n) : n;
      continue;
    }
    if (d.type === "string") {
      const opts = helpOptions(d);
      let s = typeof v === "string" ? v.trim().toLowerCase() : "";
      if (opts && !opts.includes(s)) s = opts.find((o) => o.toLowerCase() === s) || String(d.default || opts[0]);
      P[key] = s || String(d.default || "");
      continue;
    }
    P[key] = v === undefined ? d.default : v;
  }
  for (const [key, val] of Object.entries(COMMON_DEFAULTS)) {
    const v = r[key];
    const n = typeof v === "number" && Number.isFinite(v) ? v : val;
    P[key] = key === "kaleido" ? Math.round(clamp(n, 1, 12)) : n;
  }
  if (r.palette !== undefined) P.paletteId = typeof r.palette === "string" ? r.palette : "ember";
  P.bg = typeof r.bg === "string" && /^#[0-9a-fA-F]{6}$/.test(r.bg) ? r.bg : null;
  P.hueShift = typeof r.hueShift === "number" && Number.isFinite(r.hueShift) ? clamp(r.hueShift, -180, 180) : 0;
  P.intensity = typeof r.intensity === "number" ? clamp(r.intensity, 0, 2) : 1;
  P.speed = clamp(P.speed, 0.1, 6);
  P.glow = clamp(P.glow, 0, 3);
  P.zoom = clamp(P.zoom, 0.3, 4);
  return P;
}

/** @font-face rules with the woff2 files embedded as data URLs (no network, any page origin). */
function fontsFaceCss(fontsDir) {
  let dir = fontsDir;
  if (!dir || !fs.existsSync(dir)) {
    const local = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "fonts");
    const pub = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..", "public", "fonts");
    dir = fs.existsSync(local) ? local : pub;
  }
  const dirs = [dir, "/tmp/rk-tools/fonts", path.join(process.cwd(), "public", "fonts")].filter((d) => d && fs.existsSync(d));
  let css = "";
  for (const [family, f] of Object.entries(FONT_FILES)) {
    const p = dirs.map((d) => path.join(d, f.file)).find((x) => fs.existsSync(x));
    if (!p) continue;
    const b64 = fs.readFileSync(p).toString("base64");
    css += `@font-face{font-family:'${family}';src:url(data:font/woff2;base64,${b64}) format('woff2');font-weight:${f.weight};font-style:normal;font-display:block;}\n`;
  }
  return css;
}

/* ---------------------------------------------------------------------------------------------
 * Shared page-side helpers (window.__S). No backticks / ${…} inside (String.raw template).
 * ---------------------------------------------------------------------------------------------- */
const SHARED_SRC = String.raw`
window.__RK_SCENES__ = {};
window.__S = (function () {
  var RK = window.RK, W = RK.W, H = RK.H, TAU = Math.PI * 2;
  var S = { W: W, H: H, TAU: TAU, RK: RK };
  ["min", "max", "abs", "pow", "sqrt", "sin", "cos", "tan", "atan2", "floor", "ceil", "round", "exp", "log", "hypot"].forEach(function (k) { S[k] = Math[k]; });
  S.PI = Math.PI;
  S.clamp = RK.clamp; S.lerp = RK.lerp; S.ease = RK.ease; S.noise2 = RK.noise2; S.noise3 = RK.noise3; S.fbm = RK.fbm;
  S.frac = function (x) { return x - Math.floor(x); };
  S.smooth = function (a, b, x) { var t = RK.clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  S.off = function (w, h) { var c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
  S.rgba = RK.rgba;

  // ---- sprites (pre-rendered at quantised native sizes -> unscaled blits, drawn additively)
  var SPR = {}, SIZES = [3, 4, 5, 6, 7, 8, 10, 12, 14, 17, 20, 24, 29, 35, 42, 50, 60, 72, 86, 104, 125, 150, 180, 220];
  function pickSize(s) { for (var i = 0; i < SIZES.length; i++) if (SIZES[i] >= s) return SIZES[i]; return SIZES[SIZES.length - 1]; }
  function sprite(kind, color, px) {
    var key = kind + "|" + color + "|" + px, c = SPR[key];
    if (c) return c;
    c = S.off(px, px);
    var g = c.getContext("2d"), m = px / 2, n = parseInt(String(color).replace("#", ""), 16), rg = ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255);
    if (kind === "ring") {
      g.strokeStyle = "rgba(" + rg + ",1)"; g.lineWidth = Math.max(1, px * 0.09); g.beginPath(); g.arc(m, m, m * 0.82, 0, TAU); g.stroke();
      g.lineWidth = Math.max(0.6, px * 0.03); g.strokeStyle = "rgba(255,255,255,0.45)"; g.beginPath(); g.arc(m, m, m * 0.82, 0, TAU); g.stroke();
    } else {
      var grad = g.createRadialGradient(m, m, 0, m, m, m);
      if (kind === "dot") { grad.addColorStop(0, "rgba(" + rg + ",1)"); grad.addColorStop(0.72, "rgba(" + rg + ",1)"); grad.addColorStop(0.92, "rgba(" + rg + ",0.45)"); grad.addColorStop(1, "rgba(" + rg + ",0)"); }
      else if (kind === "soft") { grad.addColorStop(0, "rgba(" + rg + ",1)"); grad.addColorStop(0.35, "rgba(" + rg + ",0.55)"); grad.addColorStop(1, "rgba(" + rg + ",0)"); }
      else if (kind === "core") { grad.addColorStop(0, "rgba(255,255,255,1)"); grad.addColorStop(0.3, "rgba(" + rg + ",1)"); grad.addColorStop(0.62, "rgba(" + rg + ",0.4)"); grad.addColorStop(1, "rgba(" + rg + ",0)"); }
      else { grad.addColorStop(0, "rgba(255,255,255,0.9)"); grad.addColorStop(0.16, "rgba(" + rg + ",0.9)"); grad.addColorStop(0.45, "rgba(" + rg + ",0.3)"); grad.addColorStop(1, "rgba(" + rg + ",0)"); }
      g.fillStyle = grad; g.fillRect(0, 0, px, px);
    }
    SPR[key] = c;
    return c;
  }
  S.spriteImg = sprite;
  S.sprite = function (ctx, x, y, size, color, alpha, kind) {
    var px = pickSize(size);
    if (px > 125) px = 125;                       // large sprites: scaled blit from the 125 px master
    var sp = sprite(kind || "glow", color, px);
    if (ctx.__snap) { x = Math.round(x); y = Math.round(y); }
    ctx.globalAlpha = alpha;
    if (px === size) ctx.drawImage(sp, x - px / 2, y - px / 2);
    else ctx.drawImage(sp, x - size / 2, y - size / 2, size, size);
    ctx.globalAlpha = 1;
  };
  // generic blit (unscaled)
  S.blit = function (ctx, img, x, y, alpha) { ctx.globalAlpha = alpha; ctx.drawImage(img, x, y); ctx.globalAlpha = 1; };

  // ---- fake bloom: quarter-res downscale -> deterministic JS blur (canvas filter: blur is NOT bit-stable)
  //                          + bright pass (square) -> additive upscale
  var B1 = null, BW = 0, BH = 0, BDATA = null, BTMP = null;
  S.bloom = function (ctx, cv, strength, radius) {
    if (!(strength > 0)) return;
    var bw = Math.max(8, cv.width >> 2), bh = Math.max(8, cv.height >> 2);
    if (!B1 || BW !== bw || BH !== bh) { BW = bw; BH = bh; B1 = S.off(bw, bh); BDATA = new Uint8ClampedArray(bw * bh * 4); BTMP = new Float32Array(bw * bh * 4); }
    var b = B1.getContext("2d", { willReadFrequently: true });
    b.setTransform(1, 0, 0, 1, 0, 0); b.globalAlpha = 1; b.globalCompositeOperation = "source-over"; b.filter = "none";
    b.drawImage(cv, 0, 0, bw, bh);
    var img = b.getImageData(0, 0, bw, bh), d = img.data, t = BTMP, n = bw * bh, i, x, y, c;
    var r = Math.max(1, Math.round(radius || 2)), k0 = 1, k1 = 4, kn = 16;   // binomial 1-4-6-4-1 (radius 1); radius 2 = two passes
    function hpass(src, dst) {
      for (y = 0; y < bh; y++) for (x = 0; x < bw; x++) {
        var xm = x > 0 ? x - 1 : x, xp = x < bw - 1 ? x + 1 : x, i0 = (y * bw + x) * 4, im = (y * bw + xm) * 4, ip = (y * bw + xp) * 4;
        for (c = 0; c < 3; c++) dst[i0 + c] = (k1 * src[im + c] + 6 * src[i0 + c] + k1 * src[ip + c]) / 14;
      }
    }
    function vpass(src, dst) {
      for (y = 0; y < bh; y++) for (x = 0; x < bw; x++) {
        var ym = y > 0 ? y - 1 : y, yp = y < bh - 1 ? y + 1 : y, i0 = (y * bw + x) * 4, im = (ym * bw + x) * 4, ip = (yp * bw + x) * 4;
        for (c = 0; c < 3; c++) dst[i0 + c] = (k1 * src[im + c] + 6 * src[i0 + c] + k1 * src[ip + c]) / 14;
      }
    }
    hpass(d, t); vpass(t, d);
    if (r > 1) { hpass(d, t); vpass(t, d); }
    // bright pass (square) + gain, alpha 255
    for (i = 0; i < n; i++) { var o = i * 4; d[o] = (d[o] * d[o]) / 255; d[o + 1] = (d[o + 1] * d[o + 1]) / 255; d[o + 2] = (d[o + 2] * d[o + 2]) / 255; d[o + 3] = 255; }
    b.putImageData(img, 0, 0);
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "lighter"; ctx.globalAlpha = Math.min(0.9, strength * 0.55);
    ctx.drawImage(B1, 0, 0, cv.width, cv.height);
    ctx.restore();
  };

  // ---- kaleidoscope: n mirrored sectors around the centre
  var KCV = null;
  S.kaleido = function (cv, ctx, n) {
    if (!KCV || KCV.width !== cv.width || KCV.height !== cv.height) KCV = S.off(cv.width, cv.height);
    var k = KCV.getContext("2d");
    k.setTransform(1, 0, 0, 1, 0, 0); k.globalCompositeOperation = "source-over"; k.globalAlpha = 1;
    k.drawImage(cv, 0, 0);
    var th = TAU / n, cx = cv.width / 2, cy = cv.height / 2, R = Math.hypot(cv.width, cv.height) * 0.75;
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (var i = 0; i < n; i++) {
      ctx.save();
      ctx.translate(cx, cy); ctx.rotate(i * th); ctx.scale(1, i % 2 ? -1 : 1);
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, R, -th / 2 - 0.01, th / 2 + 0.01); ctx.closePath(); ctx.clip();
      ctx.drawImage(KCV, -cx, -cy);
      ctx.restore();
    }
    ctx.restore();
  };

  // ---- vignette (cached gradient canvas)
  var VIG = {};
  S.vignette = function (ctx, strength, color, key) {
    if (!(strength > 0)) return;
    var k = (key || "") + "|" + strength + "|" + color, c = VIG[k];
    if (!c) {
      c = S.off(Math.max(2, W >> 1), Math.max(2, H >> 1));
      var g = c.getContext("2d"), gr = g.createRadialGradient(c.width / 2, c.height / 2, Math.min(c.width, c.height) * 0.32, c.width / 2, c.height / 2, Math.hypot(c.width, c.height) * 0.56);
      var rgb = color === "light" ? "255,255,255" : "0,0,0";
      gr.addColorStop(0, "rgba(" + rgb + ",0)"); gr.addColorStop(0.55, "rgba(" + rgb + "," + strength * 0.25 + ")"); gr.addColorStop(1, "rgba(" + rgb + "," + strength + ")");
      g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
      VIG[k] = c;
    }
    ctx.drawImage(c, 0, 0, W, H);
  };

  // ---- palette LUT for per-pixel loops
  S.lut = function (stops, n) {
    var m = n || 256, out = new Uint8ClampedArray(m * 3), cs = stops.map(function (s) { var h = parseInt(s[1].replace("#", ""), 16); return [s[0], (h >> 16) & 255, (h >> 8) & 255, h & 255]; });
    function at(t) {
      for (var i = 1; i < cs.length; i++) if (t <= cs[i][0]) { var a = cs[i - 1], b = cs[i], u = (t - a[0]) / Math.max(1e-6, b[0] - a[0]); return [a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u, a[3] + (b[3] - a[3]) * u]; }
      var l = cs[cs.length - 1]; return [l[1], l[2], l[3]];
    }
    for (var i = 0; i < m; i++) { var c = at(i / (m - 1)); out[i * 3] = c[0]; out[i * 3 + 1] = c[1]; out[i * 3 + 2] = c[2]; }
    return out;
  };
  // low-res pixel buffer: {cv, ctx, img, u32 (ABGR), u8, w, h}
  S.pixelBuf = function (w, h) {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    var cv = S.off(w, h), c = cv.getContext("2d"), img = c.createImageData(w, h);
    return { cv: cv, ctx: c, img: img, u8: img.data, u32: new Uint32Array(img.data.buffer), w: w, h: h };
  };
  S.putBuf = function (b) { b.ctx.putImageData(b.img, 0, 0); };

  // ---- spectrum synthesis from the 4 mix bands (rms/bass/mid/high): n bands 0..~1.5, pure in (frame)
  var BANDS = {}, WGT = {};
  S.bands = function (frame, n) {
    var out = BANDS[n] || (BANDS[n] = new Float32Array(n)), a = RK.audio(frame);
    var wg = WGT[n];
    if (!wg) { wg = WGT[n] = new Float32Array(n * 3); for (var j = 0; j < n; j++) { var u = j / Math.max(1, n - 1), wb = Math.max(0, 1 - u / 0.45), wm = 1 - Math.abs(u - 0.5) * 2, wh = Math.max(0, (u - 0.5) / 0.45), s = wb + wm + wh || 1; wg[j * 3] = wb / s; wg[j * 3 + 1] = wm / s; wg[j * 3 + 2] = wh / s; } }
    var blk = frame / 2, b0 = Math.floor(blk), f = blk - b0;
    for (var i = 0; i < n; i++) {
      var u2 = i / Math.max(1, n - 1);
      var n1 = RK.hash2(i * 7 + 1, b0), n2 = RK.hash2(i * 7 + 1, b0 + 1);
      var detail = 0.55 + 0.45 * (n1 + (n2 - n1) * f);
      var v = (wg[i * 3] * a.bass * 1.25 + wg[i * 3 + 1] * a.mid * 1.6 + wg[i * 3 + 2] * a.high * 2.2) * detail * (0.75 + 0.25 * Math.sin(u2 * 9.4 + 1.3));
      out[i] = RK.clamp(v * (0.8 + 0.4 * RK.beatPulse(frame / RK.fps)), 0, 1.6);
    }
    return out;
  };
  // peak-hold: max of a band over the last "hold" frames (pure, no state)
  S.peak = function (frame, i, n, hold) { var p = 0; for (var k = 0; k < hold; k++) { var v = S.bands(frame - k, n)[i]; if (v > p) p = v; } return p; };

  // ---- software line rasteriser into additive channel buffers (for the many-segment wireframes:
  // stroked polygon paths are pathologically slow in the software canvas backend, ~0.2 ms per segment)
  S.lineBuf = function (w, h, nc) {
    var b = { w: w, h: h, nc: nc, ch: [] };
    for (var c = 0; c < nc; c++) b.ch.push(new Float32Array(w * h));
    b.px = S.off(w, h);
    b.img = b.px.getContext("2d").createImageData(w, h);
    b.u8 = b.img.data;
    return b;
  };
  S.bufClear = function (b) { for (var c = 0; c < b.nc; c++) b.ch[c].fill(0); };
  S.bufLine = function (b, x1, y1, x2, y2, c, w) {
    var bw = b.w, bh = b.h, ch = b.ch[c];
    var dx = x2 - x1, dy = y2 - y1, n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy))));
    for (var i = 0; i <= n; i++) {
      var t = i / n, x = Math.round(x1 + dx * t), y = Math.round(y1 + dy * t);
      if (x < 0 || y < 0 || x >= bw || y >= bh) continue;
      var k = y * bw + x, xl = x > 0, xr = x < bw - 1, yu = y > 0, yd = y < bh - 1;
      ch[k] += w;                                   // 3x3 footprint: connected 2-px lines (diagonal chains never touch)
      if (xl) ch[k - 1] += w * 0.5;
      if (xr) ch[k + 1] += w * 0.5;
      if (yu) ch[k - bw] += w * 0.5;
      if (yd) ch[k + bw] += w * 0.5;
      if (xl && yu) ch[k - bw - 1] += w * 0.25;
      if (xr && yu) ch[k - bw + 1] += w * 0.25;
      if (xl && yd) ch[k + bw - 1] += w * 0.25;
      if (xr && yd) ch[k + bw + 1] += w * 0.25;
    }
  };
  // LUT per channel: intensity -> colour pushed towards white at the core (neon look)
  S.bufLut = function (color, white) {
    var n = parseInt(color.replace("#", ""), 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255, wh = white === undefined ? 0.55 : white;
    var out = new Uint8ClampedArray(256 * 3);
    for (var i = 0; i < 256; i++) {
      var t = i / 255, c = t * t * wh;
      out[i * 3] = r + (255 - r) * c; out[i * 3 + 1] = g + (255 - g) * c; out[i * 3 + 2] = b + (255 - b) * c;
    }
    return out;
  };
  S.bufRender = function (b, luts, gamma) {
    var n = b.w * b.h, u8 = b.u8, gm = gamma === undefined ? 0.8 : gamma, nc = Math.min(b.nc, luts.length);
    for (var i = 0; i < n; i++) {
      var r = 0, g = 0, bl = 0, e = 0;
      for (var c = 0; c < nc; c++) {
        var v = b.ch[c][i];
        if (v < 0.004) continue;
        e += v;
        var k = v >= 1 ? 255 : Math.pow(v, gm) * 255 | 0, l = luts[c];
        r += l[k * 3]; g += l[k * 3 + 1]; bl += l[k * 3 + 2];
      }
      if (!e) { u8[i * 4] = 0; u8[i * 4 + 1] = 0; u8[i * 4 + 2] = 0; continue; }   // always write: no state may survive frames
      u8[i * 4] = r; u8[i * 4 + 1] = g; u8[i * 4 + 2] = bl; u8[i * 4 + 3] = 255;
    }
    b.px.getContext("2d").putImageData(b.img, 0, 0);
    return b.px;
  };
  // cached canvas keyed by params: build once, then drawImage every frame (gradients are expensive per frame)
  var CACHE = {};
  S.cached = function (key, w, h, build) {
    var c = CACHE[key];
    if (!c) { c = S.off(w, h); build(c.getContext("2d"), c); CACHE[key] = c; }
    return c;
  };

  // ---- text helpers
  S.font = function (weight, size, family) { return weight + " " + (Math.round(size * 10) / 10) + "px " + (family || RK.FONT.ui); };
  S.setTracked = function (ctx, text, x, y, o) { return RK.text(ctx, text, x, y, o); };
  S.width = function (ctx, text, tracking) { return RK.textWidth(ctx, text, tracking || 0); };
  // fit a single line into maxW (sets ctx.font); returns the final size
  S.fit = function (ctx, text, weight, family, maxW, size, minSize) {
    var lo = minSize || 8, s = size;
    for (var i = 0; i < 24; i++) { ctx.font = S.font(weight, s, family); if (ctx.measureText(text).width <= maxW || s <= lo) break; s = Math.max(lo, s * Math.max(0.9, maxW / ctx.measureText(text).width) * 0.98); }
    return s;
  };
  S.caseText = function (s, mode) { s = String(s); if (mode === "upper") return s.toUpperCase(); if (mode === "lower") return s.toLowerCase(); if (mode === "title") return s.replace(/\S+/g, function (w) { return w.charAt(0).toUpperCase() + w.slice(1); }); return s; };
  S.FAMILY = { display: "'Bricolage Grotesque','Plus Jakarta Sans',sans-serif", ui: "'Plus Jakarta Sans','Bricolage Grotesque',sans-serif", mono: "'JetBrains Mono',monospace" };
  S.family = function (name) { return name === "Plus Jakarta Sans" ? S.FAMILY.ui : name === "JetBrains Mono" ? S.FAMILY.mono : S.FAMILY.display; };
  S.measureCache = {};
  S.textW = function (ctx, text, font) { var k = font + "|" + text, w = S.measureCache[k]; if (w === undefined) { ctx.font = font; w = S.measureCache[k] = ctx.measureText(text).width; } return w; };
  S.wrap = function (ctx, text, font, maxW) { ctx.font = font; return RK.wrapText(ctx, text, maxW); };
  S.isLight = function (hex) { var n = parseInt(hex.replace("#", ""), 16); return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) > 150; };

  // ---- geometry
  S.segs = function (n, fn) { for (var i = 0; i < n; i++) fn(i, i / n); };
  // fill a rounded rect
  S.box = function (ctx, x, y, w, h, r, fill) { RK.roundRect(ctx, x, y, w, h, r); if (fill) ctx.fillStyle = fill; ctx.fill(); };
  return S;
})();
`;

/** Per-scene page sources: SCENE(id, function (P, RK, S) { ... return { draw(ctx, time, frame, t), glow } }) */
const SCENE_SRC = {};
function SCENE(id, src) {
  SCENE_SRC[id] = String.raw`__RK_SCENES__["${id}"] = ${src};`;
}

/* ============================== neon-wireframe ============================== */
SCENE("neon-wireframe", function (P, RK, S) {
  var W = RK.W, H = RK.H, pal = RK.palette, TAU = S.TAU;
  var dens = P.density, fog = P.fog, trails = P.trails;
  var shape = P.shape;

  // --- geometry: points + edges -> Float32Array of segments (x1,y1,z1,x2,y2,z2), normalised to radius 1
  function toSegs(pts, edges) {
    var r = 0, i;
    for (i = 0; i < pts.length; i++) r = Math.max(r, Math.hypot(pts[i][0], pts[i][1], pts[i][2]));
    var k = r > 0 ? 1 / r : 1, out = new Float32Array(edges.length * 6);
    for (i = 0; i < edges.length; i++) {
      var a = pts[edges[i][0]], b = pts[edges[i][1]];
      out.set([a[0] * k, a[1] * k, a[2] * k, b[0] * k, b[1] * k, b[2] * k], i * 6);
    }
    return out;
  }
  function gridWire(nu, nv, f, closedU, closedV) {
    var pts = [], edges = [], i, j, iu, iv;
    for (i = 0; i <= nu; i++) for (j = 0; j <= nv; j++) pts.push(f(i / nu, j / nv));
    for (i = 0; i <= nu; i++) for (j = 0; j <= nv; j++) {
      if (i < nu) edges.push([i * (nv + 1) + j, (i + 1) * (nv + 1) + j]);
      if (j < nv) edges.push([i * (nv + 1) + j, i * (nv + 1) + j + 1]);
    }
    if (closedU) for (j = 0; j <= nv; j++) edges.push([nu * (nv + 1) + j, j]);
    if (closedV) for (i = 0; i <= nu; i++) edges.push([i * (nv + 1), i * (nv + 1) + nv]);
    return { pts: pts, edges: edges };
  }
  function tube(curve, nu, nv, radius) {
    // curve(u) -> [x,y,z]; local frame from tangent + world up
    var pts = [], edges = [], i, j;
    for (i = 0; i <= nu; i++) {
      var u = i / nu, c = curve(u), c2 = curve(u + 0.002), c1 = curve(u - 0.002);
      var tx = c2[0] - c1[0], ty = c2[1] - c1[1], tz = c2[2] - c1[2], tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl; ty /= tl; tz /= tl;
      var ux = 0, uy = 1, uz = 0;
      if (Math.abs(ty) > 0.9) { ux = 1; uy = 0; }
      var nx = ty * uz - tz * uy, ny = tz * ux - tx * uz, nz = tx * uy - ty * ux, nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      var bx = ty * nz - tz * ny, by = tz * nx - tx * nz, bz = tx * ny - ty * nx;
      for (j = 0; j <= nv; j++) {
        var a = (j / nv) * TAU, ca = Math.cos(a), sa = Math.sin(a);
        pts.push([c[0] + radius * (ca * nx + sa * bx), c[1] + radius * (ca * ny + sa * by), c[2] + radius * (ca * nz + sa * bz)]);
      }
    }
    for (i = 0; i <= nu; i++) for (j = 0; j <= nv; j++) {
      if (i < nu) edges.push([i * (nv + 1) + j, (i + 1) * (nv + 1) + j]);
      if (j < nv) edges.push([i * (nv + 1) + j, i * (nv + 1) + j + 1]);
    }
    return { pts: pts, edges: edges };
  }
  function icoSphere(level) {
    var t = (1 + Math.sqrt(5)) / 2, v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
    var f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
    var pts = v.map(function (p) { var l = Math.hypot(p[0], p[1], p[2]); return [p[0] / l, p[1] / l, p[2] / l]; });
    var cache = {}, L = 0;
    function mid(a, b) {
      var k = a < b ? a + "_" + b : b + "_" + a;
      if (cache[k] !== undefined) return cache[k];
      var m = [(pts[a][0] + pts[b][0]) / 2, (pts[a][1] + pts[b][1]) / 2, (pts[a][2] + pts[b][2]) / 2], l = Math.hypot(m[0], m[1], m[2]);
      pts.push([m[0] / l, m[1] / l, m[2] / l]);
      cache[k] = pts.length - 1;
      return cache[k];
    }
    for (L = 0; L < level; L++) {
      var nf = [];
      f.forEach(function (tr) { var a = mid(tr[0], tr[1]), b = mid(tr[1], tr[2]), c = mid(tr[2], tr[0]); nf.push([tr[0], a, c], [tr[1], b, a], [tr[2], c, b], [a, b, c]); });
      f = nf;
    }
    var es = {};
    f.forEach(function (tr) { [[tr[0], tr[1]], [tr[1], tr[2]], [tr[2], tr[0]]].forEach(function (e) { var k = e[0] < e[1] ? e[0] + "_" + e[1] : e[1] + "_" + e[0]; es[k] = e; }); });
    return { pts: pts, edges: Object.values(es) };
  }
  var SEGS, IS_WAVE = false, GYROID_PTS = 0;
  function build() {
    var g;
    if (shape === "icosphere") g = icoSphere(dens + 1);
    else if (shape === "mobius") g = gridWire(48 + dens * 32, 4 + dens * 4, function (u, v) { var a = u * TAU, s = (v - 0.5) * 0.5, ca = Math.cos(a), sa = Math.sin(a); return [(1 + s * ca) * ca, (1 + s * ca) * sa, s * sa]; }, true, false);
    else if (shape === "helix") g = gridWire(60 + dens * 40, 3 + dens * 3, function (u, v) { var a = u * TAU * 5, r = 0.45 + v * 0.5; return [r * Math.cos(a), (u - 0.5) * 1.6, r * Math.sin(a)]; }, false, false);
    else if (shape === "grid") g = gridWire(14 + dens * 8, 14 + dens * 8, function (u, v) { var x = (u - 0.5) * 2.4, y = (v - 0.5) * 2.4; return [x, 0.35 * Math.sin(x * 2.2) * Math.cos(y * 2.2), y]; }, false, false);
    else if (shape === "gyroid") { IS_WAVE = false; GYROID_PTS = 900 + dens * 700; SEGS = null; return; }
    else if (shape === "wave-surface") { IS_WAVE = true; SEGS = null; return; }
    else if (shape === "lissajous") g = tube(function (u) { var a = u * TAU * 2; return [Math.sin(a * 3 + 1.1), Math.sin(a * 2), Math.sin(a * 5 + 0.4)]; }, 64 + dens * 48, 3 + dens * 2, 0.13);
    else if (shape === "superquadric") { var e = 0.35; var c = function (w) { return Math.sign(Math.cos(w)) * Math.pow(Math.abs(Math.cos(w)), e); }, s = function (w) { return Math.sign(Math.sin(w)) * Math.pow(Math.abs(Math.sin(w)), e); }; g = gridWire(24 + dens * 16, 12 + dens * 8, function (u, v) { var a = u * TAU, b = (v - 0.5) * Math.PI; return [c(b) * c(a), s(b), c(b) * s(a)]; }, true, false); }
    else g = tube(function (u) { var a = u * TAU; var r = 1 + 0.45 * Math.cos(3 * a); return [r * Math.cos(2 * a), 0.45 * Math.sin(3 * a), r * Math.sin(2 * a)]; }, 40 + dens * 40, 5 + dens * 3, 0.26);
    SEGS = toSegs(g.pts, g.edges);
  }
  build();
  function waveSegs(t) {
    var n = 16 + dens * 8, pts = [], edges = [], i, j;
    for (i = 0; i <= n; i++) for (j = 0; j <= n; j++) { var x = (i / n - 0.5) * 2.4, y = (j / n - 0.5) * 2.4; pts.push([x, 0.3 * Math.sin(x * 3 + t * 1.4) * Math.cos(y * 3 - t * 1.1) + 0.12 * Math.sin((x + y) * 5 - t * 2), y]); }
    for (i = 0; i <= n; i++) for (j = 0; j <= n; j++) { if (i < n) edges.push([i * (n + 1) + j, (i + 1) * (n + 1) + j]); if (j < n) edges.push([i * (n + 1) + j, i * (n + 1) + j + 1]); }
    var r = 0; pts.forEach(function (p) { r = Math.max(r, Math.hypot(p[0], p[1], p[2])); });
    var k = 1 / r, out = new Float32Array(edges.length * 6);
    for (i = 0; i < edges.length; i++) { var a = pts[edges[i][0]], b = pts[edges[i][1]]; out.set([a[0] * k, a[1] * k, a[2] * k, b[0] * k, b[1] * k, b[2] * k], i * 6); }
    return out;
  }
  // gyroid surface point cloud (rejection sampling, deterministic)
  var GY = null;
  function gyroid() {
    if (GY) return GY;
    var r = RK.rng(77), n = GYROID_PTS, out = [];
    while (out.length < n) {
      var x = (r() - 0.5) * 6, y = (r() - 0.5) * 6, z = (r() - 0.5) * 6;
      if (Math.abs(Math.sin(x) * Math.cos(y) + Math.sin(y) * Math.cos(z) + Math.sin(z) * Math.cos(x)) < 0.05) out.push(x, y, z);
    }
    var arr = new Float32Array(out.length * 2);
    for (var i = 0; i < out.length / 3; i++) {
      var s = 0.55, k = 1 / Math.max(1, Math.hypot(out[i * 3], out[i * 3 + 1], out[i * 3 + 2]) / 3);
      arr.set([out[i * 3] * k * s, out[i * 3 + 1] * k * s, out[i * 3 + 2] * k * s, out[i * 3] * k * s + 0.012, out[i * 3 + 1] * k * s, out[i * 3 + 2] * k * s], i * 6);
    }
    GY = arr;
    return arr;
  }
  var SEGS_N = 0;
  function currentSegs(t) {
    if (IS_WAVE) return waveSegs(t);
    if (shape === "gyroid") return gyroid();
    return SEGS;
  }
  // static backdrop: radial glow + star specks
  var BG = S.off(W, H), BGK = null;
  function backdrop() {
    if (BGK === pal.bg + pal.primary) return BG;
    BGK = pal.bg + pal.primary;
    var g = BG.getContext("2d"), gr = g.createRadialGradient(W / 2, H * 0.48, 0, W / 2, H * 0.48, Math.max(W, H) * 0.6);
    gr.addColorStop(0, RK.rgba(pal.primary, 0.16)); gr.addColorStop(0.5, RK.rgba(pal.primary, 0.05)); gr.addColorStop(1, RK.rgba(pal.bg, 0));
    g.globalCompositeOperation = "source-over"; g.clearRect(0, 0, W, H); g.fillStyle = gr; g.fillRect(0, 0, W, H);
    var r = RK.rng(5);
    for (var i = 0; i < 90; i++) { var x = r() * W, y = r() * H, a = 0.12 + r() * 0.3; g.fillStyle = RK.rgba(i % 5 ? pal.ink : pal.accent, a); g.fillRect(x, y, 1.6, 1.6); }
    return BG;
  }
  var NC = 3, COLS = [pal.primary, pal.secondary, pal.accent];
  var LUTS = COLS.map(function (c) { return S.bufLut(c); });
  var BUF = null, BW = 0, BH = 0;
  var LOG = Math.log;
  // project all segments for a given orientation and plot them into the additive buffer
  function plotSegs(segs, scale, weight, cIdxOfs, yaw, pitch, lr) {
    var n = segs.length / 6, D = 3.2, S0 = Math.min(W, H) * scale * lr, cy = Math.cos(yaw), syaw = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    var cx = W * lr / 2, cyy = H * lr / 2, i;
    for (i = 0; i < n; i++) {
      var o = i * 6, x1 = segs[o], y1 = segs[o + 1], z1 = segs[o + 2], x2 = segs[o + 3], y2 = segs[o + 4], z2 = segs[o + 5];
      var rx1 = x1 * cy + z1 * syaw, rz1 = -x1 * syaw + z1 * cy, rx2 = x2 * cy + z2 * syaw, rz2 = -x2 * syaw + z2 * cy;
      var ry1 = y1 * cp - rz1 * sp, rz1b = y1 * sp + rz1 * cp, ry2 = y2 * cp - rz2 * sp, rz2b = y2 * sp + rz2 * cp;
      var s1 = D / (D - rz1b), s2 = D / (D - rz2b);
      var depth = Math.min(1, Math.max(0, ((rz1b + rz2b) / 2 + 1.2) / 2.4));
      var a = weight * (1 - fog * (1 - depth) * 1.1);
      if (a <= 0.015) continue;
      var c = ((i / 29) | 0) % 3;   // periodic highlight rings/edges get the accent colours
      S.bufLine(BUF, cx + rx1 * S0 * s1, cyy + ry1 * S0 * s1, cx + rx2 * S0 * s2, cyy + ry2 * S0 * s2, (c + cIdxOfs) % 3, a);
    }
  }
  return {
    glow: 1.1, bloomBlur: 1.6, lowres: 0.5,
    draw: function (ctx, time, frame, t) {
      ctx.drawImage(backdrop(), 0, 0);
      var segs = currentSegs(t), n = segs.length / 6;
      var cut = RK.cutIndex(time), e = RK.energy(time) * P.intensity, a = RK.audio(frame);
      var yaw = t * 0.55 + cut * 1.9, pitch = 0.55 + 0.25 * Math.sin(t * 0.37) + cut * 0.7;
      var pulse = 1 + 0.07 * e + 0.05 * a.bass;
      var scale = (shape === "grid" || shape === "wave-surface" ? 0.44 : 0.37) * pulse;
      if (!BUF || BW !== Math.round(W * 0.5 * S.SS) || BH !== Math.round(H * 0.5 * S.SS)) { BW = Math.round(W * 0.5 * S.SS); BH = Math.round(H * 0.5 * S.SS); BUF = S.lineBuf(BW, BH, 3); }
      S.bufClear(BUF);
      var lr = 0.5 * S.SS, base = dens === 0 ? 0.5 : 0.36;
      var ghosts = trails > 0 ? Math.min(3, Math.round(1 + trails * 3)) : 0;
      for (var g = ghosts; g >= 1; g--) {
        var gyaw = yaw - g * (0.05 + trails * 0.09), gp = pitch + g * 0.02 * Math.sin(t);
        plotSegs(segs, scale * (1 - g * 0.015), base * 0.5 * trails * (1 - g / (ghosts + 1)), cut, gyaw, gp, lr);
      }
      plotSegs(segs, scale, base * (1 + 0.4 * e), cut, yaw, pitch, lr);
      ctx.save(); ctx.globalCompositeOperation = "lighter";
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(S.bufRender(BUF, LUTS, 0.7), 0, 0);
      ctx.restore();
      ctx.setTransform(S.SS, 0, 0, S.SS, 0, 0);
      ctx.save(); ctx.globalCompositeOperation = "lighter";
      S.sprite(ctx, W / 2, H / 2, Math.min(W, H) * (0.35 + 0.3 * e), pal.accent, 0.08 + 0.12 * a.bass, "soft");
      ctx.restore();
    },
    post: function (ctx) { S.vignette(ctx, 0.55, "dark", "wf"); },
  };
});

/* ============================== particle-field ============================== */
SCENE("particle-field", function (P, RK, S) {
  var W = RK.W, H = RK.H, pal = RK.palette, TAU = S.TAU, N2 = RK.noise2, DUR = RK.duration;
  var N = P.count, size = P.size, curl = P.curl, burst = P.burst, fade = P.trailFade;
  // Stateless curl-noise advection: p(t) = p0 + sum_k eps_k * curl(psi_k)(p0, t) over drifting noise octaves.
  // Divergence-free to first order (no clustering), a pure function of (p0, t) -> any frame order / page split.
  var OCT = [[1.3, 0.085, 0.21, 0.13], [3.1, 0.05, -0.17, 0.26], [6.9, 0.022, 0.33, -0.2]];
  var E = 0.012, ox = 37.1, oy = 11.9;
  var PX = new Float32Array(N), PY = new Float32Array(N), Z = new Float32Array(N), CI = new Uint8Array(N);
  var r = RK.rng(11), i;
  for (i = 0; i < N; i++) { PX[i] = r(); PY[i] = r(); }
  var HUES = [pal.primary, pal.secondary, pal.accent, pal.colors[3 % pal.colors.length], pal.primary], NC = HUES.length;
  var r2 = RK.rng(19);
  for (i = 0; i < N; i++) { CI[i] = Math.floor(r2() * NC); Z[i] = 0.45 + 0.55 * r2(); }
  var COLS = [pal.primary, pal.secondary, pal.accent, pal.colors[3 % pal.colors.length], pal.primary];
  var sprite = P.sprite, NB = 3, PATHS = [], HALO = [];
  for (i = 0; i < NC * NB; i++) PATHS.push(null);
  for (i = 0; i < NC; i++) HALO.push(null);
  // displacement (dx, dy) of particle i at time tt with flow offset ofs
  var DX = 0, DY = 0;
  function disp(i, tt, ofs, amp) {
    var x = PX[i], y = PY[i], dx = 0, dy = 0, k, sx, sy, e1, e2, e3, e4;
    for (k = 0; k < 3; k++) {
      var o = OCT[k];
      sx = x * o[0] + ox + ofs + tt * o[2]; sy = y * o[0] + oy + ofs * 0.37 + tt * o[3];
      e3 = N2(sx, sy + E); e4 = N2(sx, sy - E); e1 = N2(sx + E, sy); e2 = N2(sx - E, sy);
      var g = o[1] * amp;
      dx += (e3 - e4) * g; dy += -(e1 - e2) * g;
    }
    DX = dx; DY = dy;
  }
  var cutSeed = [];   // flow offset per cut segment (visible re-organisation on cuts)
  function offsetAt(c) { while (cutSeed.length <= c) cutSeed.push(RK.hash2(71, cutSeed.length) * 40); return cutSeed[c]; }
  // streak buffer (low-res, additive) for sparks and motion trails
  var SB = null, LUTS = COLS.map(function (c) { return S.bufLut(c, 0.3); }), BW = 0, BH = 0;
  function streakBuf() {
    var bw = Math.round(W * 0.5 * S.SS), bh = Math.round(H * 0.5 * S.SS);
    if (!SB || BW !== bw || BH !== bh) { BW = bw; BH = bh; SB = S.lineBuf(bw, bh, NC); }
    S.bufClear(SB);
    return SB;
  }
  function paint(ctx, time, frame, dt, scale, bucketShift, prevMix, lr, streaks) {
    var a = RK.audio(frame), tt = Math.max(0, time - dt), cut = RK.cutIndex(time);
    var bright = 0.75 + 0.5 * a.rms + 0.4 * a.bass, e = RK.energy(time) * P.intensity;
    var base = size * (1 + 0.7 * a.bass) * (W / 1280) * 2.2 * scale, amp = curl * (0.9 + 0.5 * a.bass);
    var bpush = burst * 0.2 * e, i, k2, gap = Math.max(1 / RK.fps, fade * 0.25);
    for (i = 0; i < N; i++) {
      var z = Z[i], x = PX[i], y = PY[i], passes = prevMix > 0 ? 2 : 1, ci = (CI[i] + cut) % NC;
      for (k2 = 0; k2 < passes; k2++) {
        var alpha;
        if (k2 === 0) { disp(i, tt, offsetAt(cut), amp); alpha = prevMix > 0 ? prevMix : 1; }
        else { disp(i, tt, offsetAt(Math.max(0, cut - 1)), amp); alpha = 1 - prevMix; }
        var wx = x + DX, wy = y + DY;
        if (wx < 0) wx += 1; else if (wx >= 1) wx -= 1;
        if (wy < 0) wy += 1; else if (wy >= 1) wy -= 1;
        var ddx = wx - 0.5, ddy = wy - 0.5, rr = Math.sqrt(ddx * ddx + ddy * ddy) || 1;
        var px = wx * W + (ddx / rr) * bpush * W * z, py = wy * H + (ddy / rr) * bpush * H * z;
        var al = bright * z * (0.4 + 0.6 * scale) * alpha;
        var bk = Math.min(NB - 1, Math.max(0, Math.floor(al * NB) - bucketShift));
        if (streaks && scale === 1) {
          // streak from the recent position (motion trail / spark) into the additive low-res buffer
          disp(i, Math.max(0, tt - gap * (sprite === "spark" ? 2.5 : 1)), k2 === 0 ? offsetAt(cut) : offsetAt(Math.max(0, cut - 1)), amp);
          var qx = x + DX, qy = y + DY;
          if (qx < 0) qx += 1; else if (qx >= 1) qx -= 1;
          if (qy < 0) qy += 1; else if (qy >= 1) qy -= 1;
          var d1 = Math.abs(qx - wx), d2 = Math.abs(qy - wy);
          if (d1 < 0.5 && d2 < 0.5 && (d1 > 0.0005 || d2 > 0.0005)) S.bufLine(SB, qx * W * lr, qy * H * lr, px * lr, py * lr, ci, al * (sprite === "spark" ? 1.1 : 0.9) * (0.25 + 0.75 * fade));
        }
        var idx = ci * NB + bk, path = PATHS[idx] || (PATHS[idx] = new Path2D());
        var rad = base * (sprite === "ring" ? 1.5 : 0.5) * z;
        path.moveTo(px + rad, py); path.arc(px, py, rad, 0, TAU);
        if (sprite === "glow") {   // soft halo (drawn dim) around each head -> bloom has something to grab
          var hr = rad * 3.4, hp = HALO[ci] || (HALO[ci] = new Path2D());
          hp.moveTo(px + hr, py); hp.arc(px, py, hr, 0, TAU);
        }
      }
    }
    for (i = 0; i < NC; i++) if (HALO[i]) { ctx.fillStyle = COLS[i]; ctx.globalAlpha = 0.085 * scale; ctx.fill(HALO[i], "nonzero"); HALO[i] = null; }
    for (i = 0; i < NC * NB; i++) {
      if (!PATHS[i]) continue;
      var col = COLS[Math.floor(i / NB)];
      ctx.globalAlpha = Math.min(1, ((i % NB) + 0.6) / NB) * 0.95;
      if (sprite === "ring") { ctx.strokeStyle = col; ctx.lineWidth = Math.max(1, size * 0.35); ctx.stroke(PATHS[i]); }
      else { ctx.fillStyle = col; ctx.fill(PATHS[i], "nonzero"); }
      PATHS[i] = null;
    }
    ctx.globalAlpha = 1;
  }
  function bgCanvas() {
    return S.cached("pf-bg|" + pal.bg + pal.primary + W + "|" + H, W >> 1, H >> 1, function (g, c) {
      var gr = g.createLinearGradient(0, 0, 0, c.height);
      gr.addColorStop(0, RK.mix(pal.bg, "#000000", 0.35)); gr.addColorStop(1, RK.mix(pal.bg, pal.primary, 0.14));
      g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
    });
  }
  return {
    glow: sprite === "glow" ? 0.85 : sprite === "ring" ? 0.25 : 0.35, bloomBlur: 2, lowres: 0.5,
    draw: function (ctx, time, frame, t) {
      ctx.drawImage(bgCanvas(), 0, 0, W, H);
      var since = RK.sinceCut(time), cut = RK.cutIndex(time), lr = 0.5 * S.SS;
      var prevMix = cut > 0 && since < 0.35 ? 1 - S.smooth(0, 0.35, since) : 0;   // crossfade re-form after a cut
      var fade = P.trailFade, useStreaks = sprite === "spark" || fade > 0.05;
      if (useStreaks) streakBuf();
      ctx.save(); ctx.globalCompositeOperation = "lighter";
      var ghosts = fade > 0.05 && sprite !== "spark" ? 1 : 0;
      if (ghosts) paint(ctx, time, frame, fade * 0.35, 0.6, 1, prevMix, lr, false);
      paint(ctx, time, frame, 0, 1, 0, prevMix, lr, useStreaks);
      if (useStreaks) {
        ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(S.bufRender(SB, LUTS, 0.75), 0, 0); ctx.restore();
      }
      // event shockwave: expanding ring
      var e = RK.energy(time) * P.intensity;
      for (var k3 = 0; k3 < RK.events.length; k3++) {
        var dt2 = time - RK.events[k3][0];
        if (dt2 < 0 || dt2 > 0.9) continue;
        var q = dt2 / 0.9, rr2 = Math.min(W, H) * (0.05 + 0.55 * RK.ease.outCubic(q));
        ctx.strokeStyle = RK.rgba(pal.accent, 0.45 * (1 - q) * (1 - q) * Math.min(1, dt2 / 0.07) * RK.events[k3][2]); ctx.lineWidth = Math.max(1, 14 * (1 - q));
        ctx.beginPath(); ctx.arc(W / 2, H / 2, rr2, 0, TAU); ctx.stroke();
      }
      ctx.restore();
    },
    post: function (ctx) { S.vignette(ctx, 0.5, "dark", "pf"); },
  };
});

/* ============================== kinetic-type ============================== */
SCENE("kinetic-type", function (P, RK, S, TEXT) {
  var W = RK.W, H = RK.H, pal = RK.palette, TAU = S.TAU, DUR = RK.duration;
  var safe = RK.safe(), maxW = safe.w, CX = safe.x + safe.w / 2, LX = safe.x, RX = safe.x + safe.w, BASE = safe.y + safe.h * 0.52;
  var lines = TEXT && TEXT.lines && TEXT.lines.length ? TEXT.lines : TEXT && TEXT.headline ? [TEXT.headline] : ["RENDER", "FROM", "CODE"];
  var words = [], li, k;
  for (li = 0; li < lines.length; li++) String(lines[li]).split(/\s+/).filter(Boolean).forEach(function (w) { words.push({ t: S.caseText(w, P.case), raw: w, li: li }); });
  var n = words.length, fam = S.family(P.font), weight = Math.min(800, Math.max(100, Math.round(P.weight)));
  var hasLS = false, MX = S.off(8, 8).getContext("2d");
  hasLS = "letterSpacing" in MX;
  var trackEm = hasLS ? (P.font === "JetBrains Mono" ? 0 : P.case === "upper" ? -0.012 : -0.004) : 0;
  var motion = P.motion, alignMode = P.align, stretch = P.stretch;
  function isAccent(k2) { return P.accent === "all" || (P.accent === "index" && k2 % 3 === 2) || (P.accent === "last" && k2 === n - 1) || (P.accent === "first" && k2 === 0) || (P.accent === "odd" && k2 % 2 === 1); }
  function isOutline(k2) { return P.outline > 0 && S.frac(k2 * 0.618 + 0.37) < P.outline; }
  var MEAS = {};
  function width(txt, size) {
    var key = txt + "|" + Math.round(size * 10), w = MEAS[key];
    if (w === undefined) { MX.font = S.font(weight, size, fam); MX.letterSpacing = (trackEm * size) + "px"; w = MEAS[key] = MX.measureText(txt).width; }
    return w;
  }
  function fit(txt, size, lo) { for (var i = 0; i < 30 && size > lo; i++) { if (width(txt, size) <= maxW) break; size *= 0.93; } return Math.max(lo, size); }
  function sizes() { for (k = 0; k < n; k++) words[k].size = fit(words[k].t, H * 0.26, H * 0.05); }
  sizes();
  // timing: one word per beat (x cadence), spread over the clip for short texts, snapped to cuts
  var slot = Math.max(60 / RK.bpm / P.cadence, Math.min(1.6, (DUR * 0.55) / Math.max(1, n)));
  var bounds = [];
  for (var t = 0; t < DUR; t += slot) bounds.push(Math.round(t * 1000) / 1000);
  RK.cuts.forEach(function (c) { var bi = Math.round(c / slot); if (bi > 0 && bi < bounds.length) bounds[bi] = c; });
  bounds = bounds.filter(function (b, i, a) { return b >= 0 && (i === 0 || b > a[i - 1] + 0.08); });
  function wordTime(k2) { return k2 < bounds.length ? bounds[k2] : bounds[bounds.length - 1] + (k2 - bounds.length + 1) * slot; }
  var LAST = wordTime(n - 1), HOLD = LAST + slot * 0.95;
  function anchor(mode) { return mode === "left" ? [LX, "left"] : mode === "right" ? [RX, "right"] : [CX, "center"]; }
  function paint(ctx, txt, size, color, stroke, ax, aalign, dx, dy, sx, sy, rot, alpha) {
    if (alpha <= 0.002) return;
    ctx.save(); ctx.globalAlpha *= alpha;
    ctx.translate(ax + dx, BASE + dy); ctx.rotate(rot || 0); ctx.scale(sx || 1, sy || 1);
    ctx.font = S.font(weight, size, fam); ctx.textAlign = aalign; ctx.textBaseline = "middle"; ctx.letterSpacing = (trackEm * size) + "px";
    if (stroke) { ctx.strokeStyle = color; ctx.lineWidth = Math.max(1.5, size * 0.028); ctx.lineJoin = "round"; ctx.strokeText(txt, 0, 0); }
    else { ctx.fillStyle = color; ctx.fillText(txt, 0, 0); }
    ctx.restore();
  }
  var OC = RK.ease.outCubic, IC = RK.ease.inCubic, OC4 = RK.ease.outQuart;
  function wordCol(k2, flip) { var o = isOutline(k2) !== flip; return { color: isAccent(k2) ? pal.accent : (o ? pal.ink : pal.ink), stroke: o }; }
  // backdrop (cached gradient + faint ghost grid)
  function bgCanvas() {
    return S.cached("kt-bg|" + pal.bg + pal.primary + W, W >> 1, H >> 1, function (g, c) {
      var gr = g.createLinearGradient(0, 0, 0, c.height);
      gr.addColorStop(0, RK.mix(pal.bg, pal.primary, 0.1)); gr.addColorStop(1, RK.mix(pal.bg, "#000000", 0.35));
      g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
      g.globalAlpha = 0.08; g.fillStyle = pal.ink;
      for (var y = c.height; y > 0; y -= c.height / 9) g.fillRect(0, y, c.width, 1);
      for (var x = c.width; x > 0; x -= c.width / 16) g.fillRect(x, 0, 1, c.height);
      g.globalAlpha = 1;
    });
  }
  function hud(ctx, time, cur, label) {
    var fs = Math.round(H * 0.019), x = safe.x, y = safe.y + fs, wlab = fs * 0.5;
    ctx.font = S.font(600, fs, S.FAMILY.mono); ctx.letterSpacing = (fs * 0.12) + "px"; ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    ctx.fillStyle = RK.rgba(pal.ink, 0.75); ctx.fillText(label, x, y);
    ctx.fillStyle = pal.accent; ctx.fillRect(x, y + fs * 0.55, wlab, Math.max(2, H * 0.004));
    ctx.textAlign = "right"; ctx.fillStyle = RK.rgba(pal.ink, 0.45); ctx.fillText(String(Math.min(n, cur + 1)).padStart(2, "0") + "/" + String(n).padStart(2, "0"), safe.x + safe.w, y);
    // progress (moved under the label when captions occupy the bottom)
    var py = RK.hasVoiceover ? y + fs * 1.2 : safe.y + safe.h + (H - safe.y - safe.h) * 0.5;
    ctx.fillStyle = RK.rgba(pal.ink, 0.18); ctx.fillRect(safe.x, py, safe.w, Math.max(2, H * 0.004));
    ctx.fillStyle = pal.primary; ctx.fillRect(safe.x, py, safe.w * Math.min(1, time / DUR), Math.max(2, H * 0.004));
    ctx.letterSpacing = "0px";
  }
  var label = S.caseText(lines[0], "title");
  function drawHold(ctx, time, alpha, rise, variant) {
    var modes = ["center", "left", "right"], others = modes.filter(function (m) { return m !== alignMode; });
    var mode = variant % 2 ? others[(variant >> 1) % 2] : alignMode;
    var ax = anchor(mode), rot = [0, -0.035, 0.035, 0][variant % 4], flip = variant % 2 === 1 && P.outline > 0;
    var lh = H * 0.17, sizesL = [], total = 0, i, j;
    for (i = 0; i < lines.length; i++) {
      var lt = S.caseText(lines[i], P.case), s = H * 0.17;
      for (j = 0; j < 30 && s > H * 0.04; j++) { if (width(lt, s) <= maxW) break; s *= 0.93; }
      sizesL.push(s); total += s * 1.08;
    }
    ctx.save(); ctx.globalAlpha = alpha; ctx.translate(W / 2, H / 2 + rise * H * 0.06); ctx.rotate(rot); ctx.scale(1 + 0.01 * Math.sin(time * 1.3), 1 + 0.01 * Math.sin(time * 1.3));
    var y0 = -total / 2, wi = 0;
    for (i = 0; i < lines.length; i++) {
      var s2 = sizesL[i], lt2 = S.caseText(lines[i], P.case), ws = lt2.split(" "), widths = ws.map(function (w) { return width(w, s2); });
      var sp = width(" ", s2) + s2 * 0.25, full = widths.reduce(function (a, b) { return a + b; }, 0) + sp * (ws.length - 1);
      var x0 = ax[1] === "left" ? LX - W / 2 : ax[1] === "right" ? RX - W / 2 - full : -full / 2;
      for (j = 0; j < ws.length; j++) {
        var c = wordCol(wi + j, flip);
        ctx.font = S.font(weight, s2, fam); ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.letterSpacing = (trackEm * s2) + "px";
        if (c.stroke) { ctx.strokeStyle = isAccent(wi + j) ? pal.accent : pal.ink; ctx.lineWidth = Math.max(1.5, s2 * 0.026); ctx.lineJoin = "round"; ctx.strokeText(ws[j], x0, y0 + s2 * 0.62); }
        else { ctx.fillStyle = isAccent(wi + j) ? pal.accent : pal.ink; ctx.fillText(ws[j], x0, y0 + s2 * 0.62); }
        x0 += widths[j] + sp;
      }
      wi += ws.length; y0 += s2 * 1.08;
    }
    ctx.restore();
  }
  return {
    draw: function (ctx, time, frame, t) {
      ctx.drawImage(bgCanvas(), 0, 0, W, H);
      var a = RK.audio(frame), e = RK.energy(time) * P.intensity, bp = RK.beatPulse(time);
      var cur = -1;
      while (cur + 1 < n && wordTime(cur + 1) <= time + 1e-6) cur++;
      var variant = 0;
      RK.cuts.forEach(function (c) { if (c >= HOLD) variant++; });
      var pulse = 1 + 0.02 * bp * P.intensity + 0.03 * a.bass * P.intensity;
      if (time >= HOLD) {
        var ha = Math.min(1, (time - HOLD) / 0.35), hOut = 1 - Math.min(1, (time - HOLD) / 0.25);
        if (hOut > 0) { // last word leaves
          var lw = words[n - 1], ax0 = anchor(alignMode);
          paint(ctx, lw.t, lw.size, pal.ink, false, ax0[0], ax0[1], 0, -OC(ha) * H * 0.05, 1, 1, 0, hOut);
        }
        ctx.save(); ctx.translate(W / 2, H / 2); ctx.scale(pulse, pulse); ctx.translate(-W / 2, -H / 2);
        drawHold(ctx, time, ha, 1 - OC(ha), variant);
        ctx.restore();
      } else if (motion === "stack") {
        var show = Math.min(cur + 1, 5), hgt = H * 0.2, yTop = BASE - (show - 1) * hgt * 0.5 + (cur + 1 > 5 ? hgt * OC(Math.min(1, (time - wordTime(cur)) / 0.3)) : 0);
        for (k = Math.max(0, cur - 4); k <= cur; k++) {
          var u = time - wordTime(k), idx = k - (cur - 4 < 0 ? 0 : cur - 4), drop = (1 - OC(Math.min(1, u / 0.42))) * -hgt * 0.6;
          var al = Math.min(1, u / 0.12) * (k === cur ? 1 : 1);
          if (k < cur && cur - 4 >= 0 && k === cur - 4) al *= Math.max(0, 1 - (time - wordTime(cur)) / 0.25);
          var wc = wordCol(k, false), ax1 = anchor(alignMode);
          var sq = k === cur ? 1 - stretch * 0.12 * Math.exp(-u * 14) * Math.cos(u * 30) : 1;
          paint(ctx, words[k].t, Math.min(words[k].size, H * 0.13), wc.color, wc.stroke, ax1[0], ax1[1], 0, yTop + idx * hgt - BASE + drop, 1 / sq, sq, 0, al);
        }
      } else {
        var prev = cur - 1, v = prev >= 0 ? time - wordTime(cur) : 9;
        // exiting previous word
        if (prev >= 0) {
          var pw = words[prev], ap = 1 - Math.min(1, v / 0.22), ax2 = anchor(alignMode), dir = alignMode === "right" ? -1 : 1;
          if (motion === "roll") paint(ctx, pw.t, pw.size, RK.rgba(pal.ink, 1), false, ax2[0], ax2[1], -OC(Math.min(1, v / 0.3)) * W * 0.5 * dir, -Math.sin(Math.min(1, v / 0.3) * Math.PI) * pw.size * 0.1, 1, 1, -0.1 * dir * OC(Math.min(1, v / 0.3)), ap);
          else if (motion === "zoom") paint(ctx, pw.t, pw.size, pal.ink, false, ax2[0], ax2[1], 0, 0, 1 + 2.2 * IC(Math.min(1, v / 0.3)), 1 + 2.2 * IC(Math.min(1, v / 0.3)), 0, ap);
          else paint(ctx, pw.t, pw.size, pal.ink, false, ax2[0], ax2[1], 0, motion === "mask" ? -OC(Math.min(1, v / 0.25)) * pw.size * 1.2 : 0, 0.92, 0.92, 0, ap);
        }
        if (cur >= 0) {
          var w = words[cur], u = time - wordTime(cur), col = wordCol(cur, false), ax = anchor(alignMode), ww = width(w.t, w.size), dir = alignMode === "right" ? -1 : 1;
          var dx = 0, dy = 0, sx = 1, sy = 1, rot = 0, al = 1, clip = null, flash = 0;
          if (motion === "slam") { var sp = Math.exp(-u * 12) * Math.cos(u * 34); sx = 1 + 0.3 * sp + stretch * 0.16 * sp; sy = 1 + 0.3 * sp - stretch * 0.2 * Math.exp(-u * 16) * Math.cos(u * 38); dy = stretch * w.size * 0.04 * Math.exp(-u * 10) * Math.sin(u * 40); flash = Math.exp(-u * 14); }
          else if (motion === "roll") { var e1 = OC(Math.min(1, u / 0.42)); dx = (1 - e1) * W * 0.55 * dir; dy = -Math.sin(Math.min(1, u / 0.42) * Math.PI) * w.size * 0.12; rot = (1 - e1) * 0.12 * dir; al = Math.min(1, u / 0.1); flash = Math.exp(-u * 10) * 0.6; }
          else if (motion === "wipe") { var e2 = OC(Math.min(1, u / 0.38)); clip = e2; flash = Math.exp(-u * 9) * 0.5; }
          else if (motion === "mask") { var e3 = OC(Math.min(1, u / 0.42)); dy = (1 - e3) * w.size * 1.15; clip = "mask"; flash = Math.exp(-u * 9) * 0.4; }
          else if (motion === "zoom") { var e4 = OC(Math.min(1, u / 0.3)); sx = sy = 0.2 + 0.8 * e4; al = Math.min(1, u / 0.12); flash = Math.exp(-u * 10) * 0.5; }
          // audio-reactive scale
          var amp = 1 + 0.03 * a.bass * P.intensity + 0.04 * e;
          ctx.save(); ctx.translate(ax[0] + dx, BASE + dy); ctx.scale(sx * amp * pulse, sy * amp * pulse); ctx.translate(-ax[0], -BASE);
          if (clip === "mask") { ctx.beginPath(); ctx.rect(LX - W * 0.1, BASE - w.size * 0.62, safe.w + W * 0.2, w.size * 1.24); ctx.clip(); }
          else if (typeof clip === "number") {
            var x0 = ax[1] === "left" ? LX : ax[1] === "right" ? RX - ww : ax[0] - ww / 2;
            ctx.beginPath(); ctx.rect(x0 - 2, BASE - w.size, (ww + 4) * clip, w.size * 2); ctx.clip();
            var bx = x0 + (ww + 4) * clip, barW = Math.max(3, W * 0.006);
            ctx.globalAlpha = al * (1 - clip * 0.3); ctx.fillStyle = pal.accent; ctx.fillRect(bx - barW * 0.5, BASE - w.size * 0.62, barW, w.size * 1.24); ctx.globalAlpha = 1;
          }
          ctx.translate(ax[0], BASE); ctx.rotate(rot); ctx.font = S.font(weight, w.size, fam); ctx.textAlign = ax[1]; ctx.textBaseline = "middle"; ctx.letterSpacing = (trackEm * w.size) + "px";
          ctx.globalAlpha = al;
          if (col.stroke) { ctx.strokeStyle = isAccent(cur) ? pal.accent : pal.ink; ctx.lineWidth = Math.max(1.5, w.size * 0.028); ctx.lineJoin = "round"; ctx.strokeText(w.t, 0, 0); }
          else { ctx.fillStyle = isAccent(cur) ? pal.accent : pal.ink; ctx.fillText(w.t, 0, 0); }
          ctx.globalAlpha = 1; ctx.restore();
          // impact effects
          if (flash > 0.02) S.sprite(ctx, ax[0], BASE, w.size * 2.2 * (1 + 0.3 * (1 - flash)), isAccent(cur) ? pal.accent : pal.primary, 0.3 * flash, "soft");
          if (motion === "slam" && u < 0.7) {
            var q = Math.min(1, u / 0.7); ctx.strokeStyle = RK.rgba(isAccent(cur) ? pal.accent : pal.ink, 0.5 * (1 - q)); ctx.lineWidth = Math.max(1, w.size * 0.06 * (1 - q));
            ctx.beginPath(); ctx.ellipse(ax[0], BASE, ww * (0.3 + 1.1 * OC4(q)), w.size * (0.3 + 0.9 * OC4(q)), 0, 0, TAU); ctx.stroke();
          }
          // ghost of the previous word behind (depth)
          if (prev >= 0) { ctx.save(); ctx.globalAlpha = 0.055; ctx.translate(ax[0], BASE); ctx.scale(1.5, 1.5); ctx.font = S.font(weight, words[prev].size, fam); ctx.textAlign = ax[1]; ctx.textBaseline = "middle"; ctx.fillStyle = pal.ink; ctx.fillText(words[prev].t, 0, 0); ctx.restore(); }
        }
      }
      hud(ctx, time, cur, label);
    },
  };
});

/* ============================== typography-card ============================== */
SCENE("typography-card", function (P, RK, S, TEXT) {
  var W = RK.W, H = RK.H, pal = RK.palette, safe = RK.safe(), T = TEXT || {}, DUR = RK.duration;
  var lines = T.lines || [];
  var head, sub, items;
  if (T.headline) { head = T.headline; sub = T.subline || ""; items = lines.slice(); }
  else { head = lines[0] || "Untitled"; sub = T.subline || lines[1] || ""; items = lines.slice(sub ? 2 : 1); }
  var layout = P.layout, reveal = P.reveal, rule = P.rule;
  var fam = P.font === "Bricolage Grotesque" ? S.FAMILY.display : P.font === "JetBrains Mono" ? S.FAMILY.mono : S.FAMILY.ui;
  var mono = S.FAMILY.mono, disp = S.FAMILY.display, ui = S.FAMILY.ui;
  var light = S.isLight(pal.bg), ink = pal.ink, acc = pal.primary, acc2 = pal.accent;
  var lineCol = RK.rgba(ink, light ? 0.35 : 0.28), softCol = RK.rgba(ink, light ? 0.6 : 0.62);
  var MX = safe.x, MW = safe.w, MY = safe.y + H * 0.015, MB = safe.y + safe.h;
  var MXC = S.off(8, 8).getContext("2d");
  function wrap(text, weight, size, family, maxW, maxLines) {
    MXC.font = S.font(weight, size, family);
    var ws = String(text).split(/\s+/).filter(Boolean), out = [], cur = "";
    for (var i = 0; i < ws.length; i++) {
      var test = cur ? cur + " " + ws[i] : ws[i];
      if (cur && MXC.measureText(test).width > maxW) { out.push(cur); cur = ws[i]; if (out.length === maxLines) { out[out.length - 1] += "…"; return out; } } else cur = test;
    }
    if (cur) out.push(cur);
    if (out.length > maxLines) { out = out.slice(0, maxLines); out[maxLines - 1] += "…"; }
    return out;
  }
  // fit a text block to maxW/maxLines: returns {size, lines}
  function block(text, weight, family, maxW, size, maxLines, minSize) {
    for (var i = 0; i < 24; i++) { var ls = wrap(text, weight, size, family, maxW, maxLines); if (ls.length <= maxLines && (size <= minSize || ls.every(function (l) { MXC.font = S.font(weight, size, family); return MXC.measureText(l).width <= maxW; }))) break; size *= 0.93; }
    return { size: Math.max(minSize, size), lines: wrap(text, weight, Math.max(minSize, size), family, maxW, maxLines) };
  }
  // reveal transform: u in 0..1 -> [dx, dy, alpha, clip]
  function rv(u) {
    u = RK.clamp(u, 0, 1); var e = RK.ease.outCubic(u), e2 = RK.ease.outQuart(u);
    if (reveal === "fade") return [0, 0, e, null];
    if (reveal === "slide") return [(1 - e2) * -H * 0.05, 0, e, null];
    if (reveal === "blur") return [(1 - e) * H * 0.01, (1 - e) * -H * 0.004, e * e, "blur"];
    if (reveal === "line") return [0, 0, RK.clamp((u - 0.45) / 0.55, 0, 1), e];
    return [0, (1 - e2) * H * 0.045, 1, "mask"];     // mask: rises behind a band
  }
  function text(ctx, str, x, y, size, weight, family, color, align, u, lh) {
    if (!str || u <= 0) return;
    var r = rv(u);
    ctx.save(); ctx.globalAlpha *= r[2];
    if (r[3] === "mask") { ctx.beginPath(); ctx.rect(x - W, y - size * 0.95 + (lh || size) * 0.1, 2 * W, size * 1.45); ctx.clip(); }
    ctx.translate(x + r[0], y + r[1]);
    ctx.font = S.font(weight, size, family); ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = "alphabetic"; ctx.letterSpacing = "0px";
    if (r[3] === "blur") { ctx.globalAlpha *= 0.5; ctx.fillText(str, H * 0.004 * (1 - u), 0); ctx.fillText(str, 0, 0); ctx.globalAlpha *= 0.6; ctx.fillText(str, -H * 0.004 * (1 - u), 0); }
    else ctx.fillText(str, 0, 0);
    ctx.restore();
  }
  function hrule(ctx, x, y, w, u, color, thick) {
    if (!rule || u <= 0) return;
    var col = color === "acc" ? acc : color === "ink" ? ink : color || ink;
    ctx.fillStyle = RK.rgba(col, (color === "acc" ? 0.9 : light ? 0.45 : 0.35) * rule);
    ctx.fillRect(x, y, w * RK.ease.outQuart(RK.clamp(u, 0, 1)), Math.max(1, thick || H * 0.003));
  }
  function bgCanvas() {
    return S.cached("tc-bg|" + pal.bg + pal.primary + pal.accent + W + "|" + H, W >> 1, H >> 1, function (g, c) {
      var gr = g.createLinearGradient(0, 0, c.width, c.height);
      gr.addColorStop(0, RK.mix(pal.bg, pal.primary, 0.1)); gr.addColorStop(1, RK.mix(pal.bg, "#000000", light ? 0.06 : 0.3));
      g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
      // paper flecks
      var r = RK.rng(23);
      g.fillStyle = RK.rgba(ink, 0.06);
      for (var i = 0; i < 220; i++) g.fillRect(r() * c.width, r() * c.height, 1, 1);
    });
  }
  var beat = 60 / RK.bpm;
  function itemTime(k) { var c = RK.cuts; return c.length ? c[Math.min(c.length - 1, k)] : 0.5 + k * beat * 0.5; }
  var num = P.number !== null && P.number !== undefined ? String(P.number) : String(1 + (RK.seed % 9));
  function kicker(ctx, u, str, x, y, color) { text(ctx, str, x, y, H * 0.016, 600, mono, color || acc, "left", u); }
  function draw(ctx, time) {
    ctx.drawImage(bgCanvas(), 0, 0, W, H);
    var pulse = 1 + 0.012 * RK.beatPulse(time) * P.intensity;
    ctx.save(); ctx.translate(W / 2, H / 2); ctx.scale(pulse, pulse); ctx.translate(-W / 2, -H / 2);
    var hu = (time + 0.5) / 0.5, su = (time - 0.25) / 0.5, fs = H * 0.016;
    var i, k;
    if (layout === "editorial" || layout === "chapter") {
      var ch = layout === "chapter";
      if (ch) {   // huge chapter number behind
        var ns = block(num, 800, disp, MW * 0.36, H * 0.46, 1, H * 0.1).size;
        ctx.save(); ctx.globalAlpha = 0.16 * RK.clamp((time + 0.4) / 0.4, 0, 1); ctx.font = S.font(800, ns, disp); ctx.fillStyle = acc; ctx.textAlign = "right"; ctx.textBaseline = "alphabetic"; ctx.fillText(num, MX + MW, MY + H * 0.02 + ns * 0.8); ctx.restore();
      }
      kicker(ctx, hu, ch ? "CHAPTER " + num : "N° " + num, MX, MY + fs);
      hrule(ctx, MX, MY + fs * 1.9, MW * (ch ? 0.4 : 0.25), hu, "acc", H * 0.005);
      var hb = block(head, P.font === "JetBrains Mono" ? 700 : 800, fam, MW * (ch ? 0.6 : 0.96), H * (ch ? 0.13 : 0.19), 3, H * 0.05);
      var y = MY + fs * 2.4 + hb.size * 0.95;
      for (i = 0; i < hb.lines.length; i++) { text(ctx, hb.lines[i], MX, y, hb.size, P.font === "JetBrains Mono" ? 700 : 800, fam, ink, "left", hu, hb.size); y += hb.size * 1.02; }
      y += H * 0.02;
      if (sub) { var sb = block(sub, 500, ui, MW * (ch ? 0.56 : 0.62), H * 0.034, 2, H * 0.02); for (i = 0; i < sb.lines.length; i++) { text(ctx, sb.lines[i], MX, y + sb.size, sb.size, 500, ui, softCol, "left", su, sb.size); y += sb.size * 1.35; } }
      // numbered items at the bottom, two columns
      var cols = items.length > 3 ? 2 : 1, per = Math.ceil(items.length / cols), cw = (MW - (cols - 1) * W * 0.04) / cols;
      for (k = 0; k < items.length; k++) {
        var col = Math.floor(k / per), row = k % per, iy = MB - (per - 1 - row) * H * 0.052, ix = MX + col * (cw + W * 0.04), iu = (time - itemTime(k)) / 0.5 + (RK.cuts.length ? 0 : 0);
        hrule(ctx, ix, iy - H * 0.03, cw, iu * 1.2, "ink");
        kicker(ctx, iu, String(k + 1).padStart(2, "0"), ix, iy, acc);
        text(ctx, items[k], ix + fs * 2.6, iy, Math.min(H * 0.028, cw * 0.08), 600, fam, ink, "left", iu);
      }
    } else if (layout === "quote") {
      var qw = MW * 0.8, qx = (W - qw) / 2, qs = H * 0.2;
      text(ctx, "\u201C", qx - qs * 0.08, MY + qs * 0.8, qs, 800, disp, acc, "left", su);
      var qb = block(head + (sub ? " " + sub : ""), 500, layout === "quote" ? ui : fam, qw * 0.86, H * 0.052, 5, H * 0.024), qy = MY + qs * 1.05, qh = qb.size * 1.3;
      ctx.fillStyle = RK.rgba(acc, 0.9); var ru = RK.ease.outQuart(RK.clamp(hu, 0, 1)); ctx.fillRect(qx, MY + qs * 1.05, Math.max(2, W * 0.004), (qb.lines.length * qh) * ru);
      for (i = 0; i < qb.lines.length; i++) { text(ctx, qb.lines[i], qx + W * 0.03, qy + qb.size, qb.size, 500, ui, ink, "left", hu, qb.size); qy += qh; }
      var who = items[0] || "";
      if (who) text(ctx, "— " + who, qx + W * 0.03, qy + H * 0.05, H * 0.026, 600, mono, softCol, "left", (time - 0.9) / 0.5);
    } else if (layout === "numbered") {
      var nb = block(head, 800, fam, MW * 0.9, H * 0.11, 2, H * 0.04), ny = MY + nb.size * 0.95;
      for (i = 0; i < nb.lines.length; i++) { text(ctx, nb.lines[i], MX, ny, nb.size, 800, fam, ink, "left", hu, nb.size); ny += nb.size * 1.0; }
      if (sub) text(ctx, sub, MX, ny + H * 0.045, H * 0.03, 500, ui, softCol, "left", su);
      var top = ny + H * 0.1, avail = MB - top, step = Math.min(H * 0.075, avail / Math.max(1, items.length));
      for (k = 0; k < items.length; k++) {
        var ty = top + step * (k + 0.7), tu = (time - 0.4 - k * beat * 0.5) / 0.5;
        hrule(ctx, MX, ty + H * 0.014, MW, tu * 1.1, "ink");
        text(ctx, String(k + 1).padStart(2, "0"), MX, ty, H * 0.04, 700, mono, acc, "left", tu);
        text(ctx, items[k], MX + H * 0.085, ty, Math.min(H * 0.04, step * 0.6), 600, fam, ink, "left", tu);
      }
    } else if (layout === "split") {
      var sx = W * 0.5 + W * 0.02, lw = sx - MX - W * 0.04, rw = MX + MW - sx - W * 0.03;
      ctx.fillStyle = RK.rgba(ink, (light ? 0.4 : 0.3) * rule); ctx.fillRect(sx - W * 0.004, MY + H * 0.02, Math.max(1, W * 0.0025), (MB - MY - H * 0.04) * RK.ease.outQuart(RK.clamp(hu, 0, 1)));
      kicker(ctx, hu, "N° " + num, MX, MY + fs);
      var spb = block(head, 800, fam, lw, H * 0.15, 4, H * 0.04), spy = MY + H * 0.07 + spb.size * 0.9;
      for (i = 0; i < spb.lines.length; i++) { text(ctx, spb.lines[i], MX, spy, spb.size, 800, fam, ink, "left", hu, spb.size); spy += spb.size * 0.98; }
      if (sub) { var ssb = block(sub, 500, ui, rw, H * 0.03, 3, H * 0.02); for (i = 0; i < ssb.lines.length; i++) { text(ctx, ssb.lines[i], sx, MY + H * 0.07 + ssb.size + i * ssb.size * 1.35, ssb.size, 500, ui, softCol, "left", su, ssb.size); } }
      for (k = 0; k < Math.min(6, items.length); k++) {
        var ky = MY + H * 0.07 + H * 0.03 * 4.2 + k * H * 0.055, ku = (time - 0.5 - k * beat * 0.5) / 0.5;
        if (ky > MB) break;
        hrule(ctx, sx, ky + H * 0.012, rw, ku * 1.1, "ink");
        text(ctx, items[k], sx, ky, H * 0.028, 600, fam, ink, "left", ku);
      }
    } else {   // minimal
      var mb = block(head, 600, ui, MW * 0.7, H * 0.075, 3, H * 0.03), total = mb.lines.length * mb.size * 1.2, my = H / 2 - total / 2 + mb.size * 0.9;
      for (i = 0; i < mb.lines.length; i++) { text(ctx, mb.lines[i], W / 2, my, mb.size, 600, ui, ink, "center", hu, mb.size); my += mb.size * 1.2; }
      hrule(ctx, W / 2 - W * 0.03, my + H * 0.012, W * 0.06, su, "acc", H * 0.004);
      if (sub) text(ctx, sub, W / 2, my + H * 0.055, H * 0.024, 500, ui, softCol, "center", su);
            if (items.length) text(ctx, items.join("  ·  "), W / 2, my + H * 0.1, H * 0.016, 600, mono, softCol, "center", su);
    }
    ctx.restore();
  }
  return { glow: 0, draw: draw };
});

/* ============================== liquid-blobs ============================== */
SCENE("liquid-blobs", function (P, RK, S) {
  var W = RK.W, H = RK.H, pal = RK.palette, TAU = S.TAU, DUR = RK.duration;
  var count = P.count, soft = P.softness, warp = P.warp, blend = P.blend;
  var SC = 1 / 8, BW = Math.max(32, Math.round(W * SC)), BH = Math.max(18, Math.round(H * SC));
  var B = S.pixelBuf(BW, BH), N = BW * BH, U = B.u32, D8 = B.u8;
  var C = [pal.primary, pal.secondary, pal.accent, pal.colors[3], pal.colors[1], pal.colors[0], pal.primary, pal.accent];
  var RGB = C.map(function (c) { var n = parseInt(c.replace("#", ""), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; });
  var BGR = [pal.bg, pal.colors[2], pal.primary, pal.colors[0], pal.secondary, pal.accent, pal.colors[4], pal.colors[1]].map(function (c) { var n = parseInt(c.replace("#", ""), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; });
  var r = RK.rng(31), i, k;
  var AX = new Float32Array(count), AY = new Float32Array(count), FX = new Float32Array(count), FY = new Float32Array(count), PH = new Float32Array(count), R0 = new Float32Array(count), SP = new Float32Array(count), CI = new Uint8Array(count);
  for (i = 0; i < count; i++) { AX[i] = 0.18 + r() * 0.3; AY[i] = 0.16 + r() * 0.3; FX[i] = 0.23 + r() * 0.5; FY[i] = 0.2 + r() * 0.5; PH[i] = r() * TAU; R0[i] = 0.17 + r() * 0.16; SP[i] = 0.6 + r() * 0.8; CI[i] = (i * 3 + Math.floor(r() * 2)) % C.length; }
  var PX = new Float32Array(count), PY = new Float32Array(count), RR = new Float32Array(count), AA = new Float32Array(count);
  function hex(h) { var n = parseInt(h.replace("#", ""), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  var bgc = hex(pal.bg);
  var MODE = blend === "lighter" ? 1 : blend === "multiply" ? 2 : blend === "overlay" ? 3 : 0;   // 0 = screen
  function bgCanvas() {
    return S.cached("lb-bg|" + pal.bg + W + "|" + H, W >> 1, H >> 1, function (g, c) { g.fillStyle = pal.bg; g.fillRect(0, 0, c.width, c.height); });
  }
  var cl = RK.clamp;
  return {
    glow: 0.45, bloomBlur: 2,
    draw: function (ctx, time, frame, t) {
      ctx.drawImage(bgCanvas(), 0, 0, W, H);
      var a = RK.audio(frame), e = RK.energy(time) * P.intensity, cut = RK.cutIndex(time);
      var boost = 1 + 0.12 * a.bass * P.intensity + 0.08 * e, k2 = 1 / (0.55 + soft * 1.6);
      for (i = 0; i < count; i++) {
        PX[i] = (0.5 + AX[i] * Math.sin(t * SP[i] * 0.7 * FX[i] * TAU * 0.16 + PH[i]) + 0.12 * Math.sin(t * 0.9 + PH[i] * 2)) * BW;
        PY[i] = (0.5 + AY[i] * Math.cos(t * SP[i] * 0.7 * FY[i] * TAU * 0.16 + PH[i] * 1.7) + 0.1 * Math.cos(t * 0.8 + PH[i])) * BH;
        RR[i] = R0[i] * Math.min(BW, BH) * (1 + 0.08 * Math.sin(t * 1.3 + PH[i])) * boost;
        AA[i] = 0.75 + 0.25 * Math.sin(t * 0.7 + PH[i] * 3);
      }
      var ws = warp * 0.35, flow = t * 0.12;
      var lum = 0.9 + 0.25 * e, y, x, j;
      var bR = bgc[0], bG = bgc[1], bB = bgc[2];
      for (y = 0; y < BH; y++) {
        for (x = 0; x < BW; x++) {
          var nx = x / BW, ny = y / BH, wx = nx, wy = ny;
          if (warp > 0) { wx += RK.noise2(nx * 3 + flow, ny * 3) * ws; wy += RK.noise2(nx * 3 + 7 + flow * 0.7, ny * 3 + 3) * ws; }
          var rr = 0, gg = 0, bb = 0, wsum = 0, prod = 1;
          var px0 = wx * BW, py0 = wy * BH;
          for (j = 0; j < count; j++) {
            var dx = px0 - PX[j], dy = (py0 - PY[j]) * (BH / BW);
            var d2 = (dx * dx + dy * dy) / (RR[j] * RR[j]);
            if (d2 > 9) continue;
            var w = Math.exp(-d2 * k2) * AA[j], c = RGB[CI[(j + cut) % count]];
            wsum += w; prod *= 1 - Math.min(0.95, w); rr += c[0] * w; gg += c[1] * w; bb += c[2] * w;
          }
          var wgt = MODE === 1 ? Math.min(1, wsum) : 1 - prod;        // lighter: additive mass, screen: screen weight
          var iv = (MODE === 1 ? wsum : wgt) || 1;
          rr /= iv; gg /= iv; bb /= iv;
          if (MODE === 2) { rr = bR * (1 - wgt) + (bR * rr / 255) * wgt; gg = bG * (1 - wgt) + (bG * gg / 255) * wgt; bb = bB * (1 - wgt) + (bB * bb / 255) * wgt; U[y * BW + x] = (255 << 24) | (cl(bb, 0, 255) | 0) << 16 | (cl(gg, 0, 255) | 0) << 8 | (cl(rr, 0, 255) | 0); continue; }
          if (MODE === 3) { var o = wgt * 1.6 - 0.3; rr = bR + (rr - bR) * (1 + o); gg = bG + (gg - bG) * (1 + o); bb = bB + (bb - bB) * (1 + o); U[y * BW + x] = (255 << 24) | (cl(bb, 0, 255) | 0) << 16 | (cl(gg, 0, 255) | 0) << 8 | (cl(rr, 0, 255) | 0); continue; }
          var gr = (RK.hash2(x * 7 + 1, y * 13) - 0.5) * 8;   // fine grain
          U[y * BW + x] = (255 << 24) | (cl(bB + (bb - bB) * wgt * lum + gr, 0, 255) | 0) << 16 | (cl(bG + (gg - bG) * wgt * lum + gr, 0, 255) | 0) << 8 | (cl(bR + (rr - bR) * wgt * lum + gr, 0, 255) | 0);
        }
      }
      B.ctx.putImageData(B.img, 0, 0);
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
      ctx.drawImage(B.cv, 0, 0, W, H);
      ctx.imageSmoothingQuality = "low";
    },
    post: function (ctx) { S.vignette(ctx, 0.45, "dark", "lb"); },
  };
});

/* ============================== ink-smoke ============================== */
SCENE("ink-smoke", function (P, RK, S) {
  var W = RK.W, H = RK.H, pal = RK.palette, N2 = RK.noise2, fbm = RK.fbm, DUR = RK.duration;
  var density = P.density, contrast = P.contrast, flow = P.flow;
  var SC = 1 / 8, BW = Math.max(32, Math.round(W * SC)), BH = Math.max(18, Math.round(H * SC));
  var B = S.pixelBuf(BW, BH), U = B.u32, D8 = B.u8;
  var LUT = S.lut([[0, RK.mix(pal.bg, "#000000", 0.35)], [0.3, pal.bg], [0.62, RK.mix(pal.bg, pal.secondary, 0.5)], [0.84, pal.primary], [0.95, RK.mix(pal.primary, pal.ink, 0.6)], [1, pal.ink]]);
  function bgCanvas() {
    return S.cached("is-bg|" + pal.bg + W + "|" + H, W >> 1, H >> 1, function (g, c) { g.fillStyle = pal.bg; g.fillRect(0, 0, c.width, c.height); });
  }
  var ASP = BW / BH, cl = RK.clamp;
  return {
    glow: 0, draw: function (ctx, time, frame, t) {
      ctx.drawImage(bgCanvas(), 0, 0, W, H);
      var a = RK.audio(frame), e = RK.energy(time) * P.intensity, cut = RK.cutIndex(time);
      var s = 1.6, sp = t * 0.05 * flow, lo = 0.72 - 0.3 * density - 0.04 * e, hi = lo + 0.32 - 0.16 * contrast, k = 1 + 0.15 * a.bass * P.intensity;
      var ofx = cut * 3.7, ofy = cut * 5.1, x, y, i;
      for (y = 0; y < BH; y++) for (x = 0; x < BW; x++) {
        var nx = x / BW * s * ASP, ny = y / BH * s;
        var w1 = fbm(nx + ofx + sp, ny + ofy, 3), w2 = fbm(nx * 1.7 + 5 + ofx - sp * 0.6, ny * 1.7 + ofy, 3);
        var v = fbm(nx + w1 * 0.9 * k, ny + w2 * 0.9 * k + sp * 0.3, 4);
        v = RK.clamp((v * 0.5 + 0.5 - lo) / (hi - lo) + 0.04, 0, 1);
        var li = (v * 255) | 0;
        var gr = (RK.hash2(x * 3 + 1, y * 5) - 0.5) * 6;
        U[y * BW + x] = (255 << 24) | (cl(LUT[li * 3 + 2] + gr, 0, 255) | 0) << 16 | (cl(LUT[li * 3 + 1] + gr, 0, 255) | 0) << 8 | (cl(LUT[li * 3] + gr, 0, 255) | 0);
      }
      B.ctx.putImageData(B.img, 0, 0);
      ctx.imageSmoothingQuality = "high"; ctx.drawImage(B.cv, 0, 0, W, H); ctx.imageSmoothingQuality = "low";
    },
  };
});

/* ============================== bokeh ============================== */
SCENE("bokeh", function (P, RK, S) {
  var W = RK.W, H = RK.H, pal = RK.palette, TAU = S.TAU;
  var count = P.count, psize = P.size, depth = P.depth;
  var light = S.isLight(pal.bg);
  var COLS = [pal.primary, pal.secondary, pal.accent, pal.colors[3], pal.ink];
  var NB = 3, PATHS = [], RINGS = [], i;
  for (i = 0; i < COLS.length * NB; i++) { PATHS.push(null); RINGS.push(null); }
  var r = RK.rng(41), X = new Float32Array(count), Y = new Float32Array(count), Z = new Float32Array(count), SP = new Float32Array(count), PH = new Float32Array(count), SZ = new Float32Array(count), CI = new Uint8Array(count);
  for (i = 0; i < count; i++) { X[i] = r(); Y[i] = r(); Z[i] = 0.25 + r() * 0.75; SP[i] = 0.3 + r() * 0.7; PH[i] = r() * TAU; SZ[i] = 0.5 + r() * 1.2; CI[i] = Math.floor(r() * COLS.length); }
  var RINGSIZE = Math.min(W, H) * 0.02;
  function bgCanvas() {
    return S.cached("bk-bg|" + pal.bg + pal.primary + W + "|" + H, W >> 1, H >> 1, function (g, c) {
      var gr = g.createRadialGradient(c.width * 0.5, c.height * 0.4, 0, c.width * 0.5, c.height * 0.4, Math.max(c.width, c.height) * 0.7);
      gr.addColorStop(0, RK.mix(pal.bg, pal.primary, 0.22)); gr.addColorStop(0.6, RK.mix(pal.bg, pal.secondary, 0.1)); gr.addColorStop(1, RK.mix(pal.bg, "#000000", light ? 0 : 0.4));
      g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
    });
  }
  return {
    glow: 0.7, bloomBlur: 2.2, lowres: 0.5,
    draw: function (ctx, time, frame, t) {
      ctx.drawImage(bgCanvas(), 0, 0, W, H);
      var a = RK.audio(frame), e = RK.energy(time) * P.intensity, cut = RK.cutIndex(time);
      var base = Math.min(W, H) * 0.05 * psize * (W / 1280) * 2;
      var bright = 0.75 + 0.4 * a.rms + 0.3 * a.high;
      ctx.save(); ctx.globalCompositeOperation = "lighter";
      for (i = 0; i < count; i++) {
        var z = Z[i], x = X[i] * W + Math.sin(t * SP[i] * 0.5 + PH[i]) * W * 0.04 * z + Math.sin(t * 0.2 + PH[i] * 2) * W * 0.02;
        var y = (Y[i] + t * 0.012 * SP[i] * (0.4 + depth)) % 1 * H + Math.cos(t * SP[i] * 0.4 + PH[i]) * H * 0.03 * z;
        var rad = base * (0.4 + z * 1.4) * SZ[i] * (1 + 0.08 * a.bass);
        var al = bright * (0.2 + 0.8 * z) * (0.6 + 0.4 * Math.sin(t * 0.6 + PH[i]));
        var ci = (CI[i] + cut) % COLS.length, bk = Math.min(NB - 1, Math.floor(al * NB));
        var idx = ci * NB + bk, p = PATHS[idx] || (PATHS[idx] = new Path2D());
        p.moveTo(x + rad, y); p.arc(x, y, rad, 0, TAU);
        if (z > 0.55) { var rg = RINGS[idx] || (RINGS[idx] = new Path2D()); rg.moveTo(x + rad, y); rg.arc(x, y, rad, 0, TAU); }
      }
      for (i = 0; i < COLS.length * NB; i++) {
        if (PATHS[i]) { ctx.fillStyle = COLS[Math.floor(i / NB)]; ctx.globalAlpha = Math.min(1, ((i % NB) + 0.7) / NB) * 0.32; ctx.fill(PATHS[i], "nonzero"); PATHS[i] = null; }
        if (RINGS[i]) { ctx.strokeStyle = COLS[Math.floor(i / NB)]; ctx.lineWidth = Math.max(1, base * 0.06); ctx.globalAlpha = Math.min(1, ((i % NB) + 0.7) / NB) * 0.5; ctx.stroke(RINGS[i]); RINGS[i] = null; }
      }
      ctx.globalAlpha = 1; ctx.restore();
      // dust motes
      var mr = RK.rng(7), mfs = Math.max(1.2, W * 0.0012);
      for (i = 0; i < 60; i++) { var mx = (mr() * W + Math.sin(t * 0.3 + i) * W * 0.02) % W, my = (mr() * H + t * H * 0.004 * (0.5 + mr())) % H; ctx.fillStyle = RK.rgba(pal.accent, 0.25 + 0.4 * mr()); ctx.globalAlpha = 1; ctx.fillRect(mx, my, mfs, mfs); }
      ctx.globalAlpha = 1;
      if (e > 0.05) S.sprite(ctx, W / 2, H / 2, Math.min(W, H) * (0.6 + 0.4 * e), pal.accent, 0.12 * e, "soft");
    },
    post: function (ctx) { S.vignette(ctx, 0.5, "dark", "bk"); },
  };
});

/* ============================== geo-grid ============================== */
SCENE("geo-grid", function (P, RK, S) {
  var W = RK.W, H = RK.H, pal = RK.palette, TAU = S.TAU, N2 = RK.noise2;
  var pattern = P.pattern, scale = P.scale, wave = P.wave;
  var COLS = [pal.primary, pal.secondary, pal.accent], LUTS = COLS.map(function (c) { return S.bufLut(c, 0.4); });
  var BUF = null, BW = 0, BH = 0, lr = 0.5 * S.SS;
  function cellSize() { return Math.min(W, H) / 9 / scale; }
  function bgCanvas() {
    return S.cached("gg-bg|" + pal.bg + W + "|" + H, W >> 1, H >> 1, function (g, c) {
      var gr = g.createRadialGradient(c.width / 2, c.height / 2, 0, c.width / 2, c.height / 2, Math.max(c.width, c.height) * 0.7);
      gr.addColorStop(0, RK.mix(pal.bg, pal.primary, 0.12)); gr.addColorStop(1, RK.mix(pal.bg, "#000000", 0.45));
      g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
    });
  }
  function thick(x1, y1, x2, y2, c, w) {   // 3-pass line for a bolder stroke
    S.bufLine(BUF, x1, y1, x2, y2, c, w);
    S.bufLine(BUF, x1 + 0.6, y1 + 0.6, x2 + 0.6, y2 + 0.6, c, w * 0.45);
    S.bufLine(BUF, x1 - 0.6, y1 - 0.6, x2 - 0.6, y2 - 0.6, c, w * 0.45);
  }
  function arc(x, y, r, a0, a1, c, w) {   // polyline arc
    var n = Math.max(3, Math.round(Math.abs(a1 - a0) * r * lr / 4)), px = 0, py = 0;
    for (var k = 0; k <= n; k++) { var a = a0 + (a1 - a0) * k / n, xx = (x + Math.cos(a) * r) * lr, yy = (y + Math.sin(a) * r) * lr; if (k) thick(px, py, xx, yy, c, w); px = xx; py = yy; }
  }
  return {
    glow: 0.9, bloomBlur: 1.6, lowres: 0.5,
    draw: function (ctx, time, frame, t) {
      ctx.drawImage(bgCanvas(), 0, 0, W, H);
      var a = RK.audio(frame), e = RK.energy(time) * P.intensity, cut = RK.cutIndex(time);
      if (!BUF || BW !== Math.round(W * lr) || BH !== Math.round(H * lr)) { BW = Math.round(W * lr); BH = Math.round(H * lr); BUF = S.lineBuf(BW, BH, 3); }
      S.bufClear(BUF);
      var cell = cellSize(), cols = Math.ceil(W / cell) + 1, rows = Math.ceil(H / cell) + 1, i, j, x, y, ci, wv, b;
      var cx = W / 2, cy = H / 2, diag = Math.hypot(W, H) * 0.5, phase0 = t * 1.1, lw = cell * 0.09;
      var lp = 0.5 + 0.9 * a.bass * P.intensity, wsum = 0.5 + 0.5 * wave;
      var DOTS = [null, null, null], RECT = [null, null, null];
      for (j = -1; j <= rows; j++) for (i = -1; i <= cols; i++) {
        x = i * cell + cell / 2; y = j * cell + cell / 2;
        wv = wave > 0 ? 0.5 + 0.5 * Math.sin((Math.hypot(x - cx, y - cy) / diag) * 6.5 - phase0) * wave : 0.5;
        ci = (i + j + cut + 100) % 3;
        var br = 0.35 + 0.6 * wv + 0.25 * a.rms + 0.15 * e * wv;
        var h = RK.hash2(i + cut * 17, j), h2 = RK.hash2(i, j + cut * 31);
        b = br * (pattern === "mosaic" || pattern === "stripes" ? 1 : 1);
        if (pattern === "truchet") {
          var r = cell / 2, o = h < 0.5;
          if (o) { arc(x - r, y - r, r, 0, Math.PI / 2, ci, b); arc(x + r, y + r, r, Math.PI, Math.PI * 1.5, ci, b); }
          else { arc(x + r, y - r, r, Math.PI / 2, Math.PI, ci, b); arc(x - r, y + r, r, Math.PI * 1.5, Math.PI * 2, ci, b); }
          if (h2 > 0.8) (DOTS[ci] || (DOTS[ci] = new Path2D())).moveTo(x + r * 0.25, y), DOTS[ci].arc(x, y, r * 0.25 * (0.6 + lp * wv), 0, TAU);
        } else if (pattern === "hex") {
          var hr = cell * 0.52, ox = (j % 2) * hr * 0.75, hy = hr * 0.866, k;
          for (k = 0; k < 3; k++) { var a0 = k * TAU / 6 + Math.PI / 6, a1 = (k + 1) * TAU / 6 + Math.PI / 6; thick((x + ox + Math.cos(a0) * hr) * lr, (y + Math.cos(a1) * 0 + Math.sin(a0) * hr) * lr, (x + ox + Math.cos(a1) * hr) * lr, (y + Math.sin(a1) * hr) * lr, ci, b); }
          if (h2 > 0.75) (DOTS[ci] || (DOTS[ci] = new Path2D())).moveTo(x + ox + hr * 0.2, y), DOTS[ci].arc(x + ox, y, hr * 0.2 * (0.5 + lp * wv), 0, TAU);
        } else if (pattern === "dots") {
          (DOTS[ci] || (DOTS[ci] = new Path2D())).moveTo(x + cell * 0.32, y); DOTS[ci].arc(x, y, cell * 0.32 * (0.45 + 0.5 * wv + 0.25 * a.bass * P.intensity + 0.15 * h2), 0, TAU);
        } else if (pattern === "mosaic") {
          var sz = cell * 0.92 * (0.55 + 0.45 * h2) * (0.8 + 0.2 * wv);
          (RECT[ci] || (RECT[ci] = new Path2D())).rect(x - sz / 2, y - sz / 2, sz, sz);
        } else if (pattern === "triangles") {
          var tr = cell * 0.5, up = h < 0.5, s1 = up ? -1 : 1;
          thick((x - tr) * lr, (y + s1 * tr * 0.6) * lr, (x + tr) * lr, (y + s1 * tr * 0.6) * lr, ci, b);
          thick((x - tr) * lr, (y + s1 * tr * 0.6) * lr, x * lr, (y - s1 * tr * 0.7) * lr, ci, b);
          thick((x + tr) * lr, (y + s1 * tr * 0.6) * lr, x * lr, (y - s1 * tr * 0.7) * lr, ci, b);
          if (h2 > 0.7) (DOTS[ci] || (DOTS[ci] = new Path2D())).moveTo(x + tr * 0.18, y), DOTS[ci].arc(x, y + s1 * tr * 0.1, tr * 0.18 * (0.5 + lp * wv), 0, TAU);
        } else if (pattern === "stripes") {
          var sw = cell * (0.2 + 0.6 * wv + 0.15 * a.rms);
          (RECT[ci] || (RECT[ci] = new Path2D())).rect(0, y - sw / 2, W, sw);
        } else if (pattern === "weave") {
          var ww = cell * 0.36 * (0.7 + 0.3 * wv + 0.1 * a.bass);
          if ((i + j) % 2) (RECT[ci] || (RECT[ci] = new Path2D())).rect(x - cell * 0.48, y - ww / 2, cell * 0.96, ww);
          else (RECT[(ci + 1) % 3] || (RECT[(ci + 1) % 3] = new Path2D())).rect(x - ww / 2, y - cell * 0.48, ww, cell * 0.96);
        } else {   // circuit: right-angle traces with nodes
          var dir = h < 0.25 ? 0 : h < 0.5 ? 1 : h < 0.75 ? 2 : 3, L = cell * (0.45 + 0.5 * h2);
          var ex = dir === 0 ? x + L : dir === 1 ? x : dir === 2 ? x - L : x, ey = dir === 0 ? y : dir === 1 ? y + L : dir === 2 ? y : y - L;
          thick(x * lr, y * lr, ex * lr, ey * lr, ci, b * (0.7 + 0.5 * wv));
          var mx = dir % 2 ? x : ex, my = dir % 2 ? ey : y, lx = dir % 2 ? ex : x, ly = dir % 2 ? y : ey;
          thick(mx * lr, my * lr, lx * lr, ly * lr, ci, b * 0.7);
          (DOTS[ci] || (DOTS[ci] = new Path2D())).moveTo(x + cell * 0.08, y), DOTS[ci].arc(x, y, cell * (0.06 + 0.08 * wv * lp), 0, TAU);
        }
        wsum += 0;
      }
      // save the buffer image, then draw rects at full res, dots, and the buffer additively
      var img = S.bufRender(BUF, LUTS, 0.8);
      ctx.save(); ctx.globalCompositeOperation = "lighter"; ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(img, 0, 0); ctx.restore();
      for (i = 0; i < 3; i++) if (RECT[i]) { ctx.fillStyle = COLS[i]; ctx.globalAlpha = 0.55 + 0.3 * a.rms; ctx.fill(RECT[i]); RECT[i] = null; }
      for (i = 0; i < 3; i++) if (DOTS[i]) { ctx.fillStyle = COLS[i]; ctx.globalAlpha = 0.85; ctx.fill(DOTS[i]); DOTS[i] = null; }
      ctx.globalAlpha = 1;
    },
    post: function (ctx) { S.vignette(ctx, 0.5, "dark", "gg"); },
  };
});

/* ============================== waveform ============================== */
SCENE("waveform", function (P, RK, S) {
  var W = RK.W, H = RK.H, pal = RK.palette, TAU = S.TAU, fps = RK.fps;
  var style = P.style, smooth = P.smooth, hist = P.history;
  var COLS = [pal.primary, pal.secondary, pal.accent], LUTS = COLS.map(function (c) { return S.bufLut(c, 0.4); });
  var BUF = null, BW = 0, BH = 0, lr = 0.5 * S.SS;
  var BARS = 56, PEAKS = new Float32Array(BARS);
  function bgCanvas() {
    return S.cached("wf-bg|" + pal.bg + W + "|" + H, W >> 1, H >> 1, function (g, c) {
      g.fillStyle = RK.mix(pal.bg, "#000000", 0.3); g.fillRect(0, 0, c.width, c.height);
      g.strokeStyle = RK.rgba(pal.ink, 0.06); g.lineWidth = 1;
      for (var i = 1; i < 10; i++) { g.beginPath(); g.moveTo(0, c.height * i / 10); g.lineTo(c.width, c.height * i / 10); g.stroke(); }
      for (var j = 1; j < 16; j++) { g.beginPath(); g.moveTo(c.width * j / 16, 0); g.lineTo(c.width * j / 16, c.height); g.stroke(); }
    });
  }
  var HIST = new Float32Array(400), SM = new Float32Array(400);
  function history(frame, n) {   // smoothed rms history (pure)
    var i, k, win = 1 + Math.round(smooth * 5), acc;
    for (i = 0; i < n; i++) { acc = 0; for (k = 0; k < win; k++) acc += RK.audio(frame - i - k + (win >> 1)).rms; HIST[i] = acc / win; }
    return HIST;
  }
  return {
    glow: 0.6, bloomBlur: 1.6, lowres: 0.5,
    draw: function (ctx, time, frame, t) {
      ctx.drawImage(bgCanvas(), 0, 0, W, H);
      var a = RK.audio(frame), e = RK.energy(time) * P.intensity, cut = RK.cutIndex(time), i, x, y;
      if (!BUF || BW !== Math.round(W * lr) || BH !== Math.round(H * lr)) { BW = Math.round(W * lr); BH = Math.round(H * lr); BUF = S.lineBuf(BW, BH, 3); }
      S.bufClear(BUF);
      var lineMode = style === "line" || style === "mirrored-line" || style === "fill", n = Math.min(hist, 240);
      if (lineMode) {
        var harr = history(frame, n + 1), px = 0, py = 0, step = W / (n - 1), mid = H * 0.5, base = H * 0.84, amp = H * 0.34, PATH = new Path2D(), MIR = new Path2D();
        var sig = function (k) { var q = RK.audio(frame - k), v = (q.bass * 0.45 + q.rms * 0.55 + harr[k] * 0.3); return Math.pow(Math.min(1.2, v), 0.6) * 0.8; };
        for (i = 0; i < n; i++) {
          x = (n - 1 - i) * step; var v2 = sig(i), v3 = sig(i + 1), mir2 = style === "mirrored-line", fill = style === "fill";
          y = fill ? base - v2 * amp * 1.6 : mid - v2 * amp;
          var y2 = fill ? base - v3 * amp * 1.6 : mid - v3 * amp, nx2 = x + step, ci = i % 11 === 0 ? 2 : i % 4 === 0 ? 1 : 0;
          if (i === 0) { PATH.moveTo(x, y); if (mir2) MIR.moveTo(x, 2 * mid - y); }
          else { PATH.lineTo(x, y); if (mir2) MIR.lineTo(x, 2 * mid - y); }
          if (fill && (i & 1) === 0) { ctx.fillStyle = RK.rgba(COLS[ci], 0.32 + 0.3 * a.rms); ctx.fillRect(nx2 - step * 2, y, step * 2 + 1, Math.max(0, base - y)); }
          if (i === 0) { px = x; py = y; }
        }
        ctx.strokeStyle = pal.primary; ctx.lineWidth = Math.max(2, H * 0.006) * (1 + 0.5 * a.bass); ctx.lineJoin = "round"; ctx.lineCap = "round";
        ctx.save(); ctx.globalCompositeOperation = "lighter"; ctx.stroke(PATH); if (mir2) ctx.stroke(MIR); ctx.lineWidth = Math.max(6, H * 0.02); ctx.globalAlpha = 0.18 + 0.2 * a.rms; ctx.stroke(PATH); if (mir2) ctx.stroke(MIR); ctx.restore();
        ctx.fillStyle = RK.rgba(pal.ink, 0.3); ctx.fillRect(0, (style === "mirrored-line" ? mid : base) | 0, W, 1);
        ctx.fillStyle = pal.ink; ctx.beginPath(); ctx.arc(px, py, Math.max(3, H * 0.012) * (1 + a.bass), 0, TAU); ctx.fill();
        ctx.fillStyle = pal.accent; ctx.beginPath(); ctx.arc(px, style === "mirrored-line" ? 2 * mid - py : py, Math.max(6, H * 0.02) * (1 + a.bass), 0, TAU); ctx.fill();
      } else if (style === "dots") {
        var harr3 = history(frame, Math.min(hist, 160)), cols3 = 160;
        var P2 = [new Path2D(), new Path2D(), new Path2D()];
        for (i = 0; i < cols3; i++) { var xx = W - (i + 0.5) * (W / cols3), v3 = harr3[i]; for (var k2 = 0; k2 < 6; k2++) { var yy = H * 0.5 + (k2 - 2.5) * H * 0.05 * (1 + v3), r3 = H * 0.012 * (0.4 + v3 * 1.2); P2[k2 % 3].moveTo(xx + r3, yy); P2[k2 % 3].arc(xx, yy, r3, 0, TAU); } }
        for (i = 0; i < 3; i++) { ctx.fillStyle = COLS[(i + cut) % 3]; ctx.globalAlpha = 0.8; ctx.fill(P2[i]); }
        ctx.globalAlpha = 1;
      } else {   // bars / mirror
        var bands = S.bands(frame, BARS), bw = W / BARS, gap = bw * 0.18, mir = style === "mirror", base = mir ? H * 0.5 : H * 0.86;
        var HISTB = [], k3; for (k3 = 0; k3 < 18; k3++) HISTB.push(S.bands(frame - k3));
        for (i = 0; i < BARS; i++) {
          var v4 = bands[i], pk = 0; for (k3 = 0; k3 < 18; k3++) if (HISTB[k3][i] > pk) pk = HISTB[k3][i];
          var bh = Math.min(H * 0.42, v4 * H * 0.42), ph = Math.min(H * 0.44, pk * H * 0.42), xx2 = i * bw + gap / 2, ww2 = bw - gap;
          var ci = v4 > 0.85 ? 2 : i % 7 === 0 ? 1 : 0;
          ctx.fillStyle = COLS[(ci + cut) % 3]; ctx.globalAlpha = 0.85; ctx.fillRect(xx2, mir ? base - bh : base - bh, ww2, bh); if (mir) ctx.fillRect(xx2, base, ww2, bh);
          ctx.fillStyle = pal.ink; ctx.globalAlpha = 0.9; ctx.fillRect(xx2, base - ph - 3, ww2, 3); if (mir) ctx.fillRect(xx2, base + ph, ww2, 3);
        }
        ctx.globalAlpha = 1; ctx.fillStyle = RK.rgba(pal.ink, 0.25); ctx.fillRect(0, base + 1, W, 2);
      }
      ctx.save(); ctx.globalCompositeOperation = "lighter"; ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(S.bufRender(BUF, LUTS, 0.8), 0, 0); ctx.restore();
      // level label
      ctx.font = S.font(600, H * 0.018, S.FAMILY.mono); ctx.fillStyle = RK.rgba(pal.ink, 0.6); ctx.textAlign = "left"; ctx.textBaseline = "alphabetic"; ctx.letterSpacing = "1px";
      ctx.fillText(style.toUpperCase() + "  ·  " + Math.round(a.rms * 100) + "%  ·  BPM " + RK.bpm, W * 0.04, H * 0.055);
      ctx.letterSpacing = "0px";
    },
    post: function (ctx) { S.vignette(ctx, 0.45, "dark", "wf"); },
  };
});

/* ============================== spectrum-ring ============================== */
SCENE("spectrum-ring", function (P, RK, S, TEXT) {
  var W = RK.W, H = RK.H, pal = RK.palette, TAU = S.TAU;
  var n = P.bands, radius = P.radius, mirror = P.mirror;
  var COLS = [pal.primary, pal.secondary, pal.accent], LUTS = COLS.map(function (c) { return S.bufLut(c, 0.45); });
  var BUF = null, BW = 0, BH = 0, lr = 0.5 * S.SS;
  var TITLE = TEXT && TEXT.lines && TEXT.lines.length ? TEXT.lines[0] : "";
  function bgCanvas() {
    return S.cached("sr-bg|" + pal.bg + W + "|" + H, W >> 1, H >> 1, function (g, c) {
      var gr = g.createRadialGradient(c.width / 2, c.height / 2, 0, c.width / 2, c.height / 2, Math.max(c.width, c.height) * 0.6);
      gr.addColorStop(0, RK.mix(pal.bg, pal.primary, 0.2)); gr.addColorStop(1, RK.mix(pal.bg, "#000000", 0.5));
      g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
    });
  }
  return {
    glow: 1, bloomBlur: 1.6, lowres: 0.5,
    draw: function (ctx, time, frame, t) {
      ctx.drawImage(bgCanvas(), 0, 0, W, H);
      var a = RK.audio(frame), e = RK.energy(time) * P.intensity, cut = RK.cutIndex(time), i;
      if (!BUF || BW !== Math.round(W * lr) || BH !== Math.round(H * lr)) { BW = Math.round(W * lr); BH = Math.round(H * lr); BUF = S.lineBuf(BW, BH, 3); }
      S.bufClear(BUF);
      var R0 = Math.min(W, H) * radius * (1 + 0.05 * a.bass + 0.06 * e), maxAmp = Math.min(W, H) * (0.6 - radius) * 0.5, bands = S.bands(frame, n), rot = t * 0.15 + cut * 0.7;
      var cx = W / 2, cy = H / 2, half = mirror && n > 60 ? 2 : 1, nn = mirror && n > 60 ? n / 2 : n;
      for (i = 0; i < n; i++) {
        var u = i / n, ang = rot + u * TAU, v = mirror && n > 60 ? bands[i % nn] : bands[i];
        var amp = maxAmp * (0.08 + v * 0.95), r1 = R0 + amp, ci = Math.floor(u * 3 + cut) % 3;
        var c0 = Math.cos(ang), s0 = Math.sin(ang);
        S.bufLine(BUF, (cx + c0 * R0) * lr, (cy + s0 * R0) * lr, (cx + c0 * r1) * lr, (cy + s0 * r1) * lr, ci, 0.55 + 0.45 * v);
        if (mirror && n > 60) { var ang2 = rot + (u + 0.5) * TAU; var c1 = Math.cos(ang2), s1 = Math.sin(ang2), r2 = R0 + maxAmp * (0.08 + bands[i % nn] * 0.95); S.bufLine(BUF, (cx + c1 * R0) * lr, (cy + s1 * R0) * lr, (cx + c1 * r2) * lr, (cy + s1 * r2) * lr, ci, 0.55 + 0.45 * bands[i % nn]); }
      }
      ctx.save(); ctx.globalCompositeOperation = "lighter"; ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(S.bufRender(BUF, LUTS, 0.85), 0, 0); ctx.restore();
      ctx.strokeStyle = RK.rgba(pal.ink, 0.22); ctx.lineWidth = Math.max(1, Math.min(W, H) * 0.004); ctx.beginPath(); ctx.arc(cx, cy, R0, 0, TAU); ctx.stroke();
      ctx.strokeStyle = RK.rgba(pal.accent, 0.5); ctx.lineWidth = Math.max(1, Math.min(W, H) * 0.003); ctx.beginPath(); ctx.arc(cx, cy, R0 * 0.72, rot % TAU, rot % TAU + TAU * (0.3 + 0.4 * a.rms)); ctx.stroke();
    },
    post: function (ctx) { S.vignette(ctx, 0.55, "dark", "sr"); },
    overlay: function (ctx, time, frame, t) {
      if (!TITLE) return;
      var a = RK.audio(frame), size = Math.min(W, H) * 0.1 * (1 + 0.03 * a.bass);
      S.fit(ctx, TITLE, 800, S.FAMILY.display, Math.min(W, H) * P.radius * 1.6, size, 12);
      ctx.fillStyle = pal.ink; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.letterSpacing = "-1px"; ctx.fillText(TITLE, W / 2, H / 2); ctx.letterSpacing = "0px";
    },
  };
});

/* ============================== starfield ============================== */
SCENE("starfield", function (P, RK, S) {
  var W = RK.W, H = RK.H, pal = RK.palette, TAU = S.TAU;
  var density = P.density, warp = P.warp, nebula = P.nebula;
  var COLS = [pal.ink, pal.primary, pal.accent], LUTS = COLS.map(function (c) { return S.bufLut(c, 0.5); });
  var BUF = null, BW = 0, BH = 0, lr = 0.5 * S.SS;
  var r = RK.rng(51), i, N = density;
  var AN = new Float32Array(N), D0 = new Float32Array(N), SPD = new Float32Array(N), CI = new Uint8Array(N);
  for (i = 0; i < N; i++) { AN[i] = r() * TAU; D0[i] = r(); SPD[i] = 0.6 + r() * 0.8; CI[i] = r() < 0.15 ? 1 : r() < 0.2 ? 2 : 0; }
  var NEB = null;
  function nebulaCanvas() {
    if (NEB) return NEB;
    var nb = S.pixelBuf(Math.max(40, W >> 4), Math.max(24, H >> 4)), u = nb.u32, x, y, n = 0;
    var lut = S.lut([[0, RK.mix(pal.bg, "#000000", 0.2)], [0.55, pal.bg], [0.78, RK.mix(pal.bg, pal.primary, 0.55)], [0.92, RK.mix(pal.bg, pal.secondary, 0.7)], [1, RK.mix(pal.bg, pal.accent, 0.8)]]);
    for (y = 0; y < nb.h; y++) for (x = 0; x < nb.w; x++) {
      var nx = x / nb.w, ny = y / nb.h;
      var v = RK.fbm(nx * 5.1 + 11, ny * 5.1 + 7, 4) * 0.5 + 0.5, v2 = RK.fbm(nx * 2.3 + 4, ny * 2.3 + 19, 3) * 0.5 + 0.5;
      v = RK.clamp((v * 0.55 + v2 * 0.6 - 0.42) * 1.6, 0, 1);
      var li = (v * 255) | 0, k = nebula;
      u[y * nb.w + x] = (255 << 24) | ((lut[li * 3 + 2] * k + 10 * (1 - k)) | 0) << 16 | ((lut[li * 3 + 1] * k + 8 * (1 - k)) | 0) << 8 | ((lut[li * 3] * k + 16 * (1 - k)) | 0);
      n++;
    }
    S.putBuf(nb);
    NEB = nb.cv;
    return NEB;
  }
  return {
    glow: 0.8, bloomBlur: 1.6, lowres: 0.5,
    draw: function (ctx, time, frame, t) {
      ctx.fillStyle = RK.mix(pal.bg, "#000000", 0.5); ctx.fillRect(0, 0, W, H);
      ctx.imageSmoothingQuality = "low"; ctx.drawImage(nebulaCanvas(), 0, 0, W, H);
      var a = RK.audio(frame), e = RK.energy(time) * P.intensity, cut = RK.cutIndex(time);
      if (!BUF || BW !== Math.round(W * lr) || BH !== Math.round(H * lr)) { BW = Math.round(W * lr); BH = Math.round(H * lr); BUF = S.lineBuf(BW, BH, 3); }
      S.bufClear(BUF);
      var cx = W / 2, cy = H / 2, R = Math.hypot(W, H) * 0.5, speed = 0.05 * warp * (1 + 1.5 * e + 0.6 * a.bass), i2;
      // warp is a pure function of time: each star's radial position (0..1) wraps deterministically
      ctx.globalCompositeOperation = "lighter";
      for (i2 = 0; i2 < N; i2++) {
        var ang = AN[i2], sp = SPD[i2], f = (D0[i2] + t * speed * sp) % 1, f2 = (f - speed * sp * 0.05) % 1;
        var rr = Math.pow(f, 2.2) * R, rr2 = Math.pow(Math.max(0, f2), 2.2) * R, c0 = Math.cos(ang), s0 = Math.sin(ang);
        var sx = cx + c0 * rr, sy = cy + s0 * rr, ex = Math.abs(c0 * (rr - rr2)), ey = Math.abs(s0 * (rr - rr2));
        ctx.fillStyle = COLS[CI[i2]]; ctx.globalAlpha = 0.25 + 0.75 * f;
        ctx.fillRect(sx - (1 + ex * 0.5), sy - (1 + ey * 0.5), 2 + ex, 2 + ey);
      }
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over";
      ctx.globalCompositeOperation = "lighter"; S.sprite(ctx, cx, cy, Math.min(W, H) * (0.12 + 0.3 * e), pal.accent, 0.22, "soft"); ctx.globalCompositeOperation = "source-over";
    },
    post: function (ctx) { S.vignette(ctx, 0.7, "dark", "sf"); },
  };
});

/* ============================== sunset-drive ============================== */
SCENE("sunset-drive", function (P, RK, S) {
  var W = RK.W, H = RK.H, pal = RK.palette, TAU = S.TAU, light = S.isLight(pal.bg);
  var sunPos = P.sun, gridP = P.grid, stripes = P.stripes;
  var horizon = H * 0.58, vx = W / 2;
  var sky = [RK.mix(pal.bg, "#000000", 0.2), RK.mix(pal.bg, pal.secondary, 0.35), RK.mix(pal.bg, pal.primary, 0.55), RK.mix(pal.bg, pal.accent, 0.25)];
  var sunCols = [pal.accent, pal.primary, pal.secondary];
  function skyCanvas() {
    return S.cached("sd-sky|" + sky.join() + W + "|" + H, W >> 1, H >> 1, function (g, c) {
      var gr = g.createLinearGradient(0, 0, 0, c.height);
      gr.addColorStop(0, sky[0]); gr.addColorStop(0.45, sky[1]); gr.addColorStop(0.58, sky[2]); gr.addColorStop(0.6, sky[3]); gr.addColorStop(1, pal.bg);
      g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
      var r = RK.rng(61); g.fillStyle = RK.rgba(pal.ink, 0.5);
      for (var i = 0; i < 120; i++) g.fillRect(r() * c.width, r() * c.height * 0.5, 1, 1);
    });
  }
  function ridge(seed, base, amp, n) {
    var pts = [], x;
    for (x = 0; x <= n; x++) { var u = x / n; pts.push([u * W, base - (RK.fbm(u * 4.5 + seed, seed * 0.3, 4) * 0.5 + 0.5) * amp * (0.4 + 0.6 * Math.abs(Math.sin(u * 9 + seed)))]); }
    return pts;
  }
  var R1 = ridge(3.1, horizon + 2, H * 0.16, 40), R2 = ridge(7.7, horizon + 2, H * 0.09, 40);
  function fillRidge(ctx, pts, color) {
    ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(-2, H + 2); ctx.lineTo(-2, pts[0][1]);
    for (var i = 0; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.lineTo(W + 2, H + 2); ctx.closePath(); ctx.fill();
  }
  return {
    glow: 0.8, bloomBlur: 1.6,
    draw: function (ctx, time, frame, t) {
      ctx.drawImage(skyCanvas(), 0, 0, W, H);
      var a = RK.audio(frame), e = RK.energy(time) * P.intensity, cut = RK.cutIndex(time);
      // sun with stripes
      var sr = Math.min(W, H) * 0.17 * (1 + 0.03 * a.bass), sx = vx, sy = H * 0.12 + sunPos * horizon * 0.78, top = sy - sr;
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W, horizon); ctx.clip();
      ctx.fillStyle = sunCols[cut % 3]; ctx.beginPath(); ctx.arc(sx, sy, sr, 0, TAU); ctx.fill();
      ctx.fillStyle = RK.mix(sunCols[cut % 3], "#ffffff", 0.35); ctx.beginPath(); ctx.arc(sx - sr * 0.2, sy - sr * 0.2, sr * 0.72, 0, TAU); ctx.fill();
      if (stripes > 0) for (var k = 0; k < 7; k++) { var yy = top + sr * (0.5 + k * 0.075), th = (k + 1) / 7 * stripes * sr * 0.085; ctx.drawImage(skyCanvas(), 0, yy * 0.5, W >> 1, Math.max(1, th * 0.5), 0, yy, W, Math.max(1, th)); }
      ctx.restore();
      // glow behind the sun
      ctx.save(); ctx.globalCompositeOperation = "lighter"; S.sprite(ctx, sx, sy, sr * 3.4, sunCols[cut % 3], 0.32 + 0.1 * a.bass, "soft"); ctx.restore();
      // mountains
      fillRidge(ctx, R1, RK.mix(pal.bg, pal.primary, 0.22));
      fillRidge(ctx, R2, RK.mix(pal.bg, pal.secondary, 0.1));
      // perspective grid scrolling with the energy
      var gy0 = horizon, gspd = t * (0.6 + 1.2 * e + 0.4 * a.bass) * gridP, nH = 14, nV = 16;
      ctx.save(); ctx.beginPath(); ctx.rect(0, gy0, W, H - gy0); ctx.clip();
      ctx.fillStyle = RK.mix(pal.bg, "#000000", 0.3); ctx.fillRect(0, gy0, W, H - gy0);
      ctx.strokeStyle = pal.primary; ctx.lineWidth = Math.max(1, H * 0.0035); ctx.globalAlpha = 0.9;
      for (var i = 0; i < nH; i++) { var z = ((i + 1) / nH + gspd % 1 / nH) % 1, y = gy0 + Math.pow(z, 2.4) * (H - gy0); if (y < gy0 + 1) continue; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
      for (var j = 0; j <= nV; j++) { var u2 = j / nV - 0.5, x2 = vx + u2 * W * 3.2 * (0.5 + gridP * 0.5); ctx.beginPath(); ctx.moveTo(vx + u2 * W * 0.1, gy0); ctx.lineTo(x2, H); ctx.stroke(); }
      ctx.restore();
      // speed streaks on hits
      ctx.fillStyle = RK.rgba(pal.accent, 0.6 * Math.min(1, e)); for (var q = 0; q < 12; q++) { var yy2 = gy0 + ((q * 0.083 + t * (0.5 + e)) % 1) * (H - gy0), len = 4 + 30 * Math.min(1, e); ctx.fillRect(vx + (q % 2 ? 1 : -1) * (8 + yy2 - gy0) * 0.12, yy2, 2, len); }
    },
    post: function (ctx) { S.vignette(ctx, 0.45, "dark", "sd"); },
  };
});

/* ============================== topography ============================== */
SCENE("topography", function (P, RK, S) {
  var W = RK.W, H = RK.H, pal = RK.palette, N2 = RK.noise2, fbm = RK.fbm;
  var lines = P.lines, amp = P.amplitude, mode = P.mode;
  var COLS = [pal.primary, pal.secondary, pal.accent], LUTS = COLS.map(function (c) { return S.bufLut(c, 0.35); });
  var BUF = null, BW = 0, BH = 0, lr = 0.5 * S.SS;
  var CW = 320, CH = 180, PB = S.pixelBuf(CW, CH), U = PB.u32;
  var ISO = S.lut([[0, RK.mix(pal.bg, "#000000", 0.3)], [0.4, RK.mix(pal.bg, pal.primary, 0.35)], [1, pal.accent]]);
  function bgCanvas() {
    return S.cached("tp-bg|" + pal.bg + W + "|" + H, W >> 1, H >> 1, function (g, c) {
      var gr = g.createLinearGradient(0, 0, 0, c.height);
      gr.addColorStop(0, RK.mix(pal.bg, "#000000", 0.35)); gr.addColorStop(1, RK.mix(pal.bg, pal.primary, 0.1));
      g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
    });
  }
  function drawIso(ctx, time, t) {
    var a = RK.audio(Math.round(t * RK.fps)), x, y, n = 8 + lines / 2, t2 = t * 0.04;
    for (y = 0; y < CH; y++) for (x = 0; x < CW; x++) {
      var nx = x / CW * 5.3, ny = y / CH * 3;
      var v = fbm(nx + t2, ny + 7, 4) * 0.5 + 0.5;
      var iso = Math.abs(((v * n) % 1) - 0.5), w = 0.06 + 0.04 * a.bass, li = iso < w ? 1 - iso / w : 0;
      var k2 = (li * 255) | 0;
      U[y * CW + x] = (255 << 24) | (ISO[k2 * 3 + 2] | 0) << 16 | (ISO[k2 * 3 + 1] | 0) << 8 | (ISO[k2 * 3] | 0);
    }
    PB.ctx.putImageData(PB.img, 0, 0);
    ctx.drawImage(PB.cv, 0, 0, W, H);
  }
  var DOTPATHS = [new Path2D(), new Path2D(), new Path2D()];
  return {
    glow: 0.7, bloomBlur: 1.6, lowres: mode === "contour" ? 1 : 0.5,
    draw: function (ctx, time, frame, t) {
      ctx.drawImage(bgCanvas(), 0, 0, W, H);
      var a = RK.audio(frame), e = RK.energy(time) * P.intensity, cut = RK.cutIndex(time), i, x, y;
      if (mode === "contour") { drawIso(ctx, time, t); return; }
      if (!BUF || BW !== Math.round(W * lr) || BH !== Math.round(H * lr)) { BW = Math.round(W * lr); BH = Math.round(H * lr); BUF = S.lineBuf(BW, BH, 3); }
      S.bufClear(BUF);
      var ampK = amp * (1 + 0.25 * a.bass * P.intensity), drift = t * 0.06 + cut * 1.3;
      if (mode === "ridge") {
        // continuous polylines (one contour per line): crisp, solid strokes at half-res; sample budget bounded
        var n = lines, samples = Math.max(20, Math.min(64, Math.round(3000 / Math.max(1, lines)))), path;
        ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.globalCompositeOperation = "lighter";
        for (i = 0; i < n; i++) {
          var d = i / Math.max(1, n - 1), yb = H * (0.16 + 0.74 * d), k3;
          path = new Path2D();
          for (k3 = 0; k3 <= samples; k3++) {
            var u = k3 / samples, hgt = (RK.fbm(u * 3.2 + i * 0.63 + drift * 0.3, i * 0.37, 3) * 0.5 + 0.5) * ampK * H * 0.1 * (0.3 + 0.7 * (1 - d)) + Math.abs(RK.noise2(u * 9 + i, i)) * H * 0.012 * amp;
            var px = u * W, py = yb - hgt + Math.sin(u * 7 + i + drift) * H * 0.004;
            if (k3 === 0) path.moveTo(px, py); else path.lineTo(px, py);
          }
          ctx.strokeStyle = COLS[d < 0.4 ? 2 : d < 0.75 ? 1 : 0]; ctx.lineWidth = Math.max(1.5, H * 0.004 * (0.6 + d)); ctx.globalAlpha = 0.35 + 0.55 * (1 - d) + 0.25 * e * (1 - d);
          ctx.stroke(path);
        }
        ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over";
      } else if (mode === "dots") {
        var cols = Math.round(W / 14), rows = Math.round(H / 14), r;
        for (y = 0; y < rows; y++) for (x = 0; x < cols; x++) {
          var u2 = x / cols, v2 = y / rows, h = RK.fbm(u2 * 3.2 + drift * 0.3, v2 * 2.2, 3) * 0.5 + 0.5;
          var rr = 1 + h * 4.5 * amp * (0.6 + 0.4 * a.rms) * (1 - v2 * 0.4), cx = (x + 0.5) * W / cols, cy = (y + 0.5) * H / rows + h * H * 0.05 * amp;
          var p = DOTPATHS[h > 0.62 ? 2 : h > 0.4 ? 1 : 0]; p.moveTo(cx + rr, cy); p.arc(cx, cy, rr, 0, S.TAU);
        }
        for (i = 0; i < 3; i++) { ctx.fillStyle = COLS[i]; ctx.globalAlpha = 0.75; ctx.fill(DOTPATHS[i]); DOTPATHS[i] = new Path2D(); }
        ctx.globalAlpha = 1; return;
      } else {   // wire mesh
        var n2 = 28, k4, pxs = new Float32Array((n2 + 1) * (n2 + 1) * 2), hgt = new Float32Array((n2 + 1) * (n2 + 1)), q;
        for (y = 0; y <= n2; y++) for (x = 0; x <= n2; x++) {
          var uu = x / n2, vv = y / n2, hh = (RK.fbm(uu * 3 + drift, vv * 3, 3) * 0.5 + 0.5) * ampK * H * 0.12 + Math.sin(uu * 6 + vv * 4 + t) * H * 0.02 * amp;
          q = (y * (n2 + 1) + x); hgt[q] = hh;
          var X = (uu * W * 1.3 - W * 0.15 + (vv - 0.5) * W * 0.35), Y = (vv * H * 0.75 + H * 0.12 - hh);
          pxs[q * 2] = X; pxs[q * 2 + 1] = Y;
        }
        for (y = 0; y <= n2; y++) for (x = 0; x < n2; x++) { q = y * (n2 + 1) + x; S.bufLine(BUF, pxs[q * 2] * lr, pxs[q * 2 + 1] * lr, pxs[(q + 1) * 2] * lr, pxs[(q + 1) * 2 + 1] * lr, 0, 0.5); }
        for (x = 0; x <= n2; x++) for (y = 0; y < n2; y++) { q = y * (n2 + 1) + x; S.bufLine(BUF, pxs[q * 2] * lr, pxs[q * 2 + 1] * lr, pxs[(q + n2 + 1) * 2] * lr, pxs[(q + n2 + 1) * 2 + 1] * lr, 1, 0.35); }
      }
      if (mode !== "ridge") { ctx.save(); ctx.globalCompositeOperation = "lighter"; ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(S.bufRender(BUF, LUTS, 0.8), 0, 0); ctx.restore(); }
    },
    post: function (ctx) { S.vignette(ctx, 0.5, "dark", "tp"); },
  };
});

/* ============================== orbitals ============================== */
SCENE("orbitals", function (P, RK, S) {
  var W = RK.W, H = RK.H, pal = RK.palette, TAU = S.TAU;
  var n = P.bodies, ecc = P.eccentric, tilt = P.tilt;
  var COLS = [pal.primary, pal.secondary, pal.accent, pal.colors[3], pal.colors[1]];
  var BUF = null, BW = 0, BH = 0, lr = 0.5 * S.SS, LUTS = COLS.map(function (c) { return S.bufLut(c, 0.4); });
  var r = RK.rng(71), i;
  var A = new Float32Array(n), TIL = new Float32Array(n), SP = new Float32Array(n), PH = new Float32Array(n), SZ = new Float32Array(n), CI = new Uint8Array(n);
  for (i = 0; i < n; i++) { A[i] = 0.16 + 0.42 * (i + 0.4) / n; TIL[i] = (i % 2 ? 1 : -1) * (0.2 + r() * 0.5) * tilt; SP[i] = 0.5 + 0.9 * (n - i) / n; PH[i] = r() * TAU; SZ[i] = 0.012 + r() * 0.016; CI[i] = i % COLS.length; }
  function bgCanvas() {
    return S.cached("ob-bg|" + pal.bg + W + "|" + H, W >> 1, H >> 1, function (g, c) {
      var gr = g.createRadialGradient(c.width / 2, c.height / 2, 0, c.width / 2, c.height / 2, Math.max(c.width, c.height) * 0.6);
      gr.addColorStop(0, RK.mix(pal.bg, pal.primary, 0.12)); gr.addColorStop(1, RK.mix(pal.bg, "#000000", 0.5));
      g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
      var rr = RK.rng(5); for (var k = 0; k < 140; k++) { g.fillStyle = RK.rgba(pal.ink, 0.1 + rr() * 0.4); g.fillRect(rr() * c.width, rr() * c.height, 1, 1); }
    });
  }
  function pos(i2, time, dt) {
    var th = (time - dt) * SP[i2] + PH[i2], a = Math.min(W, H) * A[i2], b = a * (1 - ecc), tl = TIL[i2];
    var ex = Math.cos(th) * a - a * ecc * 0.5, ey = Math.sin(th) * b;
    return [W / 2 + ex * Math.cos(tl) - ey * Math.sin(tl), H / 2 + ex * Math.sin(tl) + ey * Math.cos(tl)];
  }
  return {
    glow: 0.9, bloomBlur: 1.6, lowres: 0.5,
    draw: function (ctx, time, frame, t) {
      ctx.drawImage(bgCanvas(), 0, 0, W, H);
      var a = RK.audio(frame), e = RK.energy(time) * P.intensity, cut = RK.cutIndex(time), i2, k;
      if (!BUF || BW !== Math.round(W * lr) || BH !== Math.round(H * lr)) { BW = Math.round(W * lr); BH = Math.round(H * lr); BUF = S.lineBuf(BW, BH, COLS.length); }
      S.bufClear(BUF);
      ctx.strokeStyle = RK.rgba(pal.ink, 0.18); ctx.lineWidth = 1;
      for (i2 = 0; i2 < n; i2++) {
        var th = t * SP[i2] + PH[i2], a2 = Math.min(W, H) * A[i2], b2 = a2 * (1 - ecc), tl = TIL[i2], cx = W / 2 - a2 * ecc * 0.5 * Math.cos(tl), cy = H / 2 - a2 * ecc * 0.5 * Math.sin(tl);
        ctx.beginPath(); ctx.ellipse(cx, cy, a2, b2, tl, 0, TAU); ctx.stroke();
        // trail: short segments stepping back in time (additive buffer)
        var prev = pos(i2, time, 0.22), ci = (CI[i2] + cut) % COLS.length;
        for (k = 0; k < 14; k++) {
          var cur = pos(i2, time, 0.22 * (1 - k / 14));
          S.bufLine(BUF, prev[0] * lr, prev[1] * lr, cur[0] * lr, cur[1] * lr, ci, 0.25 + 0.75 * k / 14);
          prev = cur;
        }
      }
      ctx.save(); ctx.globalCompositeOperation = "lighter"; ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(S.bufRender(BUF, LUTS, 0.9), 0, 0); ctx.restore();
      ctx.save(); ctx.globalCompositeOperation = "lighter";
      // central star
      S.sprite(ctx, W / 2, H / 2, Math.min(W, H) * (0.3 + 0.25 * a.bass + 0.3 * e), pal.accent, 0.55, "core");
      // bodies
      for (i2 = 0; i2 < n; i2++) { var p = pos(i2, time, 0), col = COLS[(CI[i2] + cut) % COLS.length], sz = Math.min(W, H) * SZ[i2] * 2.4; S.sprite(ctx, p[0], p[1], sz * 3, col, 0.4, "soft"); S.sprite(ctx, p[0], p[1], sz, col, 0.95, "core"); }
      ctx.restore();
    },
    post: function (ctx) { S.vignette(ctx, 0.6, "dark", "ob"); },
  };
});

/* ============================== data-story ============================== */
SCENE("data-story", function (P, RK, S) {
  var W = RK.W, H = RK.H, pal = RK.palette, TAU = S.TAU, light = S.isLight(pal.bg);
  var data = P.data || {}, mode = P.mode, labels = P.labels, animate = P.animate;
  var mono = S.FAMILY.mono, ui = S.FAMILY.ui, disp = S.FAMILY.display;
  var ink = pal.ink, soft = RK.rgba(ink, light ? 0.65 : 0.7), acc = pal.primary, acc2 = pal.accent;
  function num(v, d) { return (typeof v === "number" && isFinite(v)) ? v : 0; }
  var bars = null;
  if (Array.isArray(data.bars)) bars = data.bars.filter(function (b) { return b && typeof b === "object"; });
  var line = Array.isArray(data.line) ? data.line.filter(function (b) { return b && typeof b === "object"; }) : null;
  var donut = Array.isArray(data.donut) ? data.donut.filter(function (b) { return b && typeof b === "object"; }) : null;
  var stat = data.stat && typeof data.stat === "object" ? data.stat : null;
  if (!bars && !line && !donut && !stat) bars = [{ label: "Alpha", value: 42 }, { label: "Beta", value: 68 }, { label: "Gamma", value: 31 }, { label: "Delta", value: 90 }, { label: "Epsilon", value: 55 }];
  if (mode === "line" && !line) line = bars;
  if (mode === "donut" && !donut) donut = bars;
  if (mode === "stat" && !stat) stat = { value: 87, label: "frames per second", prefix: "", suffix: "", decimals: 0 };
  function prog(k) { return RK.clamp((k + 0.9) / 0.9, 0, 1); }   // animations start before t=0: frame 0 is composed
  function fmt(v, dec) { return Number(v).toFixed(dec === undefined ? 0 : dec); }
  function label(ctx, txt, x, y, size, color, align, weight) { if (!txt) return; ctx.font = S.font(weight || 600, size, mono); ctx.fillStyle = color; ctx.textAlign = align || "center"; ctx.textBaseline = "alphabetic"; ctx.letterSpacing = "0px"; ctx.fillText(String(txt), x, y); }
  function title(ctx) { label(ctx, mode.toUpperCase() + "  ·  " + (stat ? stat.label : (bars || line || donut || []).length + " items"), W * 0.06, H * 0.09, H * 0.018, acc, "left", 700); }
  var COLS = [pal.primary, pal.secondary, pal.accent, pal.colors[3], pal.colors[1], pal.primary];
  function bgCanvas() {
    return S.cached("ds-bg|" + pal.bg + W + "|" + H, W >> 1, H >> 1, function (g, c) { g.fillStyle = pal.bg; g.fillRect(0, 0, c.width, c.height); });
  }
  return {
    glow: 0.2, draw: function (ctx, time, frame, t) {
      ctx.drawImage(bgCanvas(), 0, 0, W, H);
      var a = RK.audio(frame), e = RK.energy(time) * P.intensity, i, k, u, ea;
      var L = W * 0.06, R = W * 0.94, T = H * 0.16, B = H * 0.84, pulse = 1 + 0.01 * a.bass * P.intensity;
      title(ctx);
      if (mode === "stat") {
        var v = num(stat.value), dec = stat.decimals | 0, p = prog(time), cnt = v * RK.ease.outCubic(p) * (animate === "count" ? 1 : 1);
        var size = S.fit(ctx, (stat.prefix || "") + fmt(cnt, dec) + (stat.suffix || ""), 800, disp, (R - L), H * 0.3, H * 0.06) * pulse;
        ctx.font = S.font(800, size, disp); ctx.fillStyle = ink; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.letterSpacing = "-2px"; ctx.fillText((stat.prefix || "") + fmt(cnt, dec) + (stat.suffix || ""), W / 2, H * 0.48); ctx.letterSpacing = "0px";
        if (labels) label(ctx, stat.label, W / 2, H * 0.48 + size * 0.62, H * 0.03, soft, "center", 600);
        ctx.fillStyle = acc; ctx.fillRect(W / 2 - W * 0.03, H * 0.64, W * 0.06 * RK.ease.outQuart(p), 3);
        return;
      }
      if (mode === "donut") {
        var tot = 0; for (k = 0; k < donut.length; k++) tot += Math.max(0, num(donut[k].value));
        var acc0 = -Math.PI / 2, rr = Math.min(W, H) * 0.3, th = Math.min(W, H) * 0.07, pd = prog(time);
        for (k = 0; k < donut.length; k++) {
          var fr = Math.max(0, num(donut[k].value)) / (tot || 1), sw = fr * TAU * RK.ease.outCubic(pd);
          ctx.strokeStyle = COLS[k % COLS.length]; ctx.lineWidth = th; ctx.beginPath(); ctx.arc(W / 2, H * 0.52, rr * pulse, acc0, acc0 + sw); ctx.stroke();
          if (labels) { var mid = acc0 + sw / 2, lx = W / 2 + Math.cos(mid) * (rr + th), ly = H * 0.52 + Math.sin(mid) * (rr + th); label(ctx, donut[k].label, lx, ly + H * 0.008, H * 0.02, ink, Math.cos(mid) > 0 ? "left" : "right"); }
          acc0 += fr * TAU;
        }
        label(ctx, fmt(tot), W / 2, H * 0.52 + H * 0.02, H * 0.05, ink, "center", 700);
        return;
      }
      // bars / line / combo
      var items = (bars || line), n = Math.max(1, items.length), maxV = 1;
      for (k = 0; k < n; k++) maxV = Math.max(maxV, num(items[k].value));
      var bw = (R - L) / n, axisY = B, scaleY = (B - T) / maxV;
      ctx.fillStyle = RK.rgba(ink, 0.15); ctx.fillRect(L, axisY, R - L, 1);
      if (mode !== "line" || animate === "sweep") for (k = 0; k < n; k++) {
        u = prog(time - k * 0.08); var v2 = num(items[k].value), hgt = v2 * scaleY * RK.ease.outBack(Math.min(1, u * 1.15)), x = L + k * bw + bw * 0.22, w = bw * 0.56;
        if (animate === "rise") hgt = v2 * scaleY * RK.ease.outCubic(u) + (1 - u) * H * 0.05;
        ctx.fillStyle = COLS[k % COLS.length]; ctx.globalAlpha = 0.85;
        ctx.fillRect(x, axisY - hgt * pulse, w, hgt * pulse);
        ctx.globalAlpha = 1; ctx.fillStyle = pal.accent; ctx.fillRect(x, axisY - hgt * pulse, w, Math.max(2, H * 0.004));
        if (labels) { label(ctx, items[k].label, x + w / 2, axisY + H * 0.04, Math.min(H * 0.022, bw * 0.14), soft, "center"); label(ctx, fmt(v2 * RK.clamp(u * 1.15, 0, 1)), x + w / 2, axisY - hgt - H * 0.015, H * 0.02, ink, "center", 700); }
      }
      if (mode === "line" || mode === "combo") {
        var li = line || items, ln = Math.max(1, li.length), lw = (R - L) / ln, path = new Path2D(), lx, ly, pts = [];
        for (k = 0; k < ln; k++) { u = prog(time - k * 0.08); lx = L + k * lw + lw / 2; ly = axisY - num(li[k].value) * scaleY * RK.ease.outCubic(u) * pulse; pts.push([lx, ly, u]); if (k === 0) path.moveTo(lx, ly); else path.lineTo(lx, ly); }
        ctx.strokeStyle = acc; ctx.lineWidth = Math.max(2, H * 0.005); ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.stroke(path);
        for (k = 0; k < ln; k++) { ctx.fillStyle = pal.ink; ctx.beginPath(); ctx.arc(pts[k][0], pts[k][1], Math.max(3, H * 0.008) * (1 + 0.3 * a.bass), 0, TAU); ctx.fill(); if (labels) label(ctx, li[k].label, pts[k][0], axisY + H * 0.04, Math.min(H * 0.02, lw * 0.14), soft); }
      }
    },
  };
});

/* ============================== matrix-rain ============================== */
SCENE("matrix-rain", function (P, RK, S, TEXT) {
  var W = RK.W, H = RK.H, pal = RK.palette, cols = P.columns, rate = P.rate;
  var set = P.glyphs ? Array.from(P.glyphs) : (TEXT && TEXT.lines && TEXT.lines.join("").trim()) ? Array.from(TEXT.lines.join("").replace(/\s+/g, " ").trim()) : Array.from("ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789");
  var cw = W / cols, fs = Math.max(4, cw / 0.6), rows = Math.ceil(H / cw) + 6;   // rotated mono text: glyph advance 0.6 em = cw
  var r = RK.rng(81), i, j;
  var STR = [], SPD = new Float32Array(cols), OFF = new Float32Array(cols), TR = new Float32Array(cols);
  for (i = 0; i < cols; i++) {
    var s = "";
    for (j = 0; j < rows * 2; j++) s += set[Math.floor(r() * set.length)];
    STR.push(s); SPD[i] = (0.6 + r() * 0.9) * rate; OFF[i] = r() * H * 3; TR[i] = 0.3 + r() * 0.6;
  }
  function bgCanvas() {
    return S.cached("mr-bg|" + pal.bg + W + "|" + H, W >> 1, H >> 1, function (g, c) {
      var gr = g.createLinearGradient(0, 0, 0, c.height); gr.addColorStop(0, pal.bg); gr.addColorStop(1, RK.mix(pal.bg, "#000000", 0.5));
      g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
    });
  }
  return {
    glow: 0.8, bloomBlur: 1.2,
    draw: function (ctx, time, frame, t) {
      ctx.drawImage(bgCanvas(), 0, 0, W, H);
      var a = RK.audio(frame), e = RK.energy(time) * P.intensity, cut = RK.cutIndex(time), k;
      var speed = 1 + 0.6 * e + 0.3 * a.rms;
      ctx.font = S.font(600, fs, S.FAMILY.mono); ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.letterSpacing = "0px";
      var colours = [pal.primary, pal.accent, pal.secondary];
      for (k = 0; k < cols; k++) {
        var headY = ((t * SPD[k] * speed * H * 0.9 + OFF[k]) % (H * 1.9)) - H * 0.45;   // wraps below the bottom
        var trail = TR[k] * H * (1 + 0.4 * a.rms), str = STR[k], n = rows, x = k * cw + cw / 2;
        if (headY + trail < -cw || headY > H + cw * 2) continue;
        var top = headY - n * cw, head = str[((Math.floor(headY / cw) % n) + n) % n] || "0";
        // three brightness bands along the trail (clip + one rotated fillText each): glyphs run downward
        ctx.save(); ctx.translate(x, top); ctx.rotate(Math.PI / 2);
        ctx.beginPath(); ctx.rect(0, k * cw - x, n * cw, cw); ctx.clip();
        ctx.fillStyle = colours[(k + cut) % 3];
        ctx.globalAlpha = 0.28; ctx.fillText(str, 0, 0);
        ctx.beginPath(); ctx.rect(0, k * cw - x, headY - trail - top, cw); ctx.rect(headY - top, k * cw - x, n * cw, cw); ctx.clip();
        ctx.globalAlpha = 0.8; ctx.fillText(str, 0, 0);
        ctx.restore();
        ctx.save(); ctx.translate(x, headY); ctx.rotate(Math.PI / 2); ctx.globalAlpha = 0.95; ctx.fillStyle = pal.ink; ctx.fillText(head, 0, 0); ctx.restore();
      }
      ctx.globalAlpha = 1;
    },
    post: function (ctx) { S.vignette(ctx, 0.5, "dark", "mr"); },
  };
});

/* ============================== paper-cutout ============================== */
SCENE("paper-cutout", function (P, RK, S) {
  var W = RK.W, H = RK.H, pal = RK.palette, TAU = S.TAU, n = P.layers, drift = P.drift, cel = P.celestial;
  var light = S.isLight(pal.bg);
  var LAY = [];
  function build() {
    LAY = [];
    var r = RK.rng(91), k, i, pts;
    for (k = 0; k < n; k++) {
      var d = k / Math.max(1, n - 1), c1 = RK.mix(pal.bg, pal.primary, 0.12 + 0.55 * d), c2 = RK.mix(c1, "#000000", 0.25 * d);
      var H1 = [], h3;
      for (h3 = 0; h3 < 4; h3++) H1.push([1 + Math.floor(r() * 4) + h3 * 2, 0.55 / (h3 + 1), r() * 6.283]);   // periodic in u: scrollable without seams
      LAY.push({ H: H1, y: H * (0.3 + 0.6 * d), amp: H * (0.07 + 0.26 * d), c1: c1, c2: c2, depth: d, seed: k });
    }
  }
  build();
  function skyCanvas() {
    return S.cached("pc-sky|" + pal.bg + pal.primary + pal.accent + W + "|" + H, W >> 1, H >> 1, function (g, c) {
      var gr = g.createLinearGradient(0, 0, 0, c.height);
      gr.addColorStop(0, RK.mix(pal.bg, "#000000", light ? 0.05 : 0.3)); gr.addColorStop(0.55, RK.mix(pal.bg, pal.primary, 0.3)); gr.addColorStop(1, RK.mix(pal.bg, pal.accent, 0.15));
      g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
      var rr = RK.rng(15); g.fillStyle = RK.rgba(pal.ink, 0.25);
      for (var i = 0; i < 90; i++) g.fillRect(rr() * c.width, rr() * c.height * 0.45, 1, 1);
    });
  }
  function layerPath(k, offset) {
    var L = LAY[k], p = new Path2D(), i, u, x, y, f, h;
    p.moveTo(-4, H + 4);
    for (i = 0; i <= 96; i++) {
      u = i / 96; x = u * W; h = 0;
      for (f = 0; f < 4; f++) h += Math.sin((u + offset) * 6.283185 * L.H[f][0] + L.H[f][2]) * L.H[f][1];
      y = L.y - h * L.amp;
      p.lineTo(x, y);
    }
    p.lineTo(W + 4, H + 4); p.closePath();
    return p;
  }
  return {
    glow: 0.15,
    draw: function (ctx, time, frame, t) {
      ctx.drawImage(skyCanvas(), 0, 0, W, H);
      var a = RK.audio(frame), e = RK.energy(time) * P.intensity, k;
      // sun / moon
      if (cel !== "none") {
        var cx = W * (0.72 + 0.04 * Math.sin(t * 0.2)), cy = H * (0.28 + 0.03 * Math.cos(t * 0.17)), cr = Math.min(W, H) * 0.11 * (1 + 0.04 * a.bass);
        ctx.save(); ctx.globalCompositeOperation = "lighter"; S.sprite(ctx, cx, cy, cr * 4.2, cel === "moon" ? pal.accent : pal.primary, 0.4, "soft"); ctx.restore();
        ctx.fillStyle = cel === "moon" ? pal.ink : pal.accent; ctx.beginPath(); ctx.arc(cx, cy, cr, 0, TAU); ctx.fill();
        if (cel === "moon") {   // crescent: punch the sky back through an offset disc
          ctx.save(); ctx.beginPath(); ctx.arc(cx + cr * 0.5, cy - cr * 0.22, cr * 0.9, 0, TAU); ctx.clip(); ctx.drawImage(skyCanvas(), 0, 0, W, H); ctx.restore();
          ctx.fillStyle = RK.rgba(pal.ink, 0.35); ctx.beginPath(); ctx.arc(cx - cr * 0.3, cy + cr * 0.25, cr * 0.22, 0, TAU); ctx.fill(); ctx.beginPath(); ctx.arc(cx - cr * 0.05, cy + cr * 0.5, cr * 0.12, 0, TAU); ctx.fill();
        }
      }
      // layered hills with soft shadows and parallax drift
      for (k = 0; k < n; k++) {
        var L = LAY[k], off = (t * drift * (0.004 + 0.03 * L.depth)) % 1, path = layerPath(k, off), shift = L.depth * H * 0.004;
        ctx.save(); ctx.globalAlpha = 0.35; ctx.translate(0, H * 0.012); ctx.fillStyle = "#000000"; ctx.fill(path); ctx.restore();
        var gr = ctx.createLinearGradient(0, L.y - L.amp, 0, H);
        gr.addColorStop(0, L.c1); gr.addColorStop(1, L.c2);
        ctx.fillStyle = gr; ctx.fill(path);
        void shift;
      }
      if (e > 0.05) { ctx.save(); ctx.globalCompositeOperation = "lighter"; S.sprite(ctx, W / 2, H / 2, Math.min(W, H) * (0.6 + 0.4 * e), pal.accent, 0.08 * e, "soft"); ctx.restore(); }
    },
    post: function (ctx) { S.vignette(ctx, 0.35, "dark", "pc"); },
  };
});

/* ============================== radial-tunnel ============================== */
SCENE("radial-tunnel", function (P, RK, S) {
  var W = RK.W, H = RK.H, pal = RK.palette, TAU = S.TAU;
  var sides = P.shape, rings = P.rings, rays = P.rays;
  var COLS = [pal.primary, pal.secondary, pal.accent], LUTS = COLS.map(function (c) { return S.bufLut(c, 0.5); });
  var BUF = null, BW = 0, BH = 0, lr = 0.5 * S.SS;
  function bgCanvas() {
    return S.cached("rt-bg|" + pal.bg + W + "|" + H, W >> 1, H >> 1, function (g, c) {
      var gr = g.createRadialGradient(c.width / 2, c.height / 2, 0, c.width / 2, c.height / 2, Math.max(c.width, c.height) * 0.6);
      gr.addColorStop(0, RK.mix(pal.bg, pal.primary, 0.35)); gr.addColorStop(1, RK.mix(pal.bg, "#000000", 0.5));
      g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
    });
  }
  function ringPath(r, rot) {
    var p = new Path2D(), i;
    if (!sides) { p.arc(W / 2, H / 2, r, 0, TAU); return p; }
    for (i = 0; i < sides; i++) { var a = rot + i * TAU / sides, x = W / 2 + Math.cos(a) * r, y = H / 2 + Math.sin(a) * r; if (i) p.lineTo(x, y); else p.moveTo(x, y); }
    p.closePath();
    return p;
  }
  return {
    glow: 1.1, bloomBlur: 1.4, lowres: 0.5,
    draw: function (ctx, time, frame, t) {
      ctx.drawImage(bgCanvas(), 0, 0, W, H);
      var a = RK.audio(frame), e = RK.energy(time) * P.intensity, cut = RK.cutIndex(time), i;
      if (!BUF || BW !== Math.round(W * lr) || BH !== Math.round(H * lr)) { BW = Math.round(W * lr); BH = Math.round(H * lr); BUF = S.lineBuf(BW, BH, 3); }
      S.bufClear(BUF);
      var Rmax = Math.hypot(W, H) * 0.5, ph = (t * (0.35 + 0.25 * e)) % 1, rot = t * 0.12 + cut * 0.6, pulse = 1 + 0.08 * a.bass * P.intensity;
      var rp = [], k, ARCS = [new Path2D(), new Path2D(), new Path2D()], ALPH = [0, 0, 0];
      for (k = 0; k < rings; k++) {
        var z = (k + ph) / rings, r = Math.pow(z, 2.2) * Rmax * pulse + 2;
        rp.push(r);
        var al = Math.min(1, 0.15 + z * 1.2) * (0.6 + 0.4 * (1 - a.rms));
        if (sides) { for (i = 0; i < sides; i++) { var a0 = rot + i * TAU / sides, a1 = rot + (i + 1) * TAU / sides; S.bufLine(BUF, (W / 2 + Math.cos(a0) * r) * lr, (H / 2 + Math.sin(a0) * r) * lr, (W / 2 + Math.cos(a1) * r) * lr, (H / 2 + Math.sin(a1) * r) * lr, k % 3, al); } }
        else { ARCS[k % 3].moveTo(W / 2 + r, H / 2); ARCS[k % 3].arc(W / 2, H / 2, r, 0, TAU); ALPH[k % 3] = al; }   // circle rings: native arcs (cheap)
      }
      for (i = 0; i < rays; i++) { var an = rot * 1.5 + i * TAU / rays, rr0 = 6, rr1 = Rmax * (0.5 + 0.5 * Math.pow((i * 0.618 + ph) % 1, 0.5)); S.bufLine(BUF, (W / 2 + Math.cos(an) * rr0) * lr, (H / 2 + Math.sin(an) * rr0) * lr, (W / 2 + Math.cos(an) * rr1) * lr, (H / 2 + Math.sin(an) * rr1) * lr, (i + cut) % 3, 0.3 + 0.5 * a.high); }
      ctx.save(); ctx.globalCompositeOperation = "lighter";
      if (!sides) for (k = 0; k < 3; k++) if (ALPH[k]) { ctx.strokeStyle = COLS[k]; ctx.globalAlpha = ALPH[k]; ctx.lineWidth = Math.max(1.5, H * 0.004); ctx.stroke(ARCS[k]); }
      ctx.globalAlpha = 1; ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(S.bufRender(BUF, LUTS, 0.9), 0, 0); ctx.restore();
      // solid near rings (crisp), centre glow
      ctx.strokeStyle = COLS[(cut + 2) % 3]; ctx.lineWidth = Math.max(2, H * 0.006); ctx.globalAlpha = 0.9;
      if (sides) for (k = rings - 3; k < rings; k++) if (rp[k]) { ctx.stroke(ringPath(rp[k] * (1 - (ph) / rings * 0.5), rot)); }
      ctx.globalAlpha = 1;
      ctx.save(); ctx.globalCompositeOperation = "lighter"; S.sprite(ctx, W / 2, H / 2, Math.min(W, H) * (0.12 + 0.5 * e), pal.accent, 0.5, "core"); ctx.restore();
    },
    post: function (ctx) { S.vignette(ctx, 0.5, "dark", "rt"); },
  };
});

/* ============================== ascii-field ============================== */
SCENE("ascii-field", function (P, RK, S) {
  var W = RK.W, H = RK.H, pal = RK.palette, charset = Array.from(P.charset || " .:-=+*#%@"), invert = P.invert, cell = P.cell;
  var fs = Math.max(4, cell), ch = fs * 1.02, cols = Math.floor(W / (fs * 0.6)), rows = Math.floor(H / ch), x0 = (W - cols * fs * 0.6) / 2;
  var light = S.isLight(pal.bg);
  function bgCanvas() {
    return S.cached("as-bg|" + pal.bg + W + "|" + H, W >> 1, H >> 1, function (g, c) { g.fillStyle = invert ? pal.ink : pal.bg; g.fillRect(0, 0, c.width, c.height); });
  }
  return {
    glow: 0, draw: function (ctx, time, frame, t) {
      ctx.drawImage(bgCanvas(), 0, 0, W, H);
      var a = RK.audio(frame), e = RK.energy(time) * P.intensity, cut = RK.cutIndex(time), y, x, line;
      ctx.font = S.font(500, fs, S.FAMILY.mono); ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.letterSpacing = "0px";
      ctx.fillStyle = invert ? pal.bg : (cut % 2 ? pal.accent : pal.ink);
      var s = 2.4, sp = t * 0.12, k = 0.25 * a.bass * P.intensity, n = charset.length;
      for (y = 0; y < rows; y++) {
        line = "";
        for (x = 0; x < cols; x++) {
          var nx = (x / cols) * s * (W / H), ny = (y / rows) * s;
          var v = RK.fbm(nx + sp, ny - sp * 0.4, 3) + k * RK.noise2(nx * 3, ny * 3 + sp);
          var idx = Math.floor(RK.clamp((v * 0.5 + 0.5) * n * 1.15, 0, n - 0.001));
          line += charset[idx];
        }
        ctx.fillText(line, x0, y * ch + ch / 2 + (H - rows * ch) / 2);
      }
    },
  };
});

/* ============================== circuit-flow ============================== */
SCENE("circuit-flow", function (P, RK, S) {
  var W = RK.W, H = RK.H, pal = RK.palette, sp0 = P.spacing, NP = P.pulses, split = P.split;
  var COLS = [pal.primary, pal.secondary, pal.accent];
  var TRACES = [], PULSES = [], SP = Math.max(24, sp0);
  var r = RK.rng(101), i, j;
  function segs(tr) { var L = 0, i2; for (i2 = 1; i2 < tr.length; i2++) L += Math.hypot(tr[i2][0] - tr[i2 - 1][0], tr[i2][1] - tr[i2 - 1][1]); return L; }
  (function build() {
    var gx = Math.ceil(W / SP) + 1, gy = Math.ceil(H / SP) + 1, k;
    for (i = 0; i <= gx; i++) for (j = 0; j <= gy; j++) {
      if (r() > 0.42) continue;
      var x = i * SP, y = j * SP, tr = [[x, y]], dir = Math.floor(r() * 4), len = 0, guard = 0;
      while (guard++ < 14) {
        var steps = 1 + Math.floor(r() * 3), s2;
        for (s2 = 0; s2 < steps; s2++) { x += dir === 0 ? SP : dir === 2 ? -SP : 0; y += dir === 1 ? SP : dir === 3 ? -SP : 0; if (x < -SP || y < -SP || x > W + SP || y > H + SP) break; tr.push([x, y]); }
        if (r() < split) { if (TRACES.length < 400 && tr.length > 2) TRACES.push({ p: tr.slice(0, tr.length - 1), L: 0 }); }
        if (r() < 0.45) break;
        dir = (dir + (r() < 0.5 ? 1 : 3)) % 4;
      }
      if (tr.length > 2 && TRACES.length < 400) TRACES.push({ p: tr, L: 0 });
    }
    for (k = 0; k < TRACES.length; k++) TRACES[k].L = segs(TRACES[k].p);
    for (k = 0; k < NP; k++) PULSES.push({ tr: Math.floor(r() * TRACES.length), off: r(), spd: 0.25 + r() * 0.5, c: Math.floor(r() * 3) });
  })();
  function tracePath(tr) {
    var p = new Path2D(), k;
    for (k = 1; k < tr.length; k++) { var a = tr[k - 1], b = tr[k]; if (a[0] === b[0]) p.rect(Math.min(a[0], b[0]) - 1, Math.min(a[1], b[1]) - 1, 2, Math.abs(b[1] - a[1]) + 2); else p.rect(Math.min(a[0], b[0]) - 1, Math.min(a[1], b[1]) - 1, Math.abs(b[0] - a[0]) + 2, 2); }
    return p;
  }
  var PATHS = null;
  function pointAt(tr, d) {
    var p = tr.p, k, acc = 0;
    for (k = 1; k < p.length; k++) { var l = Math.hypot(p[k][0] - p[k - 1][0], p[k][1] - p[k - 1][1]); if (acc + l >= d) { var u = (d - acc) / l; return [p[k - 1][0] + (p[k][0] - p[k - 1][0]) * u, p[k - 1][1] + (p[k][1] - p[k - 1][1]) * u]; } acc += l; }
    return p[p.length - 1];
  }
  function bgCanvas() {
    return S.cached("cf-bg|" + pal.bg + W + "|" + H, W >> 1, H >> 1, function (g, c) {
      var gr = g.createRadialGradient(c.width / 2, c.height / 2, 0, c.width / 2, c.height / 2, Math.max(c.width, c.height) * 0.7);
      gr.addColorStop(0, RK.mix(pal.bg, pal.primary, 0.12)); gr.addColorStop(1, RK.mix(pal.bg, "#000000", 0.45));
      g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
    });
  }
  return {
    glow: 0.8, bloomBlur: 1.4,
    draw: function (ctx, time, frame, t) {
      ctx.drawImage(bgCanvas(), 0, 0, W, H);
      var a = RK.audio(frame), e = RK.energy(time) * P.intensity, cut = RK.cutIndex(time), k;
      if (!PATHS) { PATHS = []; for (k = 0; k < TRACES.length; k++) PATHS.push(tracePath(TRACES[k].p)); }
      ctx.fillStyle = RK.rgba(pal.primary, 0.38 + 0.2 * a.rms);
      for (k = 0; k < PATHS.length; k++) ctx.fill(PATHS[k]);
      // pads / nodes at trace starts
      var pads = new Path2D();
      for (k = 0; k < TRACES.length; k++) { var p0 = TRACES[k].p[0], r2 = 3 + SP * 0.06; pads.moveTo(p0[0] + r2, p0[1]); pads.rect(p0[0] - r2, p0[1] - r2, r2 * 2, r2 * 2); }
      ctx.fillStyle = RK.rgba(pal.secondary, 0.8); ctx.fill(pads);
      // data pulses along traces (glowing dots + short tails)
      ctx.save(); ctx.globalCompositeOperation = "lighter";
      var spd = 1 + 0.8 * e + 0.3 * a.rms, groups = [new Path2D(), new Path2D(), new Path2D()];
      for (k = 0; k < PULSES.length; k++) {
        var q = PULSES[k], tr = TRACES[(q.tr + cut * 7) % TRACES.length], d = ((t * q.spd * spd + q.off) % 1) * tr.L, pt = pointAt(tr, d), c = (q.c + cut) % 3;
        var rad = 2.5 + SP * 0.07 * (1 + 0.6 * a.bass);
        groups[c].moveTo(pt[0] + rad, pt[1]); groups[c].arc(pt[0], pt[1], rad, 0, S.TAU);
        var tl = Math.max(6, SP * 0.6), pt2 = pointAt(tr, Math.max(0, d - tl * (1 + 2 * e))), mid = pointAt(tr, Math.max(0, d - tl * 0.5));
        groups[c].moveTo(pt2[0] + 1.5, pt2[1]); groups[c].arc(pt2[0], pt2[1], 1.5, 0, S.TAU); groups[c].moveTo(mid[0] + 2, mid[1]); groups[c].arc(mid[0], mid[1], 2, 0, S.TAU);
      }
      for (k = 0; k < 3; k++) { ctx.fillStyle = COLS[k]; ctx.globalAlpha = 0.9; ctx.fill(groups[k]); }
      ctx.globalAlpha = 1; ctx.restore();
    },
    post: function (ctx) { S.vignette(ctx, 0.5, "dark", "cf"); },
  };
});

/*@@SCENES@@*/

/* ---------------------------------------------------------------------------------------------
 * Page builders
 * ---------------------------------------------------------------------------------------------- */
const BASE_CSS = (W, H) => `*{box-sizing:border-box;margin:0;padding:0}html,body{width:${W}px;height:${H}px;overflow:hidden;background:#050505;position:relative}#rk-canvas{position:absolute;left:0;top:0;width:${W}px;height:${H}px;display:block}`;
const PRESET_CSS = (W, H) => `html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:#000}#rk-canvas{position:absolute;left:0;top:0;width:${W}px;height:${H}px;display:block}`;

function pageShell({ title, css, body, scripts }) {
  const safe = (s) => String(s || "").replace(/<\/script/gi, "<\\/script");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${String(title || "RenderKit").replace(/[<>&]/g, "")}</title>
<style>${css}</style>
</head>
<body>
${body}
${scripts.map((s) => `<script>${safe(s)}</script>`).join("\n")}
</body>
</html>`;
}

/** Caption overlay for a page: { css, html } (both empty when captions are off). */
function captionOverlay(spec, ctx, palette) {
  const track = Array.isArray(ctx.captions) ? ctx.captions : [];
  if (!spec.captions?.enabled || !track.length) return { css: "", html: "" };
  let accent = palette.accent || "#ffd166";
  const n = parseInt(accent.replace("#", ""), 16);
  const dr = Math.abs(((n >> 16) & 255) - (n & 255)), dg = Math.abs(((n >> 8) & 255) - ((n >> 16) & 255));
  if (Number.isFinite(n) && dr < 24 && dg < 24) accent = "#ffd166"; // near-grey accent (mono/noir): karaoke needs a visible colour
  return captionLayer(track, { ...spec.captions, aspect: spec.aspect, width: spec.width, height: spec.height, accent, bg: palette.bg });
}

/** Normalised kit ctx for a spec (the orchestrator may pass ctx.captions/voRanges/audio/events/seed). */
function kitContext(spec, ctx = {}) {
  const p = spec.scene.params || {};
  const seed = Number.isFinite(Number(spec.seed)) ? Number(spec.seed) : Number.isFinite(Number(ctx.seed)) ? Number(ctx.seed) : 7;
  const events = Array.isArray(ctx.events) && ctx.events.length ? ctx.events : (spec.audio?.sfx || []).map((e) => ({ t: e.time, kind: e.type, amp: e.amp }));
  const cuts = Array.isArray(ctx.cuts) && ctx.cuts.length ? ctx.cuts : spec.rhythm?.cutTimes || [];
  return {
    width: spec.width, height: spec.height, fps: spec.fps, duration: spec.duration, aspect: spec.aspect,
    seed, cuts, events, voRanges: ctx.voRanges || [], audio: ctx.audio || null,
    bpm: Number(spec.audio?.bpm) || Number(ctx.bpm) || 120,
    paletteId: typeof p.palette === "string" ? p.palette : "ember", hueShift: Number(p.hueShift) || 0, bg: p.bg || null,
    hasVoiceover: !!spec.captions?.enabled,
  };
}

/** Preset bootstrap: wires params, supersampling, zoom, kaleido, glow and the scene module into renderFrame. */
const PRESET_BOOT = (id, P, text, ss) => `(function () {
  var RK = window.RK, S = window.__S, W = RK.W, H = RK.H, SS = ${ss};
  var P = ${JSON.stringify(P)};
  var TEXT = ${JSON.stringify(text || null)};
  var def = window.__RK_SCENES__["${id}"];
  if (!def) throw new Error("Scene ${id} is not available in this runtime");
  var SS = ${ss};
  S.SS = SS;
  var sc = def(P, RK, S, TEXT);
  var cv = RK.canvas();
  cv.width = W * SS; cv.height = H * SS; cv.style.width = W + "px"; cv.style.height = H + "px";
  var ctx = cv.getContext("2d", { alpha: false });
  var lr = sc.lowres || 1, LOW = lr < 1 ? S.off(W * SS * lr, H * SS * lr) : null;
  var main = ctx;
  function reset(c, k) {
    c.setTransform(SS * k, 0, 0, SS * k, 0, 0);
    c.globalAlpha = 1; c.globalCompositeOperation = "source-over"; c.filter = "none"; c.shadowBlur = 0; c.shadowColor = "transparent"; c.lineCap = "butt"; c.lineJoin = "miter";
  }
  // Frame pipeline: draw (zoomed) -> post (soft full-screen treatments, same canvas) -> bloom (fake glow)
  // -> upscale when the scene renders into a low-res buffer -> overlay (crisp text) -> kaleido.
  window.renderFrame = function (time, frame) {
    var t = time * P.speed, z = P.zoom || 1;
    ctx = lr < 1 ? LOW.getContext("2d") : main;
    ctx.__snap = lr < 1;
    reset(ctx, lr);
    ctx.fillStyle = RK.palette.bg; ctx.fillRect(0, 0, W, H);
    ctx.save();
    ctx.translate(W / 2, H / 2); ctx.scale(z, z); ctx.translate(-W / 2, -H / 2);
    sc.draw(ctx, time, frame, t);
    ctx.restore();
    if (sc.post) { ctx.save(); sc.post(ctx, time, frame, t); ctx.restore(); }
    if (sc.glow) S.bloom(ctx, lr < 1 ? LOW : cv, P.glow * sc.glow, sc.bloomBlur);
    if (lr < 1) {
      ctx = main; reset(ctx, 1);
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "low";
      ctx.drawImage(LOW, 0, 0, W, H);
    }
    if (sc.overlay) { ctx.save(); sc.overlay(ctx, time, frame, t); ctx.restore(); }
    if (P.kaleido > 1) S.kaleido(cv, ctx, P.kaleido);
  };
  window.__RK_SCENE_ID__ = "${id}";
})();`;

function presetPage(spec, ctx, id) {
  const P = sanitizeParams(id, spec.scene.params);
  const kctx = kitContext(spec, ctx);
  const palette = resolvePalette(P.paletteId, P.hueShift, P.bg);
  const cap = captionOverlay(spec, ctx, palette);
  const ss = Math.max(1, Math.min(2, spec.quality?.supersample || 1));
  const html = pageShell({
    title: id,
    css: fontsFaceCss(ctx.fontsDir) + "\n" + PRESET_CSS(spec.width, spec.height) + "\n" + cap.css,
    body: cap.html,
    scripts: [buildKitSource(kctx), SHARED_SRC, SCENE_SRC[id] || "", PRESET_BOOT(id, P, spec.text, ss)],
  });
  return { html, webgl: false, cost: sceneCost(id) };
}

function sceneCost(id) {
  return (SCENE_RUNTIME_COST && SCENE_RUNTIME_COST[id]) || SCENES[id]?.cost || (id === "custom" ? 1.4 : 1);
}

/* ---- GLSL -----------------------------------------------------------------------------------
 * Input conventions (both "just work"):
 *   (a) Shadertoy-style body: no #version line, writes gl_FragColor (or mainImage()) → compiled as WebGL1.
 *   (b) "#version 300 es" as the first line with the user's own `out vec4` → WebGL2. If a 300-es shader
 *       declares no out variable, `out vec4 fragColor;` is injected at the top (and gl_FragColor is #defined
 *       to it when used). A #version line that is not line 1 (leading blank/comment lines) is normalised.
 * Uniforms stay as documented: u_time, u_resolution, u_energy, u_beat, u_cut, u_seed, u_bass, u_mid,
 * u_high, u_progress (declared automatically when used but not declared by the shader).
 */
export const GLSL_UNIFORMS = {
  u_time: "float", u_resolution: "vec2", u_energy: "float", u_beat: "float", u_cut: "float", u_seed: "float",
  u_bass: "float", u_mid: "float", u_high: "float", u_progress: "float",
};

/** Normalise user GLSL → { gl2: boolean, source }. Throws Error with a clear message on bad input. */
export function normalizeShader(shader) {
  let src = String(shader || "").replace(/\r\n?/g, "\n");
  if (!src.trim()) throw new Error("GLSL scene: empty shader");
  const lines = src.split("\n");
  const isFluff = (l) => { const t = l.trim(); return !t || /^(\/\/|\/\*|\*|#)/.test(t) || /^precision\b/.test(t) || /^uniform\b/.test(t); };
  const verIdx = lines.findIndex((l) => /^\s*#\s*version\b/.test(l));
  const verText = verIdx >= 0 ? lines[verIdx] : "";
  if (verIdx > 0) {
    const codeBefore = lines.slice(0, verIdx).some((l) => !isFluff(l));
    const ver = lines.splice(verIdx, 1)[0];
    // hoist when only blank/comment lines preceded it; drop it when real code preceded it (invalid GLSL)
    src = (codeBefore ? "" : ver.trim() + "\n") + lines.join("\n");
  }
  src = src.replace(/^\s+/, "");
  const gl2 = /300\s+es\b/.test(verText);
  const vlines = src.split("\n");
  const head = gl2 ? vlines[0] : "";
  let body = gl2 ? vlines.slice(1).join("\n") : src;
  if (gl2 && !/^#\s*version\s+300\s+es\b/.test(head)) throw new Error("GLSL scene: #version 300 es must be the first line of the shader");
  const noComments = body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

  const hasOut = /\bout\s+(?:lowp|mediump|highp\s+)?\s*vec[234]\s+\w+/.test(noComments);
  const usesFragColor = /\bgl_FragColor\b/.test(noComments);
  const inject = [];
  // precision first (GLSL ES 3.00 requires it before any float declaration), then the out variable, then uniforms
  if (!/^\s*precision\b/m.test(noComments)) inject.push(gl2 ? "precision highp float;" : "precision highp float;\nprecision highp int;");
  if (gl2 && !hasOut) {
    inject.push("out vec4 fragColor;");
    if (usesFragColor) inject.push("#define gl_FragColor fragColor");
  }
  const isShadertoy = !gl2 && !/\bvoid\s+main\s*\(/.test(noComments) && /\bvoid\s+mainImage\s*\(/.test(noComments);
  if (!gl2 && !/\bvoid\s+main\s*\(/.test(noComments) && !isShadertoy) {
    throw new Error('GLSL scene: shader has no "void main()" (write a fragment shader with void main() or Shadertoy-style void mainImage(out vec4, in vec2))');
  }
  for (const [name, type] of Object.entries(GLSL_UNIFORMS)) {
    if (new RegExp("\\b" + name + "\\b").test(noComments) && !new RegExp("\\buniform\\s+\\w+\\s+" + name + "\\b").test(noComments)) inject.push("uniform " + type + " " + name + ";");
  }
  if (isShadertoy) {
    for (const [name, type] of [["iTime", "float"], ["iResolution", "vec2"], ["iMouse", "vec4"], ["iFrame", "float"], ["iDate", "vec4"]]) {
      if (new RegExp("\\b" + name + "\\b").test(noComments) && !new RegExp("\\buniform\\s+\\w+\\s+" + name + "\\b").test(noComments)) inject.push("uniform " + type + " " + name + ";");
    }
    inject.push("void mainImage(out vec4 c, in vec2 f);");
    inject.push("void main() { mainImage(gl_FragColor, vec2(gl_FragCoord.x, iResolution.y - gl_FragCoord.y)); }");
  }
  // injected declarations go after the shader's own precision statement (or at the top when it has none)
  let outBody = inject.join("\n") + "\n" + body;
  const bl = body.split("\n");
  const pi = bl.findIndex((l) => /^\s*precision\b/.test(l));
  if (pi >= 0 && inject.length) {
    let end = pi;
    while (end + 1 < bl.length && /^\s*precision\b/.test(bl[end + 1])) end++;
    outBody = bl.slice(0, end + 1).join("\n") + "\n" + inject.join("\n") + "\n" + bl.slice(end + 1).join("\n");
  }
  return { gl2, source: (head ? head + "\n" : "") + outBody };
}

const GLSL_RUNTIME = (gl2, source, ss) => `(function () {
  var RK = window.RK, W = RK.W, H = RK.H, SS = ${ss};
  var SRC = ${JSON.stringify(source)};
  var cv = RK.canvas();
  cv.width = W * SS; cv.height = H * SS; cv.style.width = W + "px"; cv.style.height = H + "px";
  var opts = { preserveDrawingBuffer: true, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: "low-power", premultipliedAlpha: false };
  var gl = ${gl2 ? 'cv.getContext("webgl2", opts)' : 'cv.getContext("webgl", opts) || cv.getContext("experimental-webgl", opts)'};
  if (!gl) throw new Error("WebGL is not available in this browser: the GLSL scene cannot be rendered (SwiftShader missing?).");
  function compile(type, src) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      var log = gl.getShaderInfoLog(sh) || "unknown error";
      var lines = src.split("\\n"), at = /ERROR:\\s*\\d+:(\\d+)/.exec(log);
      var ctxLine = at ? lines[Number(at[1]) - 1] : "";
      throw new Error("GLSL compile error (" + ${JSON.stringify(gl2 ? "WebGL2 / GLSL ES 3.00" : "WebGL1 / GLSL ES 1.00")} + "): " + log.trim() + (ctxLine ? "\\n  at: " + ctxLine.trim() : ""));
    }
    return sh;
  }
  var vs = compile(gl.VERTEX_SHADER, ${gl2 ? '"#version 300 es\\nin vec2 a_pos; void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }"' : '"attribute vec2 a_pos; void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }"'});
  var fs = compile(gl.FRAGMENT_SHADER, SRC);
  var prog = gl.createProgram();
  gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("GLSL link error: " + (gl.getProgramInfoLog(prog) || "unknown"));
  gl.useProgram(prog);
  var buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  var loc = gl.getAttribLocation(prog, "a_pos");
  gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  var U = {};
  ["u_time", "u_resolution", "u_energy", "u_beat", "u_cut", "u_seed", "u_bass", "u_mid", "u_high", "u_progress", "iTime", "iResolution", "iMouse", "iFrame", "iDate"].forEach(function (n) { U[n] = gl.getUniformLocation(prog, n); });
  function f(name, v) { if (U[name]) gl.uniform1f(U[name], v); }
  window.renderFrame = function (time, frame, rk) {
    var a = RK.audio(frame), prog01 = Math.min(1, Math.max(0, time / Math.max(0.001, RK.duration)));
    gl.viewport(0, 0, cv.width, cv.height);
    f("u_time", time); f("iTime", time);
    if (U.u_resolution) gl.uniform2f(U.u_resolution, cv.width, cv.height);
    if (U.iResolution) gl.uniform2f(U.iResolution, cv.width, cv.height);
    if (U.iMouse) gl.uniform4f(U.iMouse, 0, 0, 0, 0);
    f("u_energy", RK.energy(time)); f("u_beat", RK.beatPhase(time)); f("u_cut", RK.cutIndex(time));
    f("u_seed", (RK.seed % 100000) / 100000); f("u_bass", a.bass); f("u_mid", a.mid); f("u_high", a.high);
    f("u_progress", prog01); f("iFrame", frame); f("iDate", 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };
  window.__RK_SCENE_ID__ = "glsl";
})();`;

function glslPage(spec, ctx) {
  const { gl2, source } = normalizeShader(spec.scene.shader);
  const kctx = kitContext(spec, ctx);
  const cap = captionOverlay(spec, ctx, resolvePalette(spec.scene.params?.palette, spec.scene.params?.hueShift, spec.scene.params?.bg));
  const ss = Math.max(1, Math.min(2, spec.quality?.supersample || 1));
  const html = pageShell({
    title: "glsl",
    css: fontsFaceCss(ctx.fontsDir) + "\n" + PRESET_CSS(spec.width, spec.height) + "\n" + cap.css,
    body: cap.html,
    scripts: [buildKitSource(kctx), GLSL_RUNTIME(gl2, source, ss)],
  });
  return { html, webgl: true, cost: sceneCost("glsl") };
}

function customPage(spec, ctx) {
  const kctx = kitContext(spec, ctx);
  const cap = captionOverlay(spec, ctx, resolvePalette(spec.scene.params?.palette, spec.scene.params?.hueShift, spec.scene.params?.bg));
  const W = spec.width, H = spec.height;
  let html = String(spec.scene.html || "");
  // documented default canvas: a full-size <canvas id="rk-canvas"> exists (unless the html brings its own canvas)
  if (!/<canvas[\s>]/i.test(html)) html = `<canvas id="rk-canvas" width="${W}" height="${H}" style="position:absolute;left:0;top:0"></canvas>\n` + html;
  const page = pageShell({
    title: "custom",
    css: fontsFaceCss(ctx.fontsDir) + "\n" + BASE_CSS(W, H) + "\n" + String(spec.scene.css || "") + "\n" + cap.css,
    body: html + "\n" + cap.html,
    scripts: [buildKitSource(kctx), String(spec.scene.js || "")],
  });
  return { html: page, webgl: /getContext\(\s*["']webgl/i.test(String(spec.scene.js || "") + String(spec.scene.html || "")), cost: sceneCost("custom") };
}

/** Optional per-scene cost overrides (relative, 1 = cheap). Empty: SCENES[id].cost from scene_index.js is used. */
export const SCENE_RUNTIME_COST = {};

/**
 * Build the scene page for a spec.
 * @returns {{ html: string, webgl: boolean, cost: number }}
 */
export function buildScenePage(spec, ctx = {}) {
  const id = spec.scene?.id;
  if (id === "glsl") return glslPage(spec, ctx);
  if (id === "custom") return customPage(spec, ctx);
  if (!SCENE_SRC[id]) throw new Error(`Scene "${id}" is not implemented in this runtime`);
  return presetPage(spec, ctx, id);
}

export const IMPLEMENTED_SCENES = () => Object.keys(SCENE_SRC);
export default buildScenePage;
