/**
 * RenderKit v2 — MCP tool definitions + execution (transport-agnostic).
 * callTool(name, args, ctx) where ctx = { call(op,args), env, origin, live, limitsObj, waitJob, waitFilm }
 */
import { KOKORO_VOICES, PALETTE_IDS, VERSION, limits } from "./config.js";
import { COMMON_SCENE_PARAMS, SCENES, SCENE_IDS } from "../../worker/lib/scene_index.js";
import { SFX_CATALOG, SFX_GROUPS } from "../../worker/lib/sfx_catalog.js";
import { BASS_INSTRUMENTS, DRUM_PATTERNS, LEAD_INSTRUMENTS, MODES, MUSIC_STYLES, MUSIC_STYLE_IDS, PAD_INSTRUMENTS } from "../../worker/lib/music_styles.js";
import { buildFullManual, buildManual, manualSection } from "./manual.js";
import { estimateRender, validateFilm, validateSpec } from "./validate.js";

const SCENE_IDS_DESC = SCENE_IDS.join(", ");
const s = (description) => ({ type: "string", description });

const AUDIO_SCHEMA = {
        audio: {
          type: "object",
          description: "Soundtrack. music: style id or object; sfx: catalog events; mix; loudness.",
          properties: {
            bpm: { type: "number", description: "Beat tempo for rhythm helpers (the music engine uses music.bpm)." },
            music: { oneOf: [{ type: "string", enum: MUSIC_STYLE_IDS }, { type: "object", description: "Procedural music: style, bpm, key (e.g. 'A', 'C#'), mode, progression (roman numerals or chord names), barsPerChord, swing, humanize, intensity, seed, transpose, drums {kick,snare,hat,perc}, instruments {bass,pad,lead,arp,choir,stab}, mix, reverb, fx, vinyl, hatRolls, sections [{at, intensity}].", properties: { style: { type: "string", enum: MUSIC_STYLE_IDS }, bpm: { type: "number" }, key: s("Root note, e.g. 'A', 'C#', 'Eb'"), mode: { type: "string", enum: Object.keys(MODES) }, progression: { type: "array", items: s("i | VI | iv7 | Am | F/G") }, intensity: { type: "number", description: "0..1 base density" } } }], description: `Music style (${MUSIC_STYLE_IDS.join(", ")}) or object with overrides.` },
            sfx: { type: "array", description: "SFX events. A t=0 impact is added automatically when absent.", items: { type: "object", properties: { type: { type: "string", enum: Object.keys(SFX_CATALOG), description: "SFX catalog type (see get_capabilities.sfx)" }, time: { type: "number", description: "Start seconds" }, dur: { type: "number" }, freq: { type: "number", description: "Hz" }, amp: { type: "number", description: "0..1.5" }, pan: { type: "number", description: "-1..1" } }, required: ["type", "time"] } },
            mix: { type: "object", description: "{ music, sfx, voice (0..2), duck (0..1, how much music dips under voice) }" },
            master: { type: "object", description: "{ lufs (default -14), truePeak (default -1) }" },
            mute: { type: "boolean", description: "Silence music/SFX." },
          },
        }
};

export const TOOLS = [
  {
    name: "render_video",
    title: "Render a video",
    description: `Render one clip (0.5–120 s) on RenderKit: pick a procedural scene preset (${SCENE_IDS_DESC}), your own HTML/JS or GLSL, add procedural music (audio.music), SFX (audio.sfx), Kokoro voiceover with burned-in captions and post FX. Returns a job; poll get_job/wait_for_job or pass wait (≤55 s) to long-poll. Full field docs: get_manual section "spec".`,
    inputSchema: {
      type: "object",
      properties: {
        scene: { anyOf: [{ type: "string", description: `Preset id (${SCENE_IDS_DESC}), "glsl" (needs shader) or "custom" (needs html/js). Omit for audio-only output.` }, { type: "object", description: "Nested form: { id, params, shader, html, css, js } (same fields as the flat form).", properties: { id: { type: "string", enum: [...SCENE_IDS, "custom", "glsl"] }, params: { type: "object" }, shader: { type: "string" }, html: { type: "string" }, css: { type: "string" }, js: { type: "string" } }, required: ["id"] }] },
        sceneParams: { type: "object", description: "Scene params (see get_capabilities scenes[id].params) + common: palette, bg, speed, intensity, hueShift, glow, zoom, kaleido." },
        shader: s("GLSL ES 3.00 fragment shader (scene 'glsl'). Uniforms: u_time, u_resolution, u_energy, u_beat, u_cut, u_seed, u_bass, u_mid, u_high, u_progress."),
        html: s("Custom scene HTML (scene 'custom'). A full-size <canvas id=rk-canvas> is provided."),
        css: s("Custom scene CSS."),
        js: s("Custom scene JS defining window.renderFrame(time, frame, rk) using the RK kit (RK.ctx(), RK.rng, RK.palette, RK.energy…). Deterministic: no Math.random/Date.now/rAF."),
        text: { type: "object", description: "Lines for text scenes. { lines: [..] } and/or { headline, subline }. Required by kinetic-type and typography-card.", properties: { lines: { type: "array", items: s("") }, headline: s(""), subline: s("") } },
        title: s("Display title (≤120 chars)."),
        concept: s("One sentence the video communicates."),
        tags: { type: "array", items: s(""), description: "Up to 8 tags." },
        aspect: { type: "string", enum: ["16:9", "9:16", "1:1", "4:5", "21:9"], description: "Aspect ratio (default 16:9)." },
        width: { type: "number", description: "Optional width (even, 320..1920). Defaults per aspect." },
        height: { type: "number", description: "Optional height (even, 320..1920)." },
        fps: { type: "number", description: "24, 25, 30, 50 or 60 (default 30)." },
        duration: { type: "number", description: "Seconds, 0.5..120 (default 5)." },
        quality: { type: "string", enum: ["draft", "standard", "high"], description: "draft = fast JPEG preview; standard = PNG CRF 17 (default); high = 2x supersampled CRF 16 (slower)." },
        output: { type: "string", enum: ["mp4", "mp3", "wav"], description: "mp4 (default) or audio only." },
        audio: AUDIO_SCHEMA,
        voiceover: { type: "object", description: "Kokoro narration. Either text (placed after leadIn) or timed segments [{time,text,voice?}].", properties: { text: s("Narration text (~14 chars per second of video)"), segments: { type: "array", items: { type: "object", properties: { time: { type: "number" }, text: s(""), voice: s("") }, required: ["time", "text"] } }, voice: { type: "string", enum: KOKORO_VOICES, description: `Voice (default af_heart). Options: ${KOKORO_VOICES.join(", ")}.` }, speed: { type: "number", description: "0.6..1.5" }, leadIn: { type: "number", description: "Delay before speech starts (default 0.12 s)" }, gap: { type: "number", description: "Pause between sentences (default 0.25 s)" } } },
        captions: { description: "true/false/'auto' (auto = on when there is voiceover) or { enabled, style: auto|boxed|karaoke|minimal|caption|lower-third, position: bottom|top|center, scale, align, maxChars }.", oneOf: [{ type: "boolean" }, { type: "string", enum: ["on", "off", "auto"] }, { type: "object" }] },
        post: { type: "object", description: "ffmpeg post FX.", properties: { bloom: { type: "number", description: "0..1.5" }, vignette: { type: "number", description: "0..1 (default 0.25)" }, grain: { type: "number", description: "0..1 (default 0.08)" }, chroma: { type: "number", description: "Chromatic aberration 0..1" }, contrast: { type: "number" }, saturation: { type: "number" }, temperature: { type: "number", description: "-1..1" }, sharpen: { type: "number" }, letterbox: { type: "number", description: "Cinematic bars 0..0.2" }, fadeIn: { type: "number", description: "Seconds" }, fadeOut: { type: "number", description: "Seconds" }, fadeColor: s("#000000") } },
        rhythm: { type: "object", description: "Cuts for audio-reactive scenes: { cutTimes: [s], accelerando: { start, end, from, to }, beatLock }." },
        transition: { type: "object", description: "{ in: { type: cut|fade|dip, duration }, out: {…} }." },
        watermark: { type: "object", description: "{ text, position: br|bl|tr|tl, opacity }." },
        seed: { type: "integer", description: "Deterministic seed for variations." },
        wait: { type: "number", description: "Long-poll up to this many seconds (0..55) for the job to finish. 0 = return immediately. For longer jobs poll wait_for_job." },
      },
      additionalProperties: true,
    },
    outputSchema: { type: "object", description: "Job record (see get_job) + hints" },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: "Render a video" },
  },
  {
    name: "render_film",
    title: "Render a multi-chapter film",
    description: "Long video (≤20 min): chapters are rendered one by one (each a render_video spec, ≤120 s), then stitched with a video+audio crossfade into one MP4. Segments can also reuse finished clips ({ jobId } or { videoUrl }).",
    inputSchema: {
      type: "object",
      properties: {
        title: s("Film title."),
        concept: s("One sentence."),
        tags: { type: "array", items: s("") },
        transition: { description: "Between segments: 'fade' | 'dip' | 'cut' (default fade 0.5 s).", oneOf: [{ type: "string", enum: ["cut", "fade", "dip"] }, { type: "object", properties: { type: { type: "string", enum: ["cut", "fade", "dip"] }, duration: { type: "number", description: "0.05..3 s" } }, required: ["type"] }] },
        defaults: { type: "object", description: "Fields merged into every render segment (aspect, quality, fps…)." },
        segments: { type: "array", minItems: 1, maxItems: 24, description: "Ordered segments.", items: { type: "object", oneOf: [{ type: "object", description: "Render segment: a render_video spec (+ name).", required: ["scene"] }, { type: "object", properties: { name: s(""), jobId: s("Reuse a finished RenderKit job's video."), videoUrl: s("https URL on github.com / githubusercontent.com / github.io / workers.dev."), duration: { type: "number", description: "Optional clip duration in seconds (required for videoUrl clips)." } }, required: ["jobId"] }, { type: "object", properties: { name: s(""), videoUrl: s(""), duration: { type: "number" } }, required: ["videoUrl"] }] } },
        wait: { type: "number", description: "Long-poll up to 55 s for film progress. Films take minutes; poll get_film/wait instead." },
      },
      required: ["title", "segments"],
      additionalProperties: true,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: "Render a multi-chapter film" },
  },
  {
    name: "render_audio",
    title: "Render audio only",
    description: "Music + SFX (+ voiceover) rendered to mp3/wav without video (fast, ~1 machine-minute).",
    inputSchema: { type: "object", properties: { audio: AUDIO_SCHEMA, voiceover: s("Optional narration text (object as in render_video) or string."), output: { type: "string", enum: ["mp3", "wav"], description: "default mp3" }, duration: { type: "number", description: "Seconds 1..600 (default: music length or 30)" }, title: s(""), music: { description: "Shortcut for audio.music (style id or object)." } }, additionalProperties: true },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: "Render audio only" },
  },
  {
    name: "get_job",
    title: "Get job status",
    description: "Job state, progress %, stage, result URLs, stats, warnings, error log (ids: one or more job ids).",
    inputSchema: { type: "object", properties: { ids: { type: "array", items: s(""), minItems: 1, maxItems: 20 }, id: s("Single job id (alternative to ids)") }, required: [] },
    outputSchema: { type: "object", description: "{ jobs: JobRecord[] }" },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "wait_for_job",
    title: "Wait for job(s)",
    description: "Long-poll (≤55 s) until the jobs reach a terminal state (done/failed/timeout/cancelled) or time is up. Call repeatedly; jobs progress without polling.",
    inputSchema: { type: "object", properties: { ids: { type: "array", items: s(""), minItems: 1, maxItems: 20 }, maxSeconds: { type: "number", description: "0..55 (default 25)" } }, required: ["ids"] },
    outputSchema: { type: "object", description: "{ done: boolean, jobs: JobRecord[] }" },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "cancel_job",
    title: "Cancel a job",
    description: "Cancel a queued or running job (frees the render machine).",
    inputSchema: { type: "object", properties: { id: s("") }, required: ["id"] },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "retry_job",
    title: "Retry a failed job",
    description: "Re-queue a failed/timeout job with its stored spec.",
    inputSchema: { type: "object", properties: { id: s("") }, required: ["id"] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "list_jobs",
    title: "List recent jobs",
    description: "Most recent jobs with state, progress and results.",
    inputSchema: { type: "object", properties: { limit: { type: "number", description: "1..100 (default 20)" }, state: { type: "string", enum: ["queued", "creating", "provisioning", "rendering", "publishing", "done", "failed", "timeout", "cancelled"] } } },
    outputSchema: { type: "object", description: "{ jobs: JobRecord[] }" },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_gallery",
    title: "List the public gallery",
    description: "Published videos and films (newest first) with their URLs.",
    inputSchema: { type: "object", properties: { type: { type: "string", enum: ["videos", "films", "all"], description: "default all" }, limit: { type: "number", description: "Max entries per list (default 24)" } } },
    outputSchema: { type: "object", description: "{ videos: VideoEntry[], films: FilmRecord[] }" },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_capabilities",
    title: "Live capabilities and catalogs",
    description: "What the farm can do right now: scene presets (+params), SFX catalog, music styles, drum patterns, voices, fonts, palettes, limits, queue load and measured throughput. Read this before composing.",
    inputSchema: { type: "object", properties: { section: { type: "string", enum: ["all", "scenes", "sfx", "music", "limits", "runtime"], description: "Narrow the response (default all)" } } },
    outputSchema: { type: "object", description: "Capabilities" },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_manual",
    title: "Read the RenderKit manual",
    description: "Plain-text manual. Sections: start, spec, scenes, audio, voice, captions, post, films, api, rules, sfx, all.",
    inputSchema: { type: "object", properties: { section: { type: "string", enum: ["start", "spec", "scenes", "audio", "voice", "captions", "post", "films", "api", "rules", "sfx", "all"] } } },
    outputSchema: { type: "object", description: "{ section, text }" },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "estimate_render",
    title: "Estimate render cost",
    description: "Validate a spec and return machine-minutes, ms/frame and the max duration at these settings (uses measured throughput when available).",
    inputSchema: { type: "object", properties: { spec: { type: "object", description: "A render_video spec." } }, required: ["spec"] },
    outputSchema: { type: "object", description: "{ valid, warnings, estimate }" },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));

export function toolResult(obj, isError = false) {
  const text = typeof obj === "string" ? obj : JSON.stringify(obj, null, 1);
  return { content: [{ type: "text", text }], structuredContent: obj, isError };
}

export function errorResult(code, message, extra = {}) {
  return toolResult({ error: { code, message, ...extra } }, true);
}

function clampWait(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(55, Math.max(0, n)) : 0;
}

export async function callTool(name, args, ctx) {
  const tool = TOOL_MAP.get(name);
  if (!tool) return { jsonrpcError: { code: -32601, message: `Unknown tool "${name}". Tools: ${TOOLS.map((t) => t.name).join(", ")}` } };
  args = args && typeof args === "object" ? args : {};
  const { call, limitsObj } = ctx;
  try {
    switch (name) {
      case "render_video": {
        const wait = clampWait(args.wait);
        const raw = { ...args };
        delete raw.wait;
        const L = limitsObj || limits(ctx.env);
        let v;
        try {
          v = validateSpec(raw, { limits: L });
        } catch (err) {
          return err.status === 422
            ? errorResult(err.code, err.message, { estimate: err.extra.estimate, maxDurationSeconds: err.extra.maxDurationSeconds })
            : errorResult(err.code || "invalid_spec", err.message, { field: err.extra?.field, hint: err.extra?.hint });
        }
        if (v.estimate && ctx.throughputK) {
          v.estimate = estimateRender(v.spec, L, ctx.throughputK);
        }
        const res = await call("submit", { spec: v.spec, warnings: v.warnings, estimate: v.estimate, client: ctx.client, idempotencyKey: ctx.idempotencyKey, digest: ctx.digest });
        if (res.error) return errorResult(res.error.code || "submit_failed", res.error.message);
        const job = res.data.job;
        if (ctx.sessionId && job) await call("sessionAdd", { sid: ctx.sessionId, jobId: job.id }).catch(() => null);
        const final = wait > 0 && job && !isTerminal(job.state) ? await ctx.waitJob(job.id, wait) : job;
        return toolResult(withHints({ job: final, replay: res.data.replay, warnings: job.warnings, estimate: v.estimate }, ctx, "job"));
      }
      case "render_film": {
        const wait = clampWait(args.wait);
        const raw = { ...args };
        delete raw.wait;
        const L = limitsObj || limits(ctx.env);
        let v;
        try {
          v = validateFilm(raw, { limits: L });
        } catch (err) {
          return errorResult(err.code || "invalid_film", err.message, { field: err.extra?.field });
        }
        const res = await call("submitFilm", { film: v.film, warnings: v.warnings, estimate: v.estimate, client: ctx.client });
        if (res.error) return errorResult(res.error.code || "submit_failed", res.error.message);
        const film = res.data.film;
        if (ctx.sessionId && film) for (const c of film.chapterJobs || []) await call("sessionAdd", { sid: ctx.sessionId, jobId: c.id }).catch(() => null);
        let final = film;
        if (wait > 0 && film && !["done", "failed"].includes(film.state)) {
          const deadline = Date.now() + wait * 1000;
          while (Date.now() < deadline) {
            await sleep(Math.min(4000, deadline - Date.now()));
            const r = await call("getFilm", { id: film.id });
            if (!r.error && r.data) final = r.data;
            if (final.state === "done" || final.state === "failed") break;
          }
        }
        return toolResult(withHints({ film: final, warnings: v.warnings, estimate: v.estimate }, ctx, "film"));
      }
      case "render_audio": {
        const raw = { ...args };
        const music = raw.music;
        delete raw.music;
        if (music && !raw.audio?.music) raw.audio = { ...(raw.audio || {}), music };
        if (typeof raw.voiceover === "string") raw.voiceover = { text: raw.voiceover };
        const output = raw.output === "wav" ? "wav" : "mp3";
        const merged = { ...raw, output, scene: undefined, html: undefined, js: undefined, shader: undefined };
        if (!(merged.audio?.music || merged.audio?.sfx || merged.voiceover)) return errorResult("missing_field", "render_audio needs audio.music, audio.sfx or voiceover.");
        let v;
        try {
          v = validateSpec(merged, { limits: limitsObj || limits(ctx.env) });
        } catch (err) {
          return errorResult(err.code || "invalid_spec", err.message, { field: err.extra?.field });
        }
        const res = await call("submit", { spec: v.spec, warnings: v.warnings, estimate: v.estimate, client: ctx.client });
        if (res.error) return errorResult(res.error.code || "submit_failed", res.error.message);
        return toolResult(withHints({ job: res.data.job, replay: res.data.replay, warnings: v.warnings }, ctx, "job"));
      }
      case "get_job": {
        const ids = (Array.isArray(args.ids) ? args.ids : args.id ? [args.id] : []).filter((x) => typeof x === "string").slice(0, 20);
        if (!ids.length) return errorResult("missing_field", "Pass ids: [jobId] or id.");
        const jobs = await Promise.all(ids.map(async (id) => (await call("status", { id })).data?.job || { id, state: "missing" }));
        return toolResult({ jobs });
      }
      case "wait_for_job": {
        const ids = (Array.isArray(args.ids) ? args.ids : []).filter((x) => typeof x === "string").slice(0, 20);
        if (!ids.length) return errorResult("missing_field", "Pass ids: [jobId].");
        const secs = Math.min(55, Math.max(0, Number(args.maxSeconds) || 25));
        const deadline = Date.now() + secs * 1000;
        let jobs = [];
        for (;;) {
          jobs = await Promise.all(ids.map(async (id) => (await call("status", { id })).data?.job || { id, state: "missing" }));
          if (jobs.every((j) => isTerminal(j.state)) || Date.now() >= deadline) break;
          await sleep(Math.min(2500, Math.max(300, deadline - Date.now())));
        }
        return toolResult({ done: jobs.every((j) => isTerminal(j.state)), jobs });
      }
      case "cancel_job": {
        if (typeof args.id !== "string") return errorResult("missing_field", "Pass id.");
        const r = await call("cancel", { id: args.id });
        if (r.error || !r.data?.job) return errorResult(r.error?.code || "not_found", r.error?.message || "Job not found.");
        return toolResult({ job: r.data.job });
      }
      case "retry_job": {
        if (typeof args.id !== "string") return errorResult("missing_field", "Pass id.");
        const r = await call("retry", { id: args.id });
        if (r.error) return errorResult(r.error.code || "retry_failed", r.error.message);
        if (r.data.error) return errorResult(r.data.error.code, r.data.error.message);
        return toolResult({ job: r.data.job, retried: args.id });
      }
      case "list_jobs": {
        const r = await call("list", { limit: Math.min(100, Math.max(1, Number(args.limit) || 20)), state: args.state });
        if (r.error) return errorResult(r.error.code, r.error.message);
        return toolResult({ jobs: r.data.jobs });
      }
      case "list_gallery": {
        const r = await call("gallery", {});
        if (r.error) return errorResult(r.error.code, r.error.message);
        const n = Math.min(200, Math.max(1, Number(args.limit) || 24));
        const type = args.type || "all";
        return toolResult({ ...(type !== "films" ? { videos: r.data.videos.slice(0, n) } : {}), ...(type !== "videos" ? { films: r.data.films.slice(0, n) } : {}) });
      }
      case "get_capabilities": {
        const meta = await call("meta", {});
        const m = meta.data || {};
        const sec = args.section || "all";
        const out = { version: VERSION };
        if (["all", "limits"].includes(sec)) out.limits = { ...pick(limitsObj || limits(ctx.env)), maxBodyBytes: 393216 };
        if (["all", "limits"].includes(sec)) out.queue = { active: m.active, queued: m.queued, dailyMachineMinutesUsed: m.daily?.minutes, dailyMachineMinutesMax: m.daily?.max, jobsToday: m.daily?.jobs };
        if (["all", "scenes"].includes(sec)) {
          out.scenes = Object.fromEntries(SCENE_IDS.map((id) => [id, { desc: SCENES[id].desc, cost: SCENES[id].cost, text: SCENES[id].text || false, params: SCENES[id].params }]));
          out.commonSceneParams = COMMON_SCENE_PARAMS;
          out.palettes = PALETTE_IDS;
        }
        if (["all", "sfx"].includes(sec)) out.sfx = Object.fromEntries(Object.entries(SFX_CATALOG).map(([k, c]) => [k, { group: c.group, desc: c.desc, dur: c.dur, freq: c.freq, amp: c.amp, params: c.params || undefined, requires: c.requires }]));
        if (["all", "music"].includes(sec)) {
          out.musicStyles = Object.fromEntries(MUSIC_STYLE_IDS.map((id) => [id, { desc: MUSIC_STYLES[id].desc, bpm: MUSIC_STYLES[id].bpm, mode: MUSIC_STYLES[id].mode, progression: MUSIC_STYLES[id].progression, intensity: MUSIC_STYLES[id].intensity, drums: MUSIC_STYLES[id].drums, instruments: MUSIC_STYLES[id].instruments }]));
          out.drumPatterns = DRUM_PATTERNS;
          out.modes = Object.keys(MODES);
          out.voices = KOKORO_VOICES;
          out.instruments = { bass: BASS_INSTRUMENTS, pad: PAD_INSTRUMENTS, lead: LEAD_INSTRUMENTS };
          out.groups = SFX_GROUPS;
        }
        if (["all", "runtime"].includes(sec)) out.runtime = { version: VERSION, bundleHash: m.bundleHash, snapshot: m.snapshotName, toolchain: m.runtimeInfo || null, throughput: m.throughput || null };
        return toolResult(out);
      }
      case "get_manual": {
        const text = buildFullManual(ctx.origin, ctx.live);
        const section = args.section || "all";
        const slice = manualSection(text, section);
        if (slice === null) return errorResult("invalid_field", `Unknown section "${section}". Sections: start, spec, scenes, audio, voice, captions, post, films, api, rules, sfx, all.`);
        return toolResult({ section, text: slice });
      }
      case "estimate_render": {
        if (!args.spec || typeof args.spec !== "object") return errorResult("missing_field", "Pass spec (a render_video spec).");
        try {
          const v = validateSpec(args.spec, { limits: limitsObj || limits(ctx.env) });
          const est = ctx.throughputK ? estimateRender(v.spec, limitsObj || limits(ctx.env), ctx.throughputK) : v.estimate;
          return toolResult({ valid: true, warnings: v.warnings, estimate: est, normalizedSpec: v.spec });
        } catch (err) {
          return toolResult({ valid: false, error: { code: err.code || "invalid_spec", message: err.message, field: err.extra?.field, hint: err.extra?.hint }, estimate: err.extra?.estimate || null, maxDurationSeconds: err.extra?.maxDurationSeconds || null }, !err.status || err.status >= 400);
        }
      }
      default:
        return { jsonrpcError: { code: -32601, message: `Unknown tool "${name}"` } };
    }
  } catch (err) {
    return errorResult(err.code || "internal_error", err.message || String(err), err.status ? { status: err.status } : {});
  }
}

function isTerminal(state) {
  return ["done", "failed", "timeout", "cancelled", "missing"].includes(state);
}

function withHints(obj, ctx, kind) {
  const id = kind === "job" ? obj.job?.id : obj.film?.id;
  return {
    ...obj,
    next: id
      ? [
          `poll: wait_for_job { ids: ["${id}"] } (or GET ${ctx.origin}/${kind === "job" ? `status/${id}` : `films/${id}`}) until state == "done"`,
          `then: ${kind === "job" ? "job.result.videoUrl / posterUrl (also in the gallery)" : "film.result.videoUrl; chapters[].start/end give the timeline"}`,
          "errors come with error.code + message (+ log); fix the spec and resubmit or retry_job",
        ]
      : undefined,
  };
}

function pick(o) {
  const { maxBodyBytes, ...rest } = o || {};
  return rest;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

