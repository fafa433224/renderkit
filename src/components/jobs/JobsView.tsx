import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Copy, Download, ExternalLink, ListVideo, RefreshCw, X, XCircle } from "lucide-react";
import { api, ApiError } from "../../lib/api";
import type { JobRecord, JobState, JobStage } from "../../types/renderkit";
import { isActiveState, isTerminal, JOB_STATE, relTime, fmtDate, fmtSec, fmtMs, fmtClock, stageLabel, sceneLabel } from "../../lib/format";
import { formatBytes as nativeBytes } from "../../lib/api";
import { copyText } from "../../lib/copy";
import { useToast } from "../../lib/toast";
import { navigate } from "../../lib/router";
import { useStudio } from "../../lib/studio";
import { sceneParamDefaults, useCapabilities } from "../../lib/capabilities";
import { cn } from "../../lib/cn";
import { Button, ButtonLink, CodeBlock, EmptyState, MediaVideo, PartDownloads, ProgressBar, Skeleton, StateBadge, Badge, Tabs } from "../ui";

type Filter = "all" | "active" | "done" | "failed";

export default function JobsView({ jobId }: { jobId?: string }) {
  const [jobs, setJobs] = useState<JobRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try { const r = await api.listJobs(30); setJobs(r.jobs || []); setError(null); }
    catch (e) { setError(e instanceof ApiError ? (e.body?.error as { message?: string } | undefined)?.message || e.message : (e as Error).message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); const t = window.setInterval(() => load(true), 4000); return () => window.clearInterval(t); }, [load]);

  const filtered = useMemo(() => (jobs || []).filter((j) => filter === "all" || (filter === "active" ? isActiveState(j.state) : filter === "done" ? j.state === "done" : j.state === "failed" || j.state === "timeout")), [jobs, filter]);
  const counts = useMemo(() => ({
    all: jobs?.length ?? 0, active: jobs?.filter((j) => isActiveState(j.state)).length ?? 0, done: jobs?.filter((j) => j.state === "done").length ?? 0,
    failed: jobs?.filter((j) => j.state === "failed" || j.state === "timeout").length ?? 0,
  }), [jobs]);
  const selected = jobId ? jobs?.find((j) => j.id === jobId) || (jobId ? { id: jobId } as JobRecord : undefined) : filtered[0] || jobs?.[0];
  const selectedId = jobId || selected?.id;

  return (
    <div className="mx-auto grid max-w-[1500px] gap-4 p-4 md:p-6 lg:grid-cols-[340px_minmax(0,1fr)] xl:grid-cols-[380px_minmax(0,1fr)]">
      <section className="min-h-0 lg:sticky lg:top-[3.5rem] lg:h-[calc(100dvh-3.5rem-2rem)] lg:overflow-hidden" aria-label="Job list">
        <div className="flex h-full min-h-0 flex-col rounded-xl border border-line bg-surface">
          <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2.5">
            <h1 className="font-display text-sm font-semibold tracking-tight">Jobs</h1>
            <div className="flex items-center gap-1">
              <span className="font-mono text-[10px] text-ink-4 tabular">4s</span>
              <Button size="icon-xs" variant="ghost" aria-label="Refresh" onClick={() => load()} icon={RefreshCw} loading={loading} />
            </div>
          </div>
          <div className="border-b border-line px-2 py-1.5">
            <Tabs size="xs" ariaLabel="Filter jobs" variant="pills" value={filter} onChange={setFilter}
              items={[{ id: "all", label: "All", count: counts.all }, { id: "active", label: "Active", count: counts.active }, { id: "done", label: "Done", count: counts.done }, { id: "failed", label: "Failed", count: counts.failed }]} />
          </div>
          <div className="max-h-[42vh] min-h-[160px] flex-1 overflow-y-auto lg:max-h-none" role="list">
            {error && (
              <div className="m-3 rounded-lg border border-err/40 bg-err/10 p-3 text-xs text-err">
                <p>Could not load jobs: {error}</p>
                <Button size="xs" variant="ghost" className="mt-2 text-err" onClick={() => load()}>Retry</Button>
              </div>
            )}
            {!jobs && !error && <ListSkeleton />}
            {jobs && filtered.length === 0 && <EmptyState compact icon={ListVideo} title="No jobs here" description={filter === "all" ? "Submit a render from the Studio." : "Nothing matches this filter yet."} action={filter === "all" ? <Button size="sm" variant="primary" onClick={() => navigate("/studio")}>Open Studio</Button> : undefined} />}
            {filtered.map((j) => {
              const on = j.id === selectedId;
              const active = isActiveState(j.state);
              return (
                <button key={j.id} type="button" role="listitem" onClick={() => navigate(`/jobs/${encodeURIComponent(j.id)}`)}
                  className={cn("flex w-full items-start gap-3 border-b border-line/60 px-3 py-2.5 text-left transition-colors", on ? "bg-accent/[0.06]" : "hover:bg-surface-2")}>
                  <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", j.state === "done" ? "bg-ok" : j.state === "failed" || j.state === "timeout" ? "bg-err" : active ? "animate-pulse-soft bg-accent" : "bg-ink-4")} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className={cn("truncate text-xs font-medium", on ? "text-accent" : "text-ink")}>{j.title || "Untitled"}</span>
                      <StateBadge state={j.state} size="xs" />
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[10.5px] text-ink-4">
                      <span className="font-mono">{j.id.slice(-8)}</span>
                      <span>{sceneLabel(j.scene)}</span>
                      <span className="font-mono">{j.aspect} · {fmtSec(j.duration, 1)}</span>
                      <span>{relTime(j.createdAt)}</span>
                    </div>
                    {active && <ProgressBar value={j.progress} size="sm" tone={JOB_STATE[j.state].tone} className="mt-1.5" label={`${j.state} ${j.progress}%`} />}
                  </div>
                </button>
              );
            })}
          </div>
          <div className="border-t border-line px-3 py-1.5 text-[10px] text-ink-4">Newest first · up to 30 jobs · auto-refresh</div>
        </div>
      </section>
      <section className="min-w-0" aria-label="Job detail">
        {selectedId ? <JobDetail id={selectedId} fallback={jobs?.find((j) => j.id === selectedId)} /> : <div className="rounded-xl border border-line bg-surface"><EmptyState icon={ListVideo} title="Select a job" description="Pick a job on the left to follow its stages, stats and result." /></div>}
      </section>
    </div>
  );
}

function ListSkeleton() {
  return <div className="space-y-2 p-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-12 w-full rounded-lg" />)}</div>;
}

const PRE_STAGES: { id: string; label: string; state: JobState }[] = [
  { id: "queued", label: "Queued", state: "queued" },
  { id: "creating", label: "Creating", state: "creating" },
  { id: "provisioning", label: "Provisioning", state: "provisioning" },
];
const ORDER: string[] = ["queued", "creating", "provisioning", "machine", "runtime", "audio", "voice", "frames", "encode", "publish", "done"];

type StepStatus = "done" | "active" | "pending" | "skipped" | "failed" | "cancelled";
function stepStatus(job: JobRecord, step: string): StepStatus {
  if (job.type === "stitch") return step === "stitch" ? (isTerminal(job.state) ? (job.state === "done" ? "done" : job.state === "failed" ? "failed" : job.state === "cancelled" ? "cancelled" : "skipped") : "active") : step === "queued" ? (job.state === "queued" ? "active" : "done") : "skipped";
  const idx = ORDER.indexOf(step);
  const failed = job.state === "failed" || job.state === "timeout" || job.state === "cancelled";
  const cur = job.state === "rendering" || failed ? job.stage || "machine" : job.state;
  const curIdx = ORDER.indexOf(cur);
  if (job.state === "done") return idx <= ORDER.indexOf("done") ? "done" : "pending";
  if (idx < curIdx) return "done";
  if (idx === curIdx) return failed ? (job.state === "cancelled" ? "cancelled" : "failed") : "active";
  return failed ? "skipped" : "pending";
}

function JobDetail({ id, fallback }: { id: string; fallback?: JobRecord }) {
  const [job, setJob] = useState<JobRecord | null>(fallback || null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const toast = useToast();
  const studio = useStudio();
  const { caps } = useCapabilities();
  const active = job ? isActiveState(job.state) : true;
  useEffect(() => { setJob(fallback || null); }, [fallback]); // eslint-disable-line react-hooks/exhaustive-deps
  const load = useCallback(async () => {
    try { const j = await api.status(id); setJob(j); setError(null); }
    catch (e) { setError(e instanceof ApiError ? ((e.body?.error as { message?: string } | undefined)?.message ?? e.message) : (e as Error).message); }
  }, [id]);
  useEffect(() => {
    load();
    if (!active) return;
    const t = window.setInterval(load, 2000);
    const u = window.setInterval(() => setTick((x) => x + 1), 1000);
    return () => { window.clearInterval(t); window.clearInterval(u); };
  }, [load, active]);

  if (!job) {
    return (
      <div className="space-y-3 rounded-xl border border-line bg-surface p-4">
        {error ? <EmptyState icon={XCircle} title="Job not found" description={error} action={<Button onClick={() => navigate("/jobs")}>Back to jobs</Button>} /> : <JobSkeleton />}
      </div>
    );
  }
  const cancel = async () => {
    try { const j = await api.cancel(id); setJob(j); toast.push({ title: "Job cancelled", description: j.id, tone: "neutral" }); }
    catch (e) { toast.push({ title: "Could not cancel", description: e instanceof ApiError ? ((e.body?.error as { message?: string } | undefined)?.message ?? e.message) : (e as Error).message, tone: "err" }); }
  };
  const copy = async (text: string, label: string) => (await copyText(text)) ? toast.copied(`${label} copied`) : toast.push({ title: "Copy failed", tone: "err" });
  const openInStudio = () => {
    studio.update((s) => ({ ...s, title: job.title, concept: job.concept, aspect: job.aspect, fps: job.fps, duration: job.duration, quality: job.quality, output: job.output, scene: job.scene && job.scene !== "custom" && job.scene !== "glsl" ? { id: job.scene, params: sceneParamDefaults(caps, job.scene), shader: s.scene.shader, html: s.scene.html, css: s.scene.css, js: s.scene.js } : s.scene }));
    navigate("/studio");
  };
  const elapsed = job.elapsedSec || (active ? Math.round((Date.now() - Date.parse(job.startedAt || job.createdAt)) / 1000) : 0);
  const steps = job.type === "stitch" ? ["queued", "stitch", "done"] : ORDER;
  const stageText = job.state === "rendering" ? stageLabel(job.stage) || "Rendering" : job.state === "queued" ? `Queued${job.queuePosition ? ` · position ${job.queuePosition}` : ""}` : JOB_STATE[job.state].label;
  const stats = job.stats;
  const Stat = ({ k, v }: { k: string; v: string }) => <div className="flex items-center justify-between rounded-md bg-surface-2 px-2.5 py-1.5"><span className="text-[11px] text-ink-3">{k}</span><span className="font-mono text-[11px] text-ink tabular">{v}</span></div>;

  return (
    <div className="space-y-4 rounded-xl border border-line bg-surface">
      {/* header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line p-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-base font-semibold leading-[1.25] tracking-tight text-ink">{job.title || "Untitled"}</h2>
            <StateBadge state={job.state} />
            {job.type === "stitch" && <Badge size="xs">film stitch</Badge>}
            {job.chapter && <Badge size="xs" tone="violet">chapter {job.chapter}</Badge>}
          </div>
          <p className="mt-1 text-xs leading-[1.4] text-ink-3">{job.concept || "No concept"}</p>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-4">
            <button type="button" onClick={() => copy(job.id, "Job id")} className="inline-flex items-center gap-1 font-mono text-ink-3 hover:text-ink" title="Copy job id"><span className="font-mono">{job.id}</span><Copy className="size-3" /></button>
            <span>{fmtDate(job.createdAt)}</span>
            <span className="font-mono">{job.aspect} · {job.fps} fps · {fmtSec(job.duration, 1)} · {job.quality}</span>
            {job.scene && <span>{sceneLabel(job.scene)}</span>}
            {job.output !== "mp4" && <Badge size="xs" tone="violet" mono>{job.output}</Badge>}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {active && <Button variant="danger" size="sm" icon={X} onClick={cancel}>Cancel</Button>}
          <Button size="sm" variant="outline" icon={RefreshCw} onClick={load}>Refresh</Button>
          <Button size="sm" variant="ghost" icon={ListVideo} onClick={openInStudio}>Open in Studio</Button>
        </div>
      </div>

      <div className="space-y-5 p-4">
        {/* progress */}
        <div className="space-y-2">
          <div className="flex items-baseline justify-between gap-3">
            <div className="flex items-center gap-2">
              {active && <span className="size-2 animate-pulse-soft rounded-full bg-accent" aria-hidden />}
              <span className="text-xs font-medium text-ink">{stageText}</span>
              {job.state === "rendering" && <span className="font-mono text-[11px] text-ink-3 tabular">{Math.round(job.progress)}%</span>}
            </div>
            <span className="font-mono text-[11px] text-ink-3 tabular">{active ? `elapsed ${fmtClock(elapsed, true)}s` : job.finishedAt ? `finished in ${fmtClock(elapsed, true)}s` : ""}</span>
          </div>
          <ProgressBar value={job.progress} tone={JOB_STATE[job.state].tone} indeterminate={job.state === "queued" || job.state === "publishing"} label={stageText} />
          <ol className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(72px,1fr))] gap-1" aria-label="Stages">
            {steps.map((s) => {
              const st = stepStatus(job, s);
              const label = s === "queued" ? "Queued" : s === "creating" ? "Create" : s === "provisioning" ? "Provision" : s === "machine" ? "Machine" : s === "runtime" ? "Runtime" : s === "audio" ? "Audio" : s === "voice" ? "Voice" : s === "frames" ? "Frames" : s === "encode" ? "Encode" : s === "publish" ? "Publish" : s === "stitch" ? "Stitch" : "Done";
              return (
                <li key={s} className={cn("rounded-md border px-1.5 py-1.5 text-center", st === "done" ? "border-ok/30 bg-ok/10" : st === "active" ? "border-accent/50 bg-accent/10" : st === "failed" ? "border-err/50 bg-err/10" : "border-line bg-surface-2 opacity-60")}>
                  <div className={cn("text-[10px] font-medium", st === "done" ? "text-ok" : st === "active" ? "text-accent" : st === "failed" ? "text-err" : "text-ink-3")}>{label}</div>
                  <div className={cn("mt-0.5 text-[9px]", st === "failed" ? "text-err" : "text-ink-4")}>{st === "done" ? "done" : st === "active" ? "running" : st === "skipped" ? "skipped" : st === "failed" ? "failed" : st === "cancelled" ? "cancelled" : "pending"}</div>
                </li>
              );
            })}
          </ol>
        </div>

        {job.error && (
          <div className="overflow-hidden rounded-xl border border-err/40 bg-err/[0.05]">
            <div className="flex items-start gap-2.5 p-3.5">
              <XCircle className="mt-0.5 size-4 shrink-0 text-err" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2"><span className="text-xs font-semibold text-ink">{JOB_STATE[job.state].label}</span><Badge tone="err" mono size="xs">{job.error.code}</Badge></div>
                <p className="mt-1 text-xs leading-[1.45] text-ink-2">{job.error.message}</p>
              </div>
            </div>
            {job.error.log && <div className="px-3.5 pb-3.5"><CodeBlock code={job.error.log} lang="log" title="Render log" initialLines={10} lineNumbers copyable /></div>}
          </div>
        )}

        {job.warnings?.length > 0 && (
          <div className="space-y-1 rounded-lg border border-warn/30 bg-warn/[0.05] p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-warn"><AlertTriangle className="size-3" /> {job.warnings.length} warning{job.warnings.length === 1 ? "" : "s"}</div>
            <ul className="space-y-0.5">{job.warnings.map((w, i) => <li key={i} className="text-[11px] leading-[1.4] text-ink-2">· {w}</li>)}</ul>
          </div>
        )}

        {job.result && (
          <div className="space-y-3">
            {job.output === "mp4" ? (
              <>
                <MediaVideo key={job.result.videoUrl} controls preload="metadata" poster={job.result.posterUrl ?? undefined} src={job.result.videoUrl} className="aspect-video w-full rounded-lg border border-line bg-black" aria-label={`${job.title} result video`} />
                {job.result.mp4Parts?.length ? <PartDownloads id={job.id} parts={job.result.mp4Parts} /> : null}
              </>
            ) : (
              <audio controls preload="metadata" src={job.result.audioUrl || job.result.videoUrl} className="w-full" aria-label={`${job.title} result audio`} />
            )}
            <div className="flex flex-wrap items-center gap-2">
              <ButtonLink size="xs" variant="primary" icon={Download} href={job.result.mp4Parts?.length ? job.result.mp4Parts[0].url : job.result.videoUrl} download={job.result.mp4Parts?.length ? undefined : true} target={job.result.mp4Parts?.length ? "_blank" : undefined} rel="noreferrer">Download {job.result.mp4Parts?.length ? `(${job.result.mp4Parts.length} parts) ` : ""}{job.result.bytes ? nativeBytes(job.result.bytes) : ""}</ButtonLink>
              <Button size="xs" icon={Copy} onClick={() => copy(job.result?.videoUrl || "", "Video link")}>Copy link</Button>
              {job.result.galleryUrl && <ButtonLink size="xs" variant="ghost" icon={ExternalLink} href={job.result.galleryUrl} target="_blank" rel="noreferrer">Gallery</ButtonLink>}
              {job.result.releaseUrl && <Button size="xs" variant="ghost" icon={ExternalLink} onClick={() => job.result?.releaseUrl && window.open(job.result.releaseUrl, "_blank", "noreferrer")}>Release</Button>}
            </div>
            {job.result.captions && job.result.captions.length > 0 && (
              <div>
                <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">Captions ({job.result.captions.length})</div>
                <div className="max-h-56 overflow-auto rounded-lg border border-line">
                  <table className="w-full text-xs">
                    <tbody>{job.result.captions.map((c, i) => <tr key={i} className="border-b border-line/60 last:border-0"><td className="px-2.5 py-1 font-mono text-[10.5px] text-ink-4 tabular">{fmtClock(c.start, true)}–{fmtClock(c.end, true)}</td><td className="px-2.5 py-1 text-ink-2">{c.text}</td></tr>)}</tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="grid gap-4 md:grid-cols-2">
          {stats ? (
            <div className="space-y-1.5">
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">Stats</div>
              <Stat k="Frames" v={stats.frames.toLocaleString()} />
              <Stat k="ms / frame" v={String(stats.msPerFrame)} />
              <Stat k="Capture" v={fmtMs(stats.captureMs)} />
              <Stat k="Audio (SC NRT)" v={fmtMs(stats.audioMs)} />
              <Stat k="Voice (Kokoro)" v={stats.voiceMs ? fmtMs(stats.voiceMs) : "—"} />
              <Stat k="Encode" v={fmtMs(stats.encodeMs)} />
              <Stat k="Total" v={fmtMs(stats.totalMs)} />
              <Stat k="Pages · fps" v={`${stats.pages} · ${stats.fps}`} />
              <Stat k="Pixels" v={`${(stats.pix / 1e6).toFixed(2)} MP`} />
              <Stat k="Cost" v={`${stats.cost} min`} />
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">Stats</div>
              <div className="rounded-lg border border-dashed border-line-2 p-3 text-xs leading-relaxed text-ink-3">
                {job.state === "failed" || job.state === "timeout" ? "No stats — the render failed before finishing." : job.state === "cancelled" ? "No stats — the job was cancelled." : "Timings (frames, ms/frame, capture, audio, voice, encode) are reported when the render finishes."}
              </div>
            </div>
          )}
          <div className="space-y-1.5">
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">Record</div>
            <Stat k="Type" v={job.type} />
            <Stat k="Size" v={`${job.width}×${job.height}`} />
            <Stat k="Duration" v={fmtSec(job.duration, 1)} />
            <Stat k="Started" v={job.startedAt ? fmtDate(job.startedAt) : "—"} />
            <Stat k="Finished" v={job.finishedAt ? fmtDate(job.finishedAt) : "—"} />
            <Stat k="Runtime" v={job.runtime ? `${job.runtime.version} · ${job.runtime.hash.slice(0, 8)}` : "—"} />
            <Stat k="Snapshot" v={job.runtime?.snapshot || "—"} />
            <Stat k="Film" v={job.filmId || "—"} />
          </div>
        </div>
      </div>
      {error && <div className="m-4 rounded-lg border border-err/40 bg-err/10 p-3 text-xs text-err">Status update failed: {error}</div>}
    </div>
  );
}

function JobSkeleton() {
  return <div className="space-y-3">{<Skeleton className="h-6 w-2/3" />}<Skeleton className="h-3 w-1/2" /><Skeleton className="h-2 w-full" /><Skeleton className="h-40 w-full" /><Skeleton className="h-32 w-full" /></div>;
}
