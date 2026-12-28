import { useEffect, useRef, useState } from "react";
import { AlertTriangle, AudioLines, CheckCircle2, ChevronDown, Clapperboard, LayoutGrid, Loader2, Mic, SlidersHorizontal, Sparkles, Type, XCircle } from "lucide-react";
import { api, ApiError } from "../../lib/api";
import { useStudio } from "../../lib/studio";
import { useCapabilities } from "../../lib/capabilities";
import { useEstimate } from "../../lib/estimate";
import { navigate, type StudioTab, STUDIO_TABS } from "../../lib/router";
import { STUDIO_TEMPLATES } from "../../lib/samples";
import { fmtMin, sceneLabel } from "../../lib/format";
import { useToast } from "../../lib/toast";
import { cn } from "../../lib/cn";
import { TONE_TEXT } from "../../lib/toneClass";
import { PreviewCanvas } from "./PreviewCanvas";
import { ScenePanel } from "./ScenePanel";
import { TextPanel } from "./TextPanel";
import { AudioPanel } from "./AudioPanel";
import { VoicePanel } from "./VoicePanel";
import { LookPanel } from "./LookPanel";
import { ReviewPanel, renderReason } from "./ReviewPanel";

const TABS: { id: StudioTab; label: string; icon: typeof LayoutGrid }[] = [
  { id: "scene", label: "Scene", icon: LayoutGrid },
  { id: "text", label: "Text", icon: Type },
  { id: "audio", label: "Audio", icon: AudioLines },
  { id: "voice", label: "Voice", icon: Mic },
  { id: "look", label: "Look", icon: SlidersHorizontal },
  { id: "review", label: "Review", icon: CheckCircle2 },
];

export default function StudioView({ tab }: { tab?: StudioTab }) {
  const studio = useStudio();
  const { caps, status: capsStatus } = useCapabilities();
  const toast = useToast();
  const active: StudioTab = tab && STUDIO_TABS.includes(tab) ? tab : "scene";
  const est = useEstimate(studio.input);
  const [submitting, setSubmitting] = useState(false);
  const [glslErr, setGlslErr] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const { spec } = studio;
  const reason = renderReason(est);

  const goTab = (id: StudioTab) => navigate(id === "scene" ? "/studio" : `/studio/${id}`, true);
  useEffect(() => { document.getElementById("studio-tabs")?.scrollIntoView({ block: "nearest" }); }, [active]);
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenuOpen(false); };
    document.addEventListener("mousedown", onDown); window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
  }, [menuOpen]);

  const submit = async () => {
    if (reason !== null || submitting) return;
    setSubmitting(true);
    try {
      const job = await api.render(studio.input);
      toast.push({ title: "Render queued", description: `${job.title || "Untitled"} · ${job.id}`, tone: "ok" });
      navigate(`/jobs/${encodeURIComponent(job.id)}`);
    } catch (e) {
      const msg = e instanceof ApiError ? ((e.body?.error as { message?: string } | undefined)?.message ?? e.message) : (e as Error).message;
      toast.push({ title: "Render rejected", description: msg, tone: "err", duration: 7000 });
      goTab("review");
    } finally {
      setSubmitting(false);
    }
  };

  const status = reason === null
    ? { tone: "ok" as const, icon: CheckCircle2, text: `Ready · est. ${est.estimate ? fmtMin(est.estimate.totalMinutes) : "—"}${est.warnings.length ? ` · ${est.warnings.length} warning${est.warnings.length === 1 ? "" : "s"}` : ""}` }
    : est.netError || est.error
      ? { tone: "err" as const, icon: XCircle, text: reason }
      : { tone: "warn" as const, icon: AlertTriangle, text: reason };
  const StatusIcon = status.icon;

  return (
    <div className="flex flex-col lg:h-[calc(100dvh-3.5rem)] lg:flex-row lg:overflow-hidden">
      {/* ---------------- preview column */}
      <section className="flex min-h-0 flex-col gap-3 p-4 lg:flex-1 lg:p-5" aria-label="Live preview">
        <header className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="truncate font-display text-lg font-semibold leading-[1.2] tracking-tight text-ink">{spec.title || "Untitled"}</h1>
            <p className="mt-0.5 line-clamp-1 text-xs text-ink-3">{spec.concept || "No concept yet"}</p>
          </div>
          <div className="relative shrink-0" ref={menuRef}>
            <button type="button" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((o) => !o)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-xs font-medium text-ink-2 transition-colors hover:border-line-2 hover:text-ink">
              <Sparkles className="size-3.5 text-accent" /> Templates <ChevronDown className="size-3 text-ink-3" />
            </button>
            {menuOpen && (
              <div role="menu" className="absolute right-0 top-10 z-50 w-[300px] overflow-hidden rounded-xl border border-line bg-surface-2 p-1 shadow-[0_20px_50px_-20px_rgba(0,0,0,0.8)] animate-zoom-in">
                <div className="px-2.5 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-4">Start from a template</div>
                {STUDIO_TEMPLATES.map((t) => (
                  <button key={t.id} type="button" role="menuitem" onClick={() => { studio.reset(t.build()); setMenuOpen(false); toast.push({ title: `Loaded “${t.name}”`, tone: "accent", duration: 2200 }); }}
                    className="flex w-full flex-col items-start rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-surface-3">
                    <span className="text-xs font-medium text-ink">{t.name}</span>
                    <span className="text-[11px] leading-snug text-ink-3">{t.desc}</span>
                    <span className="mt-1 flex flex-wrap gap-1">{t.tags.map((x) => <span key={x} className="rounded bg-surface-4 px-1.5 py-px font-mono text-[9px] text-ink-3">{x}</span>)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </header>
        <div className="h-[44vh] min-h-[220px] shrink-0 lg:h-auto lg:min-h-0 lg:flex-1">
          <PreviewCanvas spec={spec} onGlslError={setGlslErr} className="h-full" />
        </div>
        <footer className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-3">
          <span className="inline-flex items-center gap-1"><span className={cn("size-1.5 rounded-full", TONE_TEXT[status.tone])} />{status.text}</span>
          <span className="text-ink-4">·</span>
          <span className="font-mono tabular">{spec.aspect} · {spec.fps} fps · {spec.duration}s · {spec.quality}</span>
          <span className="text-ink-4">·</span>
          <span>{sceneLabel(spec.scene.id)}</span>
          {spec.audio.musicOn && <><span className="text-ink-4">·</span><span className="capitalize">{spec.audio.musicStyle}</span></>}
          {spec.voice.on && <><span className="text-ink-4">·</span><span>voice</span></>}
          {spec.audio.sfx.length > 0 && <><span className="text-ink-4">·</span><span>{spec.audio.sfx.length} SFX</span></>}
          {capsStatus === "error" && <><span className="text-ink-4">·</span><span className="text-warn">catalogs offline (static)</span></>}
        </footer>
      </section>

      {/* ---------------- panel column */}
      <aside className="flex min-h-0 flex-col border-t border-line bg-surface/60 lg:h-full lg:w-[460px] lg:shrink-0 lg:border-l lg:border-t-0 xl:w-[500px]">
        <div id="studio-tabs" role="tablist" aria-label="Studio panels" className="sticky top-0 z-20 grid grid-cols-6 border-b border-line bg-canvas/95 backdrop-blur md:top-14">
          {TABS.map((t) => {
            const on = t.id === active;
            const Icon = t.icon;
            const badge = t.id === "review" && reason !== null ? status.tone : t.id === "review" && est.warnings.length ? "warn" : t.id === "text" && !spec.text.lines.some((l) => l.trim()) && !spec.text.headline.trim() && (spec.scene.id === "kinetic-type" || spec.scene.id === "typography-card") ? "warn" : t.id === "scene" && spec.scene.id === "glsl" && glslErr ? "err" : null;
            return (
              <button key={t.id} type="button" role="tab" id={`tab-${t.id}`} aria-selected={on} aria-controls={`panel-${t.id}`} tabIndex={on ? 0 : -1}
                onClick={() => goTab(t.id)}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                  e.preventDefault();
                  const i = TABS.findIndex((x) => x.id === active);
                  goTab(TABS[(i + (e.key === "ArrowRight" ? 1 : -1) + TABS.length) % TABS.length].id);
                  document.getElementById(`tab-${TABS[(i + (e.key === "ArrowRight" ? 1 : -1) + TABS.length) % TABS.length].id}`)?.focus();
                }}
                className={cn("relative flex h-12 flex-col items-center justify-center gap-1 text-[10.5px] font-medium transition-colors", on ? "text-ink" : "text-ink-3 hover:text-ink")}>
                {on && <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-accent" aria-hidden />}
                <span className="relative">
                  <Icon className="size-4" aria-hidden />
                  {badge && <span className={cn("absolute -right-1.5 -top-1 size-1.5 rounded-full ring-2 ring-canvas", TONE_TEXT[badge].replace("text-", "bg-"))} aria-hidden />}
                </span>
                {t.label}
              </button>
            );
          })}
        </div>
        <div id={`panel-${active}`} role="tabpanel" aria-labelledby={`tab-${active}`} className="min-h-0 flex-1 space-y-0 p-4 lg:overflow-y-auto">
          <div key={active} className="animate-fade-in">
            {active === "scene" && <ScenePanel glslError={glslErr} />}
            {active === "text" && <TextPanel />}
            {active === "audio" && <AudioPanel />}
            {active === "voice" && <VoicePanel />}
            {active === "look" && <LookPanel />}
            {active === "review" && <ReviewPanel est={est} submitting={submitting} reason={reason} onSubmit={submit} />}
          </div>
        </div>
        {/* persistent action bar */}
        <div className="sticky bottom-16 z-20 flex items-center justify-between gap-3 border-t border-line bg-canvas/95 px-4 py-2.5 backdrop-blur lg:bottom-0">
          <div className="flex min-w-0 items-center gap-2 text-[11px]">
            {est.loading && reason === null ? <Loader2 className="size-3.5 shrink-0 animate-spin text-ink-3" /> : <StatusIcon className={cn("size-3.5 shrink-0", TONE_TEXT[status.tone])} />}
            <span className="truncate text-ink-2">{est.estimate ? `${fmtMin(est.estimate.totalMinutes)} · ${est.estimate.frames} frames` : status.text}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {active !== "review" && <button type="button" onClick={() => goTab("review")} className="text-xs font-medium text-ink-3 hover:text-ink">Review</button>}
            <button type="button" onClick={submit} disabled={reason !== null || submitting} aria-label="Render now"
              className="inline-flex h-8 items-center gap-2 rounded-lg bg-accent px-3 text-xs font-semibold text-zinc-950 transition-[background-color,transform] hover:bg-accent-hi active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50">
              {submitting ? <Loader2 className="size-3.5 animate-spin" /> : <Clapperboard className="size-3.5" />} Render
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
