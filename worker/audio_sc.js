#!/usr/bin/env node
/**
 * RenderKit v1 — SuperCollider NRT Score Builder & Runner
 * Compiles `audio.graph`, `timeline`, and optional `audio.scd` into a deterministic
 * Score.recordNRT file and renders 48 kHz / 24-bit stereo WAV on CPU via `sclang`.
 */

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DEFAULT_SYNTH_MAP = {
  impact: "rk_impact",
  kick: "rk_kick",
  snare: "rk_snare",
  hat: "rk_hat",
  whoosh: "rk_whoosh",
  riser: "rk_riser",
  ui_blip: "rk_ui_blip",
  glitch: "rk_glitch",
  sub_bass: "rk_sub_bass",
  reese: "rk_reese",
  piano: "rk_piano",
  string_pluck: "rk_string_pluck",
  fm_bell: "rk_fm_bell",
  pad: "rk_pad",
  granular: "rk_granular",
  elements: "rk_elements",
  spectral_pad: "rk_spectral_pad",
};

function sanitizeSynthName(name) {
  const clean = String(name || "rk_impact").replace(/[^a-zA-Z0-9_]/g, "");
  if (clean.startsWith("rk_")) return clean;
  return DEFAULT_SYNTH_MAP[clean] || "rk_impact";
}

function buildEvents(payload) {
  const duration = Number(payload.duration) || 5;
  const bpm = Number(payload.audio?.bpm) || 120;
  const beatSec = 60 / bpm;
  const events = [];

  if (Array.isArray(payload.timeline)) {
    for (const ev of payload.timeline) {
      events.push({
        time: Math.max(0, Number(ev.time) || 0),
        synth: sanitizeSynthName(ev.synth || ev.type),
        freq: Number(ev.freq) || 58,
        dur: Number(ev.dur) || 0.45,
        amp: Number(ev.intensity ?? ev.amp) || 0.65,
        pan: Number(ev.pan) || 0,
      });
    }
  }

  if (Array.isArray(payload.audio?.graph)) {
    for (const node of payload.audio.graph) {
      events.push({
        time: Math.max(0, Number(node.time ?? node.start) || 0),
        synth: sanitizeSynthName(node.synth || node.type),
        freq: Number(node.freq) || 220,
        dur: Number(node.dur ?? node.duration) || 0.8,
        amp: Number(node.amp ?? node.intensity) || 0.5,
        pan: Number(node.pan) || 0,
      });
    }
  }

  // Enforce t=0 transient if none exists (Viral Audio Hook Contract)
  if (!events.some((e) => e.time <= 0.05)) {
    events.unshift({
      time: 0,
      synth: "rk_impact",
      freq: 58,
      dur: 0.75,
      amp: 0.75,
      pan: 0,
    });
  }

  // Add subtle sub-bass anchor if no bass node exists
  if (!events.some((e) => e.synth === "rk_sub_bass" || e.synth === "rk_reese")) {
    events.push({
      time: 0,
      synth: "rk_sub_bass",
      freq: 48,
      dur: Math.min(duration, beatSec * 4),
      amp: 0.45,
      pan: 0,
    });
  }

  return events.sort((a, b) => a.time - b.time);
}

export async function renderSuperColliderAudio(payload, outDir) {
  const duration = Number(payload.duration) || 5;
  const events = buildEvents(payload);
  const synthLibPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), "synth_library.scd");
  const scoreScriptPath = path.join(outDir, "render_score.scd");
  const wavPath = path.join(outDir, "sc_mix.wav");
  const oscPath = path.join(outDir, "score.osc");

  const scoreRows = [
    `[0.0, [\\s_new, \\rk_master, 1000, 1, 0]]`,
  ];

  events.forEach((ev, idx) => {
    const nodeId = 1001 + idx;
    scoreRows.push(
      `[${ev.time.toFixed(4)}, [\\s_new, \\${ev.synth}, ${nodeId}, 0, 0, \\freq, ${ev.freq.toFixed(2)}, \\dur, ${ev.dur.toFixed(3)}, \\amp, ${ev.amp.toFixed(3)}, \\pan, ${ev.pan.toFixed(2)}]]`
    );
  });

  if (payload.audio?.scd && typeof payload.audio.scd === "string") {
    // Allow raw Score rows appended if safe
    const safeLines = payload.audio.scd
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith("[") && !l.includes("unixCmd") && !l.includes("systemCmd") && !l.includes("Pipe"));
    scoreRows.push(...safeLines);
  }

  scoreRows.push(`[${(duration + 0.5).toFixed(3)}, [\\c_set, 0, 0]]`);

  fs.mkdirSync(outDir, { recursive: true });

  const scd = `(
var score, opts;
try {
  ("${synthLibPath}").load;
  ~rkLoadSynthDefs.value;

  score = Score([
${scoreRows.join(",\n")}
  ]);

  opts = ServerOptions.new
    .numOutputBusChannels_(2)
    .sampleRate_(48000)
    .blockSize_(32);

  score.recordNRT(
    oscFilePath: "${oscPath}",
    outputFilePath: "${wavPath}",
    sampleRate: 48000,
    headerFormat: "WAV",
    sampleFormat: "int24",
    options: opts,
    duration: ${(duration + 0.5).toFixed(3)},
    action: {
      "SC_NRT_DONE".postln;
      0.exit;
    }
  );
} { |err|
  ("SC_NRT_ERROR: " ++ err.errorString).postln;
  1.exit;
};
)
`;

  fs.writeFileSync(scoreScriptPath, scd, "utf8");

  try {
    const { stdout, stderr } = await execFileAsync(
      "bash",
      ["-c", `QT_QPA_PLATFORM=offscreen sclang "${scoreScriptPath}" </dev/null`],
      { timeout: 120000 }
    );
    const logs = `${stdout || ""}\n${stderr || ""}`;
    if (logs.includes("Error: parsing error") || logs.includes("FAILURE IN SERVER") || !logs.includes("SC_NRT_DONE")) {
      throw new Error(`sclang reported NRT failure:\n${logs.slice(-1200)}`);
    }
    if (!fs.existsSync(wavPath) || fs.statSync(wavPath).size < 1024) {
      throw new Error("sclang completed without producing a valid sc_mix.wav");
    }
  } catch (err) {
    // Only use FFmpeg silent fallback if sclang binary itself does not exist (non-snapshot dev)
    if (String(err.message).includes("ENOENT") || String(err.message).includes("not found")) {
      await execFileAsync("ffmpeg", [
        "-y",
        "-f", "lavfi",
        "-i", `anullsrc=channel_layout=stereo:sample_rate=48000`,
        "-t", String(duration),
        "-c:a", "pcm_s24le",
        wavPath,
      ]);
      console.warn("sclang fallback used:", err.message);
    } else {
      throw err;
    }
  }

  return { wavPath, events };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const payloadPath = process.argv[2];
  const outDir = process.argv[3] || "/data/job/out";
  const payload = JSON.parse(fs.readFileSync(payloadPath, "utf8"));
  renderSuperColliderAudio(payload, outDir)
    .then((res) => console.log(JSON.stringify(res)))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
