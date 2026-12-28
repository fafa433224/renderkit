import { AlertTriangle, ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useStudio } from "../../lib/studio";
import { captionStylesOf, voiceGroups, voicesOf, useCapabilities } from "../../lib/capabilities";
import { fmtClock } from "../../lib/format";
import { Field, FieldGrid, NumberInput, Section, SegmentedControl, Select, Slider, Switch, TextArea } from "../ui";
import { CAPTION_POSITIONS, CAPTION_STYLES } from "../../lib/format";

export function VoicePanel() {
  const { spec, update } = useStudio();
  const { caps } = useCapabilities();
  const voices = voicesOf(caps);
  const groups = voiceGroups(voices);
  const captionStyles = captionStylesOf(caps);
  const v = spec.voice;
  const setV = (patch: Partial<typeof v>) => update((s) => ({ ...s, voice: { ...s.voice, ...patch } }));
  const chars = v.mode === "segments" ? v.segments.reduce((n, s) => n + s.text.length, 0) : v.text.length;
  const speech = chars / 14;
  const over = chars > spec.duration * 18;
  return (
    <div className="space-y-6">
      <h2 className="font-display text-sm font-semibold tracking-tight">Voice</h2>
      <Switch checked={v.on} onChange={(on) => setV({ on })} label="Kokoro voiceover" description="Text-to-speech rendered on the machine; ducking lowers music under speech." />

      {v.on && (
        <>
          <Section title="Script" action={<span className={`font-mono text-[10px] tabular ${over ? "text-warn" : "text-ink-4"}`}>{chars} chars · {fmtClock(speech, true)} speech / {fmtClock(spec.duration)} video</span>}>
            <SegmentedControl ariaLabel="Script mode" size="xs" value={v.mode} onChange={(mode) => setV({ mode })} options={[{ value: "text", label: "One block" }, { value: "segments", label: "Timed segments" }]} />
            {v.mode === "text" ? (
              <TextArea label="Voiceover text" value={v.text} maxLength={6000} rows={5} showCount onChange={(text) => setV({ text })} placeholder="Write what the narrator says. Keep it short — about 14 characters per second." />
            ) : (
              <SegmentList />
            )}
            {over && (
              <div className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn/10 p-3 text-xs text-warn">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <span>{chars} chars need ≈{fmtClock(speech)} of speech but the clip is {fmtClock(spec.duration)} — the voiceover may be cut off. Shorten the text or raise the duration.</span>
              </div>
            )}
          </Section>

          <Section title="Voice & pacing">
            <Select label="Voice" value={v.voice} onChange={(voice) => setV({ voice })} ariaLabel="Voice">
              {groups.map((g) => (
                <optgroup key={g.id} label={g.label}>
                  {g.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </optgroup>
              ))}
            </Select>
            <FieldGrid>
              <Slider label="Speed" value={v.speed} min={0.6} max={1.5} step={0.05} format={(x) => `${x.toFixed(2)}×`} onChange={(speed) => setV({ speed })} />
              {v.mode === "text" ? (
                <>
                  <Slider label="Lead-in" value={v.leadIn} min={0} max={Math.max(0.1, spec.duration / 2)} step={0.01} suffix="s" onChange={(leadIn) => setV({ leadIn })} hint="Silence before speech starts." />
                  <Slider label="Gap" value={v.gap} min={0} max={2} step={0.01} suffix="s" onChange={(gap) => setV({ gap })} hint="Pause after the voiceover." />
                </>
              ) : (
                <NumberInput label="Default segment gap" value={0.25} onChange={() => undefined} min={0} max={2} step={0.05} suffix="s" disabled />
              )}
            </FieldGrid>
          </Section>
        </>
      )}

      <Section title="Burned-in captions" description={v.on ? undefined : "Captions need a voiceover to caption."}>
        <Field label="Captions">
          <SegmentedControl ariaLabel="Captions" size="xs" value={spec.captions.enabled} disabled={!v.on} onChange={(enabled) => update((s) => ({ ...s, captions: { ...s.captions, enabled } }))}
            options={[{ value: "auto", label: "Auto" }, { value: "on", label: "On" }, { value: "off", label: "Off" }]} />
        </Field>
        <Select label="Style" disabled={!v.on || spec.captions.enabled === "off"} value={spec.captions.style} onChange={(style) => update((s) => ({ ...s, captions: { ...s.captions, style: style as typeof spec.captions.style } }))}
          options={(captionStyles.length ? captionStyles : CAPTION_STYLES.map((c) => c.id)).map((id) => ({ value: id, label: CAPTION_STYLES.find((c) => c.id === id)?.label || id }))} />
        <FieldGrid>
          <Field label="Position">
            <SegmentedControl ariaLabel="Caption position" size="xs" value={spec.captions.position} disabled={!v.on || spec.captions.enabled === "off"} onChange={(position) => update((s) => ({ ...s, captions: { ...s.captions, position } }))} options={CAPTION_POSITIONS.map((p) => ({ value: p.id, label: p.label }))} />
          </Field>
          <Field label="Align">
            <SegmentedControl ariaLabel="Caption align" size="xs" value={spec.captions.align} disabled={!v.on || spec.captions.enabled === "off"} onChange={(align) => update((s) => ({ ...s, captions: { ...s.captions, align } }))}
              options={[{ value: "left", label: "Left" }, { value: "center", label: "Center" }, { value: "right", label: "Right" }]} />
          </Field>
          <Slider label="Scale" value={spec.captions.scale} min={0.5} max={2.5} step={0.05} format={(x) => `${x.toFixed(2)}×`} disabled={!v.on || spec.captions.enabled === "off"} onChange={(scale) => update((s) => ({ ...s, captions: { ...s.captions, scale } }))} />
          <Slider label="Max chars / line" value={spec.captions.maxChars} min={16} max={80} step={1} disabled={!v.on || spec.captions.enabled === "off"} onChange={(maxChars) => update((s) => ({ ...s, captions: { ...s.captions, maxChars } }))} />
        </FieldGrid>
      </Section>
    </div>
  );
}

function SegmentList() {
  const { spec, update } = useStudio();
  const { caps } = useCapabilities();
  const voices = voicesOf(caps);
  const groups = voiceGroups(voices);
  const segs = spec.voice.segments;
  const setSegs = (segs: typeof spec.voice.segments) => update((s) => ({ ...s, voice: { ...s.voice, segments: segs } }));
  const add = () => {
    const last = segs[segs.length - 1];
    setSegs([...segs, { time: last ? Math.min(spec.duration, last.time + last.text.length / 14 + 0.5) : 0.2, text: "Next line", voice: null, gap: null }]);
  };
  return (
    <div className="space-y-2">
      {segs.length === 0 && (
        <button type="button" onClick={() => setSegs([{ time: 0.2, text: "First thing to say", voice: null, gap: null }])} className="w-full rounded-lg border border-dashed border-line-2 p-3 text-xs text-ink-3 hover:border-accent/50 hover:text-ink">
          Add your first timed segment
        </button>
      )}
      <ul className="space-y-2" aria-label="Voiceover segments">
        {segs.map((sg, i) => (
          <li key={i} className="rounded-lg border border-line bg-surface-2 p-2.5">
            <div className="flex items-start gap-2">
              <div className="w-[76px] shrink-0"><NumberInput ariaLabel={`Segment ${i + 1} time`} value={sg.time} onChange={(time) => setSegs(segs.map((x, j) => (j === i ? { ...x, time: time ?? 0 } : x)))} min={0} max={spec.duration} step={0.1} suffix="s" integer={false} /></div>
              <textarea rows={1} aria-label={`Segment ${i + 1} text`} value={sg.text} maxLength={800} placeholder="What this segment says" onChange={(e) => setSegs(segs.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
                onInput={(e) => { e.currentTarget.style.height = "auto"; e.currentTarget.style.height = `${e.currentTarget.scrollHeight}px`; }}
                className="min-h-8 flex-1 resize-none rounded-md border border-line bg-[#0a0a0c] px-2.5 py-2 text-xs text-ink outline-none focus:border-accent/70 focus:ring-[3px] focus:ring-accent/15" />
              <div className="flex shrink-0">
                <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => setSegs(segs.map((x, j) => (j === i - 1 ? sg : j === i ? segs[i - 1] : x)))} className="rounded p-1 text-ink-3 hover:text-ink disabled:opacity-30"><ArrowUp className="size-3" /></button>
                <button type="button" aria-label="Move down" disabled={i === segs.length - 1} onClick={() => setSegs(segs.map((x, j) => (j === i + 1 ? sg : j === i ? segs[i + 1] : x)))} className="rounded p-1 text-ink-3 hover:text-ink disabled:opacity-30"><ArrowDown className="size-3" /></button>
                <button type="button" aria-label="Delete segment" onClick={() => setSegs(segs.filter((_, j) => j !== i))} className="rounded p-1 text-ink-3 hover:text-err"><Trash2 className="size-3" /></button>
              </div>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="text-[10px] text-ink-3">{sg.text.length} chars · ≈{fmtClock(sg.text.length / 14, true)}</span>
              <div className="w-[150px]">
                <Select ariaLabel={`Segment ${i + 1} voice`} value={sg.voice || spec.voice.voice} onChange={(voice) => setSegs(segs.map((x, j) => (j === i ? { ...x, voice } : x)))} compact>
                  {groups.map((g) => <optgroup key={g.id} label={g.label}>{g.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>)}
                </Select>
              </div>
              <div className="w-[120px]"><NumberInput ariaLabel={`Segment ${i + 1} gap`} value={sg.gap} onChange={(gap) => setSegs(segs.map((x, j) => (j === i ? { ...x, gap } : x)))} min={0} max={2} step={0.05} nullable placeholder="0.25" suffix="gap" /></div>
            </div>
          </li>
        ))}
      </ul>
      <button type="button" onClick={add} className="inline-flex items-center gap-1.5 text-xs font-medium text-accent hover:text-accent-hi"><Plus className="size-3.5" /> Add segment</button>
    </div>
  );
}
