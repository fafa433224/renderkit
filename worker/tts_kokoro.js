#!/usr/bin/env node
/**
 * RenderKit v1 — Kokoro-82M CPU ONNX Voiceover Synthesis Wrapper
 * Renders `vo_raw.wav`, then applies LeakDC + 80 Hz high-pass filter via FFmpeg
 * before sidechain ducking against SuperCollider BGM/SFX mix.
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

export async function renderVoiceover(payload, outDir) {
  const text = payload.voiceover?.text?.trim();
  if (!text) {
    return null;
  }

  fs.mkdirSync(outDir, { recursive: true });
  const voice = String(payload.voiceover?.voice || "af_heart").replace(/[^a-zA-Z0-9_-]/g, "");
  const rawPath = path.join(outDir, "vo_raw.wav");
  const cleanPath = path.join(outDir, "vo.wav");

  let rendered = false;
  if (fs.existsSync(MODEL_PATH) && fs.existsSync(VOICES_PATH)) {
    try {
      await execFileAsync(
        "kokoro-cli",
        ["--model", MODEL_PATH, "--voices", VOICES_PATH, "--voice", voice, "--text", text, "--out", rawPath],
        { timeout: 120000 }
      );
      rendered = fs.existsSync(rawPath);
    } catch {
      rendered = false;
    }
  }

  if (!rendered) {
    // Load via CJS entry so kokoro-js resolves its bundled voices/*.bin via __dirname
    const { KokoroTTS } = require("kokoro-js");
    const tts = await KokoroTTS.from_pretrained(HF_MODEL_ID, { dtype: "q8", device: "cpu" });
    const audio = await tts.generate(text, { voice });
    await audio.save(rawPath);
  }

  // Stage 4 Voiceover Cleanliness: remove DC drift + gentle 80 Hz high-pass filter
  await execFileAsync("ffmpeg", [
    "-y",
    "-i", rawPath,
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
