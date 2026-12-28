/**
 * RenderKit v2 — deterministic frame capture (headless Chrome → PNG/JPEG frames).
 *
 *   renderFrames({ spec, page, jobDir, framesDir, pages, onProgress, timeoutMs })
 *     -> { totalFrames, captureMs, pages, msPerFrame, blank0, cpuMsPerFrame, format }
 *
 *   page        = { html, webgl, cost } from buildScenePage()
 *   framesDir   receives f_000001.png … f_%06d.png (or .jpg for quality.capture === "jpeg"),
 *                supersampled by quality.supersample (downscaled later in post)
 *   pages       1..6 browser pages; page i renders frames i, i+pages, i+2·pages … Every frame is a
 *                pure function of (time, frame), so any split gives identical output.
 *   onProgress  (framesDone, totalFrames)      timeoutMs  total capture budget
 *
 * Chrome flags are the ones proven on the render machine (SwiftShader WebGL, CPU only).
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { chromium } from "playwright";
import { findBinary, log } from "./tools.js";

export const CHROME_ARGS = [
  "--headless=new",
  "--no-sandbox",
  "--ignore-gpu-blocklist",
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
  "--enable-webgl",
  "--disable-dev-shm-usage",
  "--disable-background-timer-throttling",
  // v2 addition (measured locally): with SwiftShader active, 2D canvases are GPU-accelerated through
  // SwiftShader, which makes canvas-heavy frames 3-7x slower than Skia software rasterisation.
  // WebGL (SwiftShader) is unaffected; legacy flags above are kept verbatim.
  "--disable-accelerated-2d-canvas",
];

const CHROME_CANDIDATES = ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"];

function withTimeout(promise, ms, label) {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Render timed out (${label})`)), ms);
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

/* ---- PNG decode (8-bit RGB/RGBA, non-interlaced) for the frame-0 blank check ---------------- */
export function decodePng(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  let pos = 8, w = 0, h = 0, depth = 8, ctype = 6, interlace = 0;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; interlace = data[12];
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  if (!w || !h || depth !== 8 || interlace) return null;
  const channels = ctype === 6 ? 4 : ctype === 2 ? 3 : ctype === 4 ? 2 : ctype === 0 ? 1 : 0;
  if (!channels) return null;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * channels;
  const out = Buffer.alloc(h * stride);
  let p = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[p++];
    const row = out.subarray(y * stride, (y + 1) * stride);
    const prev = y ? out.subarray((y - 1) * stride, y * stride) : null;
    const src = raw.subarray(p, p + stride);
    p += stride;
    if (f === 0) { src.copy(row); continue; }
    if (f === 2) {
      if (!prev) { src.copy(row); continue; }
      for (let x = 0; x < stride; x++) row[x] = (src[x] + prev[x]) & 255;
      continue;
    }
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? row[x - channels] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= channels ? prev[x - channels] : 0;
      let v = src[x];
      if (f === 1) v += a;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      row[x] = v & 255;
    }
  }
  return { width: w, height: h, channels, data: out };
}

/** Luminance statistics of an RGB(A) buffer sampled on a ~64×36 grid. */
export function imageStats(img) {
  const { width: w, height: h, channels: ch, data } = img;
  const sx = Math.max(1, Math.floor(w / 64)), sy = Math.max(1, Math.floor(h / 36));
  let n = 0, sum = 0, sum2 = 0;
  const hist = new Map();
  for (let y = sy >> 1; y < h; y += sy) {
    for (let x = sx >> 1; x < w; x += sx) {
      const i = (y * w + x) * ch;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      n++; sum += lum; sum2 += lum * lum;
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      hist.set(key, (hist.get(key) || 0) + 1);
    }
  }
  const mean = sum / Math.max(1, n);
  const std = Math.sqrt(Math.max(0, sum2 / Math.max(1, n) - mean * mean));
  let dominant = 0;
  for (const c of hist.values()) if (c > dominant) dominant = c;
  return { mean, std, dominant: dominant / Math.max(1, n), colors: hist.size };
}

/** Blank when luminance is (almost) constant or one colour covers > 98 % of the samples. */
export function isBlank(stats) {
  if (!stats) return false;
  return stats.std < 1.5 || (stats.std < 4 && stats.dominant > 0.985);
}

/* ---- main ------------------------------------------------------------------------------------ */
export async function renderFrames({ spec, page, jobDir, framesDir, pages = 1, onProgress, timeoutMs }) {
  if (!page || !page.html) throw new Error("renderFrames: no page html (buildScenePage failed?)");
  const W = spec.width, H = spec.height, fps = spec.fps, duration = spec.duration;
  const ss = Math.max(1, Math.min(2, spec.quality?.supersample || 1));
  const jpeg = spec.quality?.capture === "jpeg";
  const ext = jpeg ? "jpg" : "png";
  const N = Math.max(1, Math.round(fps * duration));
  const nPages = Math.max(1, Math.min(6, Math.round(pages || 1)));
  fs.mkdirSync(framesDir, { recursive: true });
  // stale frames from a previous attempt would corrupt the encode
  for (const f of fs.readdirSync(framesDir)) if (/^f_\d{6}\.(png|jpg)$/.test(f)) fs.rmSync(path.join(framesDir, f));

  const chromePath = findBinary("RK_CHROME", CHROME_CANDIDATES);
  if (!chromePath) throw new Error("Chrome not found: set RK_CHROME or install google-chrome / chromium");
  const budget = timeoutMs || Math.max(120000, 8 * duration * 1000);
  const started = Date.now();

  const browser = await chromium.launch({ headless: true, executablePath: chromePath, args: CHROME_ARGS, timeout: 60000 });
  const errors = [];
  let aborted = null;
  let done = 0;
  let blank0 = false;
  const cpuMs = new Array(nPages).fill(0);
  const progress = (frame, total) => {
    try { onProgress?.(frame, total); } catch { /* progress sink must never break a render */ }
  };

  const capture = async (cdp) => Buffer.from((await cdp.send("Page.captureScreenshot", jpeg ? { format: "jpeg", quality: 92, optimizeForSpeed: true } : { format: "png", optimizeForSpeed: true })).data, "base64");

  async function runPage(i) {
    const left = () => budget - (Date.now() - started);
    if (left() <= 0) throw new Error("Render timed out (capture budget exceeded)");
    const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: ss });
    const pg = await ctx.newPage();
    pg.setDefaultTimeout(30000);
    pg.on("pageerror", (e) => errors.push({ page: i, message: String(e?.message || e) }));
    pg.on("console", (m) => { if (m.type() === "error") log(`[page ${i}] console.error: ${m.text().slice(0, 300)}`); });
    // scenes are offline: every http(s) request is aborted
    await pg.route("**/*", (route) => (/^https?:/i.test(route.request().url()) ? route.abort() : route.continue()));
    try {
      await pg.setContent(page.html, { waitUntil: "load" });
      await withTimeout(pg.evaluate(async () => {
        if (typeof window.__SEEK__ !== "function") throw new Error("RenderKit runtime missing: window.__SEEK__ is not defined (the page html was overwritten).");
        const want = ["800 64px 'Bricolage Grotesque'", "400 64px 'Bricolage Grotesque'", "700 32px 'Plus Jakarta Sans'", "500 32px 'JetBrains Mono'"];
        for (const f of want) { try { await document.fonts.load(f); } catch { /* font may be unused: fine */ } }
        await document.fonts.ready;
      }), Math.max(5000, left()), "page init");
      const cdp = await ctx.newCDPSession(pg);
      // warm-up (caches, shader compile) + one discarded capture: a page's very first screenshot goes through a
      // different compositing path, so warm-up captures make every page (and any page split) bit-identical
      await withTimeout(pg.evaluate((fr) => window.__SEEK__(fr), i < N ? i : 0), Math.max(5000, Math.min(left(), 60000)), "first seek");
      if (errors.length) throw new Error(`page error: ${errors[0].message}`);
      await withTimeout(capture(cdp), Math.max(5000, Math.min(left(), 60000)), "warm-up capture");
      await withTimeout(pg.evaluate((fr) => window.__SEEK__(fr), i < N ? i : 0), Math.max(5000, Math.min(left(), 60000)), "second warm-up seek");
      for (let f = i; f < N; f += nPages) {
        if (aborted) throw aborted;
        const t0 = Date.now();
        await withTimeout(pg.evaluate((fr) => window.__SEEK__(fr), f), Math.max(5000, Math.min(left(), 90000)), `frame ${f}`);
        if (errors.length) throw new Error(`page error: ${errors[0].message}`);
        const shot = await withTimeout(capture(cdp), Math.max(5000, Math.min(left(), 60000)), `capture ${f}`);
        fs.writeFileSync(path.join(framesDir, `f_${String(f + 1).padStart(6, "0")}.${ext}`), shot);
        cpuMs[i] += Date.now() - t0;
        if (f === 0) {
          let stats = null;
          if (jpeg) {
            const png0 = await withTimeout(cdp.send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }), 30000, "frame 0 analysis");
            stats = imageStats(decodePng(Buffer.from(png0.data, "base64")));
          } else stats = imageStats(decodePng(shot));
          blank0 = isBlank(stats);
          if (blank0 && spec.hook?.requireNonBlankFrame0 !== false) throw new Error("blank frame 0");
        }
        done++;
        progress(done, N);
      }
      return i;
    } catch (e) {
      aborted = aborted || (e instanceof Error ? e : new Error(String(e)));
      throw aborted;
    } finally {
      await ctx.close().catch(() => {});
    }
  }

  try {
    await Promise.all(Array.from({ length: nPages }, (_, i) => runPage(i)));
  } finally {
    await browser.close().catch(() => {});
  }
  const files = fs.readdirSync(framesDir).filter((f) => f.endsWith("." + ext));
  if (files.length !== N) throw new Error(`renderFrames: expected ${N} frames, found ${files.length}`);
  const captureMs = Date.now() - started;
  return { totalFrames: N, captureMs, pages: nPages, msPerFrame: captureMs / N, blank0, cpuMsPerFrame: cpuMs.reduce((a, b) => a + b, 0) / N, format: jpeg ? "jpeg" : "png" };
}

export default renderFrames;
