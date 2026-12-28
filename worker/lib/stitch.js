/**
 * RenderKit v2 — film stitcher: joins chapter MP4s with xfade / acrossfade transitions.
 *
 *   stitchFilm({ payload, jobDir, progress }) -> { file, poster, durationSec, sizeBytes, segments, ms }
 *
 * payload: { title, transition: { type: cut|fade|dip, duration }, segments: [{ url, posterUrl, title, duration }],
 *            aspect, fps, width, height }
 * Every segment is normalised (scale/pad to the film frame, fps, 48 kHz stereo, silent
 * track added when missing) before the transition chain, so mixed sources always stitch.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { tools, JOB_DIR, log, fileExists } from "./tools.js";

const SR = 48000;

function probe(file) {
  const r = spawnSync(tools.ffprobe(), ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height,r_frame_rate,sample_rate,channels", "-of", "json", file], { encoding: "utf8", timeout: 30000 });
  try {
    const j = JSON.parse(r.stdout || "{}");
    const v = (j.streams || []).find((s) => s.codec_type === "video");
    const a = (j.streams || []).find((s) => s.codec_type === "audio");
    const fps = v ? (Number(v.r_frame_rate.split("/")[0]) || 30) / (Number(v.r_frame_rate.split("/")[1]) || 1) : 30;
    return { duration: Number(j.format?.duration) || 0, width: v?.width || 0, height: v?.height || 0, fps: Math.round(fps * 100) / 100, hasAudio: !!a, audioRate: a ? Number(a.sample_rate) || SR : SR, channels: a ? Number(a.channels) || 2 : 2 };
  } catch {
    return { duration: 0, width: 0, height: 0, fps: 30, hasAudio: false, audioRate: SR, channels: 2 };
  }
}

/** Fetch `url` to `file` (resumable, retried). Returns the path written. */
function fetch(url, dest) {
  const r = spawnSync(tools.curl(), ["-L", "--fail", "--silent", "--show-error", "--retry", "3", "--retry-delay", "2", "--max-time", "600", "-o", dest, url], { encoding: "utf8", timeout: 660000 });
  if (r.status !== 0 || !fileExists(dest) || fs.statSync(dest).size < 1000) throw new Error(`Download of ${url} failed (${(r.stderr || "").trim().slice(0, 200)}).`);
  return dest;
}

/**
 * Download a segment MP4. Large outputs publish as byte parts (the exact MP4 in pieces ≤ 90 MiB): the
 * parts are fetched and appended in order, which reproduces the original file byte for byte.
 */
async function download(seg, file, index, total) {
  if (fileExists(file) && fs.statSync(file).size > 1000) return;
  try {
    if (Array.isArray(seg.parts) && seg.parts.length) {
      fs.writeFileSync(file, "");
      for (let k = 0; k < seg.parts.length; k++) {
        const part = path.join(path.dirname(file), `.${path.basename(file)}.part${k}`);
        fetch(seg.parts[k], part);
        fs.appendFileSync(file, fs.readFileSync(part));
        fs.rmSync(part, { force: true });
      }
      if (fs.statSync(file).size < 1000) throw new Error(`empty file (${seg.parts.length} parts)`);
      return;
    }
    fetch(seg.url || seg.videoUrl, file);
  } catch (err) {
    throw new Error(`Segment ${index + 1}/${total} could not be downloaded: ${err.message}`, { cause: err });
  }
}

/** Run ffmpeg, reporting progress through `onProgress(fraction, frame, totalFrames)`. */
function ffmpeg(args, { totalFrames, onProgress, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(tools.ffmpeg(), ["-hide_banner", "-nostats", "-loglevel", "error", "-y", "-progress", "pipe:1", ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    let last = 0;
    let frame = 0;
    child.stderr.on("data", (d) => (err += d));
    child.stdout.on("data", (d) => {
      const s = String(d);
      const f = /frame=(\d+)/.exec(s);
      const t = /out_time_ms=(\d+)/.exec(s);
      if (f) frame = Number(f[1]);
      const now = Date.now();
      if (now - last > 700 && onProgress) {
        last = now;
        const frac = t && totalFrames ? Math.min(1, Number(t[1]) / 1e6 / (totalFrames / 30)) : Math.min(1, frame / totalFrames);
        onProgress(frac, frame, totalFrames);
      }
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`ffmpeg timed out after ${Math.round(timeoutMs / 60000)} min: ${err.slice(-400)}`));
    }, timeoutMs || 900000);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg failed (exit ${code}): ${err.split("\n").slice(-4).join(" ").slice(0, 600)}`));
    });
  });
}

export async function stitchFilm({ payload, jobDir = JOB_DIR, progress = () => {} }) {
  const t0 = Date.now();
  const segs = Array.isArray(payload.segments) ? payload.segments : [];
  if (!segs.length) throw new Error("stitch: no segments");
  const work = path.join(jobDir, "segs");
  const outDir = path.join(jobDir, "out");
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });
  const files = [];
  for (let i = 0; i < segs.length; i++) {
    progress("download", 22, { msg: `Downloading segment ${i + 1}/${segs.length}` });
    const f = path.join(work, `seg_${String(i).padStart(2, "0")}.mp4`);
    await download(segs[i], f, i, segs.length);
    files.push({ file: f, info: probe(f) });
  }
  const width = Math.round((payload.width || files[0].info.width || 1280) / 2) * 2;
  const height = Math.round((payload.height || files[0].info.height || 720) / 2) * 2;
  const fps = Math.min(60, Math.max(1, Number(payload.fps) || Math.round(files[0].info.fps) || 30));
  const type = payload.transition?.type || "fade";
  const T = type === "cut" ? 0 : Math.min(3, Math.max(0.05, Number(payload.transition?.duration) || 0.5));
  const durs = files.map((f, i) => Math.max(0.1, f.info.duration || Number(segs[i].duration) || 0.1)); // measured beats stated
  const fadeTotal = T * (files.length - 1);
  const total = Math.max(0.5, durs.reduce((a, b) => a + b, 0) - fadeTotal);
  const inputs = [];
  const filters = [];
  let inputIdx = 0; // counts -i options: filter_complex references inputs by their position
  files.forEach((f, i) => {
    inputs.push("-i", f.file);
    const vi = inputIdx++;
    const d = durs[i].toFixed(3);
    // fps must come after setpts: setpts clears the frame rate and xfade rejects variable-rate inputs.
    filters.push(`[${vi}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,trim=0:${d},setpts=PTS-STARTPTS,fps=${fps},format=yuv420p[v${i}]`);
    if (f.info.hasAudio) {
      filters.push(`[${vi}:a]aresample=${SR},aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${d},asetpts=PTS-STARTPTS[a${i}]`);
    } else {
      inputs.push("-f", "lavfi", "-t", d, "-i", `anullsrc=r=${SR}:cl=stereo`);
      const ai = inputIdx++;
      filters.push(`[${ai}:a]atrim=0:${d},asetpts=PTS-STARTPTS[a${i}]`);
    }
  });
  let lastV = "v0";
  let lastA = "a0";
  if (type === "cut" || files.length === 1) {
    if (files.length > 1) {
      filters.push(files.map((_, i) => `[v${i}]`).join("") + `concat=n=${files.length}:v=1:a=0[vout]`);
      filters.push(files.map((_, i) => `[a${i}]`).join("") + `concat=n=${files.length}:v=0:a=1[aout]`);
    } else {
      filters.push("[v0]null[vout]", "[a0]anull[aout]");
    }
    lastV = "vout";
    lastA = "aout";
  } else {
    const xfade = type === "dip" ? "fadeblack" : "fade";
    let acc = durs[0];
    for (let i = 1; i < files.length; i++) {
      const offset = Math.max(0, acc - T).toFixed(3);
      const vo = i === files.length - 1 ? "vout" : `vx${i}`;
      const ao = i === files.length - 1 ? "aout" : `ax${i}`;
      filters.push(`[${lastV}][v${i}]xfade=transition=${xfade}:duration=${T.toFixed(3)}:offset=${offset}[${vo}]`);
      // acrossfade has a single duration option (d) with overlap=true (default): the first stream's end overlaps the second's start, exactly like xfade.
      filters.push(`[${lastA}][a${i}]acrossfade=d=${T.toFixed(3)}:c1=tri:c2=tri[${ao}]`);
      acc += durs[i] - T;
      lastV = vo;
      lastA = ao;
    }
    void lastA;
  }
  const outPath = path.join(outDir, "out.mp4");
  const totalFrames = Math.round(total * fps);
  progress("encode_stitch", 60, { msg: `Stitching ${files.length} chapters (${xfadeName(type)})` });
  await ffmpeg([...inputs, "-filter_complex", filters.join(";"), "-map", `[${type === "cut" || files.length === 1 ? "vout" : lastV}]`, "-map", "[aout]", "-t", total.toFixed(3), "-c:v", "libx264", "-crf", "18", "-maxrate", "6M", "-bufsize", "12M", "-preset", "medium", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-ar", String(SR), "-movflags", "+faststart", outPath], {
    totalFrames,
    timeoutMs: 120000 + total * 2500,
    onProgress: (frac, frame) => progress("encode_stitch", 60 + Math.round(frac * 34), { frame, totalFrames, progress: frac, msg: `Encoding film (${Math.round(frac * 100)}%)` }),
  });
  const poster = path.join(outDir, "poster.jpg");
  await ffmpeg(["-ss", String(Math.min(1, total / 3)), "-i", outPath, "-frames:v", "1", "-q:v", "3", "-vf", "scale=1280:-2", poster], { timeoutMs: 120000 });
  const info = probe(outPath);
  const sizeBytes = fs.statSync(outPath).size;
  log(`stitch: ${files.length} segments -> ${info.duration}s ${width}x${height}@${fps} (${(sizeBytes / 1048576).toFixed(1)} MB) in ${Date.now() - t0} ms`);
  fs.rmSync(work, { recursive: true, force: true });
  return { file: outPath, poster, durationSec: info.duration, sizeBytes, segments: files.length, width, height, fps, ms: Date.now() - t0 };
}

function xfadeName(type) {
  return type === "dip" ? "dip to black" : type === "cut" ? "hard cuts" : "cross-fades";
}
