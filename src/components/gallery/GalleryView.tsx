import { useCallback, useEffect, useMemo, useState } from "react";
import { AudioLines, Film, LayoutGrid, Link2, MessageSquare, Search, Sparkles } from "lucide-react";
import { api, ApiError } from "../../lib/api";
import type { FilmRecord, GalleryData, VideoEntry } from "../../types/renderkit";
import { fmtClock, fmtDate, relTime, sceneLabel } from "../../lib/format";
import { useToast } from "../../lib/toast";
import { copyText } from "../../lib/copy";
import { navigate } from "../../lib/router";
import { cn } from "../../lib/cn";
import { Badge, Button, ButtonLink, Card, EmptyState, FilmStateBadge, MediaVideo, PartDownloads, Modal, SegmentedControl, Skeleton, TextInput } from "../ui";

const MCP_URL = "https://renderkit.neuronbeyond.workers.dev/mcp";
type AspectFilter = "all" | "16:9" | "9:16" | "1:1";

export default function GalleryView() {
  const [data, setData] = useState<GalleryData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [aspect, setAspect] = useState<AspectFilter>("all");
  const [voOnly, setVoOnly] = useState(false);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<VideoEntry | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try { const g = await api.gallery(); setData(g); setError(null); }
    catch (e) { setError(e instanceof ApiError ? ((e.body?.error as { message?: string } | undefined)?.message ?? e.message) : (e as Error).message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const videos = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (data?.videos || []).filter((v) =>
      (aspect === "all" || v.aspect === aspect) &&
      (!voOnly || v.hasVoiceover) &&
      (!needle || [v.title, v.concept, v.scene, v.musicStyle, ...(v.tags || [])].join(" ").toLowerCase().includes(needle)),
    );
  }, [data, aspect, voOnly, q]);
  const films = data?.films || [];

  return (
    <div className="mx-auto max-w-[1500px] space-y-5 p-4 md:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-semibold tracking-tight">Gallery</h1>
          <p className="mt-0.5 text-xs text-ink-3">Published renders and films — every one produced by the same pipeline you drive from the Studio or MCP.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <TextInput value={q} onChange={setQ} placeholder="Search title, scene, tag…" ariaLabel="Search gallery" className="w-56" />
          <SegmentedControl size="xs" ariaLabel="Aspect" value={aspect} onChange={setAspect} options={[{ value: "all", label: "All" }, { value: "16:9", label: "16:9" }, { value: "9:16", label: "9:16" }, { value: "1:1", label: "1:1" }]} />
          <button type="button" aria-pressed={voOnly} onClick={() => setVoOnly((v) => !v)} className={cn("inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors", voOnly ? "border-accent/50 bg-accent/10 text-accent" : "border-line text-ink-3 hover:text-ink")}>
            <MessageSquare className="size-3" /> voiceover
          </button>
        </div>
      </header>
      {error && <div className="rounded-lg border border-err/40 bg-err/10 p-3 text-xs text-err">Could not load the gallery: {error} <Button size="xs" variant="ghost" onClick={load} className="ml-2 text-err">Retry</Button></div>}

      {films.length > 0 && (
        <section aria-label="Films">
          <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3"><Film className="size-3.5" /> Films <span className="font-mono text-ink-4">{films.length}</span></div>
          <div className="flex gap-3 overflow-x-auto pb-2">
            {films.map((f) => <FilmCard key={f.id} film={f} onClick={() => navigate(`/films/${encodeURIComponent(f.id)}`)} />)}
          </div>
        </section>
      )}

      <section aria-label="Videos">
        <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3"><LayoutGrid className="size-3.5" /> Videos <span className="font-mono text-ink-4">{videos.length}{videos.length !== (data?.videos.length ?? 0) ? ` of ${data?.videos.length}` : ""}</span>{loading && <Badge size="xs" tone="neutral">refreshing</Badge>}</div>
        {!data && !error && <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">{Array.from({ length: 10 }, (_, i) => (<Skeleton key={i} className="aspect-[3/4] w-full rounded-xl" />))}</div>}
        {data && videos.length === 0 && <Card><EmptyState icon={Sparkles} title="Nothing matches" description="Try another aspect or clear the search." action={<Button size="sm" onClick={() => { setQ(""); setAspect("all"); setVoOnly(false); }}>Clear filters</Button>} /></Card>}
        <div className="columns-2 gap-3 sm:columns-3 lg:columns-4 xl:columns-5 2xl:columns-6">
          {videos.map((v) => <VideoCard key={v.id} video={v} onOpen={setOpen} />)}
        </div>
      </section>

      {open && <VideoModal video={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function FilmCard({ film, onClick }: { film: FilmRecord; onClick: () => void }) {
  const poster = film.result?.posterUrl ?? film.chapters.find((c) => c.posterUrl)?.posterUrl ?? null;
  const done = film.chapterJobs.filter((c) => c.state === "done").length;
  return (
    <button type="button" onClick={onClick} className="group flex w-[260px] shrink-0 flex-col overflow-hidden rounded-xl border border-line bg-surface text-left transition-colors hover:border-line-2">
      <div className="relative aspect-[16/9] w-full overflow-hidden bg-surface-2">
        {poster ? <img src={poster} alt="" loading="lazy" className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" /> : <div className="h-full w-full rk-grid-bg" />}
        <div className="absolute left-2 top-2"><FilmStateBadge state={film.state} size="xs" /></div>
        <span className="absolute bottom-1.5 right-2 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[10px] text-ink-2 tabular">{fmtClock(film.duration)}</span>
      </div>
      <div className="min-w-0 p-2.5">
        <div className="truncate text-xs font-semibold text-ink">{film.title}</div>
        <div className="mt-0.5 flex items-center gap-2 text-[10.5px] text-ink-4"><span className="font-mono">{film.aspect}</span><span>{film.chapters.length} chapters</span><span>{relTime(film.createdAt)}</span></div>
        {done < film.chapterJobs.length && film.chapterJobs.length > 0 && <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full bg-violet" style={{ width: `${(done / film.chapterJobs.length) * 100}%` }} /></div>}
      </div>
    </button>
  );
}

function VideoCard({ video: v, onOpen }: { video: VideoEntry; onOpen: (v: VideoEntry) => void }) {
  const [hover, setHover] = useState(false);
  const tall = v.height > v.width, square = v.height === v.width;
  return (
    <button type="button" onClick={() => onOpen(v)} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onFocus={() => setHover(true)} onBlur={() => setHover(false)}
      className="group mb-3 flex w-full flex-col break-inside-avoid overflow-hidden rounded-xl border border-line bg-surface text-left transition-[border-color,transform,box-shadow] duration-150 hover:border-line-2 hover:bg-surface-2 focus-visible:border-accent/60" aria-label={`Play ${v.title}`}>
      <div className={cn("relative w-full overflow-hidden bg-surface-2", tall ? "aspect-[9/16]" : square ? "aspect-square" : "aspect-video")}>
        {v.posterUrl ? <img src={v.posterUrl} alt="" loading="lazy" className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" /> : <div className="h-full w-full rk-grid-bg" />}
        {hover && v.videoUrl && <video muted loop autoPlay playsInline preload="none" src={v.videoUrl} className="absolute inset-0 h-full w-full bg-black object-contain" aria-hidden />}
        <div className="absolute left-1.5 top-1.5 flex gap-1">
          {v.hasVoiceover && <Badge size="xs" tone="accent"><MessageSquare className="size-2.5" />vo</Badge>}
          {v.musicStyle && <Badge size="xs" tone="violet"><AudioLines className="size-2.5" />{v.musicStyle.replace(/_/g, " ")}</Badge>}
        </div>
        <span className="absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[10px] text-ink-2 tabular">{fmtClock(v.duration)}</span>
        {hover && <span className="absolute inset-0 flex items-center justify-center"><span className="flex size-10 items-center justify-center rounded-full bg-black/60 text-ink backdrop-blur transition-transform group-hover:scale-105">▶</span></span>}
      </div>
      <div className="min-w-0 flex-1 p-2.5">
        <div className="line-clamp-2 text-xs font-semibold leading-[1.3] text-ink">{v.title}</div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-ink-4">
          <span className="font-mono">{v.aspect}</span>
          {v.scene && <span>{sceneLabel(v.scene)}</span>}
          <span>{fmtDate(v.createdAt)}</span>
        </div>
        {v.tags?.length ? <div className="mt-1.5 flex flex-wrap gap-1">{v.tags.slice(0, 3).map((t) => <span key={t} className="rounded bg-surface-3 px-1.5 py-px text-[9.5px] text-ink-3">#{t}</span>)}</div> : null}
      </div>
    </button>
  );
}

function VideoModal({ video: v, onClose }: { video: VideoEntry; onClose: () => void }) {
  const toast = useToast();
  const tall = v.height > v.width;
  const copy = async (text: string, label: string) => ((await copyText(text)) ? toast.copied(`${label} copied`) : toast.push({ title: "Copy failed", tone: "err" }));
  const mcpCall = { tool: "render_video", arguments: { scene: v.scene, aspect: v.aspect, duration: v.duration, music: v.musicStyle, ...(v.title ? { title: v.title } : {}) } };
  return (
    <Modal open onClose={onClose} size="lg" bare>
      <div className="grid md:grid-cols-[minmax(0,1fr)_280px]">
        <div className={cn("flex items-center justify-center bg-black", tall ? "max-h-[70vh] md:max-h-[80vh]" : "aspect-video max-h-[70vh]", "md:aspect-auto")}>
          <MediaVideo key={v.videoUrl} controls autoPlay preload="metadata" poster={v.posterUrl || undefined} src={v.videoUrl} className={cn("h-full w-full", tall ? "object-contain" : "object-contain")} aria-label={v.title} data-autofocus />
        </div>
        <aside className="flex min-h-0 flex-col gap-3 overflow-y-auto border-t border-line p-4 md:border-l md:border-t-0">
          <div>
            <h2 className="font-display text-base font-semibold leading-[1.2] tracking-tight text-ink">{v.title}</h2>
            <p className="mt-1 text-xs leading-[1.45] text-ink-3">{v.concept}</p>
          </div>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
            <Meta k="Scene" v={sceneLabel(v.scene)} /><Meta k="Music" v={v.musicStyle ? v.musicStyle.replace(/_/g, " ") : "—"} />
            <Meta k="Aspect" v={`${v.aspect} · ${v.width}×${v.height}`} /><Meta k="Duration" v={`${fmtClock(v.duration)} · ${v.fps ?? 30} fps`} mono />
            <Meta k="Voiceover" v={v.hasVoiceover ? "yes" : "no"} /><Meta k="Rendered" v={v.renderSeconds ? `${v.renderSeconds}s` : fmtDate(v.createdAt)} />
            <Meta k="Version" v={v.version || "—"} /><Meta k="Rendered at" v={fmtDate(v.createdAt)} />
          </dl>
          {v.tags?.length ? <div className="flex flex-wrap gap-1">{v.tags.map((t) => <span key={t} className="rounded bg-surface-3 px-1.5 py-0.5 text-[10px] text-ink-3">#{t}</span>)}</div> : null}
          <div className="mt-auto space-y-2">
            <Button size="sm" block icon={Link2} onClick={() => copy(MCP_URL, "MCP link")}>Copy MCP link</Button>
            <div className="grid grid-cols-2 gap-2">
              <Button size="sm" onClick={() => copy(v.videoUrl, "Video URL")}>Copy video URL</Button>
              <Button size="sm" onClick={() => copy(JSON.stringify(mcpCall, null, 2), "MCP call")}>Copy MCP call</Button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {v.mp4Parts?.length ? <ButtonLink size="sm" href={v.mp4Parts[0].url} target="_blank" rel="noreferrer">{v.mp4Parts.length} parts</ButtonLink> : <ButtonLink size="sm" href={v.videoUrl} download target="_blank" rel="noreferrer">Download</ButtonLink>}
              {v.filmId ? <Button size="sm" onClick={() => navigate(`/films/${encodeURIComponent(v.filmId!)}`)}>Open film</Button> : <Button size="sm" variant="ghost" onClick={() => navigate("/studio")}>New render</Button>}
            </div>
            {v.mp4Parts?.length ? <PartDownloads id={v.id} parts={v.mp4Parts} /> : null}
            <p className="text-[10px] leading-snug text-ink-4">Published to GitHub Releases and listed on GitHub Pages by the Worker after each job.</p>
          </div>
        </aside>
      </div>
    </Modal>
  );
}
function Meta({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return <div className="min-w-0"><dt className="text-[10px] uppercase tracking-wider text-ink-4">{k}</dt><dd className={cn("truncate text-[11px] text-ink-2", mono && "font-mono tabular")}>{v}</dd></div>;
}
