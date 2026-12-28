import { useState } from "react";
import { ChevronDown, Copy, Dices, Plus, Trash2 } from "lucide-react";
import type { SfxDef, SfxEvent } from "../../types/renderkit";
import { useStudio } from "../../lib/studio";
import { useCapabilities } from "../../lib/capabilities";
import { DRUM_PARTS, drumPatternNames, INSTRUMENTS, MODES_LIST, MUSIC_KEYS, defaultMusic, type DrumPart, type MusicOverrides } from "../../lib/spec";
import { cn, num } from "../../lib/cn";
import { fmtClock } from "../../lib/format";
import { Button, Field, FieldGrid, NumberInput, Section, SegmentedControl, Select, Slider, Switch } from "../ui";

const GROUP_COLORS: Record<string, string> = {
  impact: "#F2B705", whoosh: "#60A5FA", ui: "#34D399", scifi: "#8B5CF6", nature: "#2DD4BF", texture: "#71717A", instrument: "#F472B6",
};
const groupColor = (group?: string) => GROUP_COLORS[group || ""] || "#71717A";

/** Extra (documented) params of an SFX type → numeric sliders; enum hints ("up|down") are skipped (the validator copies numbers only). */
function extrasFor(def: SfxDef | undefined) {
  const out: { key: string; label: string; hint: string; min: number; max: number; step: number; def: number }[] = [];
  for (const [key, doc] of Object.entries(def?.params || {})) {
    const range = /(-?\d+(?:\.\d+)?)\.\.(-?\d+(?:\.\d+)?)/.exec(doc);
    if (!range) continue;
    const min = Number(range[1]), max = Number(range[2]);
    const defMatch = /\(default (-?[\d.]+)\)/.exec(doc);
    out.push({ key, label: key.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase()), hint: doc, min, max, step: Math.max(0.001, Number(((max - min) / 100).toPrecision(2))), def: defMatch ? Number(defMatch[1]) : min });
  }
  return out;
}

export function AudioPanel() {
  const { spec, update } = useStudio();
  const { caps } = useCapabilities();
  const a = spec.audio;
  const setA = (patch: Partial<typeof a>) => update((s) => ({ ...s, audio: { ...s.audio, ...patch } }));
  const setM = (patch: Partial<MusicOverrides>) => update((s) => ({ ...s, audio: { ...s.audio, music: { ...s.audio.music, ...patch } } }));
  const styles = (caps.musicStyles || {}) as Record<string, { bpm: number; mode: string; progression: string[]; intensity: number }>;
  const styleIds = Object.keys(styles);
  const [selected, setSelected] = useState<number>(-1);
  const sfx = caps.sfx || {};
  const groups = caps.sfxGroups || {};
  const sfxOptions = Object.entries(sfx).map(([id, def]) => ({ value: id, label: id, group: groups[def.group] || def.group }));
  const patchEvent = (i: number, patch: Partial<SfxEvent>) => update((s) => ({ ...s, audio: { ...s.audio, sfx: s.audio.sfx.map((x, j) => (j === i ? { ...x, ...patch } : x)) } }));
  const replaceEvent = (i: number, e: SfxEvent) => update((s) => ({ ...s, audio: { ...s.audio, sfx: s.audio.sfx.map((x, j) => (j === i ? e : x)) } }));
  const addEvent = (type = "impact") => {
    const e = newEvent(type, spec.duration, a.sfx.length ? Math.min(spec.duration, (a.sfx[a.sfx.length - 1]?.time ?? 0) + 1) : 0, sfx);
    update((s) => ({ ...s, audio: { ...s.audio, sfx: [...s.audio.sfx, e] } }));
    setSelected(a.sfx.length);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-sm font-semibold tracking-tight">Audio</h2>
          <p className="mt-0.5 text-[11px] leading-snug text-ink-3">Mute silences music + SFX; the voiceover stays.</p>
        </div>
        <div className="flex shrink-0 items-center gap-2 pt-1">
          <span className="text-xs font-medium text-ink-2">{a.mute ? "Muted" : "Audible"}</span>
          <Switch checked={!a.mute} onChange={(mute) => setA({ mute: !mute })} ariaLabel={a.mute ? "Unmute audio" : "Mute music and SFX"} />
        </div>
      </div>

      {/* ---------------- music */}
      <Section title="Music" description="Procedural SuperCollider score arranged on the render machine." action={<Switch checked={a.musicOn} onChange={(musicOn) => setA({ musicOn })} ariaLabel="Enable music" />}>
        {a.musicOn ? (
          <>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Music style">
              {styleIds.map((id) => {
                const st = styles[id];
                const active = a.musicStyle === id;
                return (
                  <button key={id} type="button" role="radio" aria-checked={active} onClick={() => setA({ musicStyle: id, music: defaultMusic(id) })}
                    className={cn("rounded-lg border p-2.5 text-left transition-colors", active ? "border-accent/60 bg-accent/[0.06]" : "border-line hover:border-line-2 hover:bg-surface-2")}>
                    <div className="flex items-center justify-between gap-2">
                      <span className={cn("text-xs font-semibold capitalize", active ? "text-accent" : "text-ink")}>{id.replace(/_/g, " ")}</span>
                      <span className="font-mono text-[10px] text-ink-3 tabular">{st?.bpm ?? "—"} bpm</span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {(st?.progression || []).map((p, i) => <span key={i} className="rounded bg-surface-3 px-1.5 py-px font-mono text-[9.5px] text-ink-2">{p}</span>)}
                      <span className="rounded border border-line px-1.5 py-px text-[9.5px] text-ink-3">{st?.mode}</span>
                    </div>
                    <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full bg-violet" style={{ width: `${(st?.intensity ?? 0) * 100}%` }} /></div>
                  </button>
                );
              })}
            </div>
            <div className="space-y-3 rounded-xl border border-line bg-surface-2/60 p-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">Arrangement</span>
                <button type="button" onClick={() => setA({ music: defaultMusic(a.musicStyle) })} className="text-[11px] text-ink-3 hover:text-ink">Reset overrides</button>
              </div>
              <p className="text-[11px] leading-snug text-ink-4">Blank values use the style's defaults.</p>
              <FieldGrid>
                <Slider violet label="BPM" value={a.music.bpm ?? styles[a.musicStyle]?.bpm ?? 120} min={40} max={220} step={1} onChange={(bpm) => setM({ bpm })} hint={a.music.bpm === null ? "style default" : "override"} />
                <Slider violet label="Intensity" value={a.music.intensity ?? styles[a.musicStyle]?.intensity ?? 0.7} min={0} max={1} step={0.01} onChange={(intensity) => setM({ intensity })} hint={a.music.intensity === null ? "style default" : "override"} />
                <Select violet label="Key" value={a.music.key ?? "A"} onChange={(key) => setM({ key })} options={MUSIC_KEYS.map((k) => ({ value: k, label: k }))} hint={a.music.key === null ? "style default (A)" : "override"} />
                <Select violet label="Mode" value={a.music.mode ?? styles[a.musicStyle]?.mode ?? "minor"} onChange={(mode) => setM({ mode })} options={MODES_LIST.map((m) => ({ value: m, label: m }))} hint={a.music.mode === null ? "style default" : "override"} />
              </FieldGrid>
            </div>
          </>
        ) : (
          <Field label="Tempo (no music)" hint="Beats per minute driving cuts and timing when there is no music.">
            <Slider value={a.bpm} min={40} max={220} step={1} onChange={(bpm) => setA({ bpm })} suffix="bpm" />
          </Field>
        )}
      </Section>

      {a.musicOn && <AdvancedMusic />}

      {/* ---------------- SFX */}
      <Section title="Sound events" description={`${a.sfx.length} events · up to 600.`} action={<Button size="xs" icon={Plus} onClick={() => addEvent()}>Add SFX</Button>}>
        <SfxTimeline duration={spec.duration} events={a.sfx} colorOf={(type) => groupColor(sfx[type]?.group)} cuts={spec.rhythm.cuts} sections={a.musicOn ? a.music.sections : []} selected={selected} onSelect={(i) => { setSelected(i); document.getElementById(`sfx-row-${i}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }} />
        <div className="space-y-2" role="list" aria-label="Sound events">
          {a.sfx.length === 0 && <p className="text-xs text-ink-3">No SFX yet. With no audio at all, a t=0 impact hook is added automatically.</p>}
          {a.sfx.map((e, i) => {
            const def = sfx[e.type];
            const extras = extrasFor(def);
            const open = selected === i;
            return (
              <div key={i} id={`sfx-row-${i}`} role="listitem" className={cn("rounded-lg border bg-surface-2 transition-colors", open ? "border-accent/50" : "border-line hover:border-line-2")}>
                <div className="flex items-center gap-2 p-1.5">
                  <span className="ml-1 size-2 shrink-0 rounded-full" style={{ background: groupColor(def?.group) }} aria-hidden />
                  <div className="w-[132px] shrink-0">
                    <Select ariaLabel={`Event ${i + 1} type`} value={e.type} onChange={(type) => replaceEvent(i, newEvent(type, spec.duration, e.time, sfx))} options={sfxOptions} compact />
                  </div>
                  <Mini label="t" value={e.time} min={0} max={spec.duration} step={0.05} onChange={(v) => patchEvent(i, { time: v })} />
                  <Mini label="dur" value={e.dur} min={0.02} max={30} step={0.01} onChange={(v) => patchEvent(i, { dur: v })} />
                  <Mini label="freq" value={e.freq} min={16} max={20000} step={1} onChange={(v) => patchEvent(i, { freq: v })} />
                  <button type="button" aria-label={open ? "Hide details" : "Show details"} aria-expanded={open} onClick={() => setSelected(open ? -1 : i)} className={cn("ml-auto rounded p-1 text-ink-3 hover:text-ink", open && "bg-surface-3")}><ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} /></button>
                  <button type="button" aria-label="Duplicate event" onClick={() => update((s) => ({ ...s, audio: { ...s.audio, sfx: [...s.audio.sfx.slice(0, i + 1), { ...e, time: Math.min(s.duration, e.time + 0.25) }, ...s.audio.sfx.slice(i + 1)] } }))} className="rounded p-1 text-ink-3 hover:text-ink"><Copy className="size-3" /></button>
                  <button type="button" aria-label="Delete event" onClick={() => { update((s) => ({ ...s, audio: { ...s.audio, sfx: s.audio.sfx.filter((_, j) => j !== i) } })); setSelected(-1); }} className="rounded p-1 text-ink-3 hover:text-err"><Trash2 className="size-3" /></button>
                </div>
                {open && (
                  <div className="space-y-3 border-t border-line p-3">
                    <p className="text-[11px] leading-snug text-ink-3">{def?.desc || "Custom event"}{def?.requires && <span className="ml-1 text-warn">· needs {def.requires}</span>}</p>
                    <FieldGrid>
                      <Slider violet label="Amp" value={e.amp} min={0.001} max={1.5} step={0.01} onChange={(amp) => patchEvent(i, { amp })} />
                      <Slider violet label="Pan" value={e.pan} min={-1} max={1} step={0.01} format={(p) => (p < -0.01 ? `L ${Math.abs(p).toFixed(2)}` : p > 0.01 ? `R ${p.toFixed(2)}` : "center")} onChange={(pan) => patchEvent(i, { pan })} />
                      {extras.map((x) => <Slider violet key={x.key} label={x.label} hint={x.hint} value={num(e[x.key], x.def)} min={x.min} max={x.max} step={x.step} onChange={(v) => patchEvent(i, { [x.key]: v })} />)}
                    </FieldGrid>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Section>

      {/* ---------------- mix */}
      <Section title="Mix & loudness" description="Sidechain ducking lowers music/SFX while the voice speaks.">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Slider violet label="Music" value={a.mix.music} min={0} max={2} step={0.01} onChange={(v) => setA({ mix: { ...a.mix, music: v } })} />
          <Slider violet label="SFX" value={a.mix.sfx} min={0} max={2} step={0.01} onChange={(v) => setA({ mix: { ...a.mix, sfx: v } })} />
          <Slider violet label="Voice" value={a.mix.voice} min={0} max={2} step={0.01} onChange={(v) => setA({ mix: { ...a.mix, voice: v } })} />
          <Slider violet label="Duck" value={a.mix.duck} min={0} max={1} step={0.01} onChange={(v) => setA({ mix: { ...a.mix, duck: v } })} hint="0 = no ducking." />
          <Slider violet label="Loudness target" value={a.lufs} min={-30} max={-8} step={0.5} suffix="LUFS" onChange={(lufs) => setA({ lufs })} hint="−14 for web, −23 for broadcast." />
          <Slider violet label="True peak" value={a.truePeak} min={-6} max={0} step={0.1} suffix="dBTP" onChange={(truePeak) => setA({ truePeak })} />
        </div>
      </Section>
    </div>
  );
}

function newEvent(type: string, duration: number, time: number, sfx: Record<string, SfxDef>): SfxEvent {
  const def = sfx[type];
  return { type, time: Math.min(duration, Math.max(0, time)), dur: def?.dur ?? 0.5, freq: def?.freq ?? 220, amp: def?.amp ?? 0.6, pan: 0 };
}

function Mini({ label, value, onChange, min, max, step }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; step: number }) {
  return (
    <label className="flex shrink-0 items-center gap-1 text-[10px] text-ink-4">
      {label}
      <input type="number" inputMode="decimal" aria-label={label} value={value} min={min} max={max} step={step} onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) onChange(n); }}
        className="h-7 w-[62px] rounded-md border border-line bg-[#0a0a0c] px-1.5 text-right font-mono text-[11px] text-ink tabular outline-none focus:border-accent/70" />
    </label>
  );
}

/** Timeline: 1-second grid, rhythm cuts, music sections and SFX blocks (click to select). */
function SfxTimeline({ duration, events, colorOf, cuts, sections, selected, onSelect }: {
  duration: number; events: SfxEvent[]; colorOf: (type: string) => string; cuts: number[];
  sections: { at: number; intensity: number | null; name: string }[]; selected: number; onSelect: (i: number) => void;
}) {
  const ticks = Math.max(1, Math.min(30, Math.ceil(duration)));
  return (
    <div className="select-none rounded-lg border border-line bg-[#0a0a0c] p-2" role="group" aria-label="SFX timeline">
      <div className="relative h-14">
        {sections.map((s, i) => <div key={i} className="absolute inset-y-0 border-l border-violet/50 bg-violet/[0.07]" style={{ left: `${(s.at / duration) * 100}%` }} title={`Section ${s.name || i + 1} · ${s.at.toFixed(2)}s`} />)}
        {Array.from({ length: ticks + 1 }, (_, i) => <div key={i} className="absolute inset-y-0 w-px bg-surface-3" style={{ left: `${(i / ticks) * 100}%` }} />)}
        {cuts.map((c, i) => <div key={i} className="absolute inset-y-0 w-px bg-ink-2/70" style={{ left: `${(c / duration) * 100}%` }} title={`cut ${c.toFixed(2)}s`} />)}
        {events.map((e, i) => (
          <button key={i} type="button" aria-label={`SFX ${i + 1}: ${e.type} at ${e.time}s`} onClick={() => onSelect(i)}
            className={cn("absolute bottom-1 h-8 min-w-[6px] rounded-sm border border-black/40 transition-opacity hover:opacity-100", selected === i ? "z-10 opacity-100 ring-2 ring-white/70" : "opacity-80")}
            style={{ left: `${(e.time / duration) * 100}%`, width: `${Math.max(0.6, (e.dur / duration) * 100)}%`, background: colorOf(e.type) }}
            title={`${e.type} @ ${e.time}s · ${e.dur}s`} />
        ))}
      </div>
      <div className="relative mt-1 h-4 text-[9px] text-ink-4">
        {Array.from({ length: ticks + 1 }, (_, i) => <span key={i} className="absolute -translate-x-1/2 font-mono tabular" style={{ left: `${(i / ticks) * 100}%` }}>{(i / ticks) * duration <= duration + 0.01 ? fmtClock((i / ticks) * duration) : ""}</span>)}
      </div>
      <div className="mt-1 flex flex-wrap gap-3 text-[10px] text-ink-4">
        <span className="inline-flex items-center gap-1"><span className="h-2 w-3 rounded-sm bg-accent" /> impact</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-3 rounded-sm bg-[#60A5FA]" /> whoosh</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-3 rounded-sm bg-[#34D399]" /> ui</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-3 rounded-sm bg-[#8B5CF6]" /> sci-fi</span>
        <span className="inline-flex items-center gap-1"><span className="h-px w-3 bg-ink-2" /> cut</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-3 rounded-sm bg-violet/20" /> section</span>
      </div>
    </div>
  );
}

/** Collapsible arrangement details: drums, instruments, progression, sections, stem levels. */
function AdvancedMusic() {
  const { spec, update } = useStudio();
  const { caps } = useCapabilities();
  const a = spec.audio;
  const m = a.music;
  const setM = (patch: Partial<MusicOverrides>) => update((s) => ({ ...s, audio: { ...s.audio, music: { ...s.audio.music, ...patch } } }));
  const patterns = caps.drumPatterns || {};
  const style = caps.musicStyles?.[a.musicStyle] as unknown as { drums?: Record<string, string>; barsPerChord?: number } | undefined;
  const setDrum = (part: DrumPart, v: string) => setM({ drums: { ...m.drums, [part]: v } });
  const setInst = (slot: "lead" | "bass" | "pad", v: string) => setM({ instruments: { ...m.instruments, [slot]: v } });
  const setFlag = (k: "arp" | "choir" | "stab", v: boolean | null) => setM({ instruments: { ...m.instruments, [k]: v } as MusicOverrides["instruments"] });
  const setMix = (k: string, v: number | null) => setM({ mix: { ...m.mix, [k]: v } });
  const stemDefault = (k: string) => (caps.musicStyles?.[a.musicStyle] as unknown as { mix?: Record<string, number> } | undefined)?.mix?.[k] ?? 0.5;
  const instOptions = (slot: "lead" | "bass" | "pad") => [{ value: "auto", label: `${slot} · auto` }, ...INSTRUMENTS[slot].filter((x) => x !== "auto").map((x) => ({ value: x, label: x }))];

  return (
    <Section title="Drums, instruments & sections">
      <div className="grid grid-cols-2 gap-3">
        {DRUM_PARTS.map((part) => {
          const val = m.drums[part] === "auto" ? "auto" : m.drums[part];
          const name = val === "auto" ? style?.drums?.[part] : val;
          const pattern = name && name !== "none" ? patterns[part]?.[name] : undefined;
          return (
            <div key={part} className="space-y-1">
              <Select violet compact ariaLabel={`${part} pattern`} value={val} onChange={(v) => setDrum(part, v)}
                options={[{ value: "auto", label: `${part} · style default` }, { value: "none", label: "none" }, ...drumPatternNames(part).filter((n) => n !== "none").map((n) => ({ value: n, label: n.replace(/_/g, " ") }))]} />
              <StepGrid pattern={pattern} />
            </div>
          );
        })}
      </div>
      <div className="grid grid-cols-3 gap-3">
        {(["lead", "bass", "pad"] as const).map((slot) => <Select violet key={slot} compact ariaLabel={`${slot} instrument`} value={m.instruments[slot]} onChange={(v) => setInst(slot, v)} options={instOptions(slot)} />)}
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <Switch checked={m.instruments.arp === true} onChange={(v) => setFlag("arp", v)} label="Arp" />
        <Switch checked={m.instruments.choir === true} onChange={(v) => setFlag("choir", v)} label="Choir" />
        <Switch checked={m.instruments.stab === true} onChange={(v) => setFlag("stab", v)} label="Stab chords" />
        <Switch checked={m.fx === true} onChange={(v) => setM({ fx: v })} label="FX" description="Tape / filter sweeps" />
        <Switch checked={m.vinyl === true} onChange={(v) => setM({ vinyl: v })} label="Vinyl crackle" />
        <Switch checked={m.hatRolls === true} onChange={(v) => setM({ hatRolls: v })} label="Hat rolls" />
      </div>
      <FieldGrid>
        <NumberInput label="Bars per chord" value={m.barsPerChord} onChange={(v) => setM({ barsPerChord: v })} min={1} max={8} step={1} nullable placeholder={String(style?.barsPerChord ?? 2)} />
        <Slider violet label="Swing" value={m.swing ?? 0} min={0} max={0.4} step={0.01} onChange={(v) => setM({ swing: v })} />
        <Slider violet label="Humanize" value={m.humanize ?? 0.3} min={0} max={1} step={0.01} onChange={(v) => setM({ humanize: v })} />
        <Slider violet label="Reverb" value={m.reverb ?? 0.5} min={0} max={1} step={0.01} onChange={(v) => setM({ reverb: v })} />
        <NumberInput label="Transpose" value={m.transpose} onChange={(v) => setM({ transpose: v })} min={-11} max={11} step={1} nullable placeholder="0" suffix="semi" />
        <div className="space-y-1.5">
          <div className="flex min-h-5 items-center justify-between"><span className="text-xs font-medium text-ink-2">Seed</span><button type="button" onClick={() => setM({ seed: Math.floor(Math.random() * 4294967295) })} aria-label="Random music seed" className="text-ink-3 hover:text-ink"><Dices className="size-3.5" /></button></div>
          <NumberInput value={m.seed} onChange={(v) => setM({ seed: v })} min={0} max={4294967295} step={1} nullable placeholder="random" />
        </div>
      </FieldGrid>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-ink-2">Progression</span>
          <SegmentedControl size="xs" ariaLabel="Progression mode" value={m.progressionMode} onChange={(v) => setM({ progressionMode: v })} options={[{ value: "fixed", label: "Chords" }, { value: "auto", label: "Auto N" }]} />
        </div>
        {m.progressionMode === "fixed" ? (
          <div className="flex flex-wrap items-center gap-1 rounded-md border border-line bg-[#0a0a0c] p-1.5 focus-within:border-accent/70">
            {m.progression.map((c, i) => (
              <span key={i} className="inline-flex h-6 items-center gap-1 rounded bg-surface-3 pl-2 pr-0.5 font-mono text-[11px] text-ink-2">{c}
                <button type="button" aria-label={`Remove ${c}`} onClick={() => setM({ progression: m.progression.filter((_, j) => j !== i) })} className="rounded px-1 text-ink-4 hover:text-err">×</button>
              </span>
            ))}
            <input aria-label="Add chord" placeholder="Am / VI" maxLength={8} list="rk-chords" className="h-6 w-16 bg-transparent font-mono text-[11px] text-ink outline-none placeholder:text-ink-4"
              onKeyDown={(e) => { if (e.key === "Enter" && e.currentTarget.value.trim()) { e.preventDefault(); setM({ progression: [...m.progression, e.currentTarget.value.trim()].slice(0, 16) }); e.currentTarget.value = ""; } }} />
            <datalist id="rk-chords">{["I", "ii", "iii", "IV", "V", "vi", "vii", "Imaj7", "i7", "VI", "VII", "bII", "bVI", "Am", "F", "C", "G", "Dm"].map((c) => <option key={c} value={c} />)}</datalist>
          </div>
        ) : (
          <Slider violet label="Auto chords" value={m.autoChords} min={2} max={8} step={1} onChange={(v) => setM({ autoChords: v })} hint="Number of chords generated in the style's mode." />
        )}
      </div>
      <Section title="Sections" description="Intensity changes at a time (builds, drops, breakdowns)."
        action={<button type="button" onClick={() => setM({ sections: [...m.sections, { at: Math.min(spec.duration, (m.sections.at(-1)?.at ?? 0) + 4), intensity: null, name: "" }] })} className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:text-accent-hi"><Plus className="size-3" /> Add</button>}>
        {m.sections.length === 0 && <p className="text-xs text-ink-3">No sections — constant intensity.</p>}
        {m.sections.map((s, i) => (
          <div key={i} className="flex items-center gap-2">
            <div className="w-[84px] shrink-0"><NumberInput ariaLabel={`Section ${i + 1} at`} value={s.at} onChange={(at) => setM({ sections: m.sections.map((x, j) => (j === i ? { ...x, at: at ?? 0 } : x)) })} min={0} max={spec.duration} step={0.5} suffix="s" /></div>
            <input aria-label={`Section ${i + 1} name`} value={s.name} placeholder="name (optional)" maxLength={24} onChange={(e) => setM({ sections: m.sections.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} className="h-8 w-full min-w-0 rounded-md border border-line bg-[#0a0a0c] px-2.5 text-xs text-ink outline-none focus:border-accent/70" />
            <div className="flex-1"><Slider violet bare value={s.intensity ?? 0.7} min={0} max={1} step={0.01} onChange={(v) => setM({ sections: m.sections.map((x, j) => (j === i ? { ...x, intensity: v } : x)) })} /></div>
            <button type="button" aria-label="Remove section" onClick={() => setM({ sections: m.sections.filter((_, j) => j !== i) })} className="rounded p-1 text-ink-3 hover:text-err"><Trash2 className="size-3" /></button>
          </div>
        ))}
      </Section>
      <div className="space-y-1.5">
        <span className="text-xs font-medium text-ink-2">Stem levels</span>
        <div className="grid grid-cols-2 gap-3">
          {["drums", "bass", "pad", "lead", "arp", "choir"].map((k) => <Slider violet key={k} label={<span className="capitalize">{k}</span>} value={m.mix[k] ?? stemDefault(k)} min={0} max={1.5} step={0.01} onChange={(v) => setMix(k, v)} />)}
        </div>
      </div>
      <div className="flex justify-end"><button type="button" onClick={() => setM(defaultMusic(a.musicStyle))} className="text-[11px] text-ink-3 hover:text-ink">Reset to style defaults</button></div>
    </Section>
  );
}

/** 16-step drum pattern visual (x hit, X accent, o ghost). */
function StepGrid({ pattern }: { pattern?: string }) {
  const steps = (pattern || "").padEnd(16, "-").slice(0, 16).split("");
  return (
    <div className="flex gap-[2px] rounded-md bg-surface-3 p-1" aria-label={pattern ? `pattern ${pattern}` : "style default pattern"}>
      {steps.map((s, i) => <span key={i} className={cn("h-1.5 flex-1 rounded-sm", s === "X" ? "bg-accent" : s === "x" ? "bg-ink-2" : s === "o" ? "bg-ink-4" : i % 4 === 0 ? "bg-surface-4" : "bg-transparent")} />)}
    </div>
  );
}
