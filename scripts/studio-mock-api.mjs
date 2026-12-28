#!/usr/bin/env node
/**
 * RenderKit v2 — Studio mock API (dev tool, zero dependencies).
 *
 * Serves the control-plane REST/MCP surface on http://127.0.0.1:8799 with
 * realistic fixtures built from the REAL catalogs + validator, so the Studio
 * SPA can run and be screenshotted without the backend:
 *
 *   GET  /health                       Health (ok:true)
 *   GET  /api/capabilities             Capabilities from worker/lib catalogs
 *   POST /estimate                     REAL validation (edge/lib/validate.js)
 *   POST /render?wait=0                202 JobRecord; state advances per poll
 *   POST /api/films?wait=0             202 FilmRecord (rendering, chapterJobs)
 *   GET  /films/:id                    FilmRecord (state advances)
 *   GET  /status/:id?wait=25           JobRecord (long-poll up to wait s)
 *   GET  /api/jobs?limit=20            { jobs } mixed states
 *   DELETE /jobs/:id                   cancelled JobRecord
 *   GET  /api/gallery                  { videos, films }
 *   POST /mcp                          JSON-RPC (initialize, tools/list, tools/call, ping)
 *   GET  /openapi.json, /llms.txt     minimal stubs for the Connect links
 *   GET  /samples/*                    playable sample MP4s + posters (Range supported)
 *
 * Samples are downloaded ONCE into /tmp/render/samples (open test videos) and
 * served from memory. Posters / aspect variants are derived with ffmpeg when
 * available. Start: node scripts/studio-mock-api.mjs  (Vite proxies to it).
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateSpec, validateFilm } from "../edge/lib/validate.js";
import { ASPECTS, FPS_VALUES, QUALITY_PRESETS, CAPTION_STYLES, KOKORO_VOICES, FONT_IDS, PALETTE_IDS, OUTPUTS, limits, VERSION } from "../edge/lib/config.js";
import { SCENES, COMMON_SCENE_PARAMS } from "../worker/lib/scene_index.js";
import { SFX_CATALOG, SFX_GROUPS } from "../worker/lib/sfx_catalog.js";
import { MUSIC_STYLES, DRUM_PATTERNS, MODES, LEAD_INSTRUMENTS, BASS_INSTRUMENTS, PAD_INSTRUMENTS } from "../worker/lib/music_styles.js";

const PORT = Number(process.env.STUDIO_MOCK_PORT || 8799);
const HOST = process.env.STUDIO_MOCK_HOST || "127.0.0.1";
const SAMPLE_DIR = process.env.STUDIO_SAMPLES || "/tmp/render/samples";
const ORIGIN = `http://${HOST}:${PORT}`;
const L = limits({});
const now = () => Date.now();
const iso = (ms) => new Date(ms).toISOString();
const hex = (n) => Math.floor(Math.random() * 2 ** 48).toString(16).padStart(12, "0").slice(0, n);

// ---------------------------------------------------------------- samples
const SAMPLES = [
  { name: "bigbuckbunny", url: "https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4", dur: 10, w: 640, h: 360 },
  { name: "jellyfish", url: "https://test-videos.co.uk/vids/jellyfish/mp4/h264/360/Jellyfish_360_10s_1MB.mp4", dur: 10, w: 640, h: 360 },
  { name: "sintel", url: "https://test-videos.co.uk/vids/sintel/mp4/h264/360/Sintel_360_10s_1MB.mp4", dur: 10, w: 640, h: 360 },
];
const DERIVED = [
  { name: "vertical", src: "bigbuckbunny", dur: 8, w: 360, h: 640, vf: "[0:v]scale=360:640:force_original_aspect_ratio=increase,crop=360:640,boxblur=20:2,eq=brightness=-0.1[bg];[0:v]scale=-2:480[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2" },
  { name: "square", src: "jellyfish", dur: 8, w: 540, h: 540, vf: "[0:v]scale=540:540:force_original_aspect_ratio=increase,crop=540:540,boxblur=20:2[bg];[0:v]scale=-2:400[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2" },
  { name: "cinematic", src: "sintel", dur: 6, w: 640, h: 360, vf: "[0:v]scale=640:360[bg];[0:v]scale=-2:240[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2" },
  { name: "portrait4x5", src: "sintel", dur: 7, w: 360, h: 450, vf: "[0:v]scale=360:450:force_original_aspect_ratio=increase,crop=360:450,boxblur=20:2[bg];[0:v]scale=-2:320[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2" },
  { name: "ultrawide", src: "jellyfish", dur: 9, w: 840, h: 360, vf: "[0:v]scale=840:360:force_original_aspect_ratio=increase,crop=840:360" },
];

/** Run ffmpeg quietly; deletes a half-written output when it fails. */
const ffmpeg = (args) => {
  try {
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { stdio: "ignore", timeout: 120000 });
    const out = args[args.length - 1];
    if (r.status !== 0 && typeof out === "string") { try { fs.unlinkSync(out); } catch {} return false; }
    return r.status === 0;
  } catch { return false; }
};
/** A media file is usable when ffprobe parses it (size alone misses corrupt partial files). */
const ffprobeOk = (file) => {
  if (!fs.existsSync(file) || fs.statSync(file).size < 1000) return false;
  try { return spawnSync("ffprobe", ["-v", "error", file], { stdio: "ignore", timeout: 20000 }).status === 0; } catch { return false; }
};
const posterOk = (file) => fs.existsSync(file) && fs.statSync(file).size > 500;

async function download(url, file) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 45000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    return true;
  } catch (e) {
    console.warn(`[mock] download failed ${url}: ${e.message}`);
    try { fs.unlinkSync(file); } catch {}
    return false;
  } finally { clearTimeout(t); }
}

async function ensureSamples() {
  fs.mkdirSync(SAMPLE_DIR, { recursive: true });
  let ok = true;
  for (const s of SAMPLES) {
    const file = path.join(SAMPLE_DIR, `${s.name}.mp4`);
    if (ffprobeOk(file)) continue;
    console.log(`[mock] downloading sample ${s.name}…`);
    ok = (await download(s.url, file)) && ok;
  }
  if (!ok) console.warn("[mock] sample download unavailable; videos/posters may be missing");
  if (!ffprobeOk(path.join(SAMPLE_DIR, "bigbuckbunny.mp4")) || spawnSync("ffmpeg", ["-version"]).status !== 0) return;
  for (const d of DERIVED) {
    const file = path.join(SAMPLE_DIR, `${d.name}.mp4`);
    if (ffprobeOk(file)) continue;
    ffmpeg(["-i", path.join(SAMPLE_DIR, `${d.src}.mp4`), "-filter_complex", d.vf, "-t", String(d.dur), "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-an", "-movflags", "+faststart", file]);
  }
  for (const d of [...SAMPLES, ...DERIVED]) {
    const mp4 = path.join(SAMPLE_DIR, `${d.name}.mp4`);
    if (!ffprobeOk(mp4)) continue;
    for (const [tag, ss, w] of [["poster", 2, 640], ["poster2", 5, 320]]) {
      const out = path.join(SAMPLE_DIR, `${d.name}-${tag}.jpg`);
      if (posterOk(out)) continue;
      ffmpeg(["-ss", String(Math.min(ss, d.dur - 1)), "-i", mp4, "-frames:v", "1", "-update", "1", "-vf", `scale=${w}:-2,format=yuvj420p`, out]);
    }
  }
}

/** name → { mp4:Buffer, posters: {a:Buffer|null,b:Buffer|null}, w, h, dur } */
const MEDIA = new Map();
function loadMedia() {
  for (const d of [...SAMPLES, ...DERIVED]) {
    const mp4 = path.join(SAMPLE_DIR, `${d.name}.mp4`);
    if (!ffprobeOk(mp4)) continue;
    MEDIA.set(d.name, {
      mp4: fs.readFileSync(mp4), bytes: fs.statSync(mp4).size, w: d.w, h: d.h, dur: d.dur,
      poster: readOpt(path.join(SAMPLE_DIR, `${d.name}-poster.jpg`)),
      poster2: readOpt(path.join(SAMPLE_DIR, `${d.name}-poster2.jpg`)),
    });
  }
  if (!MEDIA.size) console.warn("[mock] no sample media loaded — players will be empty");
}
const readOpt = (p) => (fs.existsSync(p) ? fs.readFileSync(p) : null);
const mediaByName = (name) => MEDIA.get(name) || MEDIA.get("bigbuckbunny") || null;
const mediaFor = (aspect) =>
  mediaByName(aspect === "9:16" ? "vertical" : aspect === "1:1" ? "square" : aspect === "4:5" ? "portrait4x5" : aspect === "21:9" ? "ultrawide" : "bigbuckbunny");
const url = (name, kind = "mp4") => `/samples/${name}.${kind}`; // same-origin: served by the Vite dev proxy

// ---------------------------------------------------------------- capabilities
const CAPABILITIES = {
  version: VERSION,
  liveUrl: "https://renderkit.neuronbeyond.workers.dev",
  limits: { maxClipSeconds: L.maxClipSeconds, maxFilmSeconds: L.maxFilmSeconds, maxJobMinutes: L.maxJobMinutes, maxSegments: L.maxSegments, maxBodyBytes: L.maxBodyBytes },
  queue: { active: 1, queued: 2, dailyMachineMinutesUsed: 38.4, dailyMachineMinutesMax: L.dailyMachineMinutes, jobsToday: 9 },
  scenes: SCENES,
  commonSceneParams: COMMON_SCENE_PARAMS,
  sfx: SFX_CATALOG,
  sfxGroups: SFX_GROUPS,
  musicStyles: MUSIC_STYLES,
  drumPatterns: DRUM_PATTERNS,
  modes: Object.keys(MODES),
  voices: KOKORO_VOICES,
  fonts: FONT_IDS,
  palettes: PALETTE_IDS,
  quality: Object.fromEntries(Object.entries(QUALITY_PRESETS).map(([id, q]) => [id, { desc: q.desc }])),
  captionStyles: CAPTION_STYLES,
  aspects: Object.keys(ASPECTS),
  outputs: OUTPUTS,
  runtime: { version: "2.0.0", snapshot: "renderkit-v2", toolchain: { node: "22", chromium: "143", superCollider: "3.13", ffmpeg: "6.1" }, plugins: { "mi-plaits": true, "mi-rings": false, "mi-elements": true } },
  throughput: { samples: 42, msPerPx: 3.0e-8 },
};

// ---------------------------------------------------------------- jobs (time-driven state machine)
const PHASES = [
  { state: "queued", until: 1.5 },
  { state: "creating", until: 3 },
  { state: "provisioning", until: 5.5 },
  { state: "rendering", until: 17, stages: [["machine", 7], ["runtime", 8.5], ["audio", 10.5], ["voice", 12], ["frames", 15.5], ["encode", 17]] },
  { state: "publishing", until: 18.5 },
  { state: "done", until: Infinity },
];
const TERMINAL = new Set(["done", "failed", "timeout", "cancelled"]);
const ACTIVE_QUEUE = ["queued", "creating", "provisioning", "rendering", "publishing"];
const LOOP = 19;
function resetLoop(j) {
  Object.assign(j, { createdAt: iso(now()), startedAt: null, finishedAt: null, elapsedSec: 0, state: "queued", stage: null, progress: 0, queuePosition: 1, result: null, stats: null, runtime: null, error: null });
}

function advance(job) {
  if (!job || TERMINAL.has(job.state) || job.frozen) return job;
  // Looping fixtures restart their lifecycle every LOOP seconds so the list always
  // shows a queued + a rendering job.
  if (job.loop && (now() - Date.parse(job.createdAt)) / 1000 > job.loop) resetLoop(job);
  const el = (now() - Date.parse(job.createdAt)) / 1000;
  const prev = job.state;
  let phase = PHASES.find((p) => el < p.until) || PHASES[PHASES.length - 1];
  job.state = phase.state;
  job.stage = null;
  job.queuePosition = null;
  if (job.state === "queued") job.queuePosition = 1 + Math.floor(el * 2);
  if (job.state === "rendering") {
    const st = phase.stages.find(([, until]) => el < until) || phase.stages[phase.stages.length - 1];
    job.stage = st[0];
    job.progress = Math.min(99, Math.round(((el - 5.5) / (phase.until - 5.5)) * 100));
  } else if (job.state === "publishing") {
    job.stage = "publish";
    job.progress = 99;
  } else if (job.state === "done") {
    job.progress = 100;
    job.finishedAt = job.finishedAt || iso(Date.parse(job.createdAt) + 18.5 * 1000);
    if (prev !== "done") finishJob(job);
  }
  if (job.state !== "queued" && !job.startedAt) job.startedAt = iso(Date.parse(job.createdAt) + 1500);
  job.elapsedSec = Math.round((Date.parse(job.finishedAt || now()) - Date.parse(job.startedAt || job.createdAt)) / 1000);
  return job;
}

function finishJob(job) {
  const spec = job.__spec || {};
  const mediaName = job.__media || mediaNameFor(job.aspect);
  const media = mediaByName(mediaName);
  const frames = Math.max(1, Math.round(job.fps * job.duration));
  const ms = 11 + job.width * job.height * 3.0e-8 * (SCENES[job.scene]?.cost || 1);
  const mediaUrl = (ext) => (ext ? `${url(mediaName).replace(/\.mp4$/, "")}.${ext}` : url(mediaName));
  job.result = {
    videoUrl: mediaUrl(),
    posterUrl: media?.poster ? mediaUrl("jpg").replace(/\.jpg$/, "-poster.jpg") : null,
    bytes: media ? media.bytes : 0,
    durationSec: media ? Math.min(media.dur, job.duration) : job.duration,
    releaseUrl: `https://github.com/fafa433224/renderkit/releases/download/videos-v2/${job.id}.mp4`,
    galleryUrl: `https://fafa433224.github.io/renderkit/?v=${job.id}`,
  };
  if (job.output !== "mp4" || !job.output) job.result.audioUrl = mediaUrl();
  const vo = spec.voiceover ? (typeof spec.voiceover === "string" ? spec.voiceover : spec.voiceover.text) : null;
  job.result.captions = vo ? splitCaptions(String(vo), job.duration) : undefined;
  job.stats = {
    frames, fps: +(frames / (frames * ms / 1000 / 4)).toFixed(1), msPerFrame: +ms.toFixed(1),
    captureMs: Math.round(frames * ms / 4), audioMs: Math.round(18000 + Math.random() * 9000), voiceMs: vo ? Math.round(9000 + vo.length * 90) : 0,
    encodeMs: Math.round((frames / 260) * 1000), totalMs: Math.round((job.elapsedSec || 18) * 1000), pages: 4,
    pix: job.width * job.height, cost: +((job.elapsedSec || 18) / 60).toFixed(2),
  };
  job.runtime = { version: "2.0.0", hash: "9f1c2e7a4b3d6c15", snapshot: "renderkit-v2" };
  job.stage = null;
}
function mediaNameFor(aspect) {
  return (aspect === "9:16" ? "vertical" : aspect === "1:1" ? "square" : aspect === "4:5" ? "portrait4x5" : aspect === "21:9" ? "ultrawide" : "bigbuckbunny");
}
function splitCaptions(text, duration) {
  const words = text.split(/\s+/).filter(Boolean);
  const out = [];
  let i = 0, t = 0.12, per = duration / Math.max(1, words.length);
  while (i < words.length) {
    const chunk = words.slice(i, i + 4).join(" ");
    out.push({ text: chunk, start: +t.toFixed(2), end: +(t + per * 4).toFixed(2) });
    t += per * 4; i += 4;
  }
  return out;
}

const JOBS = new Map();
const job = (o) => Object.assign({
  id: `job_${hex(12)}`, type: "render", state: "queued", stage: null, progress: 0, queuePosition: null,
  createdAt: iso(now()), startedAt: null, finishedAt: null, elapsedSec: 0, title: "Untitled", concept: "Procedural render",
  aspect: "16:9", width: 1280, height: 720, fps: 30, duration: 5, quality: "standard", scene: null, output: "mp4",
  filmId: null, chapter: null, warnings: [], error: null, result: null, stats: null, runtime: null,
}, o);

function seedJobs() {
  const t = now();
  const base = (minutesAgo) => iso(t - minutesAgo * 60000);
  const mk = (id, o, spec) => { const j = job({ id, ...o }); j.__spec = spec || {}; JOBS.set(id, j); return j; };
  const k1 = mk("job_58f72e36620b", { state: "done", progress: 100, createdAt: base(38), startedAt: base(37.6), finishedAt: base(37.1), elapsedSec: 31, title: "Kinetic Type — Launch Teaser", concept: "RenderKit v2 turns a spec into a video: slam-in typography cut to the beat.", aspect: "16:9", width: 1280, height: 720, fps: 30, duration: 8, quality: "standard", scene: "kinetic-type", warnings: ['Voiceover has 71 chars for 8s of video (~5s of speech): it may be cut off. Shorten text or raise duration.', 'No audio specified: the t=0 impact hook is added automatically (add audio.music / audio.sfx / voiceover for a soundtrack).'], __media: "bigbuckbunny" },
    { voiceover: { text: "RenderKit turns code into video. Scenes, music and voice, from one URL." }, audio: { music: "synthwave", sfx: [{ type: "impact", time: 0 }] } });
  k1.frozen = true; finishJob(k1);
  const k2 = mk("job_0217cc73cc01", { state: "done", progress: 100, createdAt: base(95), startedAt: base(94.5), finishedAt: base(93.4), elapsedSec: 67, title: "Liquid Ink — ambient loop", concept: "Organic blobs blending like liquid ink with a soft ambient bed.", aspect: "1:1", width: 720, height: 720, fps: 30, duration: 12, quality: "high", scene: "liquid-blobs", warnings: ["JPEG capture is lossy (draft quality); use standard/high for delivery."], __media: "square" },
    { audio: { music: "ambient" } });
  k2.frozen = true; finishJob(k2);
  const k3 = mk("job_3a9c1d0be7f2", { state: "failed", progress: 62, createdAt: base(142), startedAt: base(141.5), finishedAt: base(139.2), elapsedSec: 143, title: "Neon Wireframe — trailer", concept: "Torus knot wireframe with fog and additive glow.", aspect: "16:9", width: 1920, height: 1080, fps: 60, duration: 20, quality: "high", scene: "neon-wireframe", stage: "frames", __media: "cinematic",
    error: { code: "capture_timeout", message: "Frame capture timed out after 3 attempts at frame 731/1200 (SwiftShader is too slow at 1920x1080@60 2x supersample).", log: captureLog() } },
    { audio: { music: "trailer" } });
  k3.frozen = true;
  const k4 = mk("job_c4d5e6f70a1b", { createdAt: base(0.45), title: "Particle Field — curl flow", concept: "Thousands of particles advected through a curl-noise flow field.", aspect: "9:16", width: 720, height: 1280, fps: 30, duration: 10, quality: "standard", scene: "particle-field", warnings: ["Scene param \"count\" clamped to [100, 5000]."], __media: "vertical", loop: LOOP }, { audio: { music: "dnb", sfx: [{ type: "whoosh", time: 0.4 }] } });
  const k5 = mk("job_d5e6f70a1b2c", { createdAt: base(0.2), title: "Starfield — warp intro", concept: "Hyperspace starfield with nebula backdrop.", aspect: "16:9", width: 1280, height: 720, fps: 30, duration: 6, quality: "draft", scene: "starfield", queuePosition: 2, __media: "bigbuckbunny", loop: LOOP }, { audio: { music: "house" } });
  // stagger the two loops so one is usually queued/provisioning while the other renders
  JOBS.get("job_c4d5e6f70a1b").createdAt = iso(t - 0.3 * LOOP * 1000);
  JOBS.get("job_d5e6f70a1b2c").createdAt = iso(t - 0.62 * LOOP * 1000);
  const k6 = mk("job_e6f70a1b2c3d", { state: "cancelled", progress: 18, createdAt: base(61), startedAt: base(60.5), finishedAt: base(59.1), elapsedSec: 84, title: "Data Story — Q4 metrics", concept: "Bar races and count-up statistics.", aspect: "16:9", width: 1280, height: 720, fps: 30, duration: 30, quality: "standard", scene: "data-story", __media: "bigbuckbunny" }, {});
  k6.frozen = true;
  const k7 = mk("job_f70a1b2c3d4e", { state: "done", progress: 100, createdAt: base(210), startedAt: base(209.4), finishedAt: base(206.1), elapsedSec: 199, title: "Sunset Drive — synthwave", concept: "Striped sun and perspective grid road scrolling to the beat.", aspect: "21:9", width: 1680, height: 720, fps: 30, duration: 15, quality: "standard", scene: "sunset-drive", warnings: [], __media: "ultrawide" }, { audio: { music: "synthwave" } });
  k7.frozen = true; finishJob(k7);
  const k8 = mk("job_0a1b2c3d4e5f", { type: "stitch", state: "done", progress: 100, createdAt: base(12), startedAt: base(11.6), finishedAt: base(10.9), elapsedSec: 42, title: "Product Story (stitch)", concept: "Stitch 4 chapters", aspect: "16:9", width: 1280, height: 720, fps: 30, duration: 48, quality: "standard", scene: null, filmId: "film_7d2e4f6a8c1b", __media: "cinematic" }, {});
  k8.frozen = true; finishJob(k8);
}
function captureLog() {
  return [
    "[run.sh] 1/3 audio_sc.js + tts_kokoro.js",
    "[audio] sclang NRT: 1423 events, 48kHz, 20.0s score → sc_mix.wav (18.4s)",
    "[audio] master chain ok  LUFS -14.0  TP -1.1",
    "[voice] kokoro af_heart: 2 segments, 9.1s → vo.wav (11.2s)",
    "[renderer] chrome 143.0.7499.4 swiftshader webgl=software",
    "[renderer] page 1/4: frame 0 … ok 74ms",
    "[renderer] page 1/4: frame 180 … ok 71ms",
    "[renderer] page 2/4: frame 360 … slow 212ms (budget 190ms)",
    "[renderer] page 2/4: frame 540 … slow 268ms (budget 190ms)",
    "[renderer] page 3/4: frame 731 … TIMEOUT (no frame within 30s, attempt 1)",
    "[renderer] page 3/4: frame 731 … TIMEOUT (no frame within 30s, attempt 2)",
    "[renderer] page 3/4: frame 731 … TIMEOUT (no frame within 30s, attempt 3)",
    "[renderer] FATAL: frame capture timed out after 3 attempts at frame 731/1200",
    "[run.sh] exit 3",
  ].join("\n");
}

const publicJob = (j) => { const { __spec, __media, frozen, loop, ...rest } = j; return rest; };

// ---------------------------------------------------------------- films
const FILMS = new Map();
function seedFilms() {
  const t = now();
  const base = (m) => iso(t - m * 60000);
  const chapter = (title, scene, start, dur, mediaName) => ({ title, jobId: `job_${hex(12)}`, videoUrl: url(mediaName), posterUrl: `${url(mediaName).replace(/\.mp4$/, "-poster.jpg")}`, start, end: +(start + dur).toFixed(2), duration: dur, scene });
  const f1 = {
    id: "film_7d2e4f6a8c1b", state: "done", title: "RenderKit in four chapters", concept: "What it is, how it renders, the audio engine and how agents call it.",
    aspect: "16:9", duration: 48, transition: { type: "fade", duration: 0.5 }, createdAt: base(12), finishedAt: base(10.9),
    chapters: [chapter("What is RenderKit", "kinetic-type", 0, 12, "bigbuckbunny"), chapter("Deterministic capture", "neon-wireframe", 12, 12, "cinematic"), chapter("Procedural audio", "waveform", 24, 12, "jellyfish"), chapter("One URL for agents", "circuit-flow", 36, 12, "sintel")],
    chapterJobs: [chapter("What is RenderKit", "kinetic-type", 0, 12, "bigbuckbunny"), chapter("Deterministic capture", "neon-wireframe", 12, 12, "cinematic"), chapter("Procedural audio", "waveform", 24, 12, "jellyfish"), chapter("One URL for agents", "circuit-flow", 36, 12, "sintel")].map((c) => ({ id: c.jobId, title: c.title, state: "done", progress: 100 })),
    stitchJobId: "job_0a1b2c3d4e5f", result: { videoUrl: url("cinematic"), posterUrl: `${url("cinematic").replace(/\.mp4$/, "-poster.jpg")}`, bytes: 4123976, releaseUrl: `https://github.com/fafa433224/renderkit/releases/download/videos-v2/film_7d2e4f6a8c1b.mp4`, galleryUrl: "https://fafa433224.github.io/renderkit/?f=film_7d2e4f6a8c1b" },
    error: null, warnings: ["segments[1] aspect 16:9 differs from 16:9; the stitch pads/scales it."],
  };
  FILMS.set(f1.id, f1);
  const ch2 = [chapter("Hook", "starfield", 0, 6, "vertical"), chapter("Feature tour", "geo-grid", 6, 9, "vertical"), chapter("Call to action", "kinetic-type", 15, 6, "vertical")];
  const f2 = { id: "film_9c1d2e3f4a5b", state: "rendering", title: "Feature launch — vertical", concept: "Short vertical teaser: hook, feature tour, CTA.", aspect: "9:16", duration: 21, transition: { type: "dip", duration: 0.5 }, createdAt: base(0.3), finishedAt: null, chapters: ch2, chapterJobs: [{ id: ch2[0].jobId, title: "Hook", state: "done", progress: 100 }, { id: ch2[1].jobId, title: "Feature tour", state: "rendering", progress: 47 }, { id: ch2[2].jobId, title: "Call to action", state: "queued", progress: 0 }], stitchJobId: null, result: null, error: null, warnings: [], loop: true };
  f2.createdAt = iso(t - 9000);
  FILMS.set(f2.id, f2);
}
function advanceFilm(f) {
  if (!f) return f;
  const el = () => (now() - Date.parse(f.createdAt)) / 1000;
  if (f.loop && (el() > 42 || f.state === "done" || f.state === "failed")) {
    Object.assign(f, { createdAt: iso(now() - 4000), finishedAt: null, state: "rendering", stitchJobId: null, result: null, error: null });
  }
  if (f.state === "done" || f.state === "failed") return f;
  const e = el();
  f.chapterJobs = f.chapterJobs.map((c, i) => ({ ...c, state: e > 4 + i * 5 ? "done" : e > i * 5 ? "rendering" : "queued", progress: e > 4 + i * 5 ? 100 : e > i * 5 ? Math.min(99, Math.round(((e - i * 5) / 4) * 100)) : 0 }));
  if (e < 20) f.state = "rendering";
  else if (e < 25) { f.state = "stitching"; f.stitchJobId = f.stitchJobId || `job_${hex(12)}`; }
  else { f.state = "done"; f.finishedAt = f.finishedAt || iso(now()); const m = mediaFor(f.aspect); f.result = { videoUrl: url(mediaNameFor(f.aspect)), posterUrl: `${url(mediaNameFor(f.aspect)).replace(/\.mp4$/, "-poster.jpg")}`, bytes: m ? m.bytes : 0, releaseUrl: `https://github.com/fafa433224/renderkit/releases/download/videos-v2/${f.id}.mp4`, galleryUrl: `https://fafa433224.github.io/renderkit/?f=${f.id}` }; f.chapterJobs = f.chapterJobs.map((c) => ({ ...c, state: "done", progress: 100 })); }
  return f;
}
const publicFilm = (f) => { const { loop, ...rest } = f; return rest; };

// ---------------------------------------------------------------- gallery
const GALLERY_VIDEOS = [
  { name: "bigbuckbunny", aspect: "16:9", w: 1280, h: 720, dur: 8, title: "Kinetic Type — Launch Teaser", concept: "Slam-in typography cut to the beat of a synthwave arpeggio.", tags: ["kinetic", "launch", "typography"], scene: "kinetic-type", music: "synthwave", vo: true, days: 0.03, fps: 30, sec: 31 },
  { name: "square", aspect: "1:1", w: 720, h: 720, dur: 12, title: "Liquid Ink — ambient loop", concept: "Organic blobs blending like liquid ink with a soft ambient bed.", tags: ["ambient", "loop", "ink"], scene: "liquid-blobs", music: "ambient", vo: false, days: 0.07, fps: 30, sec: 67 },
  { name: "vertical", aspect: "9:16", w: 720, h: 1280, dur: 10, title: "Particle Field — curl flow", concept: "Particles advected through a curl-noise field, bursting on every kick.", tags: ["particles", "flow", "vertical"], scene: "particle-field", music: "dnb", vo: false, days: 0.6, fps: 30, sec: 22 },
  { name: "cinematic", aspect: "16:9", w: 1280, h: 720, dur: 15, title: "Sunset Drive — synthwave", concept: "Striped sun, ridge mountains and a perspective grid road.", tags: ["synthwave", "retro", "sunset"], scene: "sunset-drive", music: "synthwave", vo: true, days: 1.4, fps: 30, sec: 44 },
  { name: "sintel", aspect: "16:9", w: 1280, h: 720, dur: 9, title: "Topography — ridge lines", concept: "Layered ridge lines and flowing contour fields from 3D value noise.", tags: ["landscape", "lines"], scene: "topography", music: "documentary", vo: false, days: 2.1, fps: 24, sec: 38 },
  { name: "jellyfish", aspect: "16:9", w: 1280, h: 720, dur: 10, title: "Bokeh — dream lights", concept: "Floating bokeh lights with dust motes on a soft gradient.", tags: ["bokeh", "dreamy", "loop"], scene: "bokeh", music: "meditation", vo: false, days: 3.2, fps: 30, sec: 29 },
  { name: "ultrawide", aspect: "21:9", w: 1680, h: 720, dur: 12, title: "Radial Tunnel — rush", concept: "Concentric tunnel with rays and rings pulsing to the kick.", tags: ["tunnel", "hypnotic", "ultrawide"], scene: "radial-tunnel", music: "techno", vo: false, days: 4.8, fps: 30, sec: 51 },
  { name: "portrait4x5", aspect: "4:5", w: 720, h: 900, dur: 8, title: "Typography Card — quote", concept: "An editorial quote card with an elegant mask reveal.", tags: ["quote", "editorial", "portrait"], scene: "typography-card", music: "lofi", vo: true, days: 6.5, fps: 30, sec: 24 },
  { name: "bigbuckbunny", aspect: "16:9", w: 1280, h: 720, dur: 20, title: "Matrix Rain — glyphs", concept: "Glyph rain on a dark terminal backdrop, characters from text.lines.", tags: ["matrix", "terminal"], scene: "matrix-rain", music: "dark_tension", vo: false, days: 9.1, fps: 30, sec: 72 },
  { name: "square", aspect: "1:1", w: 720, h: 720, dur: 14, title: "Orbitals — tiny solar system", concept: "Glowing bodies on elliptical orbits with trails around a central star.", tags: ["space", "orbit"], scene: "orbitals", music: "cinematic", vo: false, days: 12.0, fps: 30, sec: 40 },
  { name: "vertical", aspect: "9:16", w: 720, h: 1280, dur: 6, title: "Starfield — warp intro", concept: "Hyperspace starfield with a soft nebula backdrop.", tags: ["space", "warp", "intro"], scene: "starfield", music: "house", vo: false, days: 15.3, fps: 30, sec: 19 },
  { name: "cinematic", aspect: "16:9", w: 1280, h: 720, dur: 30, title: "Data Story — Q4 metrics", concept: "Bar races and count-up statistics with labels.", tags: ["data", "charts", "business"], scene: "data-story", music: "corporate", vo: true, days: 20.4, fps: 30, sec: 98 },
];
const galleryVideos = () => GALLERY_VIDEOS.map((v, i) => {
  const m = mediaByName(v.name);
  return {
    id: `job_${(0x58f72e36620b + i * 0x9e3779b97f4a).toString(16).padStart(12, "0").slice(0, 12)}`, title: v.title, concept: v.concept, aspect: v.aspect, width: v.w, height: v.h, fps: v.fps, duration: v.dur,
    videoUrl: url(v.name), posterUrl: m?.poster ? `${url(v.name).replace(/\.mp4$/, "-poster.jpg")}` : null, createdAt: iso(now() - v.days * 86400000),
    tags: v.tags, scene: v.scene, musicStyle: v.music, hasVoiceover: v.vo, version: VERSION, renderSeconds: v.sec, ...(m ? { bytes: m.bytes } : {}),
  };
});

// ---------------------------------------------------------------- MCP
const MANUAL = `# RenderKit v2 — Agent Manual\n\nSingle endpoint URL: ${ORIGIN} (production: https://renderkit.neuronbeyond.workers.dev)\n\n## Endpoints\n- POST /mcp   MCP (JSON-RPC): initialize, tools/list, tools/call, ping\n- POST /render REST submission -> 202 JobRecord\n- GET  /status/:id?wait=25   poll (long-poll up to wait s)\n- GET  /api/jobs?limit=20    list jobs\n- GET  /api/gallery          published videos + films\n- GET  /health\n\n## Tools\n${["render_video", "render_film", "render_audio", "get_job", "wait_for_job", "cancel_job", "list_jobs", "list_gallery", "get_capabilities", "get_manual", "estimate_render"].join(", ")}\n\n## Scenes\n${Object.keys(SCENES).map((id) => `${id.padEnd(16)} cost x${SCENES[id].cost}${SCENES[id].webgl ? ", WebGL" : ""}${SCENES[id].text ? `, text: ${SCENES[id].text}` : ""} — ${SCENES[id].desc}`).join("\n")}\n\n## Music styles\n${Object.keys(MUSIC_STYLES).map((id) => `${id.padEnd(13)} bpm ${MUSIC_STYLES[id].bpm}, ${MUSIC_STYLES[id].mode} — ${MUSIC_STYLES[id].desc}`).join("\n")}\n`;
const TOOL_DEFS = [
  { name: "render_video", description: "Render a deterministic code-to-video job (scene presets, GLSL or custom HTML, procedural music/SFX, Kokoro voiceover). Returns a JobRecord (202).", inputSchema: { type: "object", properties: { title: { type: "string" }, scene: { type: "string", description: "Preset id (get_capabilities.scenes), 'custom' or 'glsl'" }, sceneParams: { type: "object" }, shader: { type: "string" }, html: { type: "string" }, css: { type: "string" }, js: { type: "string" }, text: { type: "object" }, aspect: { type: "string", enum: Object.keys(ASPECTS) }, width: { type: "number" }, height: { type: "number" }, fps: { type: "number" }, duration: { type: "number" }, quality: { type: "string", enum: Object.keys(QUALITY_PRESETS) }, audio: { type: "object" }, voiceover: { type: "object" }, captions: {}, post: { type: "object" }, output: { type: "string", enum: OUTPUTS } } } },
  { name: "render_film", description: "Render a multi-chapter film from render specs and/or existing clips; chapters render one by one and are stitched.", inputSchema: { type: "object", required: ["segments"], properties: { title: { type: "string" }, concept: { type: "string" }, transition: {}, defaults: { type: "object" }, segments: { type: "array", items: { type: "object" } } } } },
  { name: "render_audio", description: "Render audio only (output mp3/wav): procedural music + SFX + optional voiceover.", inputSchema: { type: "object", properties: { output: { type: "string", enum: ["mp3", "wav"] }, duration: { type: "number" }, audio: { type: "object" }, voiceover: { type: "object" } } } },
  { name: "get_job", description: "Get a job record by id.", inputSchema: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
  { name: "wait_for_job", description: "Long-poll a job until it reaches a terminal state (max wait seconds).", inputSchema: { type: "object", required: ["id"], properties: { id: { type: "string" }, wait: { type: "number", default: 60, maximum: 170 } } } },
  { name: "cancel_job", description: "Cancel a queued/running job.", inputSchema: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
  { name: "list_jobs", description: "List recent jobs (newest first).", inputSchema: { type: "object", properties: { limit: { type: "number", default: 20 } }, state: { type: "string" } } },
  { name: "list_gallery", description: "Published videos and films.", inputSchema: { type: "object" } },
  { name: "get_capabilities", description: "Scenes (with params), SFX catalog, music styles, voices, palettes, limits and queue state.", inputSchema: { type: "object" } },
  { name: "get_manual", description: "Full agent manual (scenes, music styles, SFX, endpoints).", inputSchema: { type: "object" } },
  { name: "estimate_render", description: "Validate a spec and return warnings + a machine-minutes estimate without rendering.", inputSchema: { type: "object", properties: { spec: { type: "object" } } } },
];
function mcpCall(name, args = {}) {
  switch (name) {
    case "get_capabilities": return CAPABILITIES;
    case "get_manual": return MANUAL;
    case "list_jobs": return { jobs: listJobs(args.limit || 20, args.state).map(publicJob) };
    case "list_gallery": return gallery();
    case "get_job": { const j = advance(JOBS.get(String(args.id))); if (!j) throw { code: -32000, message: `job ${args.id} not found` }; return publicJob(j); }
    case "wait_for_job": { const j = advance(JOBS.get(String(args.id))); if (!j) throw { code: -32000, message: `job ${args.id} not found` }; return publicJob(j); }
    case "cancel_job": { const j = cancel(JOBS.get(String(args.id))); if (!j) throw { code: -32000, message: `job ${args.id} not found` }; return publicJob(j); }
    case "estimate_render": { try { const v = validateSpec(args.spec ?? args, { limits: L }); return { valid: true, warnings: v.warnings, estimate: v.estimate }; } catch (e) { return { valid: false, error: { code: e.code, message: e.message, ...e.extra } }; } }
    case "render_video": { const v = validateSpec(args, { limits: L }); return publicJob(createJob(v, args)); }
    case "render_film": { const v = validateFilm(args, { limits: L }); return publicFilm(createFilm(v)); }
    case "render_audio": { const v = validateSpec({ ...args, output: args.output || "mp3" }, { limits: L }); return publicJob(createJob(v, args)); }
    default: throw { code: -32602, message: `Unknown tool ${name}` };
  }
}
function mcp(body) {
  const id = body?.id ?? null;
  if (!body || typeof body.method !== "string") return { status: 400, body: { jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid Request" } } };
  if (body.method.startsWith("notifications/")) return { status: 202, body: null };
  try {
    let result;
    switch (body.method) {
      case "initialize": result = { protocolVersion: body.params?.protocolVersion || "2025-06-18", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "renderkit", version: VERSION }, instructions: "Call tools/list, then get_capabilities for scenes, SFX and music styles. Poll get_job or use wait_for_job." }; break;
      case "ping": result = {}; break;
      case "tools/list": result = { tools: TOOL_DEFS }; break;
      case "tools/call": { const name = body.params?.name; let text; try { const r = mcpCall(name, body.params?.arguments || {}); text = JSON.stringify(r, null, 2); } catch (e) { return { status: 200, body: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify({ error: e.message || e }) }], isError: true } } }; } result = { content: [{ type: "text", text }], isError: false }; break; }
      case "resources/list": result = { resources: [] }; break;
      case "prompts/list": result = { prompts: [] }; break;
      default: return { status: 200, body: { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${body.method}` } } };
    }
    return { status: 200, body: { jsonrpc: "2.0", id, result } };
  } catch (e) {
    return { status: 200, body: { jsonrpc: "2.0", id, error: { code: -32603, message: e.message } } };
  }
}

// ---------------------------------------------------------------- helpers
function listJobs(limit = 20, state) {
  let jobs = [...JOBS.values()].map(advance);
  if (state) jobs = jobs.filter((j) => j.state === state || (state === "active" && ACTIVE_QUEUE.includes(j.state)) || (state === "terminal" && TERMINAL.has(j.state)));
  jobs.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return jobs.slice(0, Math.max(1, Math.min(100, Number(limit) || 20)));
}
function cancel(j) {
  if (!j || TERMINAL.has(j.state)) return j;
  j.state = "cancelled"; j.stage = null; j.finishedAt = iso(now()); j.frozen = true;
  j.elapsedSec = Math.round((Date.parse(j.finishedAt) - Date.parse(j.startedAt || j.createdAt)) / 1000);
  return j;
}
function jobFromSpec(s, warnings, raw) {
  const j = job({
    title: s.title, concept: s.concept, aspect: s.aspect, width: s.width, height: s.height, fps: s.fps, duration: s.duration,
    quality: typeof s.quality === "string" ? s.quality : s.quality.id, scene: s.scene.id, output: s.output, warnings,
  });
  j.__spec = raw || s;
  JOBS.set(j.id, j);
  return j;
}
const createJob = (v, raw) => jobFromSpec(v.spec, v.warnings, raw);
function createFilm(v) {
  const f = v.film;
  const id = `film_${hex(12)}`;
  let start = 0;
  const overlap = f.transition.type === "cut" ? 0 : f.transition.duration;
  const chapters = f.segments.map((seg, i) => {
    const c = { title: seg.name || `Chapter ${i + 1}`, jobId: null, videoUrl: seg.videoUrl || null, posterUrl: seg.videoUrl ? `${seg.videoUrl.replace(/\.mp4$/, "-poster.jpg")}` : null, start: +start.toFixed(2), end: +(start + seg.duration).toFixed(2), duration: seg.duration, scene: seg.kind === "render" ? seg.spec.scene.id : null };
    start += seg.duration - overlap;
    return c;
  });
  const record = { id, state: "rendering", title: f.title, concept: f.concept, aspect: f.aspect, duration: f.duration, transition: f.transition, chapters, chapterJobs: [], stitchJobId: null, result: null, error: null, createdAt: iso(now()), finishedAt: null, warnings: v.warnings };
  record.chapterJobs = f.segments.map((seg, i) => {
    if (seg.kind === "render") { const j = jobFromSpec(seg.spec, seg.warnings, seg.spec); j.filmId = id; j.chapter = i + 1; j.title = seg.name || seg.spec.title; chapters[i].jobId = j.id; return { id: j.id, title: j.title, state: j.state, progress: j.progress }; }
    return { id: `clip_${hex(6)}`, title: seg.name || `Clip ${i + 1}`, state: "done", progress: 100 };
  });
  FILMS.set(id, record);
  return record;
}
const gallery = () => ({ videos: galleryVideos(), films: [...FILMS.values()].map(advanceFilm).map(publicFilm) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readBody = (req) => new Promise((resolve, reject) => { let size = 0; const chunks = []; req.on("data", (c) => { size += c.length; if (size > L.maxBodyBytes) { reject(Object.assign(new Error("payload too large"), { status: 413 })); req.destroy(); } else chunks.push(c); }); req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8"))); req.on("error", reject); });

// ---------------------------------------------------------------- server
const MIME = { ".mp4": "video/mp4", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".html": "text/html; charset=utf-8" };
const OPENAPI = { openapi: "3.0.3", info: { title: "RenderKit", version: VERSION, description: "Mock OpenAPI stub (dev server)" }, paths: Object.fromEntries([["/health", "get", "Health"], ["/api/capabilities", "get", "Capabilities"], ["/estimate", "post", "Estimate"], ["/render", "post", "Render"], ["/status/{id}", "get", "Status"], ["/api/jobs", "get", "Jobs"], ["/api/films", "post", "Film"], ["/films/{id}", "get", "Film"], ["/api/gallery", "get", "Gallery"], ["/mcp", "post", "MCP"]].map(([p, m, s]) => [p, { [m]: { summary: s, responses: { "200": { description: "OK" } } } }])) };

function serveStatic(req, res, name, ext) {
  const m = MEDIA.get(name);
  const buf = ext === "mp4" ? m?.mp4 : ext === "jpg" ? (name.endsWith("-poster2") ? MEDIA.get(name.replace("-poster2", ""))?.poster2 : MEDIA.get(name.replace("-poster", ""))?.poster) : null;
  if (!buf) { res.writeHead(404, { "Content-Type": "text/plain" }); res.end("not found"); return; }
  const type = MIME[`.${ext}`] || "application/octet-stream";
  const range = req.headers.range;
  if (ext === "mp4" && range) {
    const mm = /bytes=(\d*)-(\d*)/.exec(range);
    const total = buf.length;
    const start = mm && mm[1] ? parseInt(mm[1]) : 0;
    const end = mm && mm[2] ? Math.min(parseInt(mm[2]), total - 1) : total - 1;
    res.writeHead(206, { "Content-Type": type, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${total}`, "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : buf.subarray(start, end + 1));
    return;
  }
  res.writeHead(200, { "Content-Type": type, "Content-Length": buf.length, "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
  res.end(req.method === "HEAD" ? undefined : buf);
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, ORIGIN);
  const p = u.pathname.replace(/\/+$/, "") || "/";
  const q = u.searchParams;
  const send = (status, body, extra = {}) => {
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id", "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS", "Cache-Control": "no-store", ...extra };
    if (body === null || body === undefined) { res.writeHead(status, headers); res.end(); return; }
    if (typeof body === "string") { res.writeHead(status, { ...headers, "Content-Type": "text/plain; charset=utf-8" }); res.end(body); return; }
    res.writeHead(status, { ...headers, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body, null, 2) + "\n");
  };
  const fail = (e) => {
    const status = e.status || 500;
    send(status, { error: { code: e.code || "internal_error", message: e.message || String(e), ...(e.extra || {}) } });
  };
  try {
    if (req.method === "OPTIONS") return send(204, null);
    if (req.method === "GET" && p === "/health") return send(200, { ok: true, version: VERSION, product: "RenderKit", instaboxConfigured: true, githubConfigured: true, queue: { active: listJobs(50, "active").filter((j) => j.state !== "queued").length, queued: listJobs(50, "queued").length }, uptimeHint: "Mock control plane (dev) — in production a Cloudflare Worker with a Durable Object queue", links: { openapi: "/openapi.json", llms: "/llms.txt", gallery: "https://fafa433224.github.io/renderkit/", github: "https://github.com/fafa433224/renderkit", mcp: "/mcp" } });
    if (req.method === "GET" && (p === "/api/capabilities" || p === "/api/capabilities/")) { CAPABILITIES.queue = { active: listJobs(50, "active").filter((j) => j.state !== "queued").length, queued: listJobs(50, "queued").length, dailyMachineMinutesUsed: +(38.4 + listJobs(50).length * 0.7).toFixed(1), dailyMachineMinutesMax: L.dailyMachineMinutes, jobsToday: listJobs(50).length }; return send(200, CAPABILITIES); }
    if (req.method === "GET" && p === "/openapi.json") return send(200, OPENAPI);
    if (req.method === "GET" && (p === "/llms.txt" || p === "/llms-full.txt")) return send(200, MANUAL);
    if (req.method === "GET" && p.startsWith("/samples/")) {
      const file = p.slice("/samples/".length);
      const ext = path.extname(file).slice(1);
      return serveStatic(req, res, file.replace(/\.(mp4|jpg|jpeg)$/, ""), ext === "jpeg" ? "jpg" : ext);
    }
    if (req.method === "POST" && p === "/mcp") {
      const body = JSON.parse((await readBody(req)) || "null");
      const r = mcp(body);
      return send(r.status, r.body, { "Mcp-Session-Id": "mock-session-7d2e4f6a8c1b" });
    }
    if (req.method === "POST" && (p === "/estimate" || p === "/api/estimate")) {
      const raw = JSON.parse(await readBody(req));
      try { const v = validateSpec(raw, { limits: L }); return send(200, { valid: true, warnings: v.warnings, estimate: v.estimate }); } catch (e) { return fail(e); }
    }
    if (req.method === "POST" && (p === "/render" || p === "/render/")) {
      const raw = JSON.parse(await readBody(req));
      let v; try { v = validateSpec(raw, { limits: L }); } catch (e) { return fail(e); }
      const j = createJob(v, raw);
      const wait = Math.min(170, Number(q.get("wait")) || 0);
      if (wait) { const t0 = now(); while (now() - t0 < wait * 1000 && !TERMINAL.has(j.state)) await sleep(500); advance(j); }
      return send(202, publicJob(advance(j)));
    }
    if (req.method === "POST" && (p === "/api/films" || p === "/api/films/")) {
      const raw = JSON.parse(await readBody(req));
      let v; try { v = validateFilm(raw, { limits: L }); } catch (e) { return fail(e); }
      const f = createFilm(v);
      return send(202, publicFilm(f));
    }
    if (req.method === "GET" && /^\/films\/[\w-]+$/.test(p)) {
      const f = FILMS.get(p.split("/").pop());
      if (!f) return send(404, { error: { code: "not_found", message: "film not found" } });
      return send(200, publicFilm(advanceFilm(f)));
    }
    if (req.method === "GET" && (p === "/api/status" || /^\/status(\/[\w-]+)?$/.test(p))) {
      const id = decodeURIComponent(p.split("/").pop() || q.get("id") || "");
      const j = JOBS.get(id);
      if (!j) return send(404, { error: { code: "not_found", message: `job ${id} not found` } });
      const wait = Math.min(25, Number(q.get("wait")) || 0);
      const snap = () => `${j.state}|${j.stage}|${Math.round(j.progress / 5)}`;
      const before = snap(); advance(j);
      if (wait && !TERMINAL.has(j.state)) { const t0 = now(); while (now() - t0 < wait * 1000 && snap() === before && !TERMINAL.has(j.state)) { await sleep(500); advance(j); } }
      return send(200, publicJob(j));
    }
    if (req.method === "GET" && (p === "/api/jobs" || p === "/api/jobs/")) return send(200, { jobs: listJobs(Number(q.get("limit")) || 20, q.get("state") || undefined).map(publicJob) });
    if (req.method === "DELETE" && /^\/(api\/)?jobs\/[\w-]+$/.test(p)) {
      const j = JOBS.get(p.split("/").pop());
      if (!j) return send(404, { error: { code: "not_found", message: "job not found" } });
      if (TERMINAL.has(j.state)) return send(409, { error: { code: "not_cancellable", message: `Job is already ${j.state}.` } });
      return send(200, publicJob(cancel(j)));
    }
    if (req.method === "GET" && (p === "/api/gallery" || p === "/api/gallery/")) return send(200, gallery());
    if (req.method === "POST" && (p === "/api/films")) return send(202, publicFilm(createFilm(validateFilm(JSON.parse(await readBody(req)), { limits: L }))));
    return send(404, { error: { code: "not_found", message: `No route for ${req.method} ${p}` } });
  } catch (e) {
    if (e.status) return fail(e);
    if (e instanceof SyntaxError) return send(400, { error: { code: "invalid_json", message: "Request body is not valid JSON." } });
    console.error("[mock] error", e);
    return fail(e);
  }
});

ensureSamples().then(() => { loadMedia(); seedJobs(); seedFilms(); server.listen(PORT, HOST, () => console.log(`[mock] RenderKit mock API on ${ORIGIN} (samples: ${MEDIA.size} media from ${SAMPLE_DIR})`)); });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { server.close(); process.exit(0); });
