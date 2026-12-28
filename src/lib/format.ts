import type { CaptionPosition, CaptionStyle, JobStage, JobState, PostSpec, QualityId, TransitionType } from "../types/renderkit";
import type { Tone } from "./cn";

export const JOB_STATE: Record<JobState, { label: string; tone: Tone; active: boolean }> = {
  queued: { label: "Queued", tone: "neutral", active: true },
  creating: { label: "Creating machine", tone: "info", active: true },
  provisioning: { label: "Provisioning", tone: "info", active: true },
  rendering: { label: "Rendering", tone: "accent", active: true },
  publishing: { label: "Publishing", tone: "violet", active: true },
  done: { label: "Done", tone: "ok", active: false },
  failed: { label: "Failed", tone: "err", active: false },
  timeout: { label: "Timed out", tone: "err", active: false },
  cancelled: { label: "Cancelled", tone: "neutral", active: false },
};

export const isTerminal = (state: JobState) => !JOB_STATE[state]?.active;
export const isActiveState = (state: JobState | undefined) => !!state && JOB_STATE[state].active;

/** Ordered render stages as they appear on the machine (after provisioning). */
export const STAGES: { id: Exclude<JobStage, null | "stitch">; label: string; desc: string }[] = [
  { id: "machine", label: "Machine ready", desc: "Machine boots, runtime bundle uploaded" },
  { id: "runtime", label: "Runtime", desc: "Node, Chromium, SuperCollider, Kokoro start" },
  { id: "audio", label: "Audio synthesis", desc: "SuperCollider NRT renders music + SFX" },
  { id: "voice", label: "Voiceover", desc: "Kokoro TTS segments + captions alignment" },
  { id: "frames", label: "Frame capture", desc: "Deterministic Chromium capture per page" },
  { id: "encode", label: "Encode", desc: "x264 encode + audio mux + ducking" },
  { id: "publish", label: "Publish", desc: "Upload to GitHub Releases, gallery entry" },
];
const STAGE_LABEL: Record<string, string> = { ...Object.fromEntries(STAGES.map((s) => [s.id, s.label])), stitch: "Stitching chapters" };
export const stageLabel = (stage: JobStage | string | null | undefined) => (stage ? STAGE_LABEL[stage] || stage : null);

/** Human label for a scene id ("kinetic-type" → "Kinetic Type"). */
export function sceneLabel(id: string | null | undefined): string {
  if (!id) return "—";
  if (id === "glsl") return "GLSL shader";
  if (id === "custom") return "Custom code";
  return id.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function fmtClock(sec: number, tenths = false): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  const mm = m ? `${m}:` : "";
  const pad = m ? String(Math.floor(r)).padStart(2, "0") : String(Math.floor(r));
  return tenths ? `${mm}${pad}.${Math.floor((r % 1) * 10)}` : `${mm}${pad}`;
}

export function fmtDur(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return "—";
  return fmtClock(sec);
}

export function fmtSec(sec: number, digits = 1): string {
  return `${Number(sec).toFixed(digits)}s`;
}

/** Milliseconds → "143ms" / "18.4s" / "2m 12s". */
export function fmtMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return `${m}m ${s}s`;
}

/** Machine-minutes → "38s" / "1.2 min" / "3 min 20s". */
export function fmtMin(minutes: number | null | undefined): string {
  if (minutes == null || !Number.isFinite(minutes)) return "—";
  if (minutes < 1) return `${Math.max(1, Math.round(minutes * 60))}s`;
  if (minutes < 10) {
    const m = Math.floor(minutes);
    const s = Math.round((minutes - m) * 60);
    return s >= 59 ? `${m + 1} min` : s ? `${m} min ${s}s` : `${m} min`;
  }
  return `${minutes.toFixed(1)} min`;
}

export function fmtNum(n: number, digits = 0): string {
  return Number(n).toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

export function relTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const diff = Math.max(0, now - t) / 1000;
  if (diff < 45) return "just now";
  if (diff < 3600) return `${Math.round(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.round(diff / 3600)}h ago`;
  if (diff < 86400 * 7) return `${Math.round(diff / 86400)}d ago`;
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
}

export const CAPTION_STYLES: { id: CaptionStyle; label: string; desc: string }[] = [
  { id: "auto", label: "Auto", desc: "Best style for the scene" },
  { id: "boxed", label: "Boxed", desc: "Solid box behind each line" },
  { id: "karaoke", label: "Karaoke", desc: "Word highlight in time" },
  { id: "minimal", label: "Minimal", desc: "Plain text with a soft shadow" },
  { id: "caption", label: "Caption", desc: "Broadcast-style white on black" },
  { id: "lower-third", label: "Lower third", desc: "Name-tag style banner" },
];
export const CAPTION_POSITIONS: { id: CaptionPosition; label: string }[] = [
  { id: "bottom", label: "Bottom" },
  { id: "top", label: "Top" },
  { id: "center", label: "Center" },
];
export const QUALITY_LABEL: Record<QualityId, { label: string; short: string }> = {
  draft: { label: "Draft", short: "Fast previews" },
  standard: { label: "Standard", short: "Delivery" },
  high: { label: "High", short: "2× supersampled" },
};
export const TRANSITIONS: { id: TransitionType; label: string }[] = [
  { id: "cut", label: "Cut" },
  { id: "fade", label: "Fade" },
  { id: "dip", label: "Dip" },
];
export const POST_LABELS: Record<keyof PostSpec, string> = {
  bloom: "Bloom", vignette: "Vignette", grain: "Grain", chroma: "Chromatic aberration", contrast: "Contrast", saturation: "Saturation",
  temperature: "Temperature", sharpen: "Sharpen", letterbox: "Letterbox", fadeIn: "Fade in", fadeOut: "Fade out", fadeColor: "Fade colour",
};
