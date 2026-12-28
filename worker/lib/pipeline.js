/**
 * RenderKit v2 — on-machine pipeline orchestrator.
 *
 *   node lib/pipeline.js render PAYLOAD.json   audio (SuperCollider + Kokoro) -> frames -> ffmpeg -> out/out.mp4
 *   node lib/pipeline.js stitch PAYLOAD.json   chapters -> xfade/acrossfade -> out/out.mp4
 *
 * Contract with the control plane (edge/queue.js):
 *   progress.json  { stage, frame, totalFrames, progress, msg }   polled every few seconds
 *   stats.json     timings + captions (read after success)
 *   out/out.{mp4,mp3,wav}, out/poster.jpg                       published to the release
 *   exit code non-zero on failure (run.sh writes /data/job/exit)
 */
import fs from "node:fs";
import path from "node:path";
import { JOB_DIR, log, hashSeed, writeJson } from "./tools.js";
import { renderAudio, encodeAudioOutput } from "./audio_engine.js";
import { renderVoiceover } from "./tts_kokoro.js";
import { stitchFilm } from "./stitch.js";
import { SCENES } from "./scene_index.js";

const OUT = path.join(JOB_DIR, "out");
const FRAMES = path.join(JOB_DIR, "frames");
const LIB = path.join(path.dirname(new URL(import.meta.url).pathname), "");

function progress(stage, percent, info = {}) {
  try {
    fs.writeFileSync(path.join(JOB_DIR, "progress.json"), JSON.stringify({ stage, at: Date.now(), progress: percent, ...info }));
  } catch {
    /* best effort */
  }
}

function rmrf(p) {
  try {
    fs.rmSync(p, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

async function render(payload) {
  const t0 = Date.now();
  const spec = payload.spec;
  const jobId = payload.jobId || "job";
  if (!spec || !spec.scene) throw new Error("payload.spec is missing");
  spec.seed = Number.isInteger(spec.seed) && spec.seed >= 0 ? spec.seed : hashSeed(`${jobId}:${spec.title}`);
  const output = spec.output || "mp4";
  fs.mkdirSync(OUT, { recursive: true });

  // ---- audio: SuperCollider score and Kokoro voiceover run in parallel
  log(`render: "${spec.title}" ${spec.width}x${spec.height} @${spec.fps}fps ${spec.duration}s scene=${spec.scene.id} quality=${spec.quality.id} music=${spec.audio.music?.style || "-"} sfx=${spec.audio.sfx.length} voice=${!!spec.voiceover}`);
  progress("audio", 8, { msg: "Rendering audio" });
  const voPromise = spec.voiceover ? renderVoiceover({ spec, jobDir: JOB_DIR, progress }) : Promise.resolve(null);
  voPromise.catch(() => {}); // surfaced below through renderAudio / the await
  const audio = await renderAudio({ spec, jobDir: JOB_DIR, vo: voPromise, progress });
  const vo = await voPromise;
  if (vo) log(`render: voiceover ${vo.segments.length} chunks in ${vo.ms} ms via ${vo.engine}`);
  if (output !== "mp4") {
    progress("encode", 86, { msg: `Encoding ${output}` });
    const outPath = path.join(OUT, `out.${output}`);
    await encodeAudioOutput({ mixFile: audio.mixFile, outPath, output, duration: spec.duration });
    const sizeBytes = fs.statSync(outPath).size;
    const totalMs = Date.now() - t0;
    const stats = {
      frames: 0, fps: spec.fps, msPerFrame: 0, captureMs: 0, audioMs: audio.audioMs, voiceMs: vo?.ms || 0, encodeMs: totalMs - audio.audioMs - (vo?.ms || 0), totalMs, pages: 0, pix: 0, cost: 0,
      durationSec: spec.duration, sizeBytes, outputExt: output, width: spec.width, height: spec.height, scene: spec.scene.id, title: spec.title,
      music: spec.audio.music?.style || null, sfx: spec.audio.sfx.length, voiceover: vo ? { chunks: vo.segments.length, engine: vo.engine } : null, captions: [], seed: spec.seed,
    };
    writeJson(path.join(JOB_DIR, "stats.json"), stats);
    log(`render: audio-only done in ${Math.round(totalMs / 1000)} s -> ${outPath} (${sizeBytes} bytes)`);
    return;
  }

  // ---- captions (burned into the page by the caption overlay)
  const { buildCaptions } = await import("./captions.js");
  const { buildScenePage } = await import("./scenes.js");
  const { renderFrames } = await import("./renderer.js");
  const { encodeVideo, writePoster } = await import("./post.js");
  const captions = spec.captions.enabled && vo ? buildCaptions(vo, spec.captions.maxChars, spec.duration) : [];
  const events = [...audio.kicks.map((k) => ({ t: k.t, kind: "kick", amp: k.amp })), ...audio.hits].sort((a, b) => a.t - b.t).slice(0, 4000);
  const ctx = {
    width: spec.width, height: spec.height, fps: spec.fps, duration: spec.duration, aspect: spec.aspect, seed: spec.seed,
    cuts: spec.rhythm?.cutTimes || [], events, voRanges: vo ? vo.segments.map((s) => [s.time, Math.min(spec.duration, s.time + s.dur)]) : [],
    audio: audio.audioEnv, captions, paletteId: spec.scene.params?.palette, hueShift: spec.scene.params?.hueShift || 0, bg: spec.scene.params?.bg || null, hasVoiceover: !!vo, bpm: audio.beats?.bpm || spec.audio.bpm,
    fontsDir: path.join(LIB, "..", "fonts"), jobDir: JOB_DIR, chapters: audio.chords, sections: audio.sections,
  };
  const page = buildScenePage(spec, ctx);

  // ---- frames
  fs.mkdirSync(FRAMES, { recursive: true });
  const lastF = { frame: 0 };
  const frames = await renderFrames({
    spec, page, jobDir: JOB_DIR, framesDir: FRAMES, pages: spec.quality.pages || 1,
    onProgress: (frame, totalFrames, msg) => {
      if (frame === lastF.frame && msg !== "done") return;
      lastF.frame = frame;
      progress("frames", 15 + Math.round((frame / Math.max(1, totalFrames)) * 70), { frame, totalFrames, msg: msg || `Rendering frame ${frame}/${totalFrames}` });
    },
    timeoutMs: 60 * 60 * 1000,
  });
  progress("encode", 86, { msg: "Encoding video" });

  // ---- encode + poster
  const outPath = path.join(OUT, "out.mp4");
  const encodeT = Date.now();
  const enc = await encodeVideo({
    spec, framesDir: FRAMES, audioFile: audio.silent ? null : audio.mixFile, outPath, totalFrames: frames.totalFrames,
    onProgress: (pct, msg) => progress("encode", 86 + Math.round(Math.min(1, pct / 100) * 0.12 * 100), { progress: Math.min(1, pct / 100), msg: msg || `Encoding ${Math.round(pct)}%` }),
  });
  const posterPath = path.join(OUT, "poster.jpg");
  await writePoster({ framesDir: FRAMES, outPath: posterPath, spec, at: Math.min(1, spec.duration / 2) });
  rmrf(FRAMES);
  const sizeBytes = fs.statSync(outPath).size;
  const { packageLargeOutput } = await import("./publish.js");
  const packaged = await packageLargeOutput({ file: outPath, jobDir: JOB_DIR, threshold: Number(process.env.RK_MAX_DIRECT_BYTES) || undefined });
  const totalMs = Date.now() - t0;
  const stats = {
    frames: frames.totalFrames, fps: spec.fps, msPerFrame: frames.msPerFrame, captureMs: frames.captureMs, audioMs: audio.audioMs, voiceMs: vo?.ms || 0,
    encodeMs: Date.now() - encodeT, totalMs, pages: frames.pages, pix: spec.width * spec.height * spec.quality.supersample, cost: SCENES[spec.scene.id]?.cost ?? 1,
    durationSec: Number((frames.totalFrames / spec.fps).toFixed(3)), sizeBytes, outputExt: "mp4", width: spec.width, height: spec.height,
    scene: spec.scene.id, title: spec.title, music: spec.audio.music?.style || null, sfx: spec.audio.sfx.length,
    voiceover: vo ? { chunks: vo.segments.length, engine: vo.engine } : null, captions, seed: spec.seed,
    audioEngine: audio.scan ? "supercollider" : "none", scMs: audio.scMs,
    ...(packaged || {}),
  };
  writeJson(path.join(JOB_DIR, "stats.json"), stats);
  void enc;
  log(`render: done in ${Math.round(totalMs / 1000)} s — ${frames.totalFrames} frames (${frames.msPerFrame} ms/frame, ${frames.pages} pages), encode ${Date.now() - encodeT} ms, ${sizeBytes} bytes`);
}

async function stitch(payload) {
  const t0 = Date.now();
  log(`stitch: "${payload.title}" ${payload.segments?.length || 0} segments`);
  const r = await stitchFilm({ payload, jobDir: JOB_DIR, progress });
  const { packageLargeOutput } = await import("./publish.js");
  const packaged = await packageLargeOutput({ file: r.file, jobDir: JOB_DIR, threshold: Number(process.env.RK_MAX_DIRECT_BYTES) || undefined });
  if (packaged) progress("encode_stitch", 94, { msg: `Packaging ${(r.sizeBytes / 1048576).toFixed(0)} MB: ${packaged.hls.segments.length} HLS segments + ${packaged.parts.length} parts` });
  writeJson(path.join(JOB_DIR, "stats.json"), {
    frames: Math.round(r.durationSec * r.fps), fps: r.fps, msPerFrame: 0, captureMs: 0, audioMs: 0, voiceMs: 0, encodeMs: r.ms, totalMs: Date.now() - t0, pages: 1, pix: r.width * r.height, cost: 0,
    durationSec: Number(r.durationSec.toFixed(3)), sizeBytes: r.sizeBytes, outputExt: "mp4", width: r.width, height: r.height, segments: r.segments, captions: [],
    ...(packaged || {}),
  });
  log(`stitch: done in ${Math.round((Date.now() - t0) / 1000)} s -> ${r.file}`);
}

async function main() {
  const mode = process.argv[2] || "render";
  const payloadPath = process.argv[3] || path.join(JOB_DIR, "payload.json");
  const payload = JSON.parse(fs.readFileSync(payloadPath, "utf8"));
  if (mode === "stitch") return stitch(payload.spec || payload); // FIX: control plane writes { jobId, spec }
  if (mode === "render") return render(payload);
  throw new Error(`unknown mode ${mode}`);
}

main()
  .then(() => {
    progress("done", 100, { msg: "Done" });
    process.exit(0);
  })
  .catch((err) => {
    const msg = String(err?.stack || err).split("\n").filter((l) => !/Qt|WebEngine|resource_bundle|features may|locale_file|Path override|ERROR:resource|directory/.test(l)).join("\n").slice(0, 4000);
    console.error(`\nRK_PIPELINE_ERROR: ${msg}`);
    try {
      fs.writeFileSync(path.join(JOB_DIR, "error.json"), JSON.stringify({ message: String(err?.message || err).slice(0, 1000), at: new Date().toISOString(), mode: process.argv[2] }, null, 2));
      const p = JSON.parse(fs.readFileSync(path.join(JOB_DIR, "progress.json"), "utf8") || "{}");
      fs.writeFileSync(path.join(JOB_DIR, "progress.json"), JSON.stringify({ ...p, msg: `Failed: ${String(err?.message || err).slice(0, 180)}` }));
    } catch {
      /* ignore */
    }
    process.exit(1);
  });
