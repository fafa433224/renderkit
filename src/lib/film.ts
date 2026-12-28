import type { Aspect, RenderSpecInput, TransitionType } from "../types/renderkit";

export const FILM_DRAFT_KEY = "renderkit.film.draft.v2";

export type FilmSegmentKind = "spec" | "job" | "url";
export interface FilmSegment {
  uid: string;
  kind: FilmSegmentKind;
  name: string;
  /** only for kind=spec: the full flat render spec input */
  spec?: RenderSpecInput;
  jobId?: string;
  videoUrl?: string;
  duration: number;
  aspect?: Aspect;
  scene?: string | null;
  addedAt: number;
}
export interface FilmDraft {
  v: number;
  title: string;
  concept: string;
  tags: string[];
  transition: { type: TransitionType; duration: number };
  segments: FilmSegment[];
}

export const uid = () => `s_${Math.random().toString(36).slice(2, 9)}`;
const EMPTY: FilmDraft = { v: 2, title: "Untitled film", concept: "", tags: [], transition: { type: "fade", duration: 0.5 }, segments: [] };

export function loadFilmDraft(): FilmDraft {
  try {
    const raw = localStorage.getItem(FILM_DRAFT_KEY);
    if (!raw) return { ...EMPTY };
    const d = JSON.parse(raw) as Partial<FilmDraft>;
    if (!d || !Array.isArray(d.segments)) return { ...EMPTY };
    return {
      v: 2,
      title: typeof d.title === "string" ? d.title : EMPTY.title,
      concept: typeof d.concept === "string" ? d.concept : "",
      tags: Array.isArray(d.tags) ? d.tags.filter((t) => typeof t === "string") : [],
      transition: d.transition?.type ? { type: d.transition.type, duration: Number(d.transition.duration) || 0.5 } : { ...EMPTY.transition },
      segments: d.segments.filter((s) => s && s.kind && typeof s.name === "string" && s.duration > 0),
    };
  } catch {
    return { ...EMPTY };
  }
}
export function saveFilmDraft(d: FilmDraft) {
  try { localStorage.setItem(FILM_DRAFT_KEY, JSON.stringify(d)); } catch { /* quota */ }
}
export function clearFilmDraft() {
  try { localStorage.removeItem(FILM_DRAFT_KEY); } catch { /* ignore */ }
}

/** Append a segment to the persisted film draft (returns the updated draft). */
export function addToFilmDraft(seg: Omit<FilmSegment, "uid" | "addedAt">): FilmDraft {
  const d = loadFilmDraft();
  d.segments.push({ ...seg, uid: uid(), addedAt: Date.now() });
  saveFilmDraft(d);
  return d;
}

/** Computed film length: sum of segment durations minus transition overlaps. */
export function filmDuration(segments: Pick<FilmSegment, "duration">[], transition: { type: TransitionType; duration: number }) {
  const raw = segments.reduce((n, s) => n + (s.duration || 0), 0);
  const overlap = transition.type === "cut" ? 0 : transition.duration * Math.max(0, segments.length - 1);
  return Math.max(0, raw - overlap);
}

/** Request body for POST /api/films. */
export function toFilmInput(d: FilmDraft) {
  return {
    title: d.title.trim() || "Untitled film",
    concept: d.concept.trim() || undefined,
    tags: d.tags,
    transition: d.transition,
    segments: d.segments.map((s) => {
      if (s.kind === "spec") return { name: s.name, ...(s.spec || {}) };
      const seg: Record<string, unknown> = { name: s.name, duration: Math.round(s.duration * 1000) / 1000 };
      if (s.jobId) seg.jobId = s.jobId;
      if (s.videoUrl) seg.videoUrl = s.videoUrl;
      return seg;
    }),
  };
}
