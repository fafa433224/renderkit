export type AspectRatio = "9:16" | "16:9" | "1:1";

export type SynthDefName =
  | "rk_whoosh"
  | "rk_riser"
  | "rk_impact"
  | "rk_ui_blip"
  | "rk_glitch"
  | "rk_kick"
  | "rk_snare"
  | "rk_hat"
  | "rk_sub_bass"
  | "rk_reese"
  | "rk_piano"
  | "rk_string_pluck"
  | "rk_fm_bell"
  | "rk_pad"
  | "rk_granular"
  | "rk_elements"
  | "rk_spectral_pad";

export interface AudioGraphNode {
  id: string;
  type: SynthDefName;
  time: number;
  dur: number;
  freq: number;
  amp: number;
  bus: 16 | 18;
}

export interface TimelineEvent {
  time: number;
  type: string;
  intensity: number;
  synth?: SynthDefName;
  freq?: number;
  dur?: number;
}

export interface AccelerandoConfig {
  enabled: boolean;
  start: number;
  end: number;
  from: number;
  to: number;
}

export interface RenderComposition {
  id: string;
  title: string;
  concept: string;
  beats: number;
  aspect: AspectRatio;
  width: number;
  height: number;
  fps: number;
  duration: number;
  gpu: boolean;
  hookOpenLoop: string;
  requireNonBlankFrame0: boolean;
  shaderSource: string;
  headlineText: string;
  sublineText: string;
  beatLock: boolean;
  explicitCuts: number[];
  accelerando: AccelerandoConfig;
  bpm: number;
  audioGraph: AudioGraphNode[];
  voiceoverText: string;
  voiceoverVoice: string;
}

export interface ValidationCheck {
  id: string;
  label: string;
  passed: boolean;
  severity: "error" | "warn" | "pass";
  detail: string;
}

export interface JobStatusRecord {
  jobId: string;
  state:
    | "queued"
    | "creating"
    | "uploading"
    | "rendering"
    | "uploading_to_github"
    | "updating_gallery"
    | "cleanup"
    | "done"
    | "failed"
    | "timeout";
  title: string;
  concept: string;
  aspect: AspectRatio;
  width: number;
  height: number;
  fps: number;
  duration: number;
  mode: "instabox-live" | "studio-local";
  warnings: string[];
  cutTimes: number[];
  createdAt: string;
  updatedAt: string;
  videoUrl?: string;
  releaseUrl?: string;
  galleryUrl?: string;
  error?: string;
}

export interface BlueprintFile {
  path: string;
  content: string;
}
