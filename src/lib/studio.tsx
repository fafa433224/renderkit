import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { RenderSpecInput } from "../types/renderkit";
import { defaultSpec, loadDraft, normalizeSpec, saveDraft, toRenderSpecInput, type StudioSpec } from "./spec";

interface StudioCtx {
  spec: StudioSpec;
  update: (fn: (s: StudioSpec) => StudioSpec) => void;
  set: (s: StudioSpec) => void;
  /** new draft (default or given template) */
  reset: (s?: StudioSpec) => void;
  /** flat API input + a cache key */
  input: RenderSpecInput;
  inputKey: string;
}
const Ctx = createContext<StudioCtx | null>(null);

/** Holds the Studio draft (persisted to localStorage, debounced) for the whole app. */
export function StudioProvider({ children }: { children: ReactNode }) {
  const [spec, setSpec] = useState<StudioSpec>(() => loadDraft() || defaultSpec());
  useEffect(() => {
    const t = window.setTimeout(() => saveDraft(spec), 350);
    return () => window.clearTimeout(t);
  }, [spec]);

  const update = useCallback((fn: (s: StudioSpec) => StudioSpec) => setSpec((s) => fn(s)), []);
  const set = useCallback((s: StudioSpec) => setSpec(normalizeSpec(s)), []);
  const reset = useCallback((s?: StudioSpec) => setSpec(s ? normalizeSpec(s) : defaultSpec()), []);

  const input = useMemo(() => toRenderSpecInput(spec), [spec]);
  const inputKey = useMemo(() => JSON.stringify(input), [input]);
  const value = useMemo(() => ({ spec, update, set, reset, input, inputKey }), [spec, update, set, reset, input, inputKey]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStudio(): StudioCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useStudio must be used inside <StudioProvider>");
  return ctx;
}
