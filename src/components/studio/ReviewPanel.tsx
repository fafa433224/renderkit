import { useState } from "react";
import { AlertTriangle, CheckCircle2, Download, Film, Link2, Loader2, RotateCcw, XCircle } from "lucide-react";
import type { Estimate, RenderSpecInput } from "../../types/renderkit";
import { useStudio } from "../../lib/studio";
import { useCapabilities } from "../../lib/capabilities";
import type { EstimateState } from "../../lib/estimate";
import { addToFilmDraft } from "../../lib/film";
import { toCurl } from "../../lib/spec";
import { fmtMin, fmtNum, sceneLabel } from "../../lib/format";
import { copyText, downloadText } from "../../lib/copy";
import { useToast } from "../../lib/toast";
import { navigate } from "../../lib/router";
import { Badge, Button, Section, TagsInput, TextArea, TextInput } from "../ui";

export interface ReviewProps {
  est: EstimateState;
  submitting: boolean;
  /** disabled reason (null when render is possible) */
  reason: string | null;
  onSubmit: () => void;
}

export function ReviewPanel({ est, submitting, reason, onSubmit }: ReviewProps) {
  const { spec, input, inputKey, update, reset } = useStudio();
  const { caps } = useCapabilities();
  const toast = useToast();
  const canRender = reason === null;
  const json = JSON.stringify(input, null, 2);
  const origin = caps.liveUrl || "https://renderkit.neuronbeyond.workers.dev";
  const toFilm = () => {
    const d = addToFilmDraft({ kind: "spec", name: spec.title.trim() || sceneLabel(spec.scene.id), spec: input as RenderSpecInput, duration: spec.duration, aspect: spec.aspect, scene: spec.scene.id });
    toast.push({ title: "Added to the film builder", description: `${d.segments.length} segment${d.segments.length === 1 ? "" : "s"} in the draft.`, tone: "violet", action: { label: "Open Films", onClick: () => navigate("/films") } });
  };
  return (
    <div className="space-y-6">
      <h2 className="font-display text-sm font-semibold tracking-tight">Review</h2>

      <Section title="Metadata" description="Shown in the gallery, job list and agent results.">
        <TextInput label="Title" value={spec.title} maxLength={120} showCount placeholder={sceneLabel(spec.scene.id)} onChange={(title) => update((s) => ({ ...s, title }))} />
        <TextArea label="Concept" hint="One sentence the video communicates." value={spec.concept} maxLength={300} showCount rows={2} onChange={(concept) => update((s) => ({ ...s, concept }))} />
        <TagsInput value={spec.tags} onChange={(tags) => update((s) => ({ ...s, tags }))} max={8} maxLen={24} label="Tags" hint="Lower-case, 8 max." />
      </Section>

      <ValidationCard est={est} />
      {est.estimate && (
        <Section title="Estimate" description="Calibrated on the InstaBox CPU farm; actual timings are reported in job.stats.">
          <EstimateGrid est={est.estimate} />
        </Section>
      )}

      <Section title="Spec" action={<span className="font-mono text-[10px] text-ink-4 tabular">{inputKey.length} bytes</span>}>
        <div className="flex flex-wrap gap-2">
          <Button size="xs" icon={Download} onClick={() => downloadText(`renderkit-spec-${Date.now()}.json`, json)}>Download JSON</Button>
          <Button size="xs" icon={Link2} onClick={async () => ((await copyText(toCurl(input, origin))) ? toast.copied("curl command copied") : toast.push({ title: "Copy failed", tone: "err" }))}>Copy curl</Button>
          <Button size="xs" icon={Film} onClick={toFilm}>Send to film</Button>
          <Button size="xs" variant="danger" icon={RotateCcw} onClick={() => { reset(); toast.push({ title: "Draft reset to the default spec", tone: "neutral" }); }}>Reset draft</Button>
        </div>
        <pre className="max-h-48 overflow-auto rounded-lg border border-line bg-[#0a0a0c] p-3 font-mono text-[10.5px] leading-[1.55] text-ink-3" aria-label="Request body preview">{json}</pre>
      </Section>

      <div className="rounded-xl border border-line bg-surface-2 p-3">
        <Button variant="primary" size="lg" block disabled={!canRender} loading={submitting} onClick={onSubmit}>
          {submitting ? "Submitting…" : canRender ? "Render now" : "Render unavailable"}
        </Button>
        {reason && <p className="mt-2 text-center text-[11px] text-ink-3">{reason}</p>}
      </div>
    </div>
  );
}

/** Why render is disabled (null = ready). */
export function renderReason(est: EstimateState): string | null {
  if (est.valid === true && !est.loading) return null;
  if (est.netError) return `Can't reach the estimate service: ${est.netError}`;
  if (est.error) return `Fix the error to render (${est.error.code}${est.error.field ? ` · ${est.error.field}` : ""})`;
  if (est.loading) return "Validating the spec…";
  return "Not validated yet";
}

function ValidationCard({ est }: { est: EstimateState }) {
  const { update } = useStudio();
  const [showAll, setShowAll] = useState(false);
  const e = est.error;
  if (est.netError) {
    return <Notice tone="err" icon={XCircle} title="Cannot validate" desc={`POST /estimate failed: ${est.netError}. Render is disabled until the control plane answers.`} />;
  }
  if (e) {
    const max = e.maxDurationSeconds;
    return (
      <div className="space-y-3 rounded-xl border border-err/40 bg-err/[0.06] p-3.5">
        <div className="flex items-start gap-2.5">
          <XCircle className="mt-0.5 size-4 shrink-0 text-err" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-ink">Spec is not renderable</span>
              <Badge tone="err" mono size="xs">{e.code}</Badge>
              {e.field && <Badge tone="neutral" mono size="xs">{e.field}</Badge>}
              {e.status !== 400 && e.status !== 422 && <Badge tone="neutral" size="xs">HTTP {e.status}</Badge>}
            </div>
            <p className="mt-1 text-xs leading-[1.45] text-ink-2">{e.message}</p>
            {e.hint && <p className="mt-1 text-xs text-ink-3">Did you mean <span className="font-mono text-ink">{e.hint}</span>?</p>}
          </div>
        </div>
        {max !== undefined && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-2 p-2.5 text-xs text-ink-2">
            <span>Max duration at these settings: <span className="font-mono text-ink tabular">{max}s</span></span>
            <Button size="xs" onClick={() => update((s) => ({ ...s, duration: Math.max(0.5, Math.floor(max * 10) / 10) }))}>Set duration</Button>
            <Button size="xs" variant="ghost" onClick={() => update((s) => ({ ...s, quality: "draft", duration: Math.max(0.5, Math.min(s.duration, Math.floor(max * 2))) }))}>Draft quality ×2</Button>
          </div>
        )}
        {e.estimate && <EstimateGrid est={e.estimate} />}
      </div>
    );
  }
  if (est.valid === null || (est.loading && !est.valid)) {
    return <div className="flex items-center gap-2 rounded-xl border border-line bg-surface p-3.5 text-xs text-ink-3"><Loader2 className="size-3.5 animate-spin" /> Validating against POST /estimate…</div>;
  }
  const warnings = est.warnings;
  return (
    <div className="space-y-3 rounded-xl border border-ok/30 bg-ok/[0.05] p-3.5">
      <div className="flex items-center gap-2.5">
        <CheckCircle2 className="size-4 shrink-0 text-ok" />
        <span className="text-xs font-semibold text-ink">Spec is valid</span>
        {est.loading && <span className="text-[10px] text-ink-3">· re-validating</span>}
      </div>
      {warnings.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-warn"><AlertTriangle className="size-3" /> {warnings.length} warning{warnings.length === 1 ? "" : "s"}</div>
          <ul className="space-y-1">
            {(showAll ? warnings : warnings.slice(0, 4)).map((w, i) => <li key={i} className="text-[11px] leading-[1.4] text-ink-2">· {w}</li>)}
          </ul>
          {warnings.length > 4 && <button type="button" onClick={() => setShowAll((v) => !v)} className="text-[11px] font-medium text-accent hover:text-accent-hi">{showAll ? "Show fewer" : `Show all ${warnings.length}`}</button>}
        </div>
      )}
    </div>
  );
}

function Notice({ tone, icon: Icon, title, desc }: { tone: "err" | "warn"; icon: typeof XCircle; title: string; desc: string }) {
  return (
    <div className={`flex items-start gap-2.5 rounded-xl border p-3.5 ${tone === "err" ? "border-err/40 bg-err/[0.06]" : "border-warn/40 bg-warn/[0.06]"}`}>
      <Icon className={`mt-0.5 size-4 shrink-0 ${tone === "err" ? "text-err" : "text-warn"}`} />
      <div><div className="text-xs font-semibold text-ink">{title}</div><p className="mt-1 text-xs leading-[1.45] text-ink-2">{desc}</p></div>
    </div>
  );
}

function EstimateGrid({ est }: { est: Estimate }) {
  const pct = Math.min(100, (est.totalMinutes / Math.max(0.1, est.maxJobMinutes)) * 100);
  const Item = ({ k, v, big }: { k: string; v: string; big?: boolean }) => (
    <div className="rounded-lg bg-surface-2 px-3 py-2">
      <div className="text-[10px] uppercase tracking-wider text-ink-4">{k}</div>
      <div className={`mt-0.5 font-mono tabular ${big ? "text-base text-ink" : "text-xs text-ink-2"}`}>{v}</div>
    </div>
  );
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-3 gap-2">
        <Item k="Render" v={fmtMin(est.renderMinutes)} big />
        <Item k="Total" v={fmtMin(est.totalMinutes)} big />
        <Item k="Frames" v={fmtNum(est.frames)} big />
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Item k="ms / frame" v={est.msPerFrame.toFixed(1)} />
        <Item k="Pages" v={String(est.pages)} />
        <Item k="Cost ×" v={est.costFactor.toFixed(2)} />
        <Item k="Pixels / frame" v={`${(est.pixels / 1e6).toFixed(2)} MP`} />
        <Item k="Max duration" v={`${est.maxDurationSeconds}s`} />
        <Item k="Budget" v={`${est.maxJobMinutes} min`} />
      </div>
      <div>
        <div className="flex justify-between text-[10px] text-ink-4"><span>Budget used</span><span className="font-mono tabular">{pct.toFixed(0)}% · {est.totalMinutes} / {est.maxJobMinutes} min</span></div>
        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="Budget used">
          <div className={`h-full rounded-full transition-[width] ${est.withinBudget ? "bg-ok" : "bg-err"}`} style={{ width: `${pct}%` }} />
        </div>
      </div>
      <p className="text-[10px] text-ink-4">{est.model}</p>
    </div>
  );
}

