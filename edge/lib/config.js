/** RenderKit v2 — control plane constants. Imported by worker, queue, mcp and tools. */

export const VERSION = "2.0.0";
export const PRODUCT = "RenderKit";

export const INSTABOX_API_BASE = "https://api.instabox.sh/v1";
export const GITHUB_API_BASE = "https://api.github.com";

/** Server-side env overrides for local dev / the InstaBox emulator. */
export function apiBases(env) {
  return {
    instabox: env.INSTABOX_API_BASE || INSTABOX_API_BASE,
    github: env.GITHUB_API_BASE || GITHUB_API_BASE,
  };
}

export const ASPECTS = {
  "16:9": [1280, 720],
  "9:16": [720, 1280],
  "1:1": [720, 720],
  "4:5": [720, 900],
  "21:9": [1680, 720],
};

export const FPS_VALUES = [24, 25, 30, 50, 60];

export const OUTPUTS = ["mp4", "mp3", "wav"];

export const QUALITY_PRESETS = {
  draft: { id: "draft", desc: "Fast previews: JPEG capture, CRF 24, single pass.", supersample: 1, capture: "jpeg", crf: 24, preset: "veryfast", pages: 4 },
  standard: { id: "standard", desc: "Default delivery: lossless PNG capture, CRF 17.", supersample: 1, capture: "png", crf: 17, preset: "medium", pages: 4 },
  high: { id: "high", desc: "2x supersampled capture (crisp anti-aliased edges), CRF 16.", supersample: 2, capture: "png", crf: 16, preset: "medium", pages: 3 },
};

export const CAPTION_STYLES = ["auto", "boxed", "karaoke", "minimal", "caption", "lower-third"];
export const CAPTION_POSITIONS = ["bottom", "top", "center"];

export const KOKORO_VOICES = [
  "af_heart", "af_bella", "af_nicole", "af_sarah", "af_sky", // American female
  "am_adam", "am_michael", "am_patrick", // American male
  "bf_emma", "bf_isabella", // British female
  "bm_george", "bm_lewis", // British male
];

export const FONT_IDS = ["Bricolage Grotesque", "Plus Jakarta Sans", "JetBrains Mono"];

export const PALETTE_IDS = ["ember", "neon", "ocean", "aurora", "sunset", "mono", "candy", "forest", "ice", "gold", "blood", "synth", "pastel", "cyber", "earth", "noir", "royal"];

export const POST_DEFAULTS = { bloom: 0, vignette: 0.25, grain: 0.08, chroma: 0, contrast: 1.03, saturation: 1.02, temperature: 0, sharpen: 0, letterbox: 0 };

export const JOB_STATES = ["queued", "creating", "provisioning", "rendering", "publishing", "done", "failed", "timeout", "cancelled"];
export const TERMINAL_STATES = new Set(["done", "failed", "timeout", "cancelled"]);

export const JOB_TYPE = { RENDER: "render", STITCH: "stitch" };

/** Limits (defaults; env vars override at deploy time, see wrangler.toml). */
export function limits(env = {}) {
  const n = (v, d) => (Number.isFinite(Number(v)) && v !== undefined && v !== "" && v !== null ? Number(v) : d);
  return {
    maxJobMinutes: n(env.MAX_JOB_MINUTES, 45),
    maxClipSeconds: n(env.MAX_CLIP_SECONDS, 120),
    maxFilmSeconds: n(env.MAX_FILM_SECONDS, 1200),
    dailyMachineMinutes: n(env.DAILY_MACHINE_MINUTES, 150),
    jobsPerHourPerIp: n(env.JOBS_PER_HOUR_PER_IP, 10),
    jobsPerDayPerIp: n(env.JOBS_PER_DAY_PER_IP, 40),
    releaseTag: env.RELEASE_TAG || "videos-v2",
    snapshotFallback: env.SNAPSHOT_FALLBACK || "renderkit-v1",
    maxBodyBytes: 384 * 1024,
    maxSegments: 24,
    maxJobsKept: 400,
  };
}

/** Text / code size limits (chars). */
export const SIZE_LIMITS = {
  title: 120, concept: 300, tags: 8, tag: 24,
  html: 200000, css: 64000, js: 128000, shader: 48000,
  line: 160, lines: 80, voText: 6000, voSegment: 800, voSegments: 200,
  watermark: 60,
};
