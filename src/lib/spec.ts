/**
 * Studio draft model and its conversion to the API's loose input (RenderSpecInput).
 *
 * IMPORTANT (contract): validate.js (edge/lib/validate.js) reads a FLAT spec —
 * `scene: "<preset-id>"` (string) + `sceneParams: {...}` + top-level `shader` /
 * `html` / `css` / `js`. The nested `scene: { id, params }` shape in the
 * RenderSpec type is the validator's *output* (normalized), not its input.
 */
import type {
  Aspect, CaptionPosition, CaptionStyle, OutputFormat, PostSpec, QualityId, RenderSpecInput, SceneParamDef, SfxEvent, TransitionType,
} from "../types/renderkit";
import { ASPECTS, FPS_VALUES, POST_DEFAULTS } from "../../edge/lib/config.js";
import { SCENES } from "../../worker/lib/scene_index.js";
import { MUSIC_STYLES, DRUM_PATTERNS, MODES, LEAD_INSTRUMENTS, BASS_INSTRUMENTS, PAD_INSTRUMENTS } from "../../worker/lib/music_styles.js";
import { num } from "./cn";

export const DRAFT_VERSION = 2;
export const DRAFT_KEY = "renderkit.studio.draft.v2";

export interface CommonParams {
  palette: string;
  bg: string | null;
  speed: number;
  intensity: number;
  hueShift: number;
  glow: number;
  zoom: number;
  kaleido: number;
}

export interface SceneSelection {
  id: string;
  params: Record<string, unknown>;
  shader: string;
  html: string;
  css: string;
  js: string;
}

export type DrumPart = "kick" | "snare" | "hat" | "perc";
export interface MusicOverrides {
  bpm: number | null;
  key: string | null;
  mode: string | null;
  barsPerChord: number | null;
  swing: number | null;
  humanize: number | null;
  intensity: number | null;
  seed: number | null;
  transpose: number | null;
  reverb: number | null;
  progressionMode: "fixed" | "auto";
  progression: string[];
  autoChords: number;
  /** "auto" = style default; otherwise a pattern name or "none". */
  drums: Record<DrumPart, string>;
  instruments: { bass: string; pad: string; lead: string; arp: boolean | null; choir: boolean | null; stab: boolean | null };
  mix: Record<string, number | null>;
  fx: boolean | null;
  vinyl: boolean | null;
  hatRolls: boolean | null;
  sections: { at: number; intensity: number | null; name: string }[];
}

export interface AudioSettings {
  musicOn: boolean;
  musicStyle: string;
  music: MusicOverrides;
  sfx: SfxEvent[];
  /** bpm used when there is no music (SFX/cuts tempo). */
  bpm: number;
  mix: { music: number; sfx: number; voice: number; duck: number };
  lufs: number;
  truePeak: number;
  mute: boolean;
}

export interface VoiceSegment { time: number; text: string; voice: string | null; gap: number | null }
export interface VoiceSettings {
  on: boolean;
  mode: "text" | "segments";
  text: string;
  segments: VoiceSegment[];
  voice: string;
  speed: number;
  leadIn: number;
  gap: number;
}

export interface CaptionSettings {
  enabled: "auto" | "on" | "off";
  style: CaptionStyle;
  position: CaptionPosition;
  scale: number;
  maxChars: number;
  align: "left" | "center" | "right";
}
export interface WatermarkSettings { on: boolean; text: string; position: "br" | "bl" | "tr" | "tl"; opacity: number }

export interface StudioSpec {
  title: string;
  concept: string;
  tags: string[];
  aspect: Aspect;
  /** resolution preset: "half" | "base" | "max" (dims derived from the aspect) */
  resolution: "half" | "base" | "max";
  fps: number;
  duration: number;
  quality: QualityId;
  output: OutputFormat;
  scene: SceneSelection;
  common: CommonParams;
  text: { lines: string[]; headline: string; subline: string };
  audio: AudioSettings;
  voice: VoiceSettings;
  captions: CaptionSettings;
  post: PostSpec;
  watermark: WatermarkSettings;
  rhythm: { cuts: number[]; beatLock: boolean; accelerando: boolean; acc: { start: number; end: number; from: number; to: number } };
  transition: { in: { type: TransitionType; duration: number }; out: { type: TransitionType; duration: number } };
  seed: number | null;
  hookOpenLoop: string;
}

// ------------------------------------------------------------------ presets
export const SCENE_IDS = Object.keys(SCENES);
export const sceneParamsOf = (id: string): Record<string, SceneParamDef> => (SCENES as Record<string, { params?: Record<string, SceneParamDef> }>)[id]?.params || {};
export function sceneParamDefaultValues(id: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(sceneParamsOf(id)).map(([k, p]) => [k, p.default]));
}

export interface ResolutionPreset { id: "half" | "base" | "max"; label: string; tag: string; width: number; height: number }
const even = (v: number) => Math.min(1920, Math.max(320, Math.round(v / 2) * 2));
/** Resolution options for an aspect: half-size preview, the aspect's default, and a long-edge-1920 "max". */
export function resolutionPresets(aspect: Aspect): ResolutionPreset[] {
  const [bw, bh] = ASPECTS[aspect] || ASPECTS["16:9"];
  const base = { width: even(bw), height: even(bh) };
  const half = { width: even(bw / 2), height: even(bh / 2) };
  const longEdge = Math.max(bw, bh);
  const max = bw >= bh ? { width: 1920, height: even((1920 * bh) / bw) } : { width: even((1920 * bw) / bh), height: 1920 };
  return [
    { id: "half", label: `${half.width}×${half.height}`, tag: "Preview", ...half },
    { id: "base", label: `${base.width}×${base.height}`, tag: "Default", ...base },
    { id: "max", label: `${max.width}×${max.height}`, tag: "HD", ...max },
  ];
}
export function resolutionFor(spec: Pick<StudioSpec, "aspect" | "resolution">) {
  return resolutionPresets(spec.aspect).find((r) => r.id === spec.resolution) || resolutionPresets(spec.aspect)[1];
}

const NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const MUSIC_KEYS = NOTES;
export const MODES_LIST = Object.keys(MODES);
export const INSTRUMENTS = { lead: LEAD_INSTRUMENTS, bass: BASS_INSTRUMENTS, pad: PAD_INSTRUMENTS };
export const DRUM_PARTS: DrumPart[] = ["kick", "snare", "hat", "perc"];
export const drumPatternNames = (part: DrumPart) => Object.keys(DRUM_PATTERNS[part] || {});

export function defaultMusic(styleId: string): MusicOverrides {
  return {
    bpm: null, key: null, mode: null, barsPerChord: null, swing: null, humanize: null, intensity: null, seed: null, transpose: null, reverb: null,
    progressionMode: "fixed", progression: [...((MUSIC_STYLES as Record<string, { progression: string[] }>)[styleId]?.progression || [])], autoChords: 4,
    drums: { kick: "auto", snare: "auto", hat: "auto", perc: "auto" },
    instruments: { bass: "auto", pad: "auto", lead: "auto", arp: null, choir: null, stab: null },
    mix: { drums: null, bass: null, pad: null, lead: null, arp: null, choir: null },
    fx: null, vinyl: null, hatRolls: null, sections: [],
  };
}

const defaultPost = (): PostSpec => ({ ...POST_DEFAULTS, sharpen: 0, letterbox: 0, fadeIn: 0, fadeOut: 0, fadeColor: "#000000" });

export function defaultSpec(): StudioSpec {
  return {
    title: "Kinetic Type — Launch Teaser",
    concept: "RenderKit v2 turns a spec into a video: slam-in typography cut to the beat.",
    tags: ["kinetic", "launch"],
    aspect: "16:9",
    resolution: "base",
    fps: 30,
    duration: 8,
    quality: "standard",
    output: "mp4",
    scene: { id: "kinetic-type", params: sceneParamDefaultValues("kinetic-type"), shader: "", html: "", css: "", js: "" },
    common: { palette: "ember", bg: null, speed: 1, intensity: 1, hueShift: 0, glow: 1, zoom: 1, kaleido: 1 },
    text: { lines: ["RENDER", "CODE INTO VIDEO", "ONE URL", "ANY AGENT"], headline: "", subline: "" },
    audio: {
      musicOn: true, musicStyle: "synthwave", music: defaultMusic("synthwave"),
      sfx: [{ type: "impact", time: 0, dur: 0.9, freq: 55, amp: 0.9, pan: 0 }],
      bpm: 120, mix: { music: 1, sfx: 1, voice: 1, duck: 0.55 }, lufs: -14, truePeak: -1, mute: false,
    },
    voice: { on: true, mode: "text", text: "RenderKit turns code into video. Scenes, music and voice, from one URL.", segments: [], voice: "af_heart", speed: 1, leadIn: 0.12, gap: 0.25 },
    captions: { enabled: "auto", style: "auto", position: "bottom", scale: 1, maxChars: 42, align: "center" },
    post: defaultPost(),
    watermark: { on: false, text: "", position: "br", opacity: 0.6 },
    rhythm: { cuts: [2, 4, 6], beatLock: true, accelerando: false, acc: { start: 0.5, end: 8, from: 0.8, to: 0.15 } },
    transition: { in: { type: "fade", duration: 0.4 }, out: { type: "fade", duration: 0.6 } },
    seed: null,
    hookOpenLoop: "Procedural render",
  };
}

// ------------------------------------------------------------------ persistence
function deepMerge<T>(base: T, saved: unknown): T {
  if (Array.isArray(base)) return (Array.isArray(saved) ? saved : base) as unknown as T;
  if (base !== null && typeof base === "object") {
    const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      for (const k of Object.keys(out)) out[k] = deepMerge(out[k], (saved as Record<string, unknown>)[k]);
    }
    return out as T;
  }
  if (base === null) return (saved === undefined ? base : saved) as T;
  return (typeof saved === typeof base ? saved : base) as T;
}

export function normalizeSpec(input: unknown): StudioSpec {
  const spec = deepMerge(defaultSpec(), input);
  if (!SCENE_IDS.includes(spec.scene.id) && spec.scene.id !== "custom" && spec.scene.id !== "glsl") {
    spec.scene = defaultSpec().scene;
  }
  if (!spec.audio.sfx) spec.audio.sfx = [];
  if (!spec.voice.segments) spec.voice.segments = [];
  if (!spec.text.lines) spec.text.lines = [];
  if (!spec.rhythm.cuts) spec.rhythm.cuts = [];
  return spec;
}

export function loadDraft(): StudioSpec | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { spec?: unknown };
    return parsed && parsed.spec ? normalizeSpec(parsed.spec) : null;
  } catch {
    return null;
  }
}
export function saveDraft(spec: StudioSpec) {
  try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ v: DRAFT_VERSION, savedAt: Date.now(), spec })); } catch { /* quota */ }
}
export function clearDraft() {
  try { localStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
}

// ------------------------------------------------------------------ → API input
function buildMusic(m: MusicOverrides, styleId: string): Record<string, unknown> {
  const out: Record<string, unknown> = { style: styleId };
  const put = (k: string, v: unknown) => { if (v !== null && v !== undefined && v !== "") out[k] = v; };
  put("bpm", m.bpm); put("key", m.key); put("mode", m.mode); put("barsPerChord", m.barsPerChord);
  put("swing", m.swing); put("humanize", m.humanize); put("intensity", m.intensity); put("seed", m.seed);
  put("transpose", m.transpose); put("reverb", m.reverb);
  if (m.progressionMode === "auto") put("progression", m.autoChords);
  else put("progression", m.progression.map((p) => p.trim()).filter(Boolean));
  const drums = Object.fromEntries(DRUM_PARTS.filter((p) => m.drums?.[p] && m.drums[p] !== "auto").map((p) => [p, m.drums[p]]));
  if (Object.keys(drums).length) out.drums = drums;
  const inst: Record<string, unknown> = {};
  for (const k of ["bass", "pad", "lead"] as const) if (m.instruments?.[k] && m.instruments[k] !== "auto") inst[k] = m.instruments[k];
  for (const k of ["arp", "choir", "stab"] as const) if (m.instruments?.[k] !== null && m.instruments?.[k] !== undefined) inst[k] = m.instruments[k];
  if (Object.keys(inst).length) out.instruments = inst;
  const mix = Object.fromEntries(Object.entries(m.mix || {}).filter(([, v]) => v !== null && v !== undefined && typeof v === "number"));
  if (Object.keys(mix).length) out.mix = mix;
  for (const k of ["fx", "vinyl", "hatRolls"] as const) if (m[k] !== null && m[k] !== undefined) out[k] = m[k];
  if (m.sections?.length) out.sections = m.sections.map((s) => ({ at: num(s.at, 0), intensity: s.intensity ?? undefined, name: s.name?.trim() || undefined }));
  return out;
}

function cleanSfx(e: SfxEvent): SfxEvent {
  const out: SfxEvent = { type: e.type, time: num(e.time, 0), dur: num(e.dur, 0.5), freq: num(e.freq, 220), amp: num(e.amp, 0.5), pan: num(e.pan, 0) };
  for (const [k, v] of Object.entries(e)) if (!(k in out) && typeof v === "number" && Number.isFinite(v)) out[k] = v;
  return out;
}

export function commonToParams(c: CommonParams): Record<string, unknown> {
  const out: Record<string, unknown> = { palette: c.palette, speed: c.speed, intensity: c.intensity, hueShift: c.hueShift, glow: c.glow, zoom: c.zoom, kaleido: Math.round(c.kaleido) };
  if (c.bg && /^#[0-9a-fA-F]{6}$/.test(c.bg)) out.bg = c.bg;
  return out;
}

export function isAudioOnly(spec: StudioSpec) {
  return spec.output !== "mp4";
}

export function toRenderSpecInput(spec: StudioSpec): RenderSpecInput {
  const { scene } = spec;
  const sceneParams: Record<string, unknown> = { ...scene.params, ...commonToParams(spec.common) };
  const text = {
    lines: spec.text.lines.map((l) => l.trim()).filter(Boolean),
    headline: spec.text.headline.trim(),
    subline: spec.text.subline.trim(),
  };
  const input: Record<string, unknown> = {
    title: spec.title.trim() || undefined,
    concept: spec.concept.trim() || undefined,
    tags: spec.tags.map((t) => t.trim().toLowerCase()).filter(Boolean),
    aspect: spec.aspect,
    fps: spec.fps,
    duration: spec.duration,
    quality: spec.quality,
    output: spec.output,
  };
  if (spec.resolution !== "base") {
    const r = resolutionFor(spec);
    input.width = r.width;
    input.height = r.height;
  }
  input.scene = scene.id;
  if (Object.keys(sceneParams).length) input.sceneParams = sceneParams;
  if (scene.id === "glsl") input.shader = scene.shader;
  if (scene.id === "custom") { input.html = scene.html; input.css = scene.css; input.js = scene.js; }
  if (text.lines.length || text.headline || text.subline) input.text = text;
  input.captions = { enabled: spec.captions.enabled, style: spec.captions.style, position: spec.captions.position, scale: spec.captions.scale, maxChars: spec.captions.maxChars, align: spec.captions.align };
  input.post = spec.post;
  if (spec.watermark.on && spec.watermark.text.trim()) input.watermark = { text: spec.watermark.text.trim(), position: spec.watermark.position, opacity: spec.watermark.opacity };
  const audio: Record<string, unknown> = {
    sfx: spec.audio.sfx.map(cleanSfx),
    mix: spec.audio.mix,
    lufs: spec.audio.lufs,
    truePeak: spec.audio.truePeak,
    mute: spec.audio.mute,
  };
  if (spec.audio.musicOn) audio.music = buildMusic(spec.audio.music, spec.audio.musicStyle);
  else audio.bpm = spec.audio.bpm;
  input.audio = audio;
  if (spec.voice.on) {
    input.voiceover = spec.voice.mode === "segments"
      ? { segments: spec.voice.segments.map((s) => ({ time: num(s.time, 0), text: s.text, voice: s.voice || undefined, gap: s.gap ?? undefined })), voice: spec.voice.voice, speed: spec.voice.speed }
      : { text: spec.voice.text, voice: spec.voice.voice, speed: spec.voice.speed, leadIn: spec.voice.leadIn, gap: spec.voice.gap };
  }
  input.rhythm = {
    cutTimes: spec.rhythm.cuts.filter((c) => c >= 0 && c <= spec.duration),
    beatLock: spec.rhythm.beatLock,
    ...(spec.rhythm.accelerando ? { accelerando: { ...spec.rhythm.acc } } : {}),
  };
  input.transition = { in: { ...spec.transition.in, duration: spec.transition.in.type === "cut" ? 0 : spec.transition.in.duration }, out: { ...spec.transition.out, duration: spec.transition.out.type === "cut" ? 0 : spec.transition.out.duration } };
  input.hook = { openLoop: spec.hookOpenLoop.trim() || undefined, requireNonBlankFrame0: true };
  if (spec.seed !== null && Number.isFinite(spec.seed)) input.seed = Math.round(spec.seed);
  return input as RenderSpecInput;
}

/** Copyable curl (heredoc keeps any quoting in the spec safe). */
export function toCurl(input: unknown, origin = "https://renderkit.neuronbeyond.workers.dev"): string {
  return `curl -s -X POST ${origin}/render \\
  -H "Content-Type: application/json" \\
  --data-binary @- <<'EOF'
${JSON.stringify(input, null, 2)}
EOF`;
}
