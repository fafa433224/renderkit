/** RenderKit v2 — /openapi.json (OpenAPI 3.1, generated from the same constants as the manual). */
import { ASPECTS, CAPTION_POSITIONS, CAPTION_STYLES, KOKORO_VOICES, OUTPUTS, PALETTE_IDS, QUALITY_PRESETS, VERSION } from "./config.js";
import { SCENES, SCENE_IDS } from "../../worker/lib/scene_index.js";
import { SFX_CATALOG } from "../../worker/lib/sfx_catalog.js";
import { MUSIC_STYLE_IDS } from "../../worker/lib/music_styles.js";

const S = (type, desc, extra = {}) => ({ type, description: desc, ...extra });
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });

export function buildOpenApi(origin) {
  const jobProps = {
    id: S("string", "job id"), type: S("string", "render | stitch", { enum: ["render", "stitch"] }), state: S("string", "lifecycle state", { enum: ["queued", "creating", "provisioning", "rendering", "publishing", "done", "failed", "timeout", "cancelled"] }),
    stage: { type: ["string", "null"], description: "current worker stage: machine|runtime|audio|voice|frames|encode|publish|stitch" }, progress: S("integer", "0..100"), queuePosition: { type: ["integer", "null"] },
    createdAt: S("string", "ISO time"), startedAt: { type: ["string", "null"] }, finishedAt: { type: ["string", "null"] }, elapsedSec: S("integer", "wall seconds"),
    title: S("string", ""), concept: S("string", ""), tags: { type: "array", items: { type: "string" } }, aspect: { type: "string", enum: Object.keys(ASPECTS) }, width: S("integer", ""), height: S("integer", ""), fps: S("integer", ""), duration: S("number", "seconds"),
    quality: { type: "string", enum: Object.keys(QUALITY_PRESETS) }, scene: { type: ["string", "null"], description: `preset id (${SCENE_IDS.join(", ")}), custom, glsl, audio` }, output: { type: "string", enum: OUTPUTS },
    filmId: { type: ["string", "null"] }, chapter: { type: ["integer", "null"] }, warnings: { type: "array", items: { type: "string" } },
    error: { type: ["object", "null"], properties: { code: { type: "string" }, message: { type: "string" }, log: { type: "string" } } },
    result: {
      type: ["object", "null"], properties: { videoUrl: { type: "string", format: "uri" }, posterUrl: { type: ["string", "null"] }, audioUrl: { type: "string" }, bytes: { type: "integer" }, durationSec: { type: "number" }, releaseUrl: { type: "string" }, galleryUrl: { type: "string" }, captions: { type: "array", items: { type: "object", properties: { text: { type: "string" }, start: { type: "number" }, end: { type: "number" } } } } },
    },
    stats: { type: ["object", "null"], properties: Object.fromEntries(["frames", "fps", "msPerFrame", "captureMs", "audioMs", "voiceMs", "encodeMs", "totalMs", "pages", "pix", "cost"].map((k) => [k, { type: "number" }])) },
    runtime: { type: ["object", "null"], properties: { version: { type: "string" }, hash: { type: "string" }, snapshot: { type: ["string", "null"] } } },
  };
  const specProps = {
    scene: { anyOf: [{ type: "string", description: `Preset: ${SCENE_IDS.join(", ")}; "glsl" (needs shader); "custom" (needs html/js); omit for audio-only`, enum: [...SCENE_IDS, "custom"] }, { type: "object", description: "Nested form: { id, params, shader, html, css, js }", properties: { id: { type: "string" }, params: { type: "object" }, shader: { type: "string" }, html: { type: "string" }, css: { type: "string" }, js: { type: "string" } }, required: ["id"] }] },
    sceneParams: S("object", "Scene params: " + Object.entries(SCENES).map(([id, s]) => `${id}: ${Object.keys(s.params || {}).join("/")}`).join("; ").slice(0, 1500)),
    shader: S("string", "GLSL ES 3.00 fragment shader. Uniforms: u_time, u_resolution, u_energy, u_beat, u_cut, u_seed, u_bass, u_mid, u_high, u_progress."),
    html: S("string", "Custom scene HTML (≤200 KB)."), css: S("string", "Custom scene CSS (≤64 KB)."), js: S("string", "Custom scene JS defining window.renderFrame(time, frame, rk) (≤128 KB, deterministic)."),
    text: { type: "object", properties: { lines: { type: "array", items: { type: "string", maxLength: 160 }, maxItems: 80 }, headline: { type: "string", maxLength: 160 }, subline: { type: "string", maxLength: 160 } }, description: "Required for kinetic-type and typography-card." },
    title: S("string", "≤120 chars"), concept: S("string", "≤300 chars"), tags: { type: "array", items: { type: "string", maxLength: 24 }, maxItems: 8 },
    aspect: { type: "string", enum: Object.keys(ASPECTS), description: `Defaults: ${Object.entries(ASPECTS).map(([a, [w, h]]) => `${a}=${w}x${h}`).join(", ")}` },
    width: S("integer", "even, 320..1920"), height: S("integer", "even, 320..1920"), fps: S("integer", "24|25|30|50|60 (default 30)"), duration: S("number", "0.5..120 s (default 5)"),
    quality: { type: "string", enum: Object.keys(QUALITY_PRESETS), description: Object.values(QUALITY_PRESETS).map((q) => `${q.id}: ${q.desc}`).join(" ") },
    output: { type: "string", enum: OUTPUTS, description: "mp4 (default) or audio only" },
    audio: {
      type: "object", properties: {
        bpm: { type: "number" },
        music: { description: `Style id (${MUSIC_STYLE_IDS.join(", ")}) or object with overrides (bpm, key, mode, progression, barsPerChord, swing, humanize, intensity, seed, transpose, drums, instruments, mix, reverb, fx, vinyl, hatRolls, sections). See /llms.txt.`, oneOf: [{ type: "string", enum: MUSIC_STYLE_IDS }, { type: "object" }] },
        sfx: { type: "array", maxItems: 600, items: { type: "object", required: ["type", "time"], properties: { type: { type: "string", enum: Object.keys(SFX_CATALOG) }, time: { type: "number" }, dur: { type: "number" }, freq: { type: "number" }, amp: { type: "number" }, pan: { type: "number", minimum: -1, maximum: 1 } } } },
        mix: { type: "object", properties: { music: { type: "number" }, sfx: { type: "number" }, voice: { type: "number" }, duck: { type: "number" } } },
        master: { type: "object", properties: { lufs: { type: "number", default: -14 }, truePeak: { type: "number", default: -1 } } },
        mute: { type: "boolean" },
      },
    },
    voiceover: { type: "object", properties: { text: { type: "string", maxLength: 6000 }, segments: { type: "array", items: { type: "object", required: ["time", "text"], properties: { time: { type: "number" }, text: { type: "string", maxLength: 800 }, voice: { type: "string", enum: KOKORO_VOICES } } } }, voice: { type: "string", enum: KOKORO_VOICES, default: "af_heart" }, speed: { type: "number", minimum: 0.6, maximum: 1.5 }, leadIn: { type: "number" }, gap: { type: "number" } } },
    captions: { description: "true | false | 'auto' | { enabled, style, position, scale, align, maxChars }", oneOf: [{ type: "boolean" }, { type: "string", enum: ["on", "off", "auto"] }, { type: "object", properties: { enabled: { type: "string", enum: ["on", "off", "auto"] }, style: { type: "string", enum: CAPTION_STYLES }, position: { type: "string", enum: CAPTION_POSITIONS }, scale: { type: "number" }, align: { type: "string", enum: ["left", "center", "right"] }, maxChars: { type: "integer" } } }] },
    post: { type: "object", properties: { bloom: { type: "number" }, vignette: { type: "number" }, grain: { type: "number" }, chroma: { type: "number" }, contrast: { type: "number" }, saturation: { type: "number" }, temperature: { type: "number" }, sharpen: { type: "number" }, letterbox: { type: "number" }, fadeIn: { type: "number" }, fadeOut: { type: "number" }, fadeColor: { type: "string" } } },
    rhythm: { type: "object", properties: { cutTimes: { type: "array", items: { type: "number" } }, accelerando: { type: "object", properties: { start: { type: "number" }, end: { type: "number" }, from: { type: "number" }, to: { type: "number" } } }, beatLock: { type: "boolean" } } },
    transition: { type: "object", properties: { in: { $ref: "#/components/schemas/Transition" }, out: { $ref: "#/components/schemas/Transition" } } },
    watermark: { type: "object", properties: { text: { type: "string", maxLength: 60 }, position: { type: "string", enum: ["br", "bl", "tr", "tl"] }, opacity: { type: "number" } } },
    seed: { type: "integer", maximum: 4294967295 },
  };
  const err = { type: "object", properties: { error: { type: "object", required: ["code", "message"], properties: { code: { type: "string" }, message: { type: "string" }, field: { type: "string" }, hint: { type: "string" } } } } };
  return {
    openapi: "3.1.0",
    info: { title: "RenderKit API", version: VERSION, description: "Code-to-video render service: procedural scenes, SuperCollider music/SFX, Kokoro voiceover, captions, post FX and multi-chapter films. Agent manual: /llms.txt. MCP: /mcp.", contact: { name: "GitHub", url: "https://github.com/fafa433224/renderkit" }, license: { name: "MIT" } },
    servers: [{ url: origin }],
    components: {
      schemas: {
        RenderSpecInput: { type: "object", properties: specProps, description: "Render spec (validated server-side; see /llms.txt for the full reference)." },
        RenderSpec: { type: "object", properties: { ...specProps, captions: { type: "object" } } },
        JobRecord: { type: "object", properties: jobProps },
        Estimate: { type: "object", properties: { frames: { type: "integer" }, pixels: { type: "integer" }, costFactor: { type: "number" }, msPerFrame: { type: "number" }, pages: { type: "integer" }, renderMinutes: { type: "number" }, totalMinutes: { type: "number" }, withinBudget: { type: "boolean" }, maxJobMinutes: { type: "number" }, maxDurationSeconds: { type: "number" }, model: { type: "string" } } },
        Transition: { type: "object", properties: { type: { type: "string", enum: ["cut", "fade", "dip"] }, duration: { type: "number" } } },
        FilmInput: { type: "object", required: ["title", "segments"], properties: { title: { type: "string" }, concept: { type: "string" }, tags: { type: "array", items: { type: "string" } }, transition: { oneOf: [{ type: "string", enum: ["cut", "fade", "dip"] }, ref("Transition")] }, defaults: { type: "object" }, segments: { type: "array", minItems: 1, maxItems: 24, items: { type: "object", description: "A render spec (with optional name) OR { jobId } OR { videoUrl, duration }." } } } },
        FilmRecord: { type: "object", properties: { id: { type: "string" }, state: { type: "string", enum: ["rendering", "stitching", "done", "failed"] }, title: { type: "string" }, concept: { type: "string" }, aspect: { type: "string" }, duration: { type: "number" }, transition: ref("Transition"), chapters: { type: "array", items: { type: "object", properties: { title: { type: "string" }, jobId: { type: ["string", "null"] }, videoUrl: { type: ["string", "null"] }, posterUrl: { type: ["string", "null"] }, start: { type: "number" }, end: { type: "number" }, duration: { type: "number" }, scene: { type: ["string", "null"] } } } }, chapterJobs: { type: "array", items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, state: { type: "string" }, progress: { type: "number" } } } }, stitchJobId: { type: ["string", "null"] }, result: { type: ["object", "null"] }, error: { type: ["object", "null"] }, createdAt: { type: "string" }, finishedAt: { type: ["string", "null"] }, warnings: { type: "array", items: { type: "string" } } } },
        Error: err,
        Palettes: { type: "string", enum: PALETTE_IDS },
      },
      securitySchemes: {},
    },
    paths: {
      "/health": { get: { summary: "Service status", responses: { 200: { description: "ok" } } } },
      "/llms.txt": { get: { summary: "Agent manual", responses: { 200: { description: "text/plain" } } } },
      "/estimate": { post: { summary: "Validate a spec + cost estimate (no submit)", requestBody: { content: { "application/json": { schema: ref("RenderSpecInput") } } }, responses: { 200: { description: "valid", content: { "application/json": { schema: { type: "object", properties: { valid: { type: "boolean" }, warnings: { type: "array", items: { type: "string" } }, estimate: ref("Estimate"), normalizedSpec: ref("RenderSpec") } } } } }, default: { description: "validation error", content: { "application/json": { schema: ref("Error") } } } } } },
      "/render": { post: { summary: "Submit a render (202)", parameters: [{ name: "wait", in: "query", schema: { type: "integer", maximum: 55 }, description: "long-poll seconds" }], requestBody: { content: { "application/json": { schema: ref("RenderSpecInput") } } }, responses: { 202: { description: "queued job", content: { "application/json": { schema: ref("JobRecord") } } }, default: { description: "error", content: { "application/json": { schema: ref("Error") } } } } } },
      "/api/films": { post: { summary: "Submit a film", requestBody: { content: { "application/json": { schema: ref("FilmInput") } } }, responses: { 202: { description: "film", content: { "application/json": { schema: ref("FilmRecord") } } }, default: { description: "error" } } } },
      "/films/{filmId}": { get: { summary: "Film state", parameters: [{ name: "filmId", in: "path", required: true, schema: { type: "string" } }], responses: { 200: { description: "ok", content: { "application/json": { schema: ref("FilmRecord") } } }, 404: { description: "not found" } } } },
      "/status/{jobId}": { get: { summary: "Job state", parameters: [{ name: "jobId", in: "path", required: true, schema: { type: "string" } }, { name: "wait", in: "query", schema: { type: "integer", maximum: 55 } }], responses: { 200: { description: "ok", content: { "application/json": { schema: ref("JobRecord") } } }, 404: { description: "not found" } } } },
      "/jobs/{jobId}": { get: { summary: "Alias of /status/{jobId}", responses: { 200: { description: "ok" } } }, delete: { summary: "Cancel", responses: { 200: { description: "cancelled job" } } } },
      "/jobs/{jobId}/retry": { post: { summary: "Retry failed job", responses: { 202: { description: "new job" } } } },
      "/api/jobs": { get: { summary: "Recent jobs", parameters: [{ name: "limit", in: "query", schema: { type: "integer", maximum: 100 } }, { name: "state", in: "query", schema: { type: "string" } }], responses: { 200: { description: "{ jobs }" } } } },
      "/api/gallery": { get: { summary: "Published videos + films", responses: { 200: { description: "{ videos, films }" } } } },
      "/api/capabilities": { get: { summary: "Live catalogs, limits, queue, runtime info", responses: { 200: { description: "Capabilities" } } } },
      "/mcp": { post: { summary: "MCP JSON-RPC (Streamable HTTP)", requestBody: { content: { "application/json": { schema: { type: "object", description: "JSON-RPC 2.0 message or batch" } } } }, responses: { 200: { description: "JSON or text/event-stream" }, 202: { description: "notification accepted" } } }, get: { summary: "SSE progress stream (needs Mcp-Session-Id)", responses: { 200: { description: "text/event-stream" }, 405: { description: "no session" } } }, delete: { summary: "End session", responses: { 200: { description: "ok" } } } },
    },
  };
}
