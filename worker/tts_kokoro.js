#!/usr/bin/env node
/**
 * RenderKit v1 — Kokoro-82M CPU ONNX Voiceover Synthesis Wrapper
 * Supports both short single-pass `voiceover.text`, unlimited-length text via
 * automatic sentence chunking (avoiding Kokoro's 510-token cap), and timed
 * `voiceover.segments` (`[{ time, text, voice? }]`) positioned precisely along
 * the video timeline before FFmpeg highpass + dcshift + sidechaincompress muxing.
 */

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

const MODEL_PATH = "/data/models/kokoro/kokoro-v1.0.onnx";
const VOICES_PATH = "/data/models/kokoro/voices-v1.0.bin";
const HF_MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";

function splitIntoChunks(text, maxChars = 210) {
  const sentences = text
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+/);
  const chunks = [];
  let buf = "";

  for (const s of sentences) {
    if (!s) continue;
    if ((buf + " " + s).trim().length <= maxChars) {
      buf = (buf + " " + s).trim();
    } else {
      if (buf) chunks.push(buf);
      if (s.length <= maxChars) {
        buf = s;
      } else {
        // Split very long sentence on commas or spaces
        const words = s.split(" ");
        let wBuf = "";
        for (const w of words) {
          if ((wBuf + " " + w).trim().length <= maxChars) {
            wBuf = (wBuf + " " + w).trim();
          } else {
            if (wBuf) chunks.push(wBuf);
            wBuf = w;
          }
        }
        buf = wBuf;
      }
    }
  }
  if (buf) chunks.push(buf);
  return chunks;
}

async function synthesizeSegment(tts, text, voice, rawOutPath) {
  const cleanVoice = String(voice || "af_heart").replace(/[^a-zA-Z0-9_-]/g, "");
  if (tts) {
    const audio = await tts.generate(text, { voice: cleanVoice });
    await audio.save(rawOutPath);
    return rawOutPath;
  }
  await execFileAsync(
    "kokoro-cli",
    ["--model", MODEL_PATH, "--voices", VOICES_PATH, "--voice", cleanVoice, "--text", text, "--out", rawOutPath],
    { timeout: 120000 }
  );
  return rawOutPath;
}

export async function renderVoiceover(payload, outDir) {
  const segments = Array.isArray(payload.voiceover?.segments)
    ? payload.voiceover.segments.filter((s) => s && typeof s.text === "string" && s.text.trim())
    : null;
  const text = payload.voiceover?.text?.trim() || "";

  if (!text && (!segments || segments.length === 0)) {
    return null;
  }

  fs.mkdirSync(outDir, { recursive: true });
  const defaultVoice = String(payload.voiceover?.voice || "af_heart").replace(/[^a-zA-Z0-9_-]/g, "");
  const cleanPath = path.join(outDir, "vo.wav");
  const hasCli = fs.existsSync(MODEL_PATH) && fs.existsSync(VOICES_PATH);

  let tts = null;
  if (hasCli) {
    try {
      await execFileAsync("which", ["kokoro-cli"]);
    } catch {
      const { KokoroTTS } = require("kokoro-js");
      tts = await KokoroTTS.from_pretrained(HF_MODEL_ID, { dtype: "q8", device: "cpu" });
    }
  } else {
    const { KokoroTTS } = require("kokoro-js");
    tts = await KokoroTTS.from_pretrained(HF_MODEL_ID, { dtype: "q8", device: "cpu" });
  }

  if (segments && segments.length > 0) {
    // Timed multi-act narration: synthesize each segment (sub-chunking if long) & place at exact timestamps
    const segPaths = [];
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const segVoice = seg.voice || defaultVoice;
      const chunks = splitIntoChunks(seg.text.trim(), 210);
      const chunkFiles = [];
      for (let c = 0; c < chunks.length; c++) {
        const cPath = path.join(outDir, `vo_s${i}_c${c}.wav`);
        await synthesizeSegment(tts, chunks[c], segVoice, cPath);
        chunkFiles.push(cPath);
      }

      const segCombined = path.join(outDir, `vo_seg_${i}.wav`);
      if (chunkFiles.length === 1) {
        fs.renameSync(chunkFiles[0], segCombined);
      } else {
        const inputs = chunkFiles.flatMap((f) => ["-i", f]);
        const filter = `${chunkFiles.map((_, idx) => `[${idx}:a]`).join("")}concat=n=${chunkFiles.length}:v=0:a=1[out]`;
        await execFileAsync("ffmpeg", ["-y", ...inputs, "-filter_complex", filter, "-map", "[out]", segCombined]);
      }
      segPaths.push({ path: segCombined, delayMs: Math.max(0, Math.round((Number(seg.time) || 0) * 1000)) });
    }

    const totalDur = Number(payload.duration) || 5;
    const inputs = segPaths.flatMap((s) => ["-i", s.path]);
    const filters = segPaths.map(
      (s, idx) => `[${idx}:a]aresample=48000,adelay=${s.delayMs}|${s.delayMs}[d${idx}]`
    );
    const mixInputs = segPaths.map((_, idx) => `[d${idx}]`).join("");
    const filterComplex = `${filters.join(";")};${mixInputs}amix=inputs=${segPaths.length}:duration=longest:normalize=0,highpass=f=80,dcshift=shift=0,apad=whole_dur=${totalDur}[aout]`;

    await execFileAsync("ffmpeg", [
      "-y",
      ...inputs,
      "-filter_complex", filterComplex,
      "-map", "[aout]",
      "-t", String(totalDur),
      "-ar", "48000",
      "-ac", "2",
      "-c:a", "pcm_s24le",
      cleanPath,
    ]);
    return cleanPath;
  }

  // Unlimited-length plain text narration via automatic sentence chunking
  const chunks = splitIntoChunks(text, 210);
  const chunkFiles = [];
  for (let i = 0; i < chunks.length; i++) {
    const chunkPath = path.join(outDir, `vo_raw_${i}.wav`);
    await synthesizeSegment(tts, chunks[i], defaultVoice, chunkPath);
    chunkFiles.push(chunkPath);
  }

  const rawJoined = path.join(outDir, "vo_raw.wav");
  if (chunkFiles.length === 1) {
    fs.renameSync(chunkFiles[0], rawJoined);
  } else {
    const inputs = chunkFiles.flatMap((f) => ["-i", f]);
    const filter = `${chunkFiles.map((_, idx) => `[${idx}:a]`).join("")}concat=n=${chunkFiles.length}:v=0:a=1[out]`;
    await execFileAsync("ffmpeg", ["-y", ...inputs, "-filter_complex", filter, "-map", "[out]", rawJoined]);
  }

  // Stage 4 Voiceover Cleanliness: remove DC drift + gentle 80 Hz high-pass filter
  await execFileAsync("ffmpeg", [
    "-y",
    "-i", rawJoined,
    "-af", "highpass=f=80,dcshift=shift=0",
    "-ar", "48000",
    "-ac", "2",
    "-c:a", "pcm_s24le",
    cleanPath,
  ]);
  return cleanPath;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const payloadPath = process.argv[2];
  const outDir = process.argv[3] || "/data/job/out";
  const payload = JSON.parse(fs.readFileSync(payloadPath, "utf8"));
  renderVoiceover(payload, outDir)
    .then((res) => console.log(JSON.stringify({ voPath: res })))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
