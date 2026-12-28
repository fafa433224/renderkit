import { useMemo, useState } from "react";
import { Code2, Sparkles, Wand2 } from "lucide-react";
import type { SceneParamDef } from "../../types/renderkit";
import { useStudio } from "../../lib/studio";
import { COMMON_DEFAULTS, palettesOf, sceneDef, sceneParamDefaults, useCapabilities } from "../../lib/capabilities";
import { HTML_TEMPLATE, CSS_TEMPLATE, JS_TEMPLATE, GLSL_TEMPLATE } from "../../lib/samples";
import { PALETTES, getPalette } from "../../lib/palettes";
import { isHex } from "../../lib/color";
import { sceneLabel } from "../../lib/format";
import { previewNote } from "../../lib/preview";
import { cn, num } from "../../lib/cn";
import { Field, NumberInput, Section, SegmentedControl, Slider, TextInput } from "../ui";
import { ParamField } from "./ParamField";
import { CodeEditor } from "./CodeEditor";

const COMMON_ORDER = ["speed", "intensity", "hueShift", "glow", "zoom", "kaleido"] as const;

export function ScenePanel({ glslError }: { glslError: string | null }) {
  const { spec, update } = useStudio();
  const { caps } = useCapabilities();
  const scenes = caps.scenes || {};
  const ids = Object.keys(scenes);
  const id = spec.scene.id;
  const def = sceneDef(caps, id);
  const commonDefs = caps.commonSceneParams || {};
  const palettes = palettesOf(caps);
  const setCommon = (k: string, v: unknown) => update((s) => ({ ...s, common: { ...s.common, [k]: v } }));
  const setParam = (k: string, v: unknown) => update((s) => ({ ...s, scene: { ...s.scene, params: { ...s.scene.params, [k]: v } } }));
  const pickScene = (next: string) =>
    update((s) => ({
      ...s,
      scene: {
        id: next,
        params: next === "custom" || next === "glsl" ? {} : sceneParamDefaults(caps, next),
        shader: next === "glsl" ? (s.scene.shader || GLSL_TEMPLATE) : s.scene.shader,
        html: next === "custom" ? (s.scene.html || HTML_TEMPLATE) : s.scene.html,
        css: next === "custom" ? (s.scene.css || CSS_TEMPLATE) : s.scene.css,
        js: next === "custom" ? (s.scene.js || JS_TEMPLATE) : s.scene.js,
      },
    }));
  const setCode = (k: "shader" | "html" | "css" | "js", v: string) => update((s) => ({ ...s, scene: { ...s.scene, [k]: v } }));
  const params = useMemo(() => Object.entries(def?.params || {}), [def]);
  const [codeTab, setCodeTab] = useState<"html" | "css" | "js">("html");
  const note = previewNote(id);

  return (
    <div className="space-y-6">
      <h2 className="font-display text-sm font-semibold tracking-tight">Scene</h2>

      <Section title="Preset" description={def ? def.desc : "Pick a procedural scene, custom code or a GLSL shader."} action={<span className="hidden font-mono text-[10px] text-ink-4 sm:inline">{ids.length + 1} scenes</span>}>
        <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Scene preset">
          {[...ids, "custom"].map((sid) => {
            const d = scenes[sid];
            const active = id === sid;
            const custom = sid === "custom";
            return (
              <button key={sid} type="button" role="radio" aria-checked={active} onClick={() => pickScene(sid)} title={d?.desc || "Your HTML / CSS / JS"}
                className={cn("flex min-w-0 items-center justify-between gap-1.5 rounded-lg border px-2.5 py-2 text-left transition-colors", active ? "border-accent/60 bg-accent/[0.07]" : "border-line hover:border-line-2 hover:bg-surface-2", custom && !active && "border-dashed")}>
                <span className={cn("truncate text-xs font-medium", active ? "text-accent" : "text-ink")}>{custom ? "Custom code" : sceneLabel(sid)}</span>
                {d && <span className="shrink-0 font-mono text-[10px] text-ink-4 tabular">×{d.cost}</span>}
                {custom && <Code2 className="size-3.5 shrink-0 text-violet" />}
              </button>
            );
          })}
        </div>
        {def && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[10px] text-ink-4">{id}</span>
            {def.webgl && <span className="rounded bg-info/15 px-1.5 py-0.5 text-[10px] font-medium text-info">WebGL</span>}
            {def.text === "required" && <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent">needs text</span>}
            {def.text === "optional" && <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[10px] font-medium text-ink-3">uses text</span>}
            <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[10px] font-medium text-ink-3">cost ×{def.cost}</span>
          </div>
        )}
      </Section>

      {id === "custom" ? (
        <Section title="Custom scene" description="Deterministic: use the virtual clock, never real time. Assets cannot be loaded.">
          <SegmentedControl ariaLabel="Code file" size="xs" value={codeTab} onChange={setCodeTab} options={[{ value: "html", label: "HTML" }, { value: "css", label: "CSS" }, { value: "js", label: "JS" }]} />
          <CodeEditor
            key={codeTab}
            language={codeTab}
            value={spec.scene[codeTab]}
            onChange={(v) => setCode(codeTab, v)}
            minLines={10}
            maxLines={26}
            hint={codeTab === "js" ? "Define window.renderFrame(time, frame, rk) and read window.__RK__ / __EVENTS__ / __CUTS__." : codeTab === "html" ? "Body markup. The runtime wraps it with your CSS and JS." : "Plain CSS, no external @import."}
          />
          <div className="flex flex-wrap gap-1 text-[10px] text-ink-4">
            <span className="rounded bg-surface-3 px-1.5 py-0.5 font-mono">html {spec.scene.html.length} chars</span>
            <span className="rounded bg-surface-3 px-1.5 py-0.5 font-mono">css {spec.scene.css.length}</span>
            <span className="rounded bg-surface-3 px-1.5 py-0.5 font-mono">js {spec.scene.js.length}</span>
            <span className="rounded bg-surface-3 px-1.5 py-0.5 font-mono">limits 200k / 64k / 128k</span>
          </div>
        </Section>
      ) : id === "glsl" ? (
        <Section title="GLSL fragment shader" description="Uniforms: u_time, u_resolution, u_energy, u_beat, u_cut, u_seed, u_bass, u_mid, u_high, u_progress."
          action={<button type="button" onClick={() => setCode("shader", GLSL_TEMPLATE)} className="inline-flex items-center gap-1 text-[11px] text-ink-3 hover:text-ink"><Wand2 className="size-3" /> Load example</button>}>
          <CodeEditor language="GLSL ES 3.00" value={spec.scene.shader} onChange={(v) => setCode("shader", v)} minLines={12} maxLines={28} error={glslError ? "Shader did not compile — details on the preview." : undefined} hint="Compiled live in the preview. #version 300 es with an out vec4 is recommended; GLSL 1.00 (gl_FragColor) also compiles." />
        </Section>
      ) : (
        <>
          {params.length > 0 && (
            <Section title={`${sceneLabel(id)} params`} description={def?.desc}>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {params.map(([k, p]: [string, SceneParamDef]) => (
                  <ParamField key={k} defKey={k} def={p} value={spec.scene.params[k] ?? p.default} onChange={(v) => setParam(k, v)} />
                ))}
              </div>
              {params.some(([, p]) => p.type === "object") && <p className="text-[10px] text-ink-4">Object params accept JSON (≤ 20 KB).</p>}
            </Section>
          )}
        </>
      )}

      {(id !== "custom") && (
        <Section title="Common" description="Shared by every preset (and passed to GLSL scenes).">
          <Field label="Palette">
            <PalettePicker value={spec.common.palette} onChange={(v) => setCommon("palette", v)} ids={palettes} />
          </Field>
          <Field label="Background" hint="Leave empty for the palette's background.">
            <div className="flex items-center gap-2">
              <ColorBox value={spec.common.bg || getPalette(spec.common.palette, spec.common.hueShift).bg} onChange={(v) => setCommon("bg", v)} />
              <TextInput mono value={spec.common.bg ?? ""} maxLength={7} placeholder="auto" ariaLabel="Background colour hex" onChange={(v) => setCommon("bg", v === "" ? null : v)} className={cn("w-24", spec.common.bg !== null && !isHex(spec.common.bg) && "border-warn/60")} />
              {spec.common.bg !== null && <button type="button" onClick={() => setCommon("bg", null)} className="text-[11px] text-ink-3 hover:text-ink">Auto</button>}
            </div>
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {COMMON_ORDER.map((k) => {
              const d = commonDefs[k];
              const defV = num(COMMON_DEFAULTS[k], 1);
              const v = num(spec.common[k], defV);
              if (k === "kaleido") return <NumberInput key={k} label="Kaleido" value={v} onChange={(x) => setCommon(k, x ?? 1)} min={1} max={12} step={1} integer suffix="sectors" hint="1 = off" />;
              return (
                <Slider key={k} value={v} min={d?.min ?? (k === "hueShift" ? -180 : 0)} max={d?.max ?? (k === "hueShift" ? 180 : k === "speed" ? 6 : k === "intensity" ? 2 : k === "glow" ? 3 : 4)} step={k === "speed" ? 0.05 : 0.01}
                  label={k.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase())} hint={d?.help} format={k === "hueShift" ? (x) => `${x.toFixed(0)}°` : k === "speed" ? (x) => `${x.toFixed(2)}×` : undefined}
                  onChange={(x) => setCommon(k, x)} />
              );
            })}
          </div>
        </Section>
      )}
      <p className="flex items-start gap-1.5 text-[11px] leading-snug text-ink-4"><Sparkles className="mt-0.5 size-3 shrink-0" /> {note}</p>
    </div>
  );
}

/** Palette swatch grid (5-colour strip + name). */
function PalettePicker({ value, onChange, ids }: { value: string; onChange: (v: string) => void; ids: string[] }) {
  return (
    <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Palette">
      {ids.map((p) => {
        const pal = PALETTES[p];
        const active = value === p;
        return (
          <button key={p} type="button" role="radio" aria-checked={active} title={p} onClick={() => onChange(p)}
            className={cn("overflow-hidden rounded-md border text-left transition-colors", active ? "border-accent" : "border-line hover:border-line-2")}>
            <div className="flex h-4 w-full">
              {(pal?.colors || ["#27272a"]).map((c, i) => <span key={i} className="flex-1" style={{ background: c }} />)}
            </div>
            <div className={cn("px-1.5 py-1 text-[10px] font-medium capitalize", active ? "text-accent" : "text-ink-2")} style={{ background: pal?.bg }}>{p}</div>
          </button>
        );
      })}
    </div>
  );
}

function ColorBox({ value, onChange, label }: { value: string; onChange: (v: string) => void; label?: string }) {
  return (
    <label className="flex h-8 w-10 shrink-0 cursor-pointer items-center justify-center rounded-md border border-line bg-[#0a0a0c] p-0.5 hover:border-line-2" title={label || "Pick colour"}>
      <input type="color" aria-label={label || "Pick colour"} value={isHex(value) ? value : "#000000"} onChange={(e) => onChange(e.target.value)} className="h-full w-full cursor-pointer appearance-none border-0 bg-transparent p-0" />
    </label>
  );
}
