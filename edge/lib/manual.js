/**
 * RenderKit v2 — agent manual (single source of truth for /llms.txt, /llms-full.txt,
 * the get_manual tool and docs/llms.txt). Everything here is generated from the same
 * catalogs the validator enforces, so the manual can never drift from the API.
 */
import { ASPECTS, CAPTION_STYLES, FPS_VALUES, KOKORO_VOICES, PALETTE_IDS, QUALITY_PRESETS, VERSION } from "./config.js";
import { COMMON_SCENE_PARAMS, SCENES, SCENE_IDS } from "../../worker/lib/scene_index.js";
import { SFX_CATALOG, SFX_GROUPS } from "../../worker/lib/sfx_catalog.js";
import { BASS_INSTRUMENTS, DRUM_PATTERNS, LEAD_INSTRUMENTS, MODES, MUSIC_STYLES, MUSIC_STYLE_IDS, PAD_INSTRUMENTS } from "../../worker/lib/music_styles.js";

const stripDoc = (s) => String(s || "").replace(/\s+/g, " ").trim();

function sceneTable() {
  return SCENE_IDS.map((id) => {
    const s = SCENES[id];
    const params = Object.entries(s.params || {}).map(([k, d]) => `${k}=${d.default}${d.help ? ` (${stripDoc(d.help).slice(0, 90)})` : ""}`);
    return `- ${id} (cost x${s.cost}${s.webgl ? ", WebGL/SwiftShader: slow" : ""}${s.text ? `, text: ${s.text}` : ""}): ${s.desc}${params.length ? `\n    params: ${params.join("; ")}` : ""}`;
  }).join("\n");
}

function sfxTable() {
  const byGroup = {};
  for (const [type, c] of Object.entries(SFX_CATALOG)) (byGroup[c.group] ||= []).push(type);
  return Object.entries(byGroup)
    .map(([g, types]) => `### ${SFX_GROUPS[g] || g}\n${types.map((t) => `- ${t}: ${SFX_CATALOG[t].desc} (dur ${SFX_CATALOG[t].dur}s, freq ${SFX_CATALOG[t].freq ?? "-"}Hz, amp ${SFX_CATALOG[t].amp}${SFX_CATALOG[t].params ? `, extras: ${Object.keys(SFX_CATALOG[t].params).join(", ")}` : ""}${SFX_CATALOG[t].requires ? `, needs ${SFX_CATALOG[t].requires}` : ""})`).join("\n")}`)
    .join("\n\n");
}

function musicTable() {
  return MUSIC_STYLE_IDS.map((id) => {
    const s = MUSIC_STYLES[id];
    return `- ${id} (bpm ${s.bpm}, ${s.mode}, ${Object.entries(s.drums).filter(([k]) => k !== "perc").map(([k, v]) => `${k}:${v}`).join(" ")}, prog ${s.progression.join(" ")}): ${s.desc}`;
  }).join("\n");
}

export function buildManual(origin, live = {}) {
  const studio = live.studioUrl || origin + "/";
  const gallery = live.galleryUrl || "https://fafa433224.github.io/renderkit/";
  return `# RenderKit v${VERSION} — Agent Manual (llms.txt)

RenderKit turns code into finished video: deterministic headless-Chrome capture (HTML/CSS/JS, canvas scenes or GLSL), a procedural SuperCollider music + SFX engine, Kokoro voiceover with burned-in captions, post FX, and multi-chapter films — on a free CPU farm. One HTTPS URL serves REST + MCP (Streamable HTTP). No assets, no templates, no keys needed.

Single Endpoint URL: ${origin}
MCP URL (remote, no auth): ${origin}/mcp
Studio UI: ${studio}
Gallery: ${gallery}
GitHub Repository: https://github.com/fafa433224/renderkit
Quickstart (5 lines):
  curl -X POST ${origin}/render -H "Content-Type: application/json" -d '{"scene":"kinetic-type","text":{"lines":["HELLO WORLD","rendered from code"]},"duration":6,"audio":{"music":"corporate"},"captions":true,"aspect":"16:9"}'
  → 202 {"id":"job_…","state":"queued","statusUrl":"${origin}/status/job_…"}
  curl ${origin}/status/job_…            # poll until state == "done" → result.videoUrl
  curl "${origin}/render?wait=50" -d '<same spec>' -H "Content-Type: application/json"   # or long-poll one call

## Endpoints (REST)
- GET  /health                 service status, queue, limits, links
- GET  /llms.txt                this manual (plain text)
- GET  /llms-full.txt           this manual + full SFX catalog detail
- GET  /openapi.json            OpenAPI 3.1 description
- POST /estimate                validate a spec without submitting → { valid, warnings, estimate }
- POST /render[?wait=0..55]     submit a render → 202 job (wait: long-poll up to N s)
- POST /api/films[?wait]        submit a multi-chapter film (see FILMS) → film record
- GET  /status/{jobId}[?wait]   job state + progress + result
- GET  /jobs/{jobId}            same as /status (alias)    DELETE /jobs/{jobId} cancel   POST /jobs/{jobId}/retry
- GET  /films/{filmId}          film state + chapters + result
- GET  /api/jobs?limit=20[&state=done]   recent jobs
- GET  /api/gallery             published videos + films (manifests)
- GET  /api/capabilities        live catalogs: scenes, sfx, music styles, voices, fonts, limits, queue
- POST /mcp  GET /mcp  DELETE /mcp   MCP Streamable HTTP (JSON-RPC 2.0)
All errors: { "error": { "code", "message", "field?", "hint?" } } with 4xx/5xx status.

## MCP (any agent: Claude, Cursor, Codex, Gemini, VS Code, Windsurf, or raw JSON-RPC)
Connect (remote HTTP, no OAuth): ${origin}/mcp
  claude mcp add --transport http renderkit ${origin}/mcp
  JSON: {"mcpServers":{"renderkit":{"type":"http","url":"${origin}/mcp"}}}
Protocol: initialize → tools/list → tools/call. POST /mcp with Accept: application/json, text/event-stream.
A session id (Mcp-Session-Id) is returned on initialize (optional); GET /mcp streams progress (SSE) for jobs submitted in the session.
Tools:
- render_video      one clip (≤ 120 s). Args = render spec (below) + wait (0..55 s long-poll)
- render_film        multi-chapter film from segments (render specs or existing clips) + transitions + auto stitch
- render_audio       audio only (mp3/wav): music + SFX (+ voiceover)
- get_job            { ids: [jobId…] } → state/progress/result/logs
- wait_for_job       { ids, maxSeconds ≤ 55 } → long-poll until terminal or timeout
- cancel_job         { id }
- retry_job          { id } (failed/timeout only)
- list_jobs          { limit?, state? }
- list_gallery       { type?: videos|films|all, limit? }
- get_capabilities   live runtime info: scenes, sfx, music styles, voices, limits, queue, throughput
- get_manual         { section?: start|spec|scenes|audio|voice|captions|post|films|api|rules|sfx|all }
- estimate_render    { spec } → machine-minutes + max duration at these settings
Tool results: content[0].text is JSON; structuredContent has the same object.

## RENDER SPEC (validated server-side; unknown fields are ignored)
{
  "scene": "kinetic-type",                 // preset id (SCENES), "glsl" (+shader) or "custom" (+html/css/js)
  "sceneParams": { "...preset params & common params..." },
  "shader": "#version 300 es\\nprecision highp float; ... out vec4 fragColor;",
  "html": "<canvas id=c width=1280 height=720></canvas>", "css": "", "js": "function renderFrame(t, frame, rk){...}",
  "text": { "lines": ["HEADLINE", "second line"], "headline": "", "subline": "" },   // required for kinetic-type / typography-card
  "aspect": "16:9",                        // 16:9 | 9:16 | 1:1 | 4:5 | 21:9
  "width": 1280, "height": 720,            // optional (even numbers, 320..1920); defaults per aspect
  "fps": 30,                               // 24 | 25 | 30 | 50 | 60
  "duration": 8,                           // 0.5..120 s per clip
  "quality": "standard",                   // draft (jpeg, crf 24) | standard (png, crf 17) | high (2x supersampled, crf 16)
  "output": "mp4",                         // mp4 | mp3 | wav (audio only)
  "audio": {
    "bpm": 120,                            // used by non-music sfx timing helpers
    "music": "synthwave",                  // style id OR object: { style, bpm, key: "A"|"C#"|"Eb", mode, progression: ["i","VI","III","VII"] | ["Am","F","C"] | 4 (auto chords), barsPerChord, swing, humanize, intensity (0..1), seed, transpose, drums: { kick, snare, hat, perc } (named patterns or 16-step "x---x---x---x---"), instruments: { bass, pad, lead, arp, choir, stab }, mix: { drums, bass, pad, lead, arp, choir }, reverb (0..1), fx, vinyl, hatRolls, sections: [{ at: seconds, intensity }] }
    "sfx": [ { "type": "impact", "time": 0, "amp": 0.9, "freq": 55, "dur": 0.9, "pan": 0 } ],   // catalog below
    "mix": { "music": 1, "sfx": 1, "voice": 1, "duck": 0.55 },
    "master": { "lufs": -14, "truePeak": -1 }, "mute": false, "auto": true   // auto = automatic t=0 hook + whooshes into cuts
  },
  "voiceover": { "text": "One or more sentences…", "voice": "af_heart", "speed": 1, "leadIn": 0.12, "gap": 0.25 }
              // or timed: { "segments": [ { "time": 1.2, "text": "…", "voice": "am_michael" } ] }
  "captions": true,                        // true|false|"auto" or { enabled, style: auto|boxed|karaoke|minimal|caption|lower-third, position: bottom|top|center, scale, align, maxChars }
  "post": { "bloom": 0, "vignette": 0.25, "grain": 0.08, "chroma": 0, "contrast": 1.03, "saturation": 1.02, "temperature": 0, "sharpen": 0, "letterbox": 0, "fadeIn": 0, "fadeOut": 0.8, "fadeColor": "#000000" },
  "rhythm": { "cutTimes": [1.8, 3.6], "accelerando": { "start": 1.8, "end": 4.5, "from": 0.8, "to": 0.2 }, "beatLock": true },  // for audio-reactive scenes
  "transition": { "in": { "type": "fade", "duration": 0.3 }, "out": { "type": "fade", "duration": 0.5 } },
  "watermark": { "text": "@you", "position": "br", "opacity": 0.6 },
  "seed": 1234,                            // deterministic variation (default: job-derived)
  "title": "Display title", "concept": "One sentence.", "tags": ["tutorial"]
}
Title ≤ 120 chars; concept ≤ 300; html ≤ 200 KB, js ≤ 128 KB, css ≤ 64 KB, shader ≤ 48 KB; body ≤ 384 KB.

## SCENES (presets; params go in sceneParams)
${sceneTable()}
Common sceneParams: ${Object.entries(COMMON_SCENE_PARAMS).map(([k, d]) => `${k}=${d.default} (${stripDoc(d.help).slice(0, 70)})`).join("; ")}
Palettes: ${PALETTE_IDS.join(", ")}. Fonts: Bricolage Grotesque (display), Plus Jakarta Sans, JetBrains Mono.

### Custom scene contract (html/css/js) and GLSL
Deterministic virtual clock — your code never reads Date.now()/rAF for animation.
- window.__RK__ = { width, height, fps, duration, aspect, seed, frame, time, palette, hasVoiceover, cuts, events }
- window.__SEEK__(frame) is called once per frame: it seeks Web Animations API and awaits window.renderFrame(time, frame, rk) if defined. Draw everything from (time, frame) only.
- Audio-reactive helpers: RK.energy(time) (decaying sum of nearby sfx/kick events, ~0..1.5), RK.beat(time) (0..1 beat phase from bpm), RK.pulse(time, decay), RK.cutIndex(time), RK.sinceCut(time), RK.audio(frame) -> { rms, bass, mid, high } (real energy of the final mix, 0..1), RK.events = audio events [{time, type, amp}].
- RK kit (window.RK): seeded RNG (RK.rng(i) → mulberry32), noise (RK.noise2/3, RK.fbm), easing (RK.ease.*), colour helpers (RK.mix, RK.rgba), palette (RK.palette → {bg, ink, primary, secondary, accent, colors[]} in hex + RK.pal(i)), sprites (RK.glowSprite(color,size)), draw helpers (RK.roundRect, RK.text with tracking, RK.wrapText), math (RK.lerp, RK.clamp, RK.TAU), envelopes (RK.env(t, keyframes)).
- Canvas is default: a full-size <canvas id="rk-canvas"> exists; call RK.ctx() to get its 2d context (RK.gl() for WebGL2 on it).
- Frame 0 must be visually complete (no blank/fade-in from black); use post.fadeIn for fades.
- Scenes load no network resources; fonts via @font-face already defined: 'Bricolage Grotesque', 'Plus Jakarta Sans', 'JetBrains Mono' (weights are variable).
GLSL (scene "glsl"): pass "shader" with the fragment shader body. Three conventions all work: (a) a #version 300 es fragment shader (the #version line must be the very first line; declare your own 'out vec4' or use the injected 'fragColor'), (b) a WebGL1-style body writing to gl_FragColor, (c) a Shadertoy-style void mainImage(out vec4, in vec2) function. Uniforms: u_time (seconds), u_resolution (vec2), u_energy (0..1.5 event energy), u_beat (0..1 beat phase), u_cut (cut index), u_seed, u_bass/u_mid/u_high (0..1 mix bands), u_progress (0..1). Keep loops short (SwiftShader CPU): heavy raymarching is slow — cost x8.

## AUDIO
Procedural music engine (audio.music) composes drums, bass, pads, arps, leads, risers and impacts from the style + progression, with section dynamics (audio.music.sections or video.rhythm sections). Rendered offline by SuperCollider, mastered to -14 LUFS / -1 dBTP (audio.master), music ducked under voice (audio.mix.duck).
SFX events (audio.sfx): { type, time, dur, freq, amp, pan, ...extras }. Automatic sound design (audio.auto, default true): a t=0 impact + riser when a clip has no audio at all, and a whoosh into every cut (rhythm.cutTimes) that no explicit SFX covers. Set "audio": { "auto": false } to disable.
Music styles:
${musicTable()}
Modes: ${Object.keys(MODES).join(", ")}. Drum patterns: ${Object.entries(DRUM_PATTERNS).map(([k, v]) => `${k}: ${Object.keys(v).join("|")}`).join("; ")}. Instruments: bass ${BASS_INSTRUMENTS.join("|")}; pad ${PAD_INSTRUMENTS.join("|")}; lead ${LEAD_INSTRUMENTS.join("|")}.
SFX catalog (${Object.keys(SFX_CATALOG).length} types):
${Object.entries(SFX_GROUPS).map(([g, name]) => {
  const types = Object.entries(SFX_CATALOG).filter(([, c]) => c.group === g).map(([t]) => t);
  return `- ${name}: ${types.join(", ")}`;
}).join("\n")}
(Per-type defaults and extras: get_manual section "sfx" or /llms-full.txt.)

## VOICEOVER + CAPTIONS
Voices (Kokoro-82M): ${KOKORO_VOICES.join(", ")}. speed 0.6..1.5 (applied without pitch shift).
Speech is chunked into caption-sized phrases; each phrase is synthesized separately and placed on the timeline, so captions are frame-accurate (returned in job.result.captions [{text,start,end}]).
Rule of thumb: speech takes ~14 chars/second; keep voiceover text ≤ duration × 14 chars (validator warns).
Captions styles: ${CAPTION_STYLES.join(", ")} ("auto" = boxed for 9:16, minimal for 16:9). Captions render above the scene layer (crisp DOM text) and never cover frame 0.

## POST / LOOK (ffmpeg, applied after capture)
bloom (screen-blended blurred highlights), vignette, grain, chroma (chromatic aberration px), contrast, saturation, temperature, sharpen (CAS), letterbox (cinematic bars, fraction of height ≤ 0.2), fadeIn/fadeOut seconds + fadeColor. Defaults: vignette 0.25, grain 0.08, contrast 1.03, saturation 1.02.

## FILMS (render_film / POST /api/films)
{
  "title": "The Story", "concept": "…", "tags": ["series"],
  "transition": { "type": "fade", "duration": 0.5 },      // fade | dip | cut; applied between segments
  "defaults": { "aspect": "16:9", "quality": "standard" },  // merged into every render segment
  "segments": [
    { "name": "Intro", "scene": "kinetic-type", "text": {"lines": ["THE STORY"]}, "duration": 10, "audio": { "music": "cinematic" } },
    { "name": "Chapter 1", "scene": "starfield", "duration": 45, "voiceover": { "text": "…" }, "captions": true },
    { "jobId": "job_abc123" },                              // reuse a finished clip
    { "videoUrl": "https://github.com/…/x.mp4" }            // or a clip hosted on GitHub / github.io / workers.dev
  ]
}
Chapters render one by one (each a normal job), then a stitch job joins them with the transition (video + audio cross-fade). A film made only of clips skips rendering and stitches immediately. Clip references must be usable at submit time: { "jobId" } → a job that is already done; { "videoUrl" } → https on github.com / githubusercontent.com / github.io / workers.dev (an MP4, never a .m3u8 playlist). Otherwise the film is rejected with 422 clip_unavailable and error.detail (segment, jobId, jobState, jobHasVideo). Limits: ≤ 24 segments, total ≤ 1200 s. film.chapters[].start/end give the timeline (for the gallery player). Long videos must be films (clips are capped at 120 s / 45 machine-minutes).
LARGE OUTPUTS: Cloudflare moves at most 100 MiB per request, so an output above ~95 MiB (typically a film of several minutes) is published as (a) an HLS stream — result.videoUrl is the playlist {origin}/v/{jobId}/index.m3u8, segments {origin}/v/{jobId}/seg_NNN.ts are served by RenderKit with CORS headers (play with hls.js, or natively in Safari) — and (b) exact byte parts of the MP4: result.mp4Parts [{ url, bytes }]; "cat {jobId}.part_*.bin > {jobId}.mp4" reproduces the original file byte for byte. job.publishedVia says which path carried a file (do | do-ranged | do-hls). A film whose chapters are large outputs still stitches (the stitcher reassembles the parts).

## RENDER FARM & BUDGET (InstaBox free tier)
- One machine at a time (4 vCPU, 8 GiB, no GPU); jobs queue FIFO (depth 12 per submit; films get +12).
- Each job: estimated machine-minutes must be ≤ MAX_JOB_MINUTES (default 45) or the request is rejected with 422 render_budget_exceeded + maxDurationSeconds.
- Daily budget: DAILY_MACHINE_MINUTES (default 150) and per-client limits (JOBS_PER_HOUR_PER_IP 10, JOBS_PER_DAY_PER_IP 40) protect the free tier. Headers: 429 rate_limited, 503 daily_budget_reached / queue_full.
- GPU requests → 402 gpu_unavailable.
- Throughput rule of thumb (4 vCPU, quality standard, 1280x720, 30 fps): cheap scenes ≈ 25–35 ms/frame → ~10–12 fps capture → 1 s of video ≈ 2.5–3 s of machine time; heavy scenes (WebGL/GLSL, 2x supersampling) several times more. Use estimate_render before long jobs.
- A job's stats (job.stats.msPerFrame, captureMs, audioMs, voiceMs, encodeMs) are reported back so agents can calibrate.

## RULES (production contract)
1. One idea per clip; ≤ 6 cuts in 10 s unless the concept needs more (rhythm.cutTimes / accelerando).
2. Frame 0 is complete; audio has a transient at t=0.
3. Keep text inside safe zones (9:16: top 9% / bottom 18% reserved for captions and platform UI).
4. Words ≤ 42 chars per caption; narrate ≤ 14 chars per second.
5. Do not request gpu=true, do not send raw SuperCollider (audio.scd is rejected), scenes must not fetch network resources.
6. For anything longer than ~2 minutes or heavier than the budget: use render_film with chapters.
7. Poll with wait (long-poll) rather than tight loops; jobs also progress without polling.
8. Raw JavaScript must be self-contained and must not use Math.random(), Date.now() or requestAnimationFrame for visuals.
`;
}

export function buildFullManual(origin, live = {}) {
  const detail = Object.entries(SFX_CATALOG)
    .map(([type, c]) => {
      const extras = c.params ? `, extras: ${Object.entries(c.params).map(([k, v]) => `${k} (${v})`).join("; ")}` : "";
      return `- ${type.padEnd(15)} dur ${c.dur}s, freq ${c.freq ?? "-"}Hz, amp ${c.amp}${extras}${c.requires ? `, requires ${c.requires}` : ""} — ${c.desc}`;
    })
    .join("\n");
  return buildManual(origin, live) + `

## SFX CATALOG DETAIL (defaults per type)
${detail}

## QUALITY PRESETS
${Object.values(QUALITY_PRESETS).map((q) => `- ${q.id}: ${q.desc} crf ${q.crf}, preset ${q.preset}, ${q.supersample}x supersample, ${q.pages} pages`).join("\n")}
## ASPECT DEFAULTS
${Object.entries(ASPECTS).map(([a, [w, h]]) => `- ${a}: ${w}x${h}`).join("\n")}
## FPS
${FPS_VALUES.join(", ")}
`;
}

export const MANUAL_SECTIONS = ["start", "spec", "scenes", "audio", "voice", "captions", "post", "films", "api", "rules", "sfx", "all"];

/** Extract a section (between '## ' headings) from the manual text. */
export function manualSection(text, name) {
  if (!name || name === "all") return text;
  if (name === "start") return text.slice(0, text.indexOf("\n## ")).trim();
  if (name === "sfx") {
    const i = text.indexOf("## SFX CATALOG DETAIL");
    return i < 0 ? null : text.slice(i).trim();
  }
  const heads = { start: "RenderKit", spec: "RENDER SPEC", scenes: "SCENES", audio: "AUDIO", voice: "VOICEOVER", captions: "VOICEOVER", post: "POST", films: "FILMS", api: "Endpoints", rules: "RENDER FARM" };
  const head = heads[name];
  if (!head) return null;
  const idx = text.indexOf(`## ${head}`);
  if (idx < 0) return null;
  const nextIdx = text.indexOf("\n## ", idx + 4);
  return (nextIdx < 0 ? text.slice(idx) : text.slice(idx, nextIdx)).trim();
}
