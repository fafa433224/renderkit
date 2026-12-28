import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Film, Link2, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import { api, ApiError, formatBytes as fmtBytes } from "../../lib/api";
import type { FilmRecord, JobRecord, TransitionType } from "../../types/renderkit";
import { filmDuration, loadFilmDraft, saveFilmDraft, toFilmInput, uid, type FilmDraft, type FilmSegment } from "../../lib/film";
import { TRANSITIONS, relTime, fmtClock, fmtDate, sceneLabel } from "../../lib/format";
import { navigate } from "../../lib/router";
import { useToast } from "../../lib/toast";
import { copyText } from "../../lib/copy";
import { useCapabilities } from "../../lib/capabilities";
import { num } from "../../lib/cn";
import { Badge, Button, ButtonLink, Card, CardHeader, EmptyState, Field, FILM_STATE, FilmStateBadge, MediaVideo, NumberInput, PartDownloads, ProgressBar, Section, SegmentedControl, Select, Slider, Skeleton, StateBadge, TagsInput, TextArea, TextInput } from "../ui";

export default function FilmsView({ filmId }: { filmId?: string }) {
  const [draft, setDraft] = useState<FilmDraft>(() => loadFilmDraft());
  const [films, setFilms] = useState<FilmRecord[] | null>(null);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [picked, setPicked] = useState("");
  const [url, setUrl] = useState("");
  const [urlDur, setUrlDur] = useState(5);
  const [urlName, setUrlName] = useState("");
  const { caps } = useCapabilities();
  const toast = useToast();
  const maxFilm = caps.limits?.maxFilmSeconds ?? 1200;
  const maxSegments = caps.limits?.maxSegments ?? 24;

  const load = useCallback(async () => {
    try {
      const [g, j] = await Promise.all([api.gallery(), api.listJobs(50).catch(() => ({ jobs: [] as JobRecord[] }))]);
      setFilms(g.films || []);
      setJobs(j.jobs || []);
      setError(null);
    } catch (e) { setError(e instanceof ApiError ? ((e.body?.error as { message?: string } | undefined)?.message ?? e.message) : (e as Error).message); }
  }, []);
  useEffect(() => { load(); const t = window.setInterval(load, 8000); return () => window.clearInterval(t); }, [load]);

  const save = (d: FilmDraft) => { setDraft(d); saveFilmDraft(d); };
  const add = (seg: Omit<FilmSegment, "uid" | "addedAt">) => save({ ...draft, segments: [...draft.segments, { ...seg, uid: uid(), addedAt: Date.now() }] });
  const total = filmDuration(draft.segments, draft.transition);
  const overlaps = draft.transition.type === "cut" ? 0 : draft.transition.duration * Math.max(0, draft.segments.length - 1);
  const canSubmit = draft.segments.length > 0 && draft.segments.length <= maxSegments && total <= maxFilm && !submitting;
  const doneJobs = jobs.filter((j) => j.state === "done" && j.result?.videoUrl);

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      const f = await api.film(toFilmInput(draft));
      toast.push({ title: "Film submitted", description: `${f.title} · ${f.chapters.length} chapters`, tone: "violet" });
      save({ ...draft, segments: [] });
      await load();
      navigate(`/films/${encodeURIComponent(f.id)}`);
    } catch (e) {
      toast.push({ title: "Film rejected", description: e instanceof ApiError ? ((e.body?.error as { message?: string } | undefined)?.message ?? e.message) : (e as Error).message, tone: "err", duration: 7000 });
    } finally { setSubmitting(false); }
  };

  const selected = useMemo(() => (filmId ? films?.find((f) => f.id === filmId) || ({ id: filmId } as FilmRecord) : films?.[0]), [filmId, films]);

  return (
    <div className="mx-auto max-w-[1500px] space-y-5 p-4 md:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-semibold tracking-tight">Films</h1>
          <p className="mt-0.5 text-xs text-ink-3">Stitch chapters — Studio specs, finished jobs or existing clips — into one long video. Chapters render one by one.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" icon={RefreshCw} onClick={load}>Refresh</Button>
          <Button size="sm" variant="primary" icon={Upload} loading={submitting} disabled={!canSubmit} onClick={submit}>Submit film</Button>
        </div>
      </header>
      {error && <div className="rounded-lg border border-err/40 bg-err/10 p-3 text-xs text-err">Could not load films: {error}</div>}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)] xl:grid-cols-[minmax(0,480px)_minmax(0,1fr)]">
        {/* ---------------- builder */}
        <Card padding="md" className="h-fit">
          <CardHeader title="Builder" description={`${draft.segments.length} segment${draft.segments.length === 1 ? "" : "s"} · ${draft.segments.length > maxSegments ? "too many" : `${maxSegments} max`}`} action={
            draft.segments.length > 0 ? <button type="button" onClick={() => { save({ ...draft, segments: [] }); }} className="text-xs text-ink-3 hover:text-err">Clear</button> : undefined
          } />
          <div className="mt-4 space-y-4">
            <TextInput label="Title" value={draft.title} maxLength={120} showCount onChange={(title) => save({ ...draft, title })} />
            <TextArea label="Concept" rows={2} maxLength={300} showCount value={draft.concept} onChange={(concept) => save({ ...draft, concept })} placeholder="One sentence the film communicates." />
            <TagsInput value={draft.tags} onChange={(tags) => save({ ...draft, tags })} label="Tags" max={8} maxLen={24} />
            <Field label="Transition" hint="Between chapters. Overlaps shorten the total length.">
              <div className="flex items-center gap-2">
                <SegmentedControl size="xs" ariaLabel="Transition type" value={draft.transition.type} onChange={(type) => save({ ...draft, transition: { type, duration: type === "cut" ? draft.transition.duration : draft.transition.duration } })} options={TRANSITIONS.map((t) => ({ value: t.id as TransitionType, label: t.label }))} />
                {draft.transition.type !== "cut" && <Slider bare value={draft.transition.duration} min={0.05} max={3} step={0.05} onChange={(duration) => save({ ...draft, transition: { ...draft.transition, duration } })} ariaLabel="Transition duration" />}
              </div>
            </Field>

            <ol className="space-y-1.5" aria-label="Segments">
              {draft.segments.length === 0 && <li className="rounded-lg border border-dashed border-line-2 p-4 text-center text-xs text-ink-3">No segments yet. Send a spec from the Studio, or add a finished job / clip below.</li>}
              {draft.segments.map((s, i) => (
                <li key={s.uid} className="flex items-center gap-2 rounded-lg border border-line bg-surface-2 p-2">
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-surface-3 font-mono text-[10px] text-ink-3 tabular">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <input aria-label={`Segment ${i + 1} title`} value={s.name} maxLength={60} onChange={(e) => save({ ...draft, segments: draft.segments.map((x) => (x.uid === s.uid ? { ...x, name: e.target.value } : x)) })} className="h-6 w-full bg-transparent text-xs font-medium text-ink outline-none" />
                    <div className="flex flex-wrap items-center gap-x-2 text-[10px] text-ink-4">
                      <Badge size="xs" tone={s.kind === "spec" ? "accent" : s.kind === "job" ? "violet" : "neutral"}>{s.kind === "spec" ? "Studio spec" : s.kind === "job" ? "finished job" : "clip URL"}</Badge>
                      {s.scene && <span>{sceneLabel(s.scene)}</span>}
                      {s.aspect && <span className="font-mono">{s.aspect}</span>}
                      <span className="font-mono tabular">{fmtClock(s.duration, true)}</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center">
                    <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => save({ ...draft, segments: draft.segments.map((x, j) => (j === i - 1 ? s : j === i ? draft.segments[i - 1] : x)) })} className="rounded p-1 text-ink-3 hover:text-ink disabled:opacity-30"><ArrowUp className="size-3" /></button>
                    <button type="button" aria-label="Move down" disabled={i === draft.segments.length - 1} onClick={() => save({ ...draft, segments: draft.segments.map((x, j) => (j === i + 1 ? s : j === i ? draft.segments[i + 1] : x)) })} className="rounded p-1 text-ink-3 hover:text-ink disabled:opacity-30"><ArrowDown className="size-3" /></button>
                    <button type="button" aria-label="Remove segment" onClick={() => save({ ...draft, segments: draft.segments.filter((x) => x.uid !== s.uid) })} className="rounded p-1 text-ink-3 hover:text-err"><Trash2 className="size-3" /></button>
                  </div>
                </li>
              ))}
            </ol>

            <div className="grid grid-cols-3 gap-3 rounded-lg bg-surface-2 p-3 text-center">
              <div><div className="text-[10px] uppercase tracking-wider text-ink-4">Segments</div><div className="font-mono text-sm text-ink tabular">{draft.segments.length}</div></div>
              <div><div className="text-[10px] uppercase tracking-wider text-ink-4">Sum</div><div className="font-mono text-sm text-ink tabular">{fmtClock(total + overlaps)}</div></div>
              <div><div className="text-[10px] uppercase tracking-wider text-ink-4">Total</div><div className={`font-mono text-sm tabular ${total > maxFilm ? "text-err" : "text-ink"}`}>{fmtClock(total)}</div></div>
            </div>
            <p className="text-[10px] text-ink-4">Overlaps: −{fmtClock(overlaps)} ({draft.transition.type}, {draft.transition.duration}s) · limit {fmtClock(maxFilm)} · computed total = sum − overlaps</p>

            <Section title="Add segments">
              <div className="flex flex-wrap gap-2">
                <Button size="xs" variant="outline" icon={Plus} onClick={() => { add({ kind: "spec", name: `Blobs ${draft.segments.length + 1}`, spec: { title: `Liquid blobs ${draft.segments.length + 1}`, scene: "liquid-blobs", aspect: draft.segments[0]?.aspect || "16:9", duration: 4, audio: { music: "ambient" } } as unknown as FilmSegment["spec"], duration: 4, aspect: draft.segments[0]?.aspect || "16:9", scene: "liquid-blobs" }); }}>Add sample chapter</Button>
                {draft.segments.length === 0 && <p className="w-full text-[11px] text-ink-3">Tip: in the Studio, open the Review tab and press <b>Send to film</b> — the spec lands here as a chapter.</p>}
              </div>
              <div className="flex items-end gap-2">
                <div className="flex-1"><Select ariaLabel="Finished job" label="Finished job" value={picked} onChange={setPicked} options={[{ value: "", label: "Pick a finished job…" }, ...doneJobs.map((j) => ({ value: j.id, label: `${j.title || j.id} · ${fmtClock(j.duration)}` }))]} /></div>
                <Button size="sm" icon={Plus} disabled={!picked} onClick={() => { const j = doneJobs.find((x) => x.id === picked); if (!j) return; add({ kind: "job", name: j.title || `Job ${j.id.slice(-6)}`, jobId: j.id, videoUrl: j.result?.videoUrl, duration: j.result?.durationSec || j.duration, aspect: j.aspect, scene: j.scene }); setPicked(""); }}>Add</Button>
              </div>
              <div className="flex items-end gap-2">
                <div className="flex-1"><TextInput label="Clip URL" value={url} placeholder="https://…/clip.mp4" onChange={setUrl} mono /></div>
                <div className="w-24"><NumberInput label="Duration" value={urlDur} onChange={(v) => setUrlDur(num(v, 5))} min={0.5} max={maxFilm} step={0.5} suffix="s" integer={false} /></div>
                <div className="w-32"><TextInput label="Name" value={urlName} placeholder="Clip" onChange={setUrlName} /></div>
                <Button size="sm" icon={Link2} disabled={!/^https?:\/\//.test(url)} onClick={() => { add({ kind: "url", name: urlName || `Clip ${draft.segments.length + 1}`, videoUrl: url, duration: urlDur }); setUrl(""); setUrlName(""); }}>Add</Button>
              </div>
            </Section>
          </div>
        </Card>

        {/* ---------------- films list + detail */}
        <div className="min-w-0 space-y-4">
          {!films && !error && <div className="space-y-3"><Skeleton className="h-16 w-full" /><Skeleton className="h-72 w-full" /></div>}
          {films && films.length === 0 && <Card><EmptyState icon={Film} title="No films yet" description="Build one on the left, or render_film through MCP." /></Card>}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {(films || []).map((f) => {
              const on = selected?.id === f.id;
              return (
                <button key={f.id} type="button" onClick={() => navigate(`/films/${encodeURIComponent(f.id)}`)}
                  className={`flex items-start gap-3 rounded-xl border p-3 text-left transition-colors ${on ? "border-accent/60 bg-accent/[0.06]" : "border-line bg-surface hover:border-line-2 hover:bg-surface-2"}`}>
                  <Film className="mt-0.5 size-4 shrink-0 text-ink-3" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2"><span className={`truncate text-xs font-semibold ${on ? "text-accent" : "text-ink"}`}>{f.title}</span><FilmStateBadge state={f.state} size="xs" /></div>
                    <div className="mt-0.5 flex flex-wrap gap-x-2 text-[10.5px] text-ink-4">
                      <span className="font-mono">{f.aspect} · {fmtClock(f.duration)}</span>
                      <span>{f.chapters.length} ch</span>
                      <span>{relTime(f.createdAt)}</span>
                    </div>
                    {FILM_STATE[f.state]?.active && <ProgressBar value={Math.round((f.chapterJobs.filter((c) => c.state === "done").length / Math.max(1, f.chapterJobs.length)) * 100)} size="sm" tone="violet" className="mt-2" label={`${f.chapterJobs.filter((c) => c.state === "done").length}/${f.chapterJobs.length} chapters`} />}
                  </div>
                </button>
              );
            })}
          </div>
          {selected && <FilmDetail key={selected.id} filmId={selected.id} fallback={selected} />}
        </div>
      </div>
    </div>
  );
}

function FilmDetail({ filmId, fallback }: { filmId: string; fallback?: FilmRecord }) {
  const [film, setFilm] = useState<FilmRecord | null>(fallback || null);
  const [error, setError] = useState<string | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const toast = useToast();
  const active = film ? !!FILM_STATE[film.state]?.active : true;
  const load = useCallback(async () => {
    try { const f = await api.getFilm(filmId); setFilm(f); setError(null); }
    catch (e) { setError(e instanceof ApiError ? ((e.body?.error as { message?: string } | undefined)?.message ?? e.message) : (e as Error).message); }
  }, [filmId]);
  useEffect(() => { load(); if (!active) return; const t = window.setInterval(load, 4000); return () => window.clearInterval(t); }, [load, active]);
  useEffect(() => { setFilm(fallback || null); }, [fallback]);
  if (!film || !film.chapters) return <Card>{error ? <EmptyState icon={Film} title="Film not found" description={error} /> : <Skeleton className="h-72 w-full" />}</Card>;

  const seek = (t: number) => { const v = videoRef.current; if (!v) return; v.currentTime = Math.max(0, Math.min(v.duration || film.duration, t)); if (v.paused) v.play().catch(() => undefined); };
  const current = film.chapters.findIndex((c) => time >= c.start && time < c.end);
  const poster = film.result?.posterUrl ?? (film.chapters.find((c) => c.posterUrl)?.posterUrl ?? null);
  const resultUrl = film.result?.videoUrl ?? film.chapters[current]?.videoUrl ?? null;

  return (
    <Card padding="md" className="animate-fade-in">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2"><h2 className="font-display text-base font-semibold tracking-tight">{film.title}</h2><FilmStateBadge state={film.state} /></div>
          <p className="mt-1 text-xs text-ink-3">{film.concept || "No concept"}</p>
          <div className="mt-1.5 flex flex-wrap gap-x-3 text-[11px] text-ink-4">
            <button type="button" onClick={async () => (await copyText(film.id)) ? toast.copied("Film id copied") : undefined} className="inline-flex items-center gap-1 font-mono text-ink-3 hover:text-ink"><span className="font-mono">{film.id}</span></button>
            <span>{fmtDate(film.createdAt)}</span>
            <span className="font-mono">{film.aspect} · {film.transition.type} {film.transition.duration}s · {fmtClock(film.duration)}</span>
          </div>
        </div>
        <Button size="sm" variant="ghost" icon={RefreshCw} onClick={load}>Refresh</Button>
      </div>
      {error && <div className="mt-3 rounded-lg border border-err/40 bg-err/10 p-3 text-xs text-err">{error}</div>}

      <div className="mt-4 space-y-3">
        {resultUrl ? (
          <MediaVideo key={resultUrl} ref={videoRef} controls preload="metadata" poster={poster || undefined} src={resultUrl || ""} onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} className="aspect-video w-full rounded-lg border border-line bg-black" aria-label={`${film.title}`} />
        ) : (
          <div className="relative flex aspect-video w-full flex-col items-center justify-center gap-3 overflow-hidden rounded-lg border border-dashed border-line-2 bg-surface-2 text-ink-3">
            <Film className="size-6" />
            <span className="text-xs">{film.state === "stitching" ? "Stitching chapters…" : "Rendering chapters…"} {film.chapterJobs.filter((c) => c.state === "done").length}/{film.chapterJobs.length} done</span>
            <div className="w-2/3"><ProgressBar tone="violet" value={Math.round((film.chapterJobs.filter((c) => c.state === "done").length / Math.max(1, film.chapterJobs.length)) * 100)} /></div>
            {film.chapters.find((c) => c.videoUrl && c.start <= 0) && <video preload="metadata" muted loop autoPlay playsInline src={film.chapters[0].videoUrl!} className="absolute inset-0 aspect-video w-full rounded-lg object-cover opacity-30" aria-hidden />}
          </div>
        )}

        {/* chapter strip: click to seek */}
        {film.chapters.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex w-full overflow-hidden rounded-md border border-line bg-surface-2" role="list" aria-label="Chapters">
              {film.chapters.map((c, i) => (
                <button key={i} type="button" role="listitem" title={`${i + 1}. ${c.title} · ${fmtClock(c.start)}–${fmtClock(c.end)}`} onClick={() => seek(c.start)}
                  className={`relative h-8 min-w-[24px] overflow-hidden px-1.5 text-left text-[10px] transition-colors ${i === current ? "bg-accent/20 text-accent" : "text-ink-3 hover:bg-surface-3 hover:text-ink"}`}
                  style={{ width: `${(c.duration / Math.max(0.1, film.duration)) * 100}%` }}>
                  <span className="absolute inset-y-0 left-0 w-px bg-line" aria-hidden />
                  <span className="line-clamp-1 pl-1">{i + 1}. {c.title}</span>
                </button>
              ))}
            </div>
            {resultUrl && (
              <div className="relative h-1.5 w-full rounded-full bg-surface-3" aria-hidden>
                <div className="absolute inset-y-0 rounded-full bg-accent transition-[width] duration-200" style={{ width: `${Math.min(100, (time / Math.max(0.1, film.duration)) * 100)}%` }} />
                {film.chapters.slice(1).map((c) => <span key={c.start} className="absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink" style={{ left: `${(c.start / film.duration) * 100}%` }} />)}
              </div>
            )}
            <div className="flex justify-between font-mono text-[10px] text-ink-4 tabular"><span>{fmtClock(time, true)}</span><span>{fmtClock(film.duration)}</span></div>
          </div>
        )}

        <div className="overflow-hidden rounded-lg border border-line">
          <table className="w-full text-xs">
            <thead className="bg-surface-2 text-[10px] uppercase tracking-wider text-ink-4"><tr><th className="px-3 py-2 text-left font-medium">#</th><th className="px-3 py-2 text-left font-medium">Chapter</th><th className="px-3 py-2 text-left font-medium">Scene</th><th className="px-3 py-2 text-left font-medium">Window</th><th className="px-3 py-2 text-left font-medium">Job</th><th className="px-3 py-2 text-right font-medium">State</th></tr></thead>
            <tbody>
              {film.chapters.map((c, i) => {
                const cj = film.chapterJobs[i];
                return (
                  <tr key={i} className="border-t border-line/60">
                    <td className="px-3 py-1.5 font-mono text-[10.5px] text-ink-4 tabular">{i + 1}</td>
                    <td className="px-3 py-1.5 text-ink">{c.title}</td>
                    <td className="px-3 py-1.5 text-ink-3">{sceneLabel(c.scene)}</td>
                    <td className="px-3 py-1.5 font-mono text-[10.5px] text-ink-3 tabular">{fmtClock(c.start, true)}–{fmtClock(c.end, true)}</td>
                    <td className="px-3 py-1.5 font-mono text-[10.5px] text-ink-3">{cj?.id ? <button type="button" onClick={() => navigate(`/jobs/${encodeURIComponent(cj.id)}`)} className="hover:text-accent">{cj.id.slice(-8)} ↗</button> : c.jobId ? c.jobId.slice(-8) : "—"}</td>
                    <td className="px-3 py-1.5 text-right">{cj ? <StateBadge state={cj.state} size="xs" /> : <Badge size="xs" tone="ok">done</Badge>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {film.error && <div className="rounded-lg border border-err/40 bg-err/10 p-3 text-xs text-err"><span className="font-mono">{film.error.code}</span> — {film.error.message}</div>}
        {film.warnings?.length > 0 && <ul className="space-y-0.5 rounded-lg border border-warn/30 bg-warn/[0.05] p-3 text-[11px] text-ink-2">{film.warnings.map((w, i) => <li key={i}>· {w}</li>)}</ul>}

        {film.result && (
          <div className="flex flex-wrap items-center gap-2">
            {film.result.mp4Parts?.length ? (
              <ButtonLink size="xs" variant="primary" href={film.result.mp4Parts[0].url} target="_blank" rel="noreferrer">MP4 in {film.result.mp4Parts.length} parts {film.result.bytes ? fmtBytes(film.result.bytes) : ""}</ButtonLink>
            ) : (
              <ButtonLink size="xs" variant="primary" href={film.result.videoUrl} download target="_blank" rel="noreferrer">Download {film.result.bytes ? fmtBytes(film.result.bytes) : ""}</ButtonLink>
            )}
            <Button size="xs" onClick={async () => (await copyText(film.result?.videoUrl || "")) && toast.copied("Link copied")}>Copy link</Button>
            {film.result.galleryUrl && <ButtonLink size="xs" variant="ghost" href={film.result.galleryUrl} target="_blank" rel="noreferrer">Gallery</ButtonLink>}
            {film.result.releaseUrl && <ButtonLink size="xs" variant="ghost" href={film.result.releaseUrl} target="_blank" rel="noreferrer">Release</ButtonLink>}
            {film.stitchJobId && <Button size="xs" variant="ghost" onClick={() => navigate(`/jobs/${encodeURIComponent(film.stitchJobId!)}`)}>Stitch job</Button>}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-4">
          <span>Runtime {film.aspect} · {film.transition.type}</span>
          {FILM_STATE[film.state]?.active && <span>· refreshes every 4s</span>}
        </div>
        <McpHint film={film} />
      </div>
    </Card>
  );
}

function McpHint({ film }: { film: FilmRecord }) {
  const toast = useToast();
  const spec = JSON.stringify({ title: film.title, transition: film.transition.type, segments: film.chapters.map((c) => ({ name: c.title, jobId: c.jobId })) }, null, 2);
  return (
    <details className="rounded-lg border border-line bg-surface-2 text-xs">
      <summary className="px-3 py-2 text-[11px] font-medium text-ink-2">MCP · render_film call for this film</summary>
      <div className="flex items-start gap-2 p-3 pt-0">
        <pre className="max-h-40 flex-1 overflow-auto font-mono text-[10.5px] leading-[1.5] text-ink-3">{spec}</pre>
        <Button size="xs" onClick={async () => (await copyText(spec)) && toast.copied("Copied")}>Copy</Button>
      </div>
    </details>
  );
}

