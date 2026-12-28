#!/usr/bin/env node
/**
 * RenderKit gallery fixtures — regenerates everything under test/fixtures/gallery:
 *
 *   media/*.mp4   small playable clips in every supported aspect (and one audio-only mp3)
 *   posters/*.jpg  one frame per clip, used as posterUrl
 *   videos.json    15 VideoEntry samples (v1-minimal + v2 with posters/tags/scenes)
 *   films.json     3 FilmRecord samples with 4-6 chapters each
 *
 *   node test/fixtures/gallery/make.mjs        (needs ffmpeg + ffprobe on PATH)
 *
 * The three 10-second Blender open-movie samples (Big Buck Bunny, Jellyfish, Sintel,
 * CC-BY Blender Foundation) are downloaded from test-videos.co.uk; every other clip is
 * synthesized with ffmpeg lavfi so no real RenderKit output is needed.
 *
 * Manifest media/poster URLs are relative (./_fixtures/...), matching the layout that
 * preview.sh builds. Durations, chapter start/end and the stitched films are all
 * derived from the generated files so the manifests can never drift from the media.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MEDIA = join(HERE, "media");
const POSTERS = join(HERE, "posters");
const CACHE = join(tmpdir(), "renderkit-gallery-samples");

const ff = (args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { stdio: ["ignore", "inherit", "inherit"] });
const ffprobe = (args) => execFileSync("ffprobe", ["-v", "error", ...args]).toString().trim();
const round3 = (n) => Math.round(n * 1000) / 1000;
const durationOf = (file) => round3(Number(ffprobe(["-select_streams", "v:0", "-show_entries", "stream=duration", "-of", "csv=p=0", file])));
const aspectOf = (w, h) =>
  Object.entries({ "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1, "4:5": 4 / 5, "21:9": 21 / 9 })
    .find(([, r]) => Math.abs(w / h - r) < 0.02)?.[0] ?? "16:9";

mkdirSync(MEDIA, { recursive: true });
mkdirSync(POSTERS, { recursive: true });

/* ---- 1. public samples (cached in the OS temp dir, never written raw into the repo) ---- */
const SAMPLES = {
  bbb: "https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4",
  jellyfish: "https://test-videos.co.uk/vids/jellyfish/mp4/h264/360/Jellyfish_360_10s_1MB.mp4",
  sintel: "https://test-videos.co.uk/vids/sintel/mp4/h264/360/Sintel_360_10s_1MB.mp4",
};
mkdirSync(CACHE, { recursive: true });
async function sample(name) {
  const file = join(CACHE, `${name}.mp4`);
  if (!existsSync(file)) {
    const res = await fetch(SAMPLES[name]);
    if (!res.ok) throw new Error(`${SAMPLES[name]} → HTTP ${res.status}`);
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    console.log(`downloaded ${name}.mp4 (${res.headers.get("content-length")} bytes)`);
  }
  return file;
}

/* ---- 2. clips: every entry has an id, size, length and a source ---- */
const GRAD = (s, c0, c1, c2, type, speed) => `gradients=s=${s}:c0=${c0}:c1=${c1}:c2=${c2}:type=${type}:speed=${speed}`;
const clips = [
  // 16:9 landscape, 640x360
  { id: "land-01", w: 640, h: 360, sec: 10, file: "bbb" },
  { id: "land-02", w: 640, h: 360, sec: 6, file: "jellyfish", seek: 2 },
  { id: "land-03", w: 640, h: 360, sec: 6, file: "sintel", seek: 1.5 },
  { id: "land-04", w: 640, h: 360, sec: 6, lavfi: GRAD("640x360", "0x1b0f3a", "0xf2b705", "0x8b5cf6", "radial", "0.03"), vf: "vignette=PI/4" },
  { id: "land-05", w: 640, h: 360, sec: 6, lavfi: GRAD("640x360", "0x0b1020", "0x8b5cf6", "0x22d3ee", "spiral", "0.04") },
  { id: "land-06", w: 640, h: 360, sec: 6, lavfi: "mandelbrot=s=640x360:maxiter=200:end_scale=0.02", vf: "eq=saturation=0.35:contrast=0.9:brightness=-0.08,vignette=PI/4" },
  { id: "land-07", w: 640, h: 360, sec: 3, lavfi: "testsrc2=s=640x360" },
  // 9:16 portrait, 360x640
  { id: "port-01", w: 360, h: 640, sec: 8, lavfi: GRAD("360x640", "0x0b0b12", "0x8b5cf6", "0x1e1b4b", "linear", "0.03") },
  { id: "port-02", w: 360, h: 640, sec: 6, lavfi: GRAD("360x640", "0x0b1020", "0x8b5cf6", "0x22d3ee", "spiral", "0.05") },
  { id: "port-03", w: 360, h: 640, sec: 6, lavfi: GRAD("360x640", "0x050505", "0xf472b6", "0x8b5cf6", "radial", "0.04") },
  { id: "port-04", w: 360, h: 640, sec: 6, lavfi: GRAD("360x640", "0x111827", "0x22d3ee", "0x8b5cf6", "circular", "0.04") },
  // 1:1 square, 480x480
  { id: "sq-01", w: 480, h: 480, sec: 6, lavfi: GRAD("480x480", "0x050505", "0xfb923c", "0xf2b705", "circular", "0.04") },
  { id: "sq-02", w: 480, h: 480, sec: 4, lavfi: GRAD("480x480", "0x0b1020", "0x8b5cf6", "0xf2b705", "radial", "0.06") },
  { id: "sq-03", w: 480, h: 480, sec: 4, lavfi: GRAD("480x480", "0x052e16", "0x22d3ee", "0x4ade80", "spiral", "0.05") },
  { id: "sq-04", w: 480, h: 480, sec: 4, lavfi: GRAD("480x480", "0x111827", "0x8b5cf6", "0x22d3ee", "linear", "0.05"), vf: "vignette=PI/4" },
  { id: "sq-05", w: 480, h: 480, sec: 4, lavfi: GRAD("480x480", "0x050505", "0xf2b705", "0xfb923c", "circular", "0.07") },
  // 4:5, 360x450
  { id: "ff-01", w: 360, h: 450, sec: 6, lavfi: GRAD("360x450", "0x0b0b12", "0x8b5cf6", "0xf472b6", "linear", "0.04") },
  { id: "ff-02", w: 360, h: 450, sec: 6, lavfi: GRAD("360x450", "0x111827", "0xf2b705", "0xfb923c", "radial", "0.04"), vf: "vignette=PI/4" },
  // 21:9, 840x360
  { id: "uw-01", w: 840, h: 360, sec: 6, lavfi: GRAD("840x360", "0x0b1020", "0xfb923c", "0xf2b705", "linear", "0.04"), vf: "vignette=PI/4" },
];
const clipById = (id) => clips.find((c) => c.id === id);
const media = (name) => `./_fixtures/media/${name}`;
const poster = (id) => `./_fixtures/posters/${id}.jpg`;

const X264 = ["-an", "-c:v", "libx264", "-preset", "slow", "-crf", "30", "-pix_fmt", "yuv420p", "-movflags", "+faststart"];

for (const c of clips) {
  const out = join(MEDIA, `${c.id}.mp4`);
  if (c.file) {
    const src = await sample(c.file);
    ff(["-ss", String(c.seek ?? 0), "-i", src, "-t", String(c.sec), "-vf", "scale=640:360,fps=24,format=yuv420p", ...X264, out]);
  } else {
    ff(["-f", "lavfi", "-i", c.lavfi, "-t", String(c.sec), "-r", "24", "-vf", `scale=${c.w}:${c.h},format=yuv420p${c.vf ? `,${c.vf}` : ""}`, ...X264, out]);
  }
  c.duration = durationOf(out);
  ff(["-ss", "1", "-i", out, "-frames:v", "1", "-q:v", "5", join(POSTERS, `${c.id}.jpg`)]);
  console.log(`${c.id}.mp4  ${c.w}x${c.h}  ${c.duration}s  ${(statSync(out).size / 1024).toFixed(0)} KB`);
}

// audio-only sample (mp3), used for the "Audio-only" filter chip
ff(["-f", "lavfi", "-i", "sine=frequency=196:duration=6", "-f", "lavfi", "-i", "sine=frequency=294:duration=6",
  "-filter_complex", "[0][1]amix=inputs=2:duration=first,afade=t=in:d=1,afade=t=out:st=5:d=1",
  "-c:a", "libmp3lame", "-b:a", "96k", join(MEDIA, "audio-01.mp3")]);
const AUDIO_SEC = 6;

/* ---- 3. stitched films (plain cuts, so chapter boundaries are exact) ---- */
function film(id, chapterIds) {
  const inputs = [], labels = [];
  chapterIds.forEach((c, i) => {
    inputs.push("-i", join(MEDIA, `${c}.mp4`));
    labels.push(`[${i}:v]setsar=1[v${i}]`);
  });
  const streams = chapterIds.map((_, i) => `[v${i}]`).join("");
  ff([...inputs, "-filter_complex", `${labels.join(";")};${streams}concat=n=${chapterIds.length}:v=1:a=0[v]`, "-map", "[v]", ...X264, join(MEDIA, `${id}.mp4`)]);
  ff(["-ss", "3", "-i", join(MEDIA, `${id}.mp4`), "-frames:v", "1", "-q:v", "5", join(POSTERS, `${id}.jpg`)]);
  let t = 0;
  const list = chapterIds.map((cid, i) => {
    const duration = clipById(cid).duration;
    const ch = { id: cid, index: i + 1, start: round3(t), end: round3(t + duration), duration };
    t += duration;
    return ch;
  });
  return { id, duration: round3(t), bytes: statSync(join(MEDIA, `${id}.mp4`)).size, chapters: list };
}

const showreel = film("film-showreel", ["land-01", "land-02", "land-03", "land-06", "land-05", "land-04"]);
const vertical = film("film-vertical", ["port-01", "port-02", "port-03", "port-04"]);
const loops = film("film-loops", ["sq-01", "sq-04", "sq-02", "sq-03", "sq-05"]);

/* ---- 4. manifests (newest first) ---- */
const RELEASE = "https://github.com/fafa433224/renderkit/releases";
const ids = {
  land01: "job_4b1d0a9e2c7f", land07: "job_9f3e21b4d08a", port02: "job_1c8a5e7d3b21", sq01: "job_7d2f9b4c6e10",
  land02: "job_e5a0c3d8f142", ff01: "job_3b9e6f2a7d04", land04: "job_a1f7c4e2b935", land03: "job_c0d8e6b4a271",
  port03: "job_5e2a9f1c8d63", uw01: "job_8c4b1d7f0e95", sq04: "job_d7f3a5b9c412", land05: "job_2e9c6d1a8b07",
  ff02: "job_6a5e0f3c9b28", audio: "job_f8b2c7d4e016", port01: "job_9c1f4e7a2b53",
};
const filmIds = { showreel: "film_7a3c9e1d5b02", vertical: "film_b4e8f2c6a017", loops: "film_c9d2a5f8b314" };

/** ISO timestamp in Dec 2026 (UTC): at("28", "10:45", "09.736") → 2026-12-28T10:45:09.736Z */
const at = (day, hhmm, sec = "00") => `2026-12-${day}T${hhmm}:${sec}Z`;

/** v2 entry: width/height/duration default to the clip's real values (audio-only: nominal 1:1 output size). */
const V = (id, title, concept, clipId, extra = {}) => {
  const c = extra.audio ? { w: 720, h: 720, duration: AUDIO_SEC } : clipById(clipId);
  return {
    id, title, concept,
    aspect: extra.audio ? "1:1" : aspectOf(c.w, c.h),
    width: c.w,
    height: c.h,
    fps: 24,
    duration: c.duration,
    videoUrl: media(extra.audio ? `${clipId}.mp3` : `${clipId}.mp4`),
    ...(extra.audio ? { audioUrl: media(`${clipId}.mp3`) } : {}),
    createdAt: extra.at,
    ...(extra.poster ? { posterUrl: poster(clipId) } : {}),
    ...(extra.tags ? { tags: extra.tags } : {}),
    scene: extra.scene ?? null,
    musicStyle: extra.music ?? null,
    hasVoiceover: !!extra.vo,
    version: "v2",
    filmId: extra.filmId ?? null,
    chapter: extra.chapter ?? null,
    ...(extra.renderSeconds ? { renderSeconds: extra.renderSeconds } : {}),
  };
};
/** v1-style entry: only the bare minimum (no poster, tags, scene, version). */
const V1 = (id, title, concept, clipId, createdAt) => {
  const c = clipById(clipId);
  return { id, title, concept, aspect: "16:9", width: c.w, height: c.h, duration: c.duration, videoUrl: media(`${clipId}.mp4`), createdAt };
};

const videos = [
  // chapter of the newest film — published last, so it comes first (newest first)
  V(ids.land05, "Radial Tunnel — Chapter Five", "A pull-back through a spiralling tunnel reveals the next chapter card.", "land-05", { at: at("28", "10:52", "52.412"), poster: 1, scene: "radial-tunnel", music: "cinematic", filmId: filmIds.showreel, chapter: 5, renderSeconds: 38.4 }),
  V(ids.land01, "Launch Teaser — Big Buck Studios", "A ten-second product tease computed from a preset scene, a procedural score and a voiceover.", "land-01", { at: at("28", "10:45", "09.736"), poster: 1, scene: "kinetic-type", music: "corporate", vo: 1, tags: ["launch", "3d", "teaser"], renderSeconds: 61.2 }),
  V1(ids.land07, "RenderKit E2E Health Check 2026-12-28", "Live end-to-end verification of GLSL video, SuperCollider NRT audio, and Kokoro voiceover.", "land-07", at("28", "10:30")),
  V(ids.port02, "Synthwave Pulse — Vertical Cut", "A spectrum ring pulses on every kick for a 9:16 music teaser.", "port-02", { at: at("28", "09:58", "21.120"), poster: 1, scene: "spectrum-ring", music: "synthwave", tags: ["music", "vertical"], filmId: filmIds.vertical, chapter: 2, renderSeconds: 27.9 }),
  V(ids.sq01, "Geo Grid Loop", "An isometric grid that breathes with a four-on-the-floor house pattern.", "sq-01", { at: at("28", "09:21", "04.004"), poster: 1, scene: "geo-grid", music: "house", tags: ["loop", "grid", "square"], renderSeconds: 19.5 }),
  V(ids.land02, "Liquid Blobs — Drift Study", "Slow blobs drift under an ambient pad; made for calm product backgrounds.", "land-02", { at: at("28", "08:40", "12.512"), poster: 1, scene: "liquid-blobs", music: "ambient", tags: ["organic", "calm"], renderSeconds: 33.1 }),
  V(ids.ff01, "Typography Card — Quote Drop", "A quote drops line by line over a soft gradient while the voice reads it.", "ff-01", { at: at("28", "07:12", "55.980"), poster: 1, scene: "typography-card", music: "lofi", vo: 1, tags: ["quote", "typography"] }),
  V1(ids.land04, "Genesis Pulse — Radial Bloom", "Real-time GLSL wave interference synchronized with SuperCollider NRT.", "land-04", at("27", "19:45", "22.000")),
  V(ids.land03, "Orbitals — Chapter Three", "Two satellites orbit a glowing core while the narrator sets the stakes.", "land-03", { at: at("27", "18:02", "40.640"), poster: 1, scene: "orbitals", music: "cinematic", vo: 1, filmId: filmIds.showreel, chapter: 3, renderSeconds: 44.7 }),
  V(ids.port03, "Starfield Vertical Countdown", "A star field collapses into a countdown for a 9:16 drop announcement.", "port-03", { at: at("27", "15:30", "10.310"), poster: 1, scene: "starfield", music: "dnb", tags: ["countdown", "drop"] }),
  V(ids.uw01, "Sunset Drive — Ultrawide Loop", "A 21:9 horizon line for car-showcase intros and stage backdrops.", "uw-01", { at: at("27", "11:05", "07.000"), poster: 1, scene: "sunset-drive", music: "synthwave", tags: ["drive", "ultrawide"] }),
  V(ids.sq04, "Circuit Flow Square", "Signals travel a circuit board in perfect sync with the hi-hats.", "sq-04", { at: at("26", "22:19", "02.502"), scene: "circuit-flow", music: "techno", tags: ["circuit", "square"] }),
  V(ids.ff02, "Paper Cutout Explainer", "Layered paper shapes explain a three-step workflow in forty seconds flat.", "ff-02", { at: at("26", "16:48", "01.901"), poster: 1, scene: "paper-cutout", music: "chiptune", vo: 1, tags: ["explainer", "paper"], renderSeconds: 52.3 }),
  V(ids.audio, "Ambient Pad — Meditation Bed", "Audio-only render: a short meditation bed from the ambient preset, exported as mp3.", "audio-01", { at: at("26", "09:15", "30.330"), audio: 1, scene: null, music: "meditation", tags: ["audio-only", "ambient"] }),
  V(ids.port01, "Vertical Product Story — Opening", "A bokeh field opens the vertical product story with a spoken hook.", "port-01", { at: at("26", "08:02", "44.144"), poster: 1, scene: "bokeh", music: "techno", vo: 1, filmId: filmIds.vertical, chapter: 1 }),
];

const F = (f, id, title, concept, createdAt, transition, chapterTitles, extra = {}) => ({
  id,
  state: "done",
  title,
  concept,
  aspect: aspectOf(clipById(f.chapters[0].id).w, clipById(f.chapters[0].id).h),
  duration: f.duration,
  transition,
  chapters: f.chapters.map((ch, i) => {
    const t = chapterTitles[i];
    return { title: t.title, jobId: t.jobId ?? null, videoUrl: media(`${ch.id}.mp4`), posterUrl: poster(ch.id), start: ch.start, end: ch.end, duration: ch.duration, scene: t.scene ?? null };
  }),
  chapterJobs: f.chapters.map((ch, i) => ({ id: `job_${id.slice(5, 9)}${(i + 1).toString().padStart(2, "0")}`, title: chapterTitles[i].title, state: "done", progress: 100 })),
  stitchJobId: `job_stitch_${id.slice(5, 9)}`,
  result: { videoUrl: media(`${f.id}.mp4`), posterUrl: poster(f.id), bytes: f.bytes, releaseUrl: `${RELEASE}/tag/videos-v2`, galleryUrl: "./" },
  error: null,
  createdAt,
  finishedAt: createdAt,
  tags: extra.tags ?? [],
  warnings: extra.warnings ?? [],
});

const filmRecords = [
  F(showreel, filmIds.showreel, "RenderKit Showreel 001", "Six chapters stitched into one 40-second reel: type, liquid, orbitals, fractal and gradient scenes on a shared timeline.", at("28", "11:05", "20.220"), { type: "fade", duration: 0.4 },
    [
      { title: "Cold open", scene: "kinetic-type", jobId: ids.land01 },
      { title: "Liquid drift", scene: "liquid-blobs", jobId: ids.land02 },
      { title: "Orbitals", scene: "orbitals", jobId: ids.land03 },
      { title: "Fractal pull-back", scene: "glsl" },
      { title: "Radial tunnel", scene: "radial-tunnel", jobId: ids.land05 },
      { title: "Ember bloom", scene: "particle-field" },
    ], { tags: ["showreel", "reel", "2026"] }),
  F(vertical, filmIds.vertical, "Vertical Product Story", "A 9:16 story told in four chapters with a spoken hook and a synthwave pulse.", at("28", "10:12", "45.900"), { type: "cut", duration: 0 },
    [
      { title: "Hook", scene: "bokeh", jobId: ids.port01 },
      { title: "Pulse", scene: "spectrum-ring", jobId: ids.port02 },
      { title: "Countdown", scene: "starfield", jobId: ids.port03 },
      { title: "Logo", scene: "geo-grid" },
    ], { tags: ["vertical", "product"] }),
  F(loops, filmIds.loops, "Loop Pack 003", "Five seamless square loops for social backdrops, stitched with a dip transition.", at("27", "21:40", "31.311"), { type: "dip", duration: 0.3 },
    [
      { title: "Ember", scene: "geo-grid", jobId: ids.sq01 },
      { title: "Circuit", scene: "circuit-flow", jobId: ids.sq04 },
      { title: "Bloom", scene: "radial-tunnel" },
      { title: "Tide", scene: "liquid-blobs" },
      { title: "Gold", scene: "sunset-drive" },
    ], { warnings: ["Chapter 2 used draft quality (JPEG capture)"] }),
];

writeFileSync(join(HERE, "videos.json"), JSON.stringify(videos, null, 2) + "\n");
writeFileSync(join(HERE, "films.json"), JSON.stringify(filmRecords, null, 2) + "\n");
console.log(`\nvideos.json: ${videos.length} entries · films.json: ${filmRecords.length} films`);
