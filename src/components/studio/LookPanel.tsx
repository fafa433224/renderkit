import { useState } from "react";
import { Camera, Dices, RotateCcw } from "lucide-react";
import type { Aspect, OutputFormat, QualityId } from "../../types/renderkit";
import { useStudio } from "../../lib/studio";
import { STATIC, aspectsOf, outputsOf, useCapabilities } from "../../lib/capabilities";
import { resolutionPresets, type StudioSpec } from "../../lib/spec";
import { num } from "../../lib/cn";
import { POST_LABELS, QUALITY_LABEL, TRANSITIONS } from "../../lib/format";
import { Field, FieldGrid, NumberInput, Section, SegmentedControl, Select, Slider, Switch, TextInput } from "../ui";

const rnd = (n = 4294967295) => Math.floor(Math.random() * n);

export function LookPanel() {
  const { spec, update } = useStudio();
  const { caps } = useCapabilities();
  const maxClip = caps?.limits?.maxClipSeconds || STATIC.limits.maxClipSeconds || 120;
  const aspects = aspectsOf(caps) as Aspect[];
  const outputs = outputsOf(caps);
  const resolutions = resolutionPresets(spec.aspect);
  const maxFade = Math.max(0.05, spec.duration / 2);
  const audioOnly = spec.output !== "mp4";
  const setPost = (k: keyof StudioSpec["post"], v: number | string) => update((s) => ({ ...s, post: { ...s.post, [k]: v } }));

  return (
    <div className="space-y-6">
      <h2 className="font-display text-sm font-semibold tracking-tight">Look</h2>

      <Section title="Output" action={<span className="font-mono text-[10px] text-ink-4">{resolutions.find((r) => r.id === spec.resolution)?.label} · {spec.fps} fps · {num(spec.duration).toFixed(1)}s</span>}>
        <Field label="Aspect">
          <SegmentedControl ariaLabel="Aspect ratio" block size="xs" value={spec.aspect} onChange={(aspect) => update((s) => ({ ...s, aspect, resolution: "base" }))} options={aspects.map((a) => ({ value: a, label: a }))} />
        </Field>
        <FieldGrid>
          <Select label="Resolution" value={spec.resolution} onChange={(v) => update((s) => ({ ...s, resolution: v as StudioSpec["resolution"] }))} options={resolutions.map((r) => ({ value: r.id, label: `${r.label}  ·  ${r.tag}` }))} />
          <Select label="Frame rate" value={String(spec.fps)} onChange={(v) => update((s) => ({ ...s, fps: Number(v) }))} options={STATIC.fpsValues.map((f) => ({ value: String(f), label: `${f} fps` }))} />
        </FieldGrid>
        <Slider label="Duration" value={spec.duration} min={0.5} max={maxClip} step={0.5} suffix="s" onChange={(v) => update((s) => ({ ...s, duration: v }))} hint={`0.5–${maxClip}s per clip · longer videos: split into film chapters.`} />
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Quality">
          {(["draft", "standard", "high"] as QualityId[]).map((q) => {
            const active = spec.quality === q;
            const desc = caps.quality?.[q]?.desc || STATIC.quality[q].desc;
            return (
              <button key={q} type="button" role="radio" aria-checked={active} onClick={() => update((s) => ({ ...s, quality: q }))}
                className={`rounded-lg border p-2.5 text-left transition-colors ${active ? "border-accent/60 bg-accent/[0.06]" : "border-line hover:border-line-2 hover:bg-surface-2"}`}>
                <div className={`text-xs font-semibold ${active ? "text-accent" : "text-ink"}`}>{QUALITY_LABEL[q].label}</div>
                <div className="mt-0.5 text-[10px] leading-[1.3] text-ink-3">{QUALITY_LABEL[q].short}</div>
                <div className="mt-1 text-[10px] leading-[1.3] text-ink-4 line-clamp-2" title={desc}>{desc}</div>
              </button>
            );
          })}
        </div>
        {audioOnly && <p className="text-xs text-warn">Audio-only output: scene, post FX, watermark and captions are not rendered.</p>}
        <Field label="Format">
          <SegmentedControl ariaLabel="Output format" size="xs" value={spec.output} onChange={(output) => update((s) => ({ ...s, output: output as OutputFormat }))} options={outputs.map((o) => ({ value: o, label: o.toUpperCase() }))} />
        </Field>
      </Section>

      <Section title="Post FX" description="Applied to every frame after the scene draws." action={<button type="button" onClick={() => update((s) => ({ ...s, post: { ...s.post, bloom: 0, vignette: 0.25, grain: 0.08, chroma: 0, contrast: 1.03, saturation: 1.02, temperature: 0, sharpen: 0, letterbox: 0, fadeIn: 0, fadeOut: 0 } }))} className="inline-flex items-center gap-1 text-[11px] text-ink-3 hover:text-ink"><RotateCcw className="size-3" /> Reset</button>}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Slider label={POST_LABELS.bloom} value={spec.post.bloom} min={0} max={1.5} step={0.01} onChange={(v) => setPost("bloom", v)} />
          <Slider label={POST_LABELS.vignette} value={spec.post.vignette} min={0} max={1} step={0.01} onChange={(v) => setPost("vignette", v)} />
          <Slider label={POST_LABELS.grain} value={spec.post.grain} min={0} max={1} step={0.01} onChange={(v) => setPost("grain", v)} />
          <Slider label={POST_LABELS.chroma} value={spec.post.chroma} min={0} max={1} step={0.01} onChange={(v) => setPost("chroma", v)} />
          <Slider label={POST_LABELS.contrast} value={spec.post.contrast} min={0.6} max={1.8} step={0.01} onChange={(v) => setPost("contrast", v)} />
          <Slider label={POST_LABELS.saturation} value={spec.post.saturation} min={0} max={2.5} step={0.01} onChange={(v) => setPost("saturation", v)} />
          <Slider label={POST_LABELS.temperature} value={spec.post.temperature} min={-1} max={1} step={0.01} format={(v) => (v > 0 ? `+${v.toFixed(2)} warm` : v < 0 ? `${v.toFixed(2)} cool` : "0")} onChange={(v) => setPost("temperature", v)} />
          <Slider label={POST_LABELS.sharpen} value={spec.post.sharpen} min={0} max={1} step={0.01} onChange={(v) => setPost("sharpen", v)} />
          <Slider label={POST_LABELS.letterbox} value={spec.post.letterbox} min={0} max={0.2} step={0.005} format={(v) => `${Math.round(v * 200)}%`} onChange={(v) => setPost("letterbox", v)} />
          <Slider label={POST_LABELS.fadeIn} value={spec.post.fadeIn} min={0} max={20} step={0.1} suffix="s" onChange={(v) => setPost("fadeIn", v)} />
          <Slider label={POST_LABELS.fadeOut} value={spec.post.fadeOut} min={0} max={20} step={0.1} suffix="s" onChange={(v) => setPost("fadeOut", v)} />
          <Field label={POST_LABELS.fadeColor} hint="Fade / dip colour.">
            <div className="flex items-center gap-2">
              <input type="color" aria-label="Fade colour" value={spec.post.fadeColor} onChange={(e) => setPost("fadeColor", e.target.value)} className="h-8 w-10 cursor-pointer rounded-md border border-line bg-transparent p-0.5" />
              <TextInput mono value={spec.post.fadeColor} maxLength={7} ariaLabel="Fade colour hex" onChange={(v) => /^#[0-9a-fA-F]{0,6}$/.test(v) && setPost("fadeColor", v)} className="w-24" />
            </div>
          </Field>
        </div>
      </Section>

      <Section title="Rhythm cuts" description="Extra visual cuts (scenes change framing/word on a cut).">
        <Switch checked={spec.rhythm.beatLock} onChange={(beatLock) => update((s) => ({ ...s, rhythm: { ...s.rhythm, beatLock } }))} label="Beat lock" description="Snap cuts to nearby SFX hits (±180ms)." />
        <CutList />
        <Switch checked={spec.rhythm.accelerando} onChange={(accelerando) => update((s) => ({ ...s, rhythm: { ...s.rhythm, accelerando } }))} label="Accelerando" description="Cuts get faster between start and end." />
        {spec.rhythm.accelerando && (
          <FieldGrid>
            <Slider label="Start" value={spec.rhythm.acc.start} min={0} max={spec.duration} step={0.1} suffix="s" onChange={(v) => update((s) => ({ ...s, rhythm: { ...s.rhythm, acc: { ...s.rhythm.acc, start: v } } }))} />
            <Slider label="End" value={spec.rhythm.acc.end} min={0.1} max={spec.duration} step={0.1} suffix="s" onChange={(v) => update((s) => ({ ...s, rhythm: { ...s.rhythm, acc: { ...s.rhythm.acc, end: v } } }))} />
            <Slider label="From interval" value={spec.rhythm.acc.from} min={0.08} max={5} step={0.05} suffix="s" onChange={(v) => update((s) => ({ ...s, rhythm: { ...s.rhythm, acc: { ...s.rhythm.acc, from: v } } }))} />
            <Slider label="To interval" value={spec.rhythm.acc.to} min={0.05} max={Math.max(0.06, spec.rhythm.acc.from)} step={0.01} suffix="s" onChange={(v) => update((s) => ({ ...s, rhythm: { ...s.rhythm, acc: { ...s.rhythm.acc, to: v } } }))} />
          </FieldGrid>
        )}
      </Section>

      <Section title="Transitions" description="In / out of the clip (film stitching uses the film's transition).">
        {(["in", "out"] as const).map((side) => {
          const tr = spec.transition[side];
          return (
            <div key={side} className="space-y-2">
              <SegmentedControl ariaLabel={`${side} transition`} size="xs" value={tr.type} onChange={(type) => update((s) => ({ ...s, transition: { ...s.transition, [side]: { type, duration: s.transition[side].duration } } }))} options={TRANSITIONS.map((t) => ({ value: t.id, label: t.label }))} />
              {tr.type !== "cut" && <Slider label={`${side === "in" ? "In" : "Out"} duration`} value={tr.duration} min={0.1} max={maxFade} step={0.05} suffix="s" onChange={(v) => update((s) => ({ ...s, transition: { ...s.transition, [side]: { type: s.transition[side].type, duration: v } } }))} hint={`Up to half the clip (${maxFade.toFixed(2)}s).`} />}
            </div>
          );
        })}
      </Section>

      <Section title="Watermark">
        <Switch checked={spec.watermark.on} onChange={(on) => update((s) => ({ ...s, watermark: { ...s.watermark, on: on || !!s.watermark.text } }))} label="Show watermark" description="Burned-in text in a corner." />
        {spec.watermark.on && (
          <>
            <TextInput label="Text" value={spec.watermark.text} maxLength={60} showCount placeholder="@renderkit" onChange={(v) => update((s) => ({ ...s, watermark: { ...s.watermark, text: v } }))} />
            <FieldGrid>
              <Select label="Corner" value={spec.watermark.position} onChange={(position) => update((s) => ({ ...s, watermark: { ...s.watermark, position: position as StudioSpec["watermark"]["position"] } }))}
                options={[{ value: "br", label: "Bottom right" }, { value: "bl", label: "Bottom left" }, { value: "tr", label: "Top right" }, { value: "tl", label: "Top left" }]} />
              <Slider label="Opacity" value={spec.watermark.opacity} min={0.05} max={1} step={0.01} onChange={(v) => update((s) => ({ ...s, watermark: { ...s.watermark, opacity: v } }))} />
            </FieldGrid>
          </>
        )}
      </Section>

      <Section title="Determinism" description="Same seed + same spec = identical frames. Leave empty for a random seed per render.">
        <div className="flex items-end gap-2">
          <div className="flex-1"><NumberInput value={spec.seed} onChange={(seed) => update((s) => ({ ...s, seed }))} min={0} max={4294967295} step={1} integer nullable label="Seed" placeholder="random" /></div>
          <button type="button" onClick={() => update((s) => ({ ...s, seed: rnd() }))} className="rk-tip mb-0.5 flex size-8 items-center justify-center rounded-md border border-line bg-surface-3 text-ink-2 hover:text-ink" data-tip="Random seed" aria-label="Random seed"><Dices className="size-4" /></button>
          <button type="button" onClick={() => update((s) => ({ ...s, seed: null }))} className="mb-0.5 h-8 rounded-md px-2.5 text-xs text-ink-3 hover:text-ink">Clear</button>
        </div>
        <Field label="Open loop" hint="Internal hook text — what makes the viewer wait for the next frame.">
          <div className="relative">
            <TextInput value={spec.hookOpenLoop} maxLength={160} onChange={(v) => update((s) => ({ ...s, hookOpenLoop: v }))} placeholder="Procedural render" />
            <Camera className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-4" aria-hidden />
          </div>
        </Field>
      </Section>
    </div>
  );
}

function CutList() {
  const { spec, update } = useStudio();
  const cuts = spec.rhythm.cuts;
  const [draft, setDraft] = useState("");
  const add = () => {
    const v = Number(draft);
    if (!Number.isFinite(v) || v < 0 || v > spec.duration) return;
    if (!cuts.includes(v)) update((s) => ({ ...s, rhythm: { ...s.rhythm, cuts: [...s.rhythm.cuts, v].sort((a, b) => a - b).slice(0, 40) } }));
    setDraft("");
  };
  return (
    <div className="space-y-1.5">
      <div className="flex min-h-5 items-center justify-between">
        <span className="text-xs font-medium text-ink-2">Cut times</span>
        <span className="font-mono text-[10px] text-ink-4 tabular">{cuts.length}/40</span>
      </div>
      <div className="flex min-h-8 flex-wrap items-center gap-1 rounded-md border border-line bg-[#0a0a0c] px-2 py-1 focus-within:border-accent/70">
        {cuts.map((c) => (
          <span key={c} className="inline-flex h-5 items-center gap-1 rounded bg-surface-3 pl-1.5 pr-0.5 font-mono text-[10px] text-ink-2 tabular">
            {c.toFixed(2)}s
            <button type="button" aria-label={`Remove cut ${c}s`} onClick={() => update((s) => ({ ...s, rhythm: { ...s.rhythm, cuts: s.rhythm.cuts.filter((x) => x !== c) } }))} className="rounded px-1 text-ink-4 hover:text-err">×</button>
          </span>
        ))}
        <input value={draft} inputMode="decimal" placeholder={cuts.length ? "add…" : "e.g. 2.5"} aria-label="Add cut time" onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} onBlur={add}
          className="h-6 w-16 bg-transparent font-mono text-[11px] text-ink outline-none placeholder:text-ink-4" />
      </div>
      {spec.duration <= 10 && cuts.length > 6 && <p className="text-xs text-warn">{cuts.length} cuts in {spec.duration}s is busy for short clips (≤ 6 recommended).</p>}
    </div>
  );
}
