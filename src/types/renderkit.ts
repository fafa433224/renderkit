/**
 * RenderKit v2 — public API contract types.
 * Mirrors edge/lib/validate.js (spec), edge/queue.js (job/film records) and the
 * gallery manifests (docs/videos.json, docs/films.json).
 */

export type Aspect = "16:9" | "9:16" | "1:1" | "4:5" | "21:9";
export type QualityId = "draft" | "standard" | "high";
export type OutputFormat = "mp4" | "mp3" | "wav";
export type CaptionStyle = "auto" | "boxed" | "karaoke" | "minimal" | "caption" | "lower-third";
export type CaptionPosition = "bottom" | "top" | "center";
export type MusicStyleId = string; // see Capabilities.musicStyles
export type TransitionType = "cut" | "fade" | "dip";

export type JobState = "queued" | "creating" | "provisioning" | "rendering" | "publishing" | "done" | "failed" | "timeout" | "cancelled";
export type JobStage = "machine" | "runtime" | "audio" | "voice" | "frames" | "encode" | "publish" | "stitch" | null;
export type JobType = "render" | "stitch";

export interface QualitySettings {
  id: QualityId;
  supersample: 1 | 2;
  capture: "png" | "jpeg";
  crf: number;
  preset: string;
  pages: number;
}

export interface SceneRef {
  id: string; // preset id | "custom" | "glsl"
  params: Record<string, unknown>;
  shader?: string;
  html?: string;
  css?: string;
  js?: string;
}

export interface TextSpec {
  lines: string[];
  headline: string;
  subline: string;
}

export interface CaptionsSpec {
  enabled: boolean;
  requested: "on" | "off" | "auto";
  style: CaptionStyle;
  position: CaptionPosition;
  scale: number;
  maxChars: number;
  align: "left" | "center" | "right";
}

export interface PostSpec {
  bloom: number; vignette: number; grain: number; chroma: number; contrast: number; saturation: number;
  temperature: number; sharpen: number; letterbox: number; fadeIn: number; fadeOut: number; fadeColor: string;
}

export interface SfxEvent {
  type: string; time: number; dur: number; freq: number; amp: number; pan: number;
  [extra: string]: unknown;
}

export interface MusicSpec {
  style: MusicStyleId; bpm: number; key: number; keyName?: string; mode: string; progression: string[]; autoChords: number;
  barsPerChord: number; swing: number; humanize: number; intensity: number; seed: number | null; transpose: number;
  drums: { kick: string; snare: string; hat: string; perc: string };
  instruments: Record<string, unknown>;
  mix: Record<string, number>;
  reverb: number; fx: boolean; vinyl: boolean; hatRolls: boolean;
  sections: { at: number; intensity: number; name: string | null }[];
}

export interface AudioSpec {
  bpm: number;
  music: MusicSpec | null;
  sfx: SfxEvent[];
  mix: { music: number; sfx: number; voice: number; duck: number };
  lufs: number; truePeak: number; mute: boolean;
}

export interface VoiceoverSpec {
  segments: { time: number; text: string; voice: string; gap: number }[] | null;
  text: string | null;
  voice: string;
  speed: number;
  leadIn: number;
  gap: number;
}

export interface RhythmSpec {
  cutTimes: number[];
  beatLock: boolean;
  accelerando: { start: number | undefined; end: number | undefined; from: number | undefined; to: number | undefined } | null;
}

export interface RenderSpec {
  title: string;
  concept: string;
  tags: string[];
  aspect: Aspect;
  width: number;
  height: number;
  fps: number;
  duration: number;
  quality: QualitySettings;
  scene: SceneRef;
  text: TextSpec | null;
  captions: CaptionsSpec;
  post: PostSpec;
  watermark: { text: string; position: "br" | "bl" | "tr" | "tl"; opacity: number } | null;
  audio: AudioSpec;
  voiceover: VoiceoverSpec | null;
  rhythm: RhythmSpec;
  transition: { in: { type: TransitionType; duration: number }; out: { type: TransitionType; duration: number } };
  output: OutputFormat;
  hook: { openLoop: string; requireNonBlankFrame0: boolean };
  seed: number | null;
}

/** Loose input accepted by the API (what agents/users send). */
export type RenderSpecInput = Partial<RenderSpec> & Record<string, unknown>;

export interface Estimate {
  frames: number;
  pixels: number;
  costFactor: number;
  msPerFrame: number;
  pages: number;
  renderMinutes: number;
  totalMinutes: number;
  withinBudget: boolean;
  maxJobMinutes: number;
  maxDurationSeconds: number;
  model: string;
}

export interface JobResult {
  videoUrl: string;
  posterUrl: string | null;
  bytes: number;
  durationSec: number;
  releaseUrl: string;
  galleryUrl: string;
  audioUrl?: string;
  captions?: { text: string; start: number; end: number }[];
  /** Large outputs: videoUrl is the HLS playlist; mp4Parts are the byte parts of the original MP4. */
  hls?: HlsInfo;
  mp4Parts?: BytePart[];
}

export interface JobStats {
  frames: number;
  fps: number;
  msPerFrame: number;
  captureMs: number;
  audioMs: number;
  voiceMs: number;
  encodeMs: number;
  totalMs: number;
  pages: number;
  pix: number;
  cost: number;
}

export interface JobRecord {
  id: string;
  type: JobType;
  state: JobState;
  stage: JobStage;
  progress: number; // 0..100
  queuePosition: number | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  elapsedSec: number;
  title: string;
  concept: string;
  aspect: Aspect;
  width: number;
  height: number;
  fps: number;
  duration: number;
  quality: QualityId;
  scene: string | null;
  output: OutputFormat;
  filmId: string | null;
  chapter: number | null;
  warnings: string[];
  error: { code: string; message: string; log?: string } | null;
  result: JobResult | null;
  stats: JobStats | null;
  runtime: { version: string; hash: string; snapshot: string | null } | null;
}

export type FilmState = "pending" | "rendering" | "stitching" | "done" | "failed";

export interface FilmChapter {
  title: string;
  jobId: string | null;
  videoUrl: string | null;
  posterUrl: string | null;
  start: number;
  end: number;
  duration: number;
  scene: string | null;
}

export interface FilmRecord {
  id: string;
  state: FilmState;
  title: string;
  concept: string;
  aspect: Aspect;
  duration: number;
  transition: { type: TransitionType; duration: number };
  chapters: FilmChapter[];
  chapterJobs: { id: string; title: string; state: JobState; progress: number }[];
  stitchJobId: string | null;
  /** videoUrl is an HLS playlist (.m3u8) for large films; mp4Parts are the byte parts of the original MP4. */
  result: { videoUrl: string; posterUrl: string | null; bytes: number; releaseUrl: string; galleryUrl: string; hls?: HlsInfo; mp4Parts?: BytePart[] } | null;
  error: { code: string; message: string } | null;
  createdAt: string;
  finishedAt: string | null;
  warnings: string[];
}

export interface FilmInput {
  title: string;
  concept?: string;
  tags?: string[];
  transition?: TransitionType | { type: TransitionType; duration: number };
  defaults?: Record<string, unknown>;
  segments: Array<Record<string, unknown>>;
}

export interface SceneParamDef { type: string; default: unknown; min?: number; max?: number; help?: string; options?: string[] }
export interface SceneDef { desc: string; cost: number; webgl?: boolean; text?: "required" | "optional" | false; params: Record<string, SceneParamDef> }
export interface SfxDef { synth: string; group: string; desc: string; dur: number; freq?: number; amp: number; params?: Record<string, string>; requires?: string }
export interface MusicStyleDef { desc: string; bpm: number; mode: string; progression: string[]; intensity: number }

export interface Capabilities {
  version: string;
  liveUrl: string;
  limits: { maxClipSeconds: number; maxFilmSeconds: number; maxJobMinutes: number; maxSegments: number; maxBodyBytes: number };
  queue: { active: number; queued: number; dailyMachineMinutesUsed: number; dailyMachineMinutesMax: number; jobsToday: number };
  scenes: Record<string, SceneDef>;
  commonSceneParams: Record<string, SceneParamDef>;
  sfx: Record<string, SfxDef>;
  sfxGroups: Record<string, string>;
  musicStyles: Record<string, MusicStyleDef>;
  drumPatterns: Record<string, Record<string, string>>;
  modes: string[];
  voices: string[];
  fonts: string[];
  palettes: string[];
  quality: Record<QualityId, { desc: string }>;
  captionStyles: string[];
  aspects: Aspect[];
  outputs: OutputFormat[];
  runtime: { version: string; snapshot: string | null; toolchain: Record<string, unknown> | null; plugins: Record<string, boolean> | null } | null;
  throughput: { samples: number; msPerPx: number | null };
}

export interface Health {
  ok: boolean;
  version: string;
  product: string;
  instaboxConfigured: boolean;
  githubConfigured: boolean;
  queue: { active: number; queued: number };
  uptimeHint: string;
  links: Record<string, string>;
}

export interface HlsSegment {
  url: string;
  duration: number;
  bytes: number;
}
export interface HlsInfo {
  playlist: string;
  targetDuration: number;
  segments: HlsSegment[];
}
export interface BytePart {
  url: string;
  bytes: number;
}

export interface VideoEntry {
  id: string;
  title: string;
  concept: string;
  aspect: Aspect;
  width: number;
  height: number;
  fps?: number;
  duration: number;
  videoUrl: string;
  posterUrl?: string | null;
  audioUrl?: string;
  hls?: { playlist: string; segments: number; targetDuration: number } | null;
  mp4Parts?: BytePart[];
  createdAt: string;
  tags?: string[];
  scene?: string | null;
  musicStyle?: string | null;
  hasVoiceover?: boolean;
  version?: string;
  filmId?: string | null;
  chapter?: number | null;
  renderSeconds?: number;
}

export interface GalleryData {
  videos: VideoEntry[];
  films: FilmRecord[];
}
