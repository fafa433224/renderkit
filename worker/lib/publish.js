/**
 * RenderKit v2 — packaging for large outputs.
 *
 * Cloudflare moves at most 100 MiB per request (in or out of a Worker or Durable Object), so a rendered
 * file above `threshold` bytes cannot be published as one asset. Such an output is published as
 *   • an HLS stream: MPEG-TS segments cut from the MP4 with `-c copy` (no re-encode, cut at keyframes),
 *     served through the Worker with a generated playlist, so the gallery and Studio play long films
 *     seamlessly with seeking;
 *   • exact byte parts (`cat part_* > film.mp4` gives back the original file, byte for byte).
 *
 *   packageLargeOutput({ file, jobDir, threshold, hlsSeconds }) → null | { hls, parts }
 *   stats.json carries both lists (relative to /data/job/out) for the control plane to upload.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tools, log } from "./tools.js";

const MIB = 1024 * 1024;
const PART_BYTES = 90 * MIB; // under the 100 MiB request cap, with the ranged-chunk path above 16 MiB

function ffmpeg(args, timeoutMs = 600000) {
  return new Promise((resolve, reject) => {
    const child = spawn(tools.ffmpeg(), ["-hide_banner", "-nostats", "-loglevel", "error", "-y", ...args], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`ffmpeg timed out: ${err.slice(-300)}`));
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exit ${code}: ${err.split("\n").slice(-3).join(" ").slice(0, 400)}`));
    });
  });
}

/** Copy bytes [start, end) of a file into another file, sequentially (no large buffers). */
function copyRange(src, dest, start, end) {
  return new Promise((resolve, reject) => {
    const r = fs.createReadStream(src, { start, end: end - 1, highWaterMark: 4 * MIB });
    const w = fs.createWriteStream(dest);
    r.on("error", reject);
    w.on("error", reject);
    w.on("finish", resolve);
    r.pipe(w);
  });
}

/** #EXTINF durations in playlist order from an HLS playlist. */
export function parseHlsDurations(playlist) {
  const out = [];
  let pending = null;
  for (const line of String(playlist).split("\n")) {
    const m = /^#EXTINF:([\d.]+)/.exec(line.trim());
    if (m) pending = Number(m[1]);
    else if (pending !== null && line.trim() && !line.trim().startsWith("#")) {
      out.push({ duration: Math.round(pending * 1000) / 1000, file: line.trim() });
      pending = null;
    }
  }
  return out;
}

export async function packageLargeOutput({ file, jobDir, threshold = 95 * MIB, hlsSeconds = 20 }) {
  if (!file || !/\.mp4$/i.test(file) || !fs.existsSync(file)) return null;
  const size = fs.statSync(file).size;
  if (size <= threshold) return null;
  const t0 = Date.now();
  const dir = path.join(jobDir, "out", "stream");
  fs.mkdirSync(dir, { recursive: true });
  // ---- HLS (stream copy)
  await ffmpeg(["-i", file, "-c", "copy", "-f", "hls", "-hls_time", String(hlsSeconds), "-hls_playlist_type", "vod", "-hls_flags", "independent_segments", "-hls_segment_filename", path.join(dir, "seg_%03d.ts"), path.join(dir, "index.m3u8")]);
  const playlist = fs.readFileSync(path.join(dir, "index.m3u8"), "utf8");
  const hls = {
    playlist: "stream/index.m3u8",
    targetDuration: Math.ceil(Number((/#EXT-X-TARGETDURATION:(\d+)/.exec(playlist) || [])[1]) || hlsSeconds),
    segments: parseHlsDurations(playlist).map((s) => ({ file: `stream/${path.basename(s.file)}`, duration: s.duration, bytes: fs.statSync(path.join(dir, path.basename(s.file))).size })),
  };
  // ---- exact byte parts
  const parts = [];
  let n = 0;
  for (let offset = 0; offset < size; offset += PART_BYTES, n++) {
    const name = `stream/part_${String(n).padStart(2, "0")}.bin`;
    const end = Math.min(size, offset + PART_BYTES);
    await copyRange(file, path.join(jobDir, "out", name), offset, end);
    parts.push({ file: name, bytes: end - offset });
  }
  log(`publish: ${(size / MIB).toFixed(0)} MB exceeds the ${Math.round(threshold / MIB)} MB single-asset cap → HLS (${hls.segments.length} segments) + ${parts.length} byte parts in ${Date.now() - t0} ms`);
  return { hls, parts };
}
