import { useEffect, useMemo, useRef, useState } from "react";
import { Maximize2, Play, Search, SlidersHorizontal, Square, Volume2, X } from "lucide-react";
import { RenderKitAudioPreview } from "../lib/audioPreview";
import { expandCutTimes } from "../lib/renderkitRuntime";
import type { AspectRatio, RenderComposition } from "../types/renderkit";
import { ShaderCanvas } from "./ShaderCanvas";

interface GalleryItem {
  id: string;
  title: string;
  concept: string;
  aspect: AspectRatio;
  width: number;
  height: number;
  duration: number;
  fps: number;
  createdAt: string;
  videoUrl?: string;
  composition?: RenderComposition;
}

interface GalleryViewProps {
  compositions: RenderComposition[];
  onOpenInComposer: (comp: RenderComposition) => void;
}

const BATCH_SIZE = 24;
const MAX_DOM_CARDS = 60;

export function GalleryView({ compositions, onOpenInComposer }: GalleryViewProps) {
  const [aspectFilter, setAspectFilter] = useState<"all" | AspectRatio>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(BATCH_SIZE);
  const [remoteEntries, setRemoteEntries] = useState<GalleryItem[]>([]);
  const [activeCardId, setActiveCardId] = useState<string | null>(null);
  const [lightboxItem, setLightboxItem] = useState<GalleryItem | null>(null);
  const [lightboxFrame, setLightboxFrame] = useState(0);
  const [lightboxPlaying, setLightboxPlaying] = useState(false);

  const audioRef = useRef<RenderKitAudioPreview | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Map<string, HTMLElement>>(new Map());
  const [cardFrames, setCardFrames] = useState<Record<string, number>>({});

  useEffect(() => {
    fetch("/api/videos")
      .then((r) => (r.ok ? r.json() : { videos: [] }))
      .then((data) => {
        if (Array.isArray(data.videos)) {
          setRemoteEntries(data.videos);
        }
      })
      .catch(() => {});
  }, []);

  const allItems = useMemo<GalleryItem[]>(() => {
    const localItems: GalleryItem[] = compositions.map((c) => ({
      id: c.id,
      title: c.title,
      concept: c.concept,
      aspect: c.aspect,
      width: c.width,
      height: c.height,
      duration: c.duration,
      fps: c.fps,
      createdAt: "2026-12-28T00:00:00Z",
      composition: c,
    }));

    const merged = [...remoteEntries];
    for (const item of localItems) {
      if (!merged.some((m) => m.id === item.id)) {
        merged.push(item);
      }
    }
    return merged;
  }, [compositions, remoteEntries]);

  const filteredItems = useMemo(() => {
    return allItems.filter((item) => {
      const matchesAspect = aspectFilter === "all" || item.aspect === aspectFilter;
      const q = searchQuery.trim().toLowerCase();
      const matchesSearch =
        !q ||
        item.title.toLowerCase().includes(q) ||
        item.concept.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q);
      return matchesAspect && matchesSearch;
    });
  }, [allItems, aspectFilter, searchQuery]);

  // Enforce <= 60 active media cards in DOM (Section 8.1)
  const mountedItems = useMemo(() => {
    const capped = Math.min(visibleLimit, MAX_DOM_CARDS);
    return filteredItems.slice(0, capped);
  }, [filteredItems, visibleLimit]);

  // Sentinel observer for incremental 24-card batching
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const obs = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setVisibleLimit((prev) => Math.min(MAX_DOM_CARDS, prev + BATCH_SIZE));
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // Viewport IntersectionObserver autoplay policy (Section 8.2): only intersecting card advances
  useEffect(() => {
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = entry.target.getAttribute("data-card-id");
          if (!id) continue;
          if (entry.isIntersecting && entry.intersectionRatio >= 0.55) {
            setActiveCardId(id);
          } else if (activeCardId === id && !entry.isIntersecting) {
            setCardFrames((prev) => ({ ...prev, [id]: 0 }));
          }
        }
      },
      { threshold: [0, 0.55] }
    );

    for (const el of cardRefs.current.values()) {
      obs.observe(el);
    }
    return () => obs.disconnect();
  }, [mountedItems, activeCardId]);

  useEffect(() => {
    if (!activeCardId || lightboxItem) return;
    const active = mountedItems.find((i) => i.id === activeCardId);
    if (!active?.composition) return;
    const totalFrames = Math.max(1, Math.round(active.fps * active.duration));
    const intervalMs = Math.max(16, Math.round(1000 / active.fps));
    const timer = window.setInterval(() => {
      setCardFrames((prev) => ({
        ...prev,
        [activeCardId]: ((prev[activeCardId] || 0) + 1) % totalFrames,
      }));
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [activeCardId, mountedItems, lightboxItem]);

  // Lightbox playback + synchronized Web Audio
  useEffect(() => {
    if (!lightboxItem?.composition || !lightboxPlaying) {
      audioRef.current?.stop();
      return;
    }
    const comp = lightboxItem.composition;
    const totalFrames = Math.max(1, Math.round(comp.fps * comp.duration));
    if (!audioRef.current) {
      audioRef.current = new RenderKitAudioPreview();
    }
    audioRef.current.scheduleGraph(comp.audioGraph, lightboxFrame / comp.fps);

    const timer = window.setInterval(() => {
      setLightboxFrame((prev) => {
        if (prev + 1 >= totalFrames) {
          setLightboxPlaying(false);
          return 0;
        }
        return prev + 1;
      });
    }, Math.round(1000 / comp.fps));

    return () => {
      window.clearInterval(timer);
      audioRef.current?.stop();
    };
  }, [lightboxItem, lightboxPlaying]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLightboxPlaying(false);
        setLightboxItem(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <section className="max-w-[1280px] mx-auto px-6 py-10">
      {/* Editorial Hero Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 pb-8 border-b border-zinc-800/80">
        <div className="max-w-2xl">
          <p className="text-xs font-mono text-zinc-400 mb-2">
            Plane C · GitHub Pages Zero-Lag Showreel
          </p>
          <h1 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight text-zinc-50 text-balance">
            Procedural Code-to-Video Gallery
          </h1>
          <p className="text-sm sm:text-base text-zinc-400 mt-2.5 leading-relaxed">
            Every scene below is computed frame-by-frame in WebGL2 GLSL via the deterministic virtual clock and paired with SuperCollider NRT synthesis.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter renders..."
              aria-label="Filter renders"
              className="pl-9 pr-3 py-2 text-sm bg-zinc-900 border border-zinc-800 rounded-lg text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#F2B705]"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-zinc-900 border border-zinc-800 rounded-lg" role="tablist" aria-label="Aspect filter">
            {(["all", "9:16", "16:9"] as const).map((aspect) => (
              <button
                key={aspect}
                type="button"
                onClick={() => setAspectFilter(aspect)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  aspectFilter === aspect
                    ? "bg-[#F2B705] text-zinc-950 font-semibold"
                    : "text-zinc-400 hover:text-zinc-100"
                }`}
              >
                {aspect === "all" ? "All Aspects" : aspect}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Gallery Summary Row */}
      <div className="flex flex-wrap items-center justify-between gap-4 py-4 text-xs text-zinc-400 font-mono tabular-nums">
        <span>
          {filteredItems.length} render{filteredItems.length === 1 ? "" : "s"} · {mountedItems.length} mounted (DOM cap {MAX_DOM_CARDS})
        </span>
        <span>
          Viewport policy: muted preload=none · active intersection playback
        </span>
      </div>

      {/* Grid */}
      {mountedItems.length === 0 ? (
        <div className="border border-dashed border-zinc-800 rounded-xl py-20 px-6 text-center">
          <p className="text-sm text-zinc-400">No renders match your current filter.</p>
          <button
            type="button"
            onClick={() => {
              setAspectFilter("all");
              setSearchQuery("");
            }}
            className="mt-4 px-4 py-2 text-xs font-medium bg-zinc-900 border border-zinc-700 text-zinc-100 rounded-lg hover:bg-zinc-800 cursor-pointer"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6 items-start">
          {mountedItems.map((item) => {
            const comp = item.composition;
            const currentFrame = cardFrames[item.id] || 0;
            const events = comp
              ? comp.audioGraph.map((n) => ({
                  time: n.time,
                  type: n.type,
                  intensity: n.amp,
                  synth: n.type,
                  freq: n.freq,
                  dur: n.dur,
                }))
              : [];
            const cutTimes = comp
              ? expandCutTimes(comp.explicitCuts, comp.accelerando, comp.beatLock, events, comp.duration)
              : [];

            return (
              <article
                key={item.id}
                data-card-id={item.id}
                ref={(el) => {
                  if (el) cardRefs.current.set(item.id, el);
                  else cardRefs.current.delete(item.id);
                }}
                className="group bg-[#0E0E11] border border-zinc-800/90 rounded-xl overflow-hidden hover:border-zinc-600 transition-colors"
              >
                <div
                  className="relative cursor-pointer"
                  onClick={() => {
                    setLightboxItem(item);
                    setLightboxFrame(0);
                    setLightboxPlaying(Boolean(comp));
                  }}
                >
                  {comp ? (
                    <ShaderCanvas
                      shaderSource={comp.shaderSource}
                      aspect={comp.aspect}
                      frame={currentFrame}
                      fps={comp.fps}
                      seedKey={comp.id}
                      events={events}
                      cutTimes={cutTimes}
                      headlineText={comp.headlineText}
                      sublineText={comp.sublineText}
                      className="rounded-none border-0"
                    />
                  ) : (
                    <div
                      className="bg-zinc-950 flex items-center justify-center p-6 text-center"
                      style={{
                        aspectRatio: item.aspect === "9:16" ? "9 / 16" : item.aspect === "1:1" ? "1 / 1" : "16 / 9",
                      }}
                    >
                      {item.videoUrl && item.videoUrl.startsWith("http") ? (
                        <video
                          src={item.videoUrl}
                          preload="none"
                          muted
                          loop
                          playsInline
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div>
                          <div className="font-display text-lg font-semibold text-zinc-100">{item.title}</div>
                          <div className="text-xs text-zinc-400 mt-1">{item.concept}</div>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="absolute top-3 right-3 opacity-0 group-hover:opacity-100 transition-opacity bg-zinc-950/85 border border-zinc-700 rounded-md p-1.5 text-zinc-100">
                    <Maximize2 className="w-3.5 h-3.5" />
                  </div>
                </div>

                <div className="p-4 flex items-start justify-between gap-3 border-t border-zinc-800/80">
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-zinc-100 truncate">{item.title}</h2>
                    <div className="text-xs text-zinc-400 mt-1 font-mono tabular-nums truncate">
                      {item.aspect} · {item.width}x{item.height} · {item.duration}s · {item.fps}fps
                    </div>
                  </div>
                  {comp && (
                    <button
                      type="button"
                      onClick={() => onOpenInComposer(comp)}
                      className="px-2.5 py-1.5 text-xs font-medium text-zinc-200 bg-zinc-900 border border-zinc-700 rounded-md hover:border-[#F2B705] hover:text-[#F2B705] transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5"
                    >
                      <SlidersHorizontal className="w-3 h-3" />
                      Edit
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <div ref={sentinelRef} className="h-8" />

      {/* Lightbox Modal */}
      {lightboxItem && (
        <div
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4 sm:p-8"
          role="dialog"
          aria-modal="true"
          onClick={() => {
            setLightboxPlaying(false);
            setLightboxItem(null);
          }}
        >
          <div
            className="w-full max-w-4xl bg-[#0E0E11] border border-zinc-800 rounded-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-zinc-800">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-zinc-100 truncate">{lightboxItem.title}</div>
                <div className="text-xs text-zinc-400 font-mono tabular-nums">
                  {lightboxItem.concept} · {lightboxItem.aspect} · {lightboxItem.width}x{lightboxItem.height}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setLightboxPlaying(false);
                  setLightboxItem(null);
                }}
                aria-label="Close lightbox"
                className="p-2 text-zinc-400 hover:text-zinc-100 border border-zinc-800 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 flex flex-col items-center justify-center bg-[#050505]">
              {lightboxItem.composition ? (
                <div className={lightboxItem.aspect === "9:16" ? "w-full max-w-[320px]" : "w-full max-w-[760px]"}>
                  <ShaderCanvas
                    shaderSource={lightboxItem.composition.shaderSource}
                    aspect={lightboxItem.composition.aspect}
                    frame={lightboxFrame}
                    fps={lightboxItem.composition.fps}
                    seedKey={lightboxItem.composition.id}
                    events={lightboxItem.composition.audioGraph.map((n) => ({
                      time: n.time,
                      type: n.type,
                      intensity: n.amp,
                    }))}
                    cutTimes={expandCutTimes(
                      lightboxItem.composition.explicitCuts,
                      lightboxItem.composition.accelerando,
                      lightboxItem.composition.beatLock,
                      lightboxItem.composition.audioGraph.map((n) => ({
                        time: n.time,
                        type: n.type,
                        intensity: n.amp,
                      })),
                      lightboxItem.composition.duration
                    )}
                    headlineText={lightboxItem.composition.headlineText}
                    sublineText={lightboxItem.composition.sublineText}
                  />
                </div>
              ) : lightboxItem.videoUrl?.startsWith("http") ? (
                <video src={lightboxItem.videoUrl} controls autoPlay playsInline className="w-full max-h-[65vh]" />
              ) : (
                <p className="text-sm text-zinc-400 py-12">Studio render recorded locally ({lightboxItem.id}).</p>
              )}
            </div>

            {lightboxItem.composition && (
              <div className="px-5 py-3.5 border-t border-zinc-800 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setLightboxPlaying((p) => !p)}
                    className="px-4 py-2 text-xs font-semibold bg-[#F2B705] text-zinc-950 rounded-lg hover:bg-[#eab308] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {lightboxPlaying ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    {lightboxPlaying ? "Stop Preview" : "Play Audio + Video"}
                  </button>
                  <span className="text-xs font-mono text-zinc-400 tabular-nums flex items-center gap-1.5">
                    <Volume2 className="w-3.5 h-3.5 text-zinc-500" />
                    Frame {lightboxFrame} / {Math.round(lightboxItem.fps * lightboxItem.duration)}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setLightboxPlaying(false);
                    const comp = lightboxItem.composition!;
                    setLightboxItem(null);
                    onOpenInComposer(comp);
                  }}
                  className="px-3.5 py-2 text-xs font-medium text-zinc-200 border border-zinc-700 rounded-lg hover:border-zinc-500 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Open in Composer
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
