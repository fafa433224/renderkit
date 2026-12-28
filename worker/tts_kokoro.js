#!/usr/bin/env node
/**
 * RenderKit v1 — Kokoro-82M CPU ONNX Voiceover Synthesis Wrapper
 * Renders `vo_raw.wav`, then applies LeakDC + 80 Hz high-pass filter via FFmpeg
 * before sidechain ducking against SuperCollider BGM/SFX mix.
 */

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const MODEL_PATH = "/data/models/kokoro/kokoro-v1.0.onnx";
const VOICES_PATH = "/data/models/kokoro/voices-v1.0.bin";

export async function renderVoiceover(payload, outDir) {
  const text = payload.voiceover?.text?.trim();
  if (!text) {
    return null;
  }

  const voice = String(payload.voiceover?.voice || "af_heart").replace(/[^a-zA-Z0-9_-]/g, "");
  const rawPath = path.join(outDir, "vo_raw.wav");
  const cleanPath = path.join(outDir, "vo.wav");

  if (fs.existsSync(MODEL_PATH) && fs.existsSync(VOICES_PATH)) {
    // Invoke kokoro.cpp or kokoro-js CLI installed in the snapshot
    try {
      await execFileAsync(
        "kokoro-cli",
        ["--model", MODEL_PATH, "--voices", VOICES_PATH, "--voice", voice, "--text", text, "--out", rawPath],
        { timeout: 120000 }
      );
    } catch {
      // Optional kokoro-js fallback if kokoro-cli binary is named differently
      const { KokoroTTS } = await import("kokoro-js");
      const tts = await KokoroTTS.from_pretrained(MODEL_PATH, { dtype: "fp32", device: "cpu" });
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

  return null;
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
