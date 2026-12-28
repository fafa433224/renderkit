import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "./api";
import type { Capabilities, MusicStyleDef, SceneDef, SfxDef } from "../types/renderkit";
import { SCENES, COMMON_SCENE_PARAMS } from "../../worker/lib/scene_index.js";
import { SFX_CATALOG, SFX_GROUPS } from "../../worker/lib/sfx_catalog.js";
import { MUSIC_STYLES, DRUM_PATTERNS, MODES } from "../../worker/lib/music_styles.js";
import { ASPECTS, FPS_VALUES, QUALITY_PRESETS, CAPTION_STYLES, KOKORO_VOICES, FONT_IDS, PALETTE_IDS, OUTPUTS, VERSION, limits } from "../../edge/lib/config.js";

export const STATIC = {
  aspects: ASPECTS as unknown as Record<string, [number, number]>,
  fpsValues: FPS_VALUES as number[],
  quality: QUALITY_PRESETS,
  captionStyles: CAPTION_STYLES as string[],
  voices: KOKORO_VOICES as string[],
  fonts: FONT_IDS as string[],
  palettes: PALETTE_IDS as string[],
  outputs: OUTPUTS as string[],
  limits: limits({}),
};

/** Capabilities assembled from the static catalogs (same shape as GET /api/capabilities). */
export function staticCapabilities(): Capabilities {
  const L = STATIC.limits;
  return {
    version: VERSION,
    liveUrl: "https://renderkit.neuronbeyond.workers.dev",
    limits: { maxClipSeconds: L.maxClipSeconds, maxFilmSeconds: L.maxFilmSeconds, maxJobMinutes: L.maxJobMinutes, maxSegments: L.maxSegments, maxBodyBytes: L.maxBodyBytes },
    queue: { active: 0, queued: 0, dailyMachineMinutesUsed: 0, dailyMachineMinutesMax: L.dailyMachineMinutes, jobsToday: 0 },
    scenes: SCENES as unknown as Record<string, SceneDef>,
    commonSceneParams: COMMON_SCENE_PARAMS,
    sfx: SFX_CATALOG as unknown as Record<string, SfxDef>,
    sfxGroups: SFX_GROUPS,
    musicStyles: MUSIC_STYLES as unknown as Record<string, MusicStyleDef>,
    drumPatterns: DRUM_PATTERNS,
    modes: Object.keys(MODES),
    voices: [...STATIC.voices],
    fonts: [...STATIC.fonts],
    palettes: [...STATIC.palettes],
    quality: { draft: { desc: QUALITY_PRESETS.draft.desc }, standard: { desc: QUALITY_PRESETS.standard.desc }, high: { desc: QUALITY_PRESETS.high.desc } },
    captionStyles: [...STATIC.captionStyles],
    aspects: Object.keys(ASPECTS) as Capabilities["aspects"],
    outputs: [...STATIC.outputs] as Capabilities["outputs"],
    runtime: null,
    throughput: { samples: 0, msPerPx: null },
  };
}

export interface CapsCtx {
  caps: Capabilities;
  /** "live" = from GET /api/capabilities, "static" = bundled catalogs (still loading), "error" = fetch failed, using static */
  status: "live" | "static" | "error";
  loading: boolean;
  error: string | null;
  refresh: () => void;
  at: number | null;
}
const Ctx = createContext<CapsCtx | null>(null);

export function CapabilitiesProvider({ children }: { children: ReactNode }) {
  const [caps, setCaps] = useState<Capabilities>(() => staticCapabilities());
  const [status, setStatus] = useState<CapsCtx["status"]>("static");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState<number | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .capabilities()
      .then((c) => {
        if (cancelled || !c || typeof c !== "object" || !c.scenes) return;
        setCaps(c);
        setStatus("live");
        setError(null);
        setAt(Date.now());
      })
      .catch((e: Error) => {
        if (cancelled) return;
        setStatus("error");
        setError(e?.message || "capabilities unavailable");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tick]);

  const refresh = useCallback(() => setTick((t) => t + 1), []);
  const value = useMemo(() => ({ caps, status, loading, error, refresh, at }), [caps, status, loading, error, refresh, at]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCapabilities(): CapsCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useCapabilities must be used inside <CapabilitiesProvider>");
  return ctx;
}

export function sceneDef(caps: Capabilities, id: string): SceneDef | null {
  return caps?.scenes?.[id] || null;
}

/** Is this preset's text input mandatory (validator rejects the render otherwise)? */
export function textRequirement(caps: Capabilities, id: string): "required" | "optional" | false {
  return sceneDef(caps, id)?.text ?? false;
}

/** Defaults for a preset's params ({ key: default }), honouring live capabilities. */
export function sceneParamDefaults(caps: Capabilities, id: string): Record<string, unknown> {
  const def = sceneDef(caps, id);
  if (!def?.params) return {};
  return Object.fromEntries(Object.entries(def.params).map(([k, p]) => [k, p.default]));
}

export const COMMON_DEFAULTS: Record<string, unknown> = Object.fromEntries(
  Object.entries(COMMON_SCENE_PARAMS).map(([k, p]) => [k, p.default]),
);

export interface OptionGroup { id: string; label: string; options: { value: string; label: string }[] }

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Kokoro voices grouped by locale/gender ("af_heart" → American female, "Heart"). */
export function voiceGroups(voices: string[]): OptionGroup[] {
  const meta: Record<string, string> = { af: "American · Female", am: "American · Male", bf: "British · Female", bm: "British · Male" };
  const groups = new Map<string, OptionGroup>();
  for (const v of voices || []) {
    const prefix = v.split("_")[0];
    const id = meta[prefix] ? prefix : "other";
    if (!groups.has(id)) groups.set(id, { id, label: meta[id] || "Other", options: [] });
    groups.get(id)!.options.push({ value: v, label: cap(v.slice(prefix.length + 1)) });
  }
  return [...groups.values()];
}

/** Best-effort resolution/fps lists with static fallbacks. */
export function aspectsOf(caps: Capabilities): string[] {
  return caps?.aspects?.length ? caps.aspects : Object.keys(STATIC.aspects);
}
export function voicesOf(caps: Capabilities): string[] {
  return caps?.voices?.length ? caps.voices : STATIC.voices;
}
export function modesOf(caps: Capabilities): string[] {
  return caps?.modes?.length ? caps.modes : Object.keys(MODES);
}
export function captionStylesOf(caps: Capabilities): string[] {
  return caps?.captionStyles?.length ? caps.captionStyles : STATIC.captionStyles;
}
export function palettesOf(caps: Capabilities): string[] {
  return caps?.palettes?.length ? caps.palettes : STATIC.palettes;
}
export function outputsOf(caps: Capabilities): string[] {
  return caps?.outputs?.length ? caps.outputs : STATIC.outputs;
}
