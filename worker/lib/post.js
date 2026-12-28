/**
 * RenderKit v2 — post-production (ffmpeg): frames → mp4 with post FX, transitions, watermark,
 * audio mux; plus the poster frame.
 *
 *   encodeVideo({ spec, framesDir, audioFile, outPath, onProgress, totalFrames })
 *     -> { encodeMs, sizeBytes, durationSec }
 *   writePoster({ framesDir, outPath, spec, at })  -> JPEG, 1280 px on the long edge
 *
 * Both only use ffmpeg (tools.findBinary → RK_FFMPEG / /usr/bin/ffmpeg).
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { findBinary } from "./tools.js";

const num = (v, def) => (Number.isFinite(Number(v)) && v !== undefined && v !== null && v !== "" ? Number(v) : def);
const r2 = (v) => Math.round(v * 100) / 100;

function ffmpegBin() {
  const p = findBinary("RK_FFMPEG", ["/usr/bin/ffmpeg"]);
  if (!p) throw new Error("ffmpeg not found (set RK_FFMPEG)");
  return p;
}

/** Escape text for a drawtext filter argument (filter-level escaping inside '…'). */
function escText(s) {
  return String(s).replace(/\\/g, "\\\\").replace(/'/g, "\u2019").replace(/:/g, "\\:").replace(/%/g, "\\%").replace(/\s+/g, " ").trim();
}

/** Watermark drawtext filter (null when no watermark). Margin keeps it inside the letterbox bars. */
function watermarkFilter(spec, bars) {
  const wm = spec.watermark;
  if (!wm || !wm.text) return null;
  const H = spec.height;
  const size = Math.round(H * 0.026);
  const m = Math.round(H * 0.028);
  const op = num(wm.opacity, 0.6);
  const pos = wm.position || "br";
  const bottom = pos[0] === "b";
  const x = pos[1] === "r" ? "w-tw-" + m : String(m);
  const y = bottom ? "h-th-" + (m + bars) : String(m + bars);
  const font = "font='Sans':borderw=0";
  return `drawtext=text='${escText(wm.text)}':${font}:fontsize=${size}:fontcolor=white@${r2(Math.min(1, op + 0.25))}:shadowcolor=black@${r2(Math.min(1, op + 0.3))}:shadowx=1:shadowy=1:x=${x}:y=${y}`;
}

/** Letterbox bar height (px, even) for a fraction of the height. */
export function letterboxBars(spec) {
  const lb = num(spec.post?.letterbox, 0);
  const H = spec.height;
  const bars = Math.round((lb * H) / 2);
  return bars % 2 ? bars + 1 : bars;
}

/** Fades (frames) from post.fadeIn/fadeOut + transition in/out. */
export function fadeFrames(spec) {
  const fps = spec.fps;
  const toFrames = (sec) => Math.round(Math.max(0, sec) * fps);
  const tin = spec.transition?.in, tout = spec.transition?.out;
  const fin = Math.max(toFrames(num(spec.post?.fadeIn, 0)), tin && tin.type !== "cut" ? toFrames(tin.duration) : 0);
  const fout = Math.max(toFrames(num(spec.post?.fadeOut, 0)), tout && tout.type !== "cut" ? toFrames(tout.duration) : 0);
  return { fin: Math.min(fin, Math.round(spec.duration * fps * 0.5)), fout: Math.min(fout, Math.round(spec.duration * fps * 0.5)) };
}

/**
 * Video filter chain (array of comma-joined stages). `poster` mode drops temporal effects (grain, fades).
 * Returns { head, chain, labels }: head goes before the chain when it needs split/blend (bloom).
 */
export function buildVideoFilters(spec, opts = {}) {
  const poster = !!opts.poster;
  const post = spec.post || {};
  const W = spec.width, H = spec.height;
  const ss = Math.max(1, Math.min(2, spec.quality?.supersample || 1));
  const bars = letterboxBars(spec);
  const N = Math.max(1, Math.round(spec.fps * spec.duration));
  const chain = [];
  if (ss > 1) chain.push(`scale=${W}:${H}:flags=lanczos:in_color_matrix=bt709:out_color_matrix=bt709`);
  if (bars) chain.push(`crop=${W}:${H - 2 * bars}:0:${bars}`, `pad=${W}:${H}:0:0:color=black`);
  const bloom = num(post.bloom, 0);
  let head = null;
  if (bloom > 0) {
    const k = Math.min(1.5, bloom) / 1.5;
    head = { split: "split=2[va][vb]", blur: `[vb]scale=iw/2:ih/2:flags=bilinear,gblur=sigma=${r2(2 + 9 * k)},scale=iw*2:ih*2:flags=bilinear[bl]`, blend: `[va][bl]blend=all_mode=screen:all_opacity=${r2(0.12 + 0.45 * k)}[v0]` };
  }
  const chroma = num(post.chroma, 0);
  if (chroma > 0) chain.push(`rgbashift=rh=${r2(chroma * 4)}:bh=${r2(-chroma * 4)}:edge=smear`);
  const temp = Math.max(-1, Math.min(1, num(post.temperature, 0)));
  if (temp) {
    const t = r2(temp * 0.25), t2 = r2(temp * 0.12);
    chain.push(`colorbalance=rs=${t2}:bs=${r2(-t2)}:rm=${t}:bm=${r2(-t)}:rh=${t2}:bh=${r2(-t2)}`);
  }
  const contrast = num(post.contrast, 1.03), saturation = num(post.saturation, 1.02);
  if (contrast !== 1 || saturation !== 1) chain.push(`eq=contrast=${r2(contrast)}:saturation=${r2(saturation)}:gamma=1:brightness=0`);
  const vign = num(post.vignette, 0.25);
  if (vign > 0) chain.push(`vignette=angle=${r2((vign * Math.PI) / 5)}:mode=forward`);
  if (!poster) {
    const grain = num(post.grain, 0.08);
    if (grain > 0) chain.push(`noise=alls=${Math.round(grain * 34)}:allf=t`);
  }
  const sharpen = num(post.sharpen, 0);
  if (sharpen > 0) chain.push(`unsharp=lx=5:ly=5:la=${r2(sharpen * 1.2)}:ca=0`);
  const fadeColor = /^#[0-9a-fA-F]{6}$/.test(post.fadeColor || "") ? post.fadeColor : "#000000";
  if (!poster) {
    const { fin, fout } = fadeFrames(spec);
    if (fin) chain.push(`fade=in:start_frame=0:nb_frames=${fin}:color=${fadeColor}`);
    if (fout) chain.push(`fade=out:start_frame=${N - fout}:nb_frames=${fout}:color=${fadeColor}`);
  }
  const wm = opts.noWatermark ? null : watermarkFilter(spec, bars);
  if (wm) chain.push(wm);
  return { head, chain, bars };
}

/** [0:v]…[vout] graph text (and [1:a]…[aout] when audio). */
function filterGraph(spec, hasAudio, opts = {}) {
  const { head, chain } = buildVideoFilters(spec, opts);
  let graph;
  if (head) graph = `[0:v]${head.split};${head.blur};${head.blend};[v0]${chain.join(",")}[vout]`;
  else graph = `[0:v]${chain.join(",")}[vout]`;
  if (hasAudio) graph += `;[1:a]aresample=48000,apad[aout]`;
  return graph;
}

/** Run ffmpeg with -progress on stdout; resolve on exit 0, reject otherwise. */
function runFfmpeg(args, { onProgress, totalFrames, duration, timeoutMs, label }) {
  const bin = ffmpegBin();
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ["-hide_banner", "-loglevel", "error", "-nostdin", "-progress", "pipe:1", ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "", lastBeat = Date.now(), lastPct = -1, frames = 0;
    let settled = false;
    const report = (pct) => {
      pct = Math.max(0, Math.min(100, Math.round(pct)));
      if (pct === lastPct) return;
      lastPct = pct;
      try { onProgress?.(pct); } catch { /* progress sink must never break an encode */ }
    };
    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearInterval(watch);
      clearTimeout(timer);
      err ? reject(err) : resolve(result);
    };
    const stallMs = Math.min(timeoutMs, 180000);
    const watch = setInterval(() => {
      if (Date.now() - lastBeat > stallMs) {
        child.kill("SIGKILL");
        finish(new Error(`ffmpeg ${label}: stalled (no progress for ${Math.round(stallMs / 1000)} s)`));
      }
    }, 5000);
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new Error(`ffmpeg ${label}: timed out after ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      const text = d.toString();
      lastBeat = Date.now();
      for (const line of text.split("\n")) {
        if (line.startsWith("frame=")) frames = Number(line.slice(6).trim()) || frames;
        else if (line.startsWith("out_time_us=") && !totalFrames && duration) {
          const us = Number(line.slice(12).trim());
          if (Number.isFinite(us)) report((us / 1e6 / duration) * 100);
        }
      }
      if (totalFrames && frames) report((frames / totalFrames) * 100);
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
      if (stderr.length > 20000) stderr = stderr.slice(-20000);
    });
    child.on("error", (e) => finish(new Error(`ffmpeg ${label}: ${e.message}`)));
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) finish(null, { frames });
      else finish(new Error(`ffmpeg ${label}: exit ${code}${signal ? " (" + signal + ")" : ""}\n${stderr.trim().split("\n").slice(-6).join("\n")}`));
    });
  });
}

/**
 * Encode frames + audio to mp4 (x264, yuv420p, faststart; aac 192k when audio is given).
 */
export async function encodeVideo({ spec, framesDir, audioFile, outPath, onProgress, totalFrames }) {
  const t0 = Date.now();
  const fps = spec.fps, duration = spec.duration, W = spec.width, H = spec.height;
  const N = Math.max(1, totalFrames || Math.round(fps * duration));
  const hasFrames = fs.readdirSync(framesDir).filter((f) => /^f_\d{6}\.(png|jpg)$/.test(f));
  if (!hasFrames.length) throw new Error(`encodeVideo: no frames in ${framesDir}`);
  const pattern = path.join(framesDir, hasFrames[0].endsWith(".jpg") ? "f_%06d.jpg" : "f_%06d.png");
  const hasAudio = !!audioFile && fs.existsSync(audioFile);
  const q = spec.quality || {};
  const graph = filterGraph(spec, hasAudio);
  const tmp = outPath.replace(/\.mp4$/, ".tmp.mp4");
  const args = [
    "-y", "-start_number", "1", "-framerate", String(fps), "-i", pattern,
    ...(hasAudio ? ["-i", audioFile] : []),
    "-filter_complex", graph,
    "-map", "[vout]", ...(hasAudio ? ["-map", "[aout]"] : []),
    "-c:v", "libx264", "-preset", q.preset || "medium", "-crf", String(q.crf || 17), "-maxrate", "10M", "-bufsize", "20M", "-pix_fmt", "yuv420p",
    "-profile:v", "high", "-r", String(fps), "-frames:v", String(N), "-t", String(duration),
    ...(hasAudio ? ["-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2", "-shortest"] : []),
    "-movflags", "+faststart", tmp,
  ];
  const timeoutMs = Math.max(120000, 8 * duration * 1000);
  try {
    await runFfmpeg(args, { onProgress, totalFrames: N, duration, timeoutMs, label: "encode" });
  } catch (e) {
    // drawtext has no usable font on this machine: retry once without the watermark (logged, job still delivers)
    const msg = String(e?.message || e);
    if (spec.watermark?.text && /font|drawtext|Fontconfig/i.test(msg)) {
      console.warn(`watermark dropped (${msg.split("\n")[0].slice(0, 160)})`);
      const retry = args.map((a) => (a === graph ? filterGraph(spec, hasAudio, { noWatermark: true }) : a));
      await runFfmpeg(retry, { onProgress, totalFrames: N, duration, timeoutMs, label: "encode" });
    } else throw e;
  }
  fs.renameSync(tmp, outPath);
  const sizeBytes = fs.statSync(outPath).size;
  return { encodeMs: Date.now() - t0, sizeBytes, durationSec: duration, frames: N };
}

/**
 * Poster JPEG (1280 px long edge) from the frame at time `at` (default min(1, duration/2)), with the
 * same look (scale, letterbox, colour, bloom, watermark) but without temporal effects.
 */
export async function writePoster({ framesDir, outPath, spec, at }) {
  const t0 = Date.now();
  const duration = spec.duration, fps = spec.fps;
  const W = spec.width, H = spec.height;
  const time = Number.isFinite(+at) ? Math.min(duration, Math.max(0, +at)) : Math.min(1, duration / 2);
  const frameIdx = Math.min(Math.round(time * fps), Math.max(0, Math.round(fps * duration) - 1)) + 1;
  const frame = ["png", "jpg"].map((ext) => path.join(framesDir, `f_${String(frameIdx).padStart(6, "0")}.${ext}`)).find((p) => fs.existsSync(p));
  if (!frame) throw new Error(`writePoster: frame ${frameIdx} not found in ${framesDir}`);
  const { head, chain } = buildVideoFilters(spec, { poster: true });
  const scale = `scale=${W > H ? "1280:-2" : W < H ? "-2:1280" : "1280:1280"}:flags=lanczos`;
  const stages = [...chain, scale];
  let graph;
  if (head) graph = `[0:v]${head.split};${head.blur};${head.blend};[v0]${stages.join(",")}[vout]`;
  else graph = `[0:v]${stages.join(",")}[vout]`;
  const args = ["-y", "-i", frame, "-filter_complex", graph, "-map", "[vout]", "-frames:v", "1", "-q:v", "3", "-update", "1", outPath];
  await runFfmpeg(args, { timeoutMs: 60000, label: "poster" });
  if (!fs.existsSync(outPath)) throw new Error("writePoster: ffmpeg produced no file");
  return { outPath, ms: Date.now() - t0, frame: frameIdx, at: time };
}

export default { encodeVideo, writePoster, buildVideoFilters };
