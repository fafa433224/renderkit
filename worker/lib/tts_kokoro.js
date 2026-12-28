/**
 * RenderKit v2 — Kokoro-82M (CPU, ONNX) voiceover synthesis.
 *
 *   renderVoiceover({ spec, jobDir, progress }) -> { file, segments, ms, engine } | null
 *
 * `segments` = [{ time, dur, text }] — one entry per spoken chunk with its exact
 * start/length — which drives caption timing and the visual voiceover ranges.
 *
 * Engines, in order of preference:
 *   1. kokoro-cli (if on PATH) with snapshot models in /data/models/kokoro (no download)
 *   2. kokoro-js (bundled dependency): snapshot models if present, else Hugging Face download
 * If the narration would run past the clip length, every chunk is sped up (ffmpeg atempo,
 * max 1.5x) so nothing is cut off. Chunks are synthesised at natural speed.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileExists, log, tools, RUNTIME_DIR, hashSeed } from "./tools.js";

const HF_MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";
const MODEL_DIRS = ["/data/models/kokoro", "/data/renderkit/kokoro", "/opt/kokoro"];
const SR = 48000;
const CHUNK_GAP = 0.18;
const require = createRequire(path.join(RUNTIME_DIR, "package.json"));

function cleanText(t) {
  return String(t || "").replace(/\s+/g, " ").trim();
}

/** Sentence-ish chunks of at most maxChars (Kokoro's 510-token cap; caption-sized cues). */
export function splitIntoChunks(text, maxChars = 160) {
  const sentences = cleanText(text).split(/(?<=[.!?…])\s+/).filter(Boolean);
  const chunks = [];
  const emit = (s) => {
    if (s.trim()) chunks.push(s.trim());
  };
  const pieces = (unit) => {
    // long unit: break on commas / semicolons, then on words
    const out = [];
    let buf = "";
    for (const part of unit.split(/(?<=[,;:])\s+/)) {
      if ((buf + " " + part).trim().length <= maxChars) {
        buf = (buf + " " + part).trim();
        continue;
      }
      if (buf) out.push(buf);
      buf = "";
      if (part.length <= maxChars) {
        buf = part;
        continue;
      }
      let wbuf = "";
      for (const word of part.split(" ")) {
        if ((wbuf + " " + word).trim().length <= maxChars) wbuf = (wbuf + " " + word).trim();
        else {
          if (wbuf) out.push(wbuf);
          wbuf = word;
        }
      }
      buf = wbuf;
    }
    if (buf) out.push(buf);
    return out;
  };
  let buf = "";
  for (const sentence of sentences) {
    if ((buf + " " + sentence).trim().length <= maxChars) {
      buf = (buf + " " + sentence).trim();
      continue;
    }
    if (buf) emit(buf);
    buf = "";
    if (sentence.length <= maxChars) buf = sentence;
    else pieces(sentence).forEach(emit);
  }
  if (buf) emit(buf);
  return chunks;
}

/** Duration in seconds from a RIFF/WAVE header (any bit depth). */
export function wavDuration(file) {
  try {
    const fd = fs.openSync(file, "r");
    const header = Buffer.alloc(256);
    fs.readSync(fd, header, 0, 256, 0);
    fs.closeSync(fd);
    if (header.toString("ascii", 0, 4) !== "RIFF") return null;
    const byteRate = header.readUInt32LE(28);
    const dataAt = header.indexOf("data");
    const dataStart = dataAt >= 0 ? dataAt + 8 : 44;
    return Math.max(0, (fs.statSync(file).size - dataStart) / byteRate);
  } catch {
    return null;
  }
}

function ff(outFile, args, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const child = spawn(tools.ffmpeg(), ["-hide_banner", "-nostats", "-loglevel", "error", "-y", ...args], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`ffmpeg timed out: ${err.slice(-400)}`));
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg failed (${code}): ${err.slice(-600)}`));
    });
  });
}

async function loadEngine() {
  const cli = spawnSync("which", ["kokoro-cli"]).status === 0 ? "kokoro-cli" : null;
  const modelDir = MODEL_DIRS.find((d) => fileExists(path.join(d, "kokoro-v1.0.onnx")) && fileExists(path.join(d, "voices-v1.0.bin")));
  if (cli && modelDir) {
    return {
      name: "kokoro-cli (snapshot models)",
      synth: async (text, voice, out) => {
        const r = spawnSync(cli, ["--model", path.join(modelDir, "kokoro-v1.0.onnx"), "--voices", path.join(modelDir, "voices-v1.0.bin"), "--voice", voice, "--text", text, "--out", out], { encoding: "utf8", timeout: 180000 });
        if (r.status !== 0 || !fileExists(out)) throw new Error(`kokoro-cli failed: ${(r.stderr || r.stdout || "").slice(-300)}`);
      },
    };
  }
  const { KokoroTTS } = require("kokoro-js");
  let tts = null;
  let lastErr = null;
  for (let attempt = 1; attempt <= 3 && !tts; attempt++) {
    try {
      tts = await KokoroTTS.from_pretrained(HF_MODEL_ID, { dtype: "q8", device: "cpu" });
    } catch (err) {
      lastErr = err;
      log(`tts: model load attempt ${attempt} failed: ${String(err.message).slice(0, 200)}`);
      if (attempt < 3) await new Promise((r) => setTimeout(r, 5000 * attempt));
    }
  }
  if (!tts) throw new Error(`Kokoro voice model could not be loaded (${String(lastErr?.message || lastErr).slice(0, 200)}). The render machine may be rate-limited or offline; retry the job, or remove "voiceover".`);
  return {
    name: "kokoro-js (Hugging Face download)",
    synth: async (text, voice, out) => {
      const audio = await tts.generate(text, { voice });
      await audio.save(out);
    },
  };
}

/**
 * Main entry. Returns null when the spec has no voiceover.
 */
export async function renderVoiceover({ spec, jobDir, progress = () => {} }) {
  const vo = spec.voiceover;
  if (!vo) return null;
  const t0 = Date.now();
  const work = path.join(jobDir, "tts");
  const cache = path.join(work, "cache");
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(cache, { recursive: true });
  const defaultVoice = vo.voice || "af_heart";
  const groups = vo.segments
    ? vo.segments.map((s) => ({ at: s.time, gap: s.gap ?? 0.25, voice: s.voice || defaultVoice, chunks: splitIntoChunks(s.text, 160) }))
    : [{ at: vo.leadIn || 0.12, gap: vo.gap ?? 0.25, voice: defaultVoice, chunks: splitIntoChunks(vo.text, 160) }];
  const total = groups.reduce((n, g) => n + g.chunks.length, 0);
  if (!total) return null;
  progress("voice", 12, { msg: `Loading Kokoro voice model (${total} chunks)` });
  const engine = await loadEngine();
  // 1. synthesise every distinct chunk once (dedupe repeated lines)
  const files = new Map();
  let done = 0;
  for (const g of groups) {
    for (const text of g.chunks) {
      const key = `${g.voice}|${text}`;
      if (files.has(key)) continue;
      const file = path.join(cache, `${hashSeed(key).toString(16)}.wav`);
      if (!fileExists(file)) await engine.synth(text, g.voice, file);
      files.set(key, { file, dur: wavDuration(file) ?? text.length * 0.07 });
      done++;
      progress("voice", 12 + Math.round((done / total) * 2), { msg: `Voiceover ${done}/${total}` });
    }
  }
  // 2. lay out the timeline (segments never overlap), optionally sped up to fit the clip
  const layout = (f) => {
    const rows = [];
    let cursor = -1;
    groups.forEach((g, gi) => {
      let t = gi === 0 ? g.at : Math.max(g.at, cursor + 0.05);
      if (gi > 0 && g.at < cursor + 0.05) log(`tts: segment ${gi + 1} moved to ${t.toFixed(2)}s (previous narration still running)`);
      for (const text of g.chunks) {
        const c = files.get(`${g.voice}|${text}`);
        const dur = c.dur / f;
        rows.push({ time: t, dur, text, file: c.file });
        t += dur + CHUNK_GAP / f;
      }
      cursor = t + (g.gap ?? 0.25) / f - CHUNK_GAP / f;
    });
    return rows;
  };
  let speed = 1;
  let rows = layout(1);
  const lastEnd = () => {
    const l = rows[rows.length - 1];
    return l ? l.time + l.dur : 0;
  };
  if (lastEnd() > spec.duration - 0.05) {
    speed = Math.min(1.5, lastEnd() / Math.max(0.5, spec.duration - 0.1));
    log(`tts: narration runs ${lastEnd().toFixed(1)}s for a ${spec.duration}s clip; speeding up by ${speed.toFixed(2)}x`);
    rows = layout(speed);
  }
  // 3. assemble: every chunk padded with silence to the next start, then concatenated
  const inputs = [];
  const filters = [];
  const labels = [];
  let idx = 0;
  if (rows[0].time > 0.01) {
    inputs.push("-f", "lavfi", "-t", (rows[0].time - 0.005).toFixed(4), "-i", `anullsrc=r=${SR}:cl=mono`);
    filters.push(`[${idx}:a]anull[l0]`);
    labels.push("[l0]");
    idx++;
  }
  rows.forEach((r, i) => {
    inputs.push("-i", r.file);
    const next = rows[i + 1] ? rows[i + 1].time : spec.duration;
    const slot = Math.max(r.dur, next - r.time);
    filters.push(`[${idx}:a]aresample=${SR},aformat=sample_fmts=s16:channel_layouts=mono${speed !== 1 ? `,atempo=${speed.toFixed(4)}` : ""},apad=whole_dur=${slot.toFixed(4)}[l${idx}]`);
    labels.push(`[l${idx}]`);
    idx++;
  });
  filters.push(`${labels.join("")}concat=n=${labels.length}:v=0:a=1[voice]`);
  filters.push("[voice]highpass=f=85,acompressor=threshold=-18dB:ratio=2:attack=8:release=140:makeup=2,loudnorm=I=-16:TP=-2:LRA=9,aresample=48000[out]");
  const outFile = path.join(work, "vo.wav");
  progress("voice", 14, { msg: "Assembling voiceover" });
  await ff(outFile, [...inputs, "-filter_complex", filters.join(";"), "-map", "[out]", "-t", String(spec.duration), "-ar", String(SR), "-ac", "2", "-c:a", "pcm_s24le", outFile], 180000);
  fs.rmSync(cache, { recursive: true, force: true });
  const segments = rows.map((r) => ({ time: Math.round(r.time * 1000) / 1000, dur: Math.round(Math.min(r.dur, spec.duration - r.time) * 1000) / 1000, text: r.text }));
  log(`tts: ${rows.length} chunks via ${engine.name}, speed ${speed.toFixed(2)}x, last word at ${lastEnd().toFixed(1)}s`);
  return { file: outFile, segments, ms: Date.now() - t0, engine: engine.name };
}
