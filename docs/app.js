/**
 * RenderKit v2 — Gallery runtime (vanilla ES module, no build step).
 *
 * Data sources (written by the control plane, never by this site):
 *   ./videos.json  VideoEntry[]   newest first
 *   ./films.json   FilmRecord[]   newest first ("done" films are playable)
 *
 * Manifest strings are only ever rendered through textContent / attribute assignment
 * (never parsed as HTML), and URLs are only used when they are http(s) or relative
 * paths (see safeUrl()). Nothing on the page calls the live API without a click.
 */

const API = Object.freeze({
  mcp: "https://renderkit.neuronbeyond.workers.dev/mcp",
  rest: "https://renderkit.neuronbeyond.workers.dev",
  openapi: "https://renderkit.neuronbeyond.workers.dev/openapi.json",
  studio: "https://renderkit.neuronbeyond.workers.dev/",
  github: "https://github.com/fafa433224/renderkit",
  releases: "https://github.com/fafa433224/renderkit/releases",
});

const BATCH = 24; // renders appended per "load more" step
const MAX_PLAYING = 4; // hover previews playing at the same time
const VISIBLE_RATIO = 0.6; // a preview may only play while ≥60% of its card is visible
const NEAR_MARGIN = "320px"; // cards farther than this get their preview video unloaded
const UNLOAD_DELAY = 2500; // ms after the pointer leaves before the preview video is unloaded
const ASPECTS = ["16:9", "9:16", "1:1", "4:5", "21:9"];
const ASPECT_RATIO = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1, "4:5": 4 / 5, "21:9": 21 / 9 };

/* ------------------------------------------------------------------ helpers */
const $ = (sel, root = document) => root.querySelector(sel);
const SVG_NS = "http://www.w3.org/2000/svg";

const ICONS = {
  play: '<path d="M8 5.5v13a1 1 0 0 0 1.52.86l10.4-6.5a1 1 0 0 0 0-1.72L9.52 4.64A1 1 0 0 0 8 5.5z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6" y="4.5" width="4" height="15" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="4.5" width="4" height="15" rx="1" fill="currentColor" stroke="none"/>',
  soundOn: '<path d="M4 9.5v5h3.3L12 18.3V5.7L7.3 9.5z" fill="currentColor" stroke="none"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6"/><path d="M18.2 6.6a7.6 7.6 0 0 1 0 10.8"/>',
  soundOff: '<path d="M4 9.5v5h3.3L12 18.3V5.7L7.3 9.5z" fill="currentColor" stroke="none"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
  download: '<path d="M12 4v11"/><path d="M7.5 10.5L12 15l4.5-4.5"/><path d="M5 19.5h14"/>',
  copy: '<rect x="9" y="9" width="11.5" height="11.5" rx="2.5"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  external: '<path d="M7 17L17 7M9 7h8v8"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  film: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M7.5 5v14M16.5 5v14M3.5 9.5h4M3.5 14.5h4M16.5 9.5h4M16.5 14.5h4"/>',
  music: '<path d="M9 18V6l10-2.2V16"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  code: '<path d="M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5"/>',
  warning: '<path d="M12 4.5l9 15.5H3z"/><path d="M12 10v4.5M12 17.2v.3"/>',
  audio: '<path d="M4 11v2M7.5 8v8M11 5v14M14.5 8.5v7M18 6.5v11M21 10v4"/>',
  layers: '<path d="M12 4l8 4-8 4-8-4z"/><path d="M4 12l8 4 8-4M4 16l8 4 8-4"/>',
  sparkle: '<path d="M12 4l1.8 4.6L18.5 10l-4.7 1.4L12 16l-1.8-4.6L5.5 10l4.7-1.4z"/><path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v5h-5"/>',
};

/** Inline SVG icon (static path data only — never fed manifest content). */
function icon(name) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "ico");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = ICONS[name] || "";
  return svg;
}

/** DOM builder: h("div.card", { id, dataset, style, on: { click } }, ...children). */
function h(spec, attrs, ...children) {
  const [tag, ...classes] = spec.split(".");
  const node = document.createElement(tag);
  if (classes.length) node.className = classes.join(" ");
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = [node.className, v].filter(Boolean).join(" ");
    else if (k === "text") node.textContent = v;
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (k === "style") for (const [p, val] of Object.entries(v)) node.style.setProperty(p, val);
    else if (k === "on") for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
    else if (v === true) node.setAttribute(k, "");
    else node.setAttribute(k, v);
  }
  append(node, children);
  return node;
}
function append(node, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

const debounce = (fn, ms) => {
  let t = 0;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
};
const num = (v) => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};
const parseDate = (v) => {
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};
const dateLong = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const dateShort = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const fmtDate = (v, short = false) => {
  const d = parseDate(v);
  return d ? (short ? dateShort : dateLong).format(d) : "";
};
/** "Dec 28" for the current year, "Mar 3, 2025" otherwise — compact meta lines. */
function fmtDateSmart(v) {
  const d = parseDate(v);
  if (!d) return "";
  return d.getFullYear() === new Date().getFullYear() ? dateShort.format(d) : dateLong.format(d);
}
/** 65 → "1:05", 3725 → "1:02:05" */
function fmtDuration(sec) {
  const s = num(sec);
  if (s == null) return "";
  const total = Math.round(s);
  const hh = Math.floor(total / 3600), mm = Math.floor((total % 3600) / 60), ss = total % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return hh ? `${hh}:${pad(mm)}:${pad(ss)}` : `${mm}:${pad(ss)}`;
}
function fmtBytes(b) {
  const n = num(b);
  if (n == null || n <= 0) return "";
  return n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
function fmtSeconds(sec) {
  const n = num(sec);
  if (n == null) return "";
  return n < 90 ? `${Math.round(n)}s` : `${fmtDuration(n)} min`;
}
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

const C1_CONTROLS = /[\u0080-\u009f]/;
/**
 * Repair UTF-8 that was double-encoded on its way through the control plane
 * (an em dash stored as "â\x80\x94"). Only triggers when C1 control characters are
 * present — they never occur in legitimate copy — and only when every code point fits
 * in one byte, so real Unicode text is left untouched.
 */
function cleanText(s) {
  if (typeof s !== "string") return "";
  if (!C1_CONTROLS.test(s) || [...s].some((ch) => ch.charCodeAt(0) > 0xff)) return s;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(s, (ch) => ch.charCodeAt(0)));
  } catch {
    return s;
  }
}
/** Only http(s), protocol-relative, root-relative and path-relative URLs are ever used. */
function safeUrl(u) {
  if (typeof u !== "string" || !u.trim()) return null;
  const url = u.trim();
  if (/^(https?:)?\/\//i.test(url) || /^\/(?!\/)/.test(url) || /^\.{1,2}\//.test(url)) return url;
  return null;
}
/** The manifest has no explicit "audio-only" flag; detect it from the asset name or an output field. */
const isAudioOnly = (raw) =>
  /\.(mp3|wav|ogg|oga|m4a|aac|flac|opus)([?#]|$)/i.test(String(raw.videoUrl || "")) ||
  ["mp3", "wav", "ogg", "flac", "aac"].includes(String(raw.output ?? raw.format ?? raw.mediaType ?? "").toLowerCase());

function dims(raw) {
  const w = num(raw.width), h = num(raw.height);
  if (w && h && w > 0 && h > 0) return [w, h];
  const m = /^(\d+):(\d+)$/.exec(String(raw.aspect || ""));
  return m ? [Number(m[1]), Number(m[2])] : [16, 9];
}
function aspectLabel(w, h) {
  let best = "16:9", dist = Infinity;
  for (const [label, ratio] of Object.entries(ASPECT_RATIO)) {
    const d = Math.abs(w / h - ratio);
    if (d < dist) { dist = d; best = label; }
  }
  return best;
}
const sceneLabel = (id) => (id === "glsl" ? "GLSL" : id === "custom" ? "custom" : id);
const hashHue = (str) => {
  let x = 2166136261;
  for (const ch of String(str)) x = Math.imul(x ^ ch.charCodeAt(0), 16777619);
  return Math.abs(x) % 360;
};
const announce = (msg) => { $("#live").textContent = msg; };

/**
 * Seek to `t` as soon as the stream can seek there. Servers without byte-range
 * support expose only the buffered prefix as seekable, and a seek outside it is
 * clamped to the nearest seekable position — so retry as data arrives until it sticks.
 * The listener removes itself on success, after ~30 attempts, or on a stream that is never seekable.
 */
function seekWhenReady(media, t) {
  if (!Number.isFinite(t) || t < 0) return;
  const src = media.src; // only act while this resource is loaded
  const cleanup = () => {
    for (const ev of ["loadedmetadata", "progress", "canplay", "seeked"]) media.removeEventListener(ev, attempt);
  };
  let attempts = 0;
  function attempt() {
    if (media.src !== src || media.seeking) return;
    if (++attempts > 30 || (media.readyState >= 1 && !media.seekable.length)) { cleanup(); return; } // never seekable → give up
    if (!Number.isFinite(media.duration)) return;
    media.currentTime = t;
    if (Math.abs(media.currentTime - t) < 0.5) cleanup();
  }
  for (const ev of ["loadedmetadata", "progress", "canplay", "seeked"]) media.addEventListener(ev, attempt);
  attempt();
}

/* ---- copy to clipboard (with a fallback for non-secure contexts) ---- */
function legacyCopy(text) {
  const ta = h("textarea", { readonly: "", "aria-hidden": "true", style: { position: "fixed", top: "0", left: "0", opacity: "0" } });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  ta.remove();
  return ok;
}
async function copyText(text, btn) {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch { ok = legacyCopy(text); }
  announce(ok ? `Copied: ${text}` : "Copy failed — select the text and copy it manually");
  if (btn) flashCopied(btn, ok);
  return ok;
}
function flashCopied(btn, ok) {
  const label = $(".btn-label", btn);
  const original = label ? label.textContent : btn.textContent;
  const reset = () => { delete btn.dataset.flash; btn.classList.remove("is-copied"); if (label) label.textContent = original; };
  clearTimeout(Number(btn.dataset.flash) || 0);
  btn.dataset.flash = String(setTimeout(reset, 1600));
  btn.classList.toggle("is-copied", ok);
  if (label) label.textContent = ok ? "Copied" : "Failed";
}
/** Button that copies `text` when clicked (handled by the delegated .btn-copy listener). */
function copyButton(text, label, cls = "btn btn-ghost") {
  return h("button", { class: `${cls} btn-copy`, type: "button", "data-copy": text, "data-copy-label": label, "aria-label": `Copy ${label}` },
    icon("copy"), h("span.btn-label", { text: label }));
}

/* ------------------------------------------------------------- data model */
const state = {
  videos: [],
  films: [],
  filmsById: new Map(),
  videosById: new Map(),
  filter: "all",
  sort: "new",
  query: "",
  view: [],
  shown: 0,
  error: null,
  modalOpen: false,
};

const mediaPrefs = {
  fine: window.matchMedia("(hover: hover) and (pointer: fine)"),
  reduce: window.matchMedia("(prefers-reduced-motion: reduce)"),
};

function normalizeVideo(raw) {
  const [w, h] = dims(raw);
  const id = cleanText(raw.id);
  const title = cleanText(raw.title) || id || "Untitled render";
  const concept = cleanText(raw.concept);
  const scene = typeof raw.scene === "string" && raw.scene.trim() ? raw.scene.trim() : null;
  const music = typeof raw.musicStyle === "string" && raw.musicStyle.trim() ? raw.musicStyle.trim() : null;
  const tags = Array.isArray(raw.tags) ? raw.tags.map((t) => cleanText(String(t)).trim()).filter(Boolean).slice(0, 12) : [];
  return {
    raw, id, title, concept,
    aspect: ASPECTS.includes(raw.aspect) ? raw.aspect : aspectLabel(w, h),
    w, h, wide: w / h >= 1.5,
    fps: num(raw.fps),
    duration: num(raw.duration) ?? 0,
    url: safeUrl(raw.videoUrl),
    parts: partsOf(raw),
    audioUrl: safeUrl(raw.audioUrl),
    poster: safeUrl(raw.posterUrl),
    audioOnly: isAudioOnly(raw),
    scene, music,
    vo: raw.hasVoiceover === true,
    tags,
    filmId: typeof raw.filmId === "string" ? raw.filmId : null,
    chapter: num(raw.chapter),
    createdAt: raw.createdAt,
    renderSeconds: num(raw.renderSeconds),
    version: raw.version,
    hay: [title, concept, id, ...tags, scene, music].filter(Boolean).join(" ").toLowerCase(),
  };
}

function normalizeFilm(raw) {
  const [w, h] = dims(raw);
  const id = cleanText(raw.id);
  const url = safeUrl(raw.result?.videoUrl);
  const title = cleanText(raw.title) || id || "Untitled film";
  const concept = cleanText(raw.concept);
  const chapters = (Array.isArray(raw.chapters) ? raw.chapters : [])
    .map((c, i) => ({
      title: cleanText(c?.title) || `Chapter ${i + 1}`,
      jobId: c?.jobId ?? null,
      videoUrl: safeUrl(c?.videoUrl),
      poster: safeUrl(c?.posterUrl),
      start: num(c?.start) ?? 0,
      end: num(c?.end) ?? 0,
      duration: num(c?.duration) ?? 0,
      scene: typeof c?.scene === "string" ? c.scene : null,
    }))
    .filter((c) => c.videoUrl || url);
  const jobs = Array.isArray(raw.chapterJobs) ? raw.chapterJobs : [];
  const doneJobs = jobs.filter((j) => j && j.state === "done").length;
  const t = raw.transition && typeof raw.transition === "object" ? raw.transition : {};
  const tags = Array.isArray(raw.tags) ? raw.tags.map((x) => cleanText(String(x)).trim()).filter(Boolean) : [];
  return {
    raw, id, title, concept,
    aspect: ASPECTS.includes(raw.aspect) ? raw.aspect : aspectLabel(w, h),
    w, h,
    duration: num(raw.duration) ?? 0,
    state: ["done", "pending", "rendering", "stitching", "failed"].includes(raw.state) ? raw.state : "done",
    url,
    parts: partsOf(raw.result || raw),
    poster: safeUrl(raw.result?.posterUrl),
    releaseUrl: safeUrl(raw.result?.releaseUrl),
    bytes: num(raw.result?.bytes),
    transition: { type: typeof t.type === "string" ? t.type : "cut", duration: num(t.duration) ?? 0 },
    chapters,
    progress: url ? 100 : jobs.length ? Math.round((doneJobs / jobs.length) * 100) : 0,
    stitchJobId: typeof raw.stitchJobId === "string" ? raw.stitchJobId : null,
    createdAt: raw.createdAt,
    tags,
    warnings: Array.isArray(raw.warnings) ? raw.warnings.map((w) => cleanText(String(w))).filter(Boolean) : [],
    hay: [title, concept, id, ...tags, ...chapters.map((c) => c.title)].filter(Boolean).join(" ").toLowerCase(),
  };
}

async function fetchJSON(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json();
}
const byNewest = (a, b) => (parseDate(b.createdAt)?.getTime() ?? 0) - (parseDate(a.createdAt)?.getTime() ?? 0);

async function loadManifests() {
  const [videos, films] = await Promise.allSettled([fetchJSON("./videos.json"), fetchJSON("./films.json")]);
  state.videos = [];
  state.films = [];
  state.error = null;
  if (videos.status === "fulfilled") {
    for (const raw of Array.isArray(videos.value) ? videos.value : []) {
      const v = normalizeVideo(raw);
      if (v.id && v.url) state.videos.push(v);
      else console.warn("[gallery] skipping video without id/videoUrl", raw);
    }
  } else {
    state.error = videos.reason;
    console.warn("[gallery] videos.json could not be loaded", videos.reason);
  }
  if (films.status === "fulfilled") {
    for (const raw of Array.isArray(films.value) ? films.value : []) {
      const f = normalizeFilm(raw);
      if (f.id && (f.url || f.chapters.length)) state.films.push(f);
      else console.warn("[gallery] skipping film without id/media", raw);
    }
  } else {
    console.info("[gallery] films.json not available yet:", films.reason);
  }
  state.videos.sort(byNewest);
  state.films.sort(byNewest);
  state.videosById = new Map(state.videos.map((v) => [v.id, v]));
  state.filmsById = new Map(state.films.map((f) => [f.id, f]));
}

/* ---------------------------------------------------------- shared pieces */
/** Gradient placeholder for missing posters; shows a faint centred label over the caption. */
function placeholderFor(item, { label = null, title = false } = {}) {
  const hue = hashHue(item.id || item.title);
  const text = title ? item.title : label ?? (item.scene ? sceneLabel(item.scene) : "no poster yet");
  return h("div.card-placeholder", {
    "aria-hidden": "true",
    style: { "--ph-a": `hsl(${hue} 28% 16%)`, "--ph-b": `hsl(${(hue + 40) % 360} 32% 12%)`, "--ph-glow": `hsla(${hue} 70% 55% / .18)` },
  }, h("span", { text }));
}
/** Poster with shimmer skeleton; falls back to the gradient placeholder when missing/broken. */
function posterInto(box, item, { lazy = true, priority = null } = {}) {
  if (!item.poster) { box.append(placeholderFor(item)); return; }
  const skeleton = h("div.card-skeleton.skeleton", { "aria-hidden": "true" });
  const img = h("img.card-poster", {
    src: item.poster, alt: "", decoding: "async", width: item.w, height: item.h,
    ...(lazy ? { loading: "lazy" } : {}),
    ...(priority ? { fetchpriority: priority } : {}),
  });
  img.addEventListener("load", () => { img.classList.add("is-loaded"); skeleton.remove(); });
  img.addEventListener("error", () => { img.remove(); skeleton.replaceWith(placeholderFor(item)); });
  box.append(skeleton, img);
}
const mediaBadge = (cls, iconName, text) => h(`span.media-badge.${cls}`, {}, iconName ? icon(iconName) : null, text);

/* Large outputs publish as HLS + exact byte parts: the byte parts of the MP4 (cat part_* > film.mp4). */
function partsOf(raw) {
  const list = raw?.mp4Parts || raw?.result?.mp4Parts;
  if (!Array.isArray(list)) return null;
  const parts = list.map((p) => ({ url: safeUrl(p?.url), bytes: num(p?.bytes) })).filter((p) => p.url);
  return parts.length ? parts : null;
}
const isHlsUrl = (url) => /\.m3u8([?#]|$)/i.test(String(url || ""));

/* Attach a media URL to a <video>: Safari plays .m3u8 natively, other browsers through hls.js (docs/hls.min.js).
   `autoplay` resolves once the media can play. The Hls instance lives on the element (detachMedia cleans it). */
function attachMedia(video, url, { autoplay = false } = {}) {
  if (!isHlsUrl(url)) {
    video.src = url;
    video.load();
    if (autoplay) video.play().catch(() => {});
    return false;
  }
  if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = url;
    video.load();
    if (autoplay) video.play().catch(() => {});
    return false;
  }
  if (!window.Hls?.isSupported?.()) {
    console.warn("[gallery] hls.js is required for HLS streams");
    return false;
  }
  const hls = new window.Hls({ enableWorker: true, lowLatencyMode: false, backBufferLength: 60 });
  video.__hls = hls;
  hls.on(window.Hls.Events.ERROR, (_e, data) => {
    if (data?.fatal) console.warn("[gallery] HLS error", data.type, data.details);
  });
  if (autoplay) hls.on(window.Hls.Events.MANIFEST_PARSED, () => video.play().catch(() => {}));
  hls.loadSource(url);
  hls.attachMedia(video);
  return true;
}
function detachMedia(video) {
  if (!video) return;
  if (video.__hls) {
    try { video.__hls.destroy(); } catch { /* already gone */ }
    video.__hls = null;
  }
}

/* -------------------------------------------------------------------- hero */
function pickHero() {
  const film = state.films.find((f) => f.state === "done" && f.url);
  if (film) return { kind: "film", item: film };
  const video = state.videos.find((v) => !v.audioOnly && v.url);
  return video ? { kind: "video", item: video } : null;
}

function renderHero() {
  const root = $("#hero");
  root.replaceChildren();
  if (!state.videos.length && !state.films.length) { root.append(emptyHero(state.error)); return; }
  const pick = pickHero();
  if (!pick) { root.append(emptyHero(null)); return; }

  const { kind, item } = pick;
  const url = item.url;
  const isFilm = kind === "film";
  const chapters = isFilm ? item.chapters.filter((c) => num(c.start) != null) : [];
  const video = h("video.hero-video", { playsinline: "", loop: "", preload: "auto", "aria-hidden": "true", tabindex: "-1" });
  video.muted = true;
  const wrap = h("div.hero-media", { style: { "--w": item.w, "--h": item.h } });

  if (item.poster) {
    const img = h("img.hero-poster", { src: item.poster, alt: "", decoding: "async", fetchpriority: "high" });
    img.addEventListener("load", () => img.classList.add("is-loaded"));
    img.addEventListener("error", () => img.replaceWith(placeholderFor(item, { title: true })));
    wrap.append(img);
  } else {
    wrap.append(placeholderFor(item, { title: true }));
  }
  wrap.append(video);

  // -- playback helpers ---------------------------------------------------
  let heroLoaded = false;
  const activate = () => {
    if (!heroLoaded) { heroLoaded = true; attachMedia(video, url); }
    const p = video.play();
    p?.catch(() => ensureHeroPlay());
  };
  const ensureHeroPlay = () => {
    if ($(".hero-play", wrap)) return;
    const play = h("button.hero-play", { type: "button", "aria-label": "Play preview" }, icon("play"));
    play.addEventListener("click", activate);
    wrap.append(play);
  };
  const seekTo = (t) => {
    if (!Number.isFinite(t)) return;
    activate();
    seekWhenReady(video, t);
  };
  video.addEventListener("playing", () => { wrap.classList.add("is-playing"); $(".hero-play", wrap)?.remove(); });
  video.addEventListener("error", () => { wrap.classList.remove("is-playing"); ensureHeroPlay(); });

  // -- sound toggle -------------------------------------------------------
  const soundLabel = h("span.sound-label", { text: "Muted" });
  const sound = h("button.sound-toggle", { type: "button", "aria-pressed": "false", "aria-label": "Turn sound on" },
    icon("soundOn"), icon("soundOff"), soundLabel);
  sound.querySelectorAll(".ico")[0].classList.add("ico-on");
  sound.querySelectorAll(".ico")[1].classList.add("ico-off");
  sound.addEventListener("click", () => {
    activate();
    video.muted = !video.muted;
    const on = !video.muted;
    sound.setAttribute("aria-pressed", String(on));
    sound.setAttribute("aria-label", on ? "Mute" : "Turn sound on");
    soundLabel.textContent = on ? "Sound on" : "Muted";
  });
  wrap.append(sound);

  // -- chapter chips (seek the preview) ------------------------------------
  let currentChip = 0;
  const chipEls = chapters.map((c, i) => {
    const chip = h("button.chip", { type: "button", "data-start": c.start, "aria-current": i === 0 ? "true" : "false" },
      h("time", { text: fmtDuration(c.start) }), c.title);
    chip.addEventListener("click", () => { seekTo(c.start); markChip(i); });
    return chip;
  });
  const markChip = (i) => {
    if (i === currentChip) return;
    currentChip = i;
    chipEls.forEach((el, k) => el.setAttribute("aria-current", String(k === i)));
  };
  video.addEventListener("timeupdate", () => {
    let i = -1;
    for (let k = 0; k < chapters.length; k++) if (video.currentTime >= chapters[k].start - 0.05) i = k;
    if (i >= 0) markChip(i);
  });
  const chipRow = chapters.length
    ? h("div.hero-chips", { role: "list", "aria-label": "Chapters — select one to seek the preview" }, h("span.hero-chips-label", { text: "Chapters" }), ...chipEls)
    : null;

  // -- copy + actions ------------------------------------------------------
  const watch = h("button.btn.btn-primary", { type: "button" }, icon("play"), "Watch");
  watch.addEventListener("click", (e) => openModal({ kind, item }, e.currentTarget));
  const download = h("a.btn.btn-secondary", { href: url, download: `${item.id}.mp4` }, icon("download"), "Download");
  const meta = [h("span.pill.pill-accent", {}, isFilm ? "Latest film" : "Latest render")];
  const when = fmtDate(item.createdAt);
  if (when) meta.push(h("span.pill.pill-ghost", {}, when));
  meta.push(h("span.pill.pill-ghost", {}, fmtDuration(item.duration)));
  meta.push(h("span.pill.pill-ghost", {}, isFilm ? plural(chapters.length, "chapter") : item.scene ? sceneLabel(item.scene) : item.aspect));

  root.append(h("div.hero-grid", {},
    h("div.hero-copy", {},
      h("div.pill-row", {}, meta),
      h("h1.hero-title", { id: "hero-title", text: item.title }),
      item.concept ? h("p.hero-concept", { text: item.concept }) : null,
      h("div.hero-actions", {}, watch, download, copyButton(API.mcp, "Copy MCP link")),
      chipRow,
    ),
    h("div.hero-media-wrap", {}, wrap),
  ));

  if (mediaPrefs.reduce.matches) ensureHeroPlay();
  else activate();
}

/** Nothing published (or the manifest failed): show how to make the first render. */
function emptyHero(error) {
  return h("div.hero-empty", {},
    h("div", {},
      h("p.eyebrow", { text: error ? "Manifest unreachable" : "Nothing published yet" }),
      h("h1", { text: error ? "We couldn't read the gallery manifest." : "Rendered from code. Powered by a single URL." }),
      h("p.lead", { text: error
        ? "videos.json did not load — a transient GitHub Pages hiccup or an offline network. Retry, or open the raw manifest."
        : "Every finished render lands here automatically and every stitched film gets its own section. Point an AI at the endpoint to make the first one." }),
      error
        ? h("div.hero-actions", {},
            h("button.btn.btn-primary", { type: "button", on: { click: () => init() } }, icon("refresh"), "Retry"),
            h("a.btn.btn-secondary", { href: "./videos.json" }, "Open videos.json"),
          )
        : h("div.hero-actions", {},
            h("a.btn.btn-primary", { href: "#connect" }, icon("sparkle"), "Connect an AI"),
            h("a.btn.btn-secondary", { href: "./llms.txt" }, "Read the manual"),
            h("a.btn.btn-ghost", { href: API.studio, target: "_blank", rel: "noopener noreferrer" }, "Open Studio", icon("external")),
          ),
    ),
    h("div.hero-empty-code", {},
      h("p.panel-subtitle", {}, "MCP server URL"),
      h("div.copy-row", {}, h("code.endpoint-code", { text: API.mcp }), copyButton(API.mcp, "MCP link")),
      h("div.hero-empty-steps", {},
        h("p", {}, h("b", {}, "1. "), "Add the server to any MCP client (snippets in ", h("code", {}, "Connect an AI"), " below)."),
        h("p", {}, h("b", {}, "2. "), "Ask for ", h("code", {}, "get_capabilities"), ", then call ", h("code", {}, "render_video"), " or ", h("code", {}, "render_film"), "."),
        h("p", {}, "3. Poll ", h("code", {}, "get_status"), " — the finished render publishes itself here."),
      ),
    ),
  );
}

/* ------------------------------------------------------------------- films */
function renderFilms() {
  const grid = $("#films-grid");
  const empty = $("#films-empty");
  const q = state.query.trim().toLowerCase();
  const list = q ? state.films.filter((f) => f.hay.includes(q)) : state.films;
  grid.replaceChildren();
  $("#films-count").textContent = q ? `${list.length} of ${plural(state.films.length, "film")}` : plural(list.length, "film");
  if (!list.length) {
    empty.hidden = false;
    empty.textContent = q
      ? `No films match “${state.query.trim()}”.`
      : "No films published yet — stitch chapters into one film and it will appear here.";
    return;
  }
  empty.hidden = true;
  list.forEach((film, i) => grid.append(filmCard(film, i)));
}

/** Film card: poster, duration, chapter count, expandable chapter list. */
function filmCard(film, index) {
  const playable = film.state === "done" && film.url;
  const poster = film.poster || film.chapters.find((c) => c.poster)?.poster || null;
  const media = h("div.film-media", { style: { "--w": film.w, "--h": film.h } });
  if (poster) posterInto(media, { ...film, poster });
  else media.append(placeholderFor(film));
  media.append(mediaBadge("media-badge-tl", playable ? "film" : "layers", playable ? "Film" : film.state === "stitching" ? "Stitching" : film.state === "failed" ? "Failed" : "Rendering"));
  if (playable) media.append(mediaBadge("media-badge-br", null, fmtDuration(film.duration)));
  else media.append(h("div.film-progress", { role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(film.progress), "aria-label": `${film.state} — ${film.progress}%` }, h("span", { style: { width: `${film.progress}%` } })));

  const open = (seek, opener) => { if (playable) openModal({ kind: "film", item: film, seek }, opener); };
  const hit = h("button.film-hit", {
    type: "button",
    "aria-label": playable ? `Watch film: ${film.title}` : `${film.title} — ${film.state}, not playable yet`,
    ...(playable ? {} : { disabled: true }),
  });
  hit.addEventListener("click", (e) => open(0, e.currentTarget));

  const list = h("ol.film-chapters", { id: `film-chapters-${index}`, hidden: "" });
  film.chapters.forEach((c) => {
    const b = h("button", { type: "button" }, h("time", { text: fmtDuration(c.start) }), h("span", { text: c.title }), c.scene ? h("em", { text: sceneLabel(c.scene) }) : null);
    b.addEventListener("click", (e) => open(c.start, e.currentTarget));
    list.append(h("li", {}, b));
  });
  const toggle = h("button.film-toggle", { type: "button", "aria-expanded": "false", "aria-controls": list.id }, icon("chevron"), plural(film.chapters.length, "chapter"));
  toggle.addEventListener("click", () => {
    const openNow = list.hidden;
    list.hidden = !openNow;
    toggle.setAttribute("aria-expanded", String(openNow));
  });

  return h("article.film-card", { style: { "animation-delay": `${Math.min(index, 6) * 60}ms` } },
    hit, media,
    h("div.film-body", {},
      h("h3.film-title", { text: film.title }),
      film.concept ? h("p.film-concept", { text: film.concept }) : null,
      h("div.film-meta", { text: [film.aspect, fmtDate(film.createdAt, true), film.transition.type === "cut" && !film.transition.duration ? "cut" : `${film.transition.type} ${film.transition.duration}s`].filter(Boolean).join(" · ") }),
      film.chapters.length ? h("div", {}, toggle, list) : null,
      film.warnings.length ? h("p.film-warning", {}, icon("warning"), film.warnings.join(" · ")) : null,
    ),
  );
}

/* ----------------------------------------------------------------- renders */
const FILTERS = [
  { id: "all", label: "All" },
  { id: "16:9", label: "16:9" }, { id: "9:16", label: "9:16" }, { id: "1:1", label: "1:1" }, { id: "4:5", label: "4:5" }, { id: "21:9", label: "21:9" },
  { id: "vo", label: "Voiceover" },
  { id: "audio", label: "Audio-only" },
];
function matchesFilter(v, f) {
  if (f === "all") return true;
  if (f === "vo") return v.vo;
  if (f === "audio") return v.audioOnly;
  return v.aspect === f;
}
function renderChips() {
  const bar = $("#chips");
  bar.replaceChildren();
  for (const f of FILTERS) {
    const count = f.id === "all" ? state.videos.length : state.videos.filter((v) => matchesFilter(v, f.id)).length;
    const chip = h("button.chip", { type: "button", "data-filter": f.id, "aria-pressed": String(state.filter === f.id) },
      f.label, count ? h("span.chip-count", { text: String(count) }) : null);
    chip.addEventListener("click", () => { state.filter = f.id; applyView(); });
    chip.addEventListener("keydown", (e) => {
      const i = FILTERS.findIndex((x) => x.id === f.id);
      let j = null;
      if (e.key === "ArrowRight") j = (i + 1) % FILTERS.length;
      else if (e.key === "ArrowLeft") j = (i - 1 + FILTERS.length) % FILTERS.length;
      else if (e.key === "Home") j = 0;
      else if (e.key === "End") j = FILTERS.length - 1;
      if (j == null) return;
      e.preventDefault(); // don't scroll the chip row
      const next = bar.children[j];
      next.focus();
      state.filter = FILTERS[j].id;
      applyView();
    });
    bar.append(chip);
  }
}
function syncChips() {
  document.querySelectorAll("#chips .chip").forEach((c) => c.setAttribute("aria-pressed", String(c.dataset.filter === state.filter)));
}

const grid = $("#grid");
const sentinel = $("#sentinel");

function computeView() {
  const q = state.query.trim().toLowerCase();
  let list = state.videos.filter((v) => matchesFilter(v, state.filter));
  if (q) list = list.filter((v) => v.hay.includes(q));
  if (state.sort === "long") list.sort((a, b) => b.duration - a.duration || byNewest(a, b));
  else if (state.sort === "short") list.sort((a, b) => a.duration - b.duration || byNewest(a, b));
  return list;
}
function applyView() {
  state.view = computeView();
  resetGrid();
  renderMore();
  fill();
  syncChips();
  updateStatus();
}
/** The search box also filters films; filter/sort changes only re-render the grid. */
function applyQuery() {
  applyView();
  renderFilms();
}
function resetGrid() {
  preview.reset([...grid.children]);
  grid.replaceChildren();
  state.shown = 0;
}
function renderMore() {
  const batch = state.view.slice(state.shown, state.shown + BATCH);
  if (!batch.length) { updateStatus(); return; }
  const cards = batch.map((item) => createCard(item));
  const frag = document.createDocumentFragment();
  for (const c of cards) frag.append(c.el);
  grid.append(frag);
  state.shown += batch.length;
  setCell();
  for (const c of cards) preview.observe(c);
  updateStatus();
}
/** Keep appending until the sentinel leaves the prefetch margin (24 cards may not fill a tall screen). */
let filling = false;
function fill() {
  if (filling) return;
  filling = true;
  requestAnimationFrame(function step() {
    if (state.shown >= state.view.length) { filling = false; return; }
    if (sentinel.getBoundingClientRect().top >= window.innerHeight + 600) { filling = false; return; }
    renderMore();
    requestAnimationFrame(step);
  });
}
function updateStatus() {
  const status = $("#grid-status"), empty = $("#grid-empty"), count = $("#renders-count");
  const total = state.view.length;
  const filtered = state.filter !== "all" || state.query.trim();
  count.textContent = filtered ? `${total} of ${plural(state.videos.length, "render")}` : plural(state.videos.length, "render");
  if (state.error && !state.videos.length) {
    status.textContent = "";
    empty.hidden = false;
    empty.replaceChildren(h("strong", { text: "The render manifest could not be loaded." }), document.createTextNode(" Check your connection or open "), h("a", { href: "./videos.json" }, "videos.json"), document.createTextNode(" directly."));
    return;
  }
  if (!total) {
    status.textContent = "";
    empty.hidden = false;
    empty.replaceChildren();
    append(empty, [
      h("strong", { text: state.videos.length ? "No renders match." : "No renders published yet." }),
      document.createTextNode(state.videos.length ? "Try another filter or a different search." : "Finished jobs publish here automatically."),
      filtered ? h("button.btn.btn-secondary.btn-sm", { type: "button", on: { click: () => clearFilters() } }, "Clear filters") : null,
    ]);
    return;
  }
  empty.hidden = true;
  status.textContent = state.shown < total ? `Showing ${state.shown} of ${total} · scroll for more` : `All ${plural(total, "render")} shown`;
}
function clearFilters() {
  state.filter = "all";
  state.query = "";
  $("#search").value = "";
  $("#search-clear").hidden = true;
  applyQuery();
}

/** One render tile: cover-fitted poster, badge chips, title + meta in a bottom scrim. */
function createCard(item) {
  const media = h("div.card-media");
  posterInto(media, item);
  media.append(h("span.card-play", { "aria-hidden": "true" }, icon("play")));
  const hit = h("button.card-hit", { type: "button", "aria-label": `${item.audioOnly ? "Play audio" : "Play"}: ${item.title}` });
  hit.addEventListener("click", (e) => openModal({ kind: "video", item }, e.currentTarget));
  const meta = [item.aspect, h("span.meta-dims", { text: `${item.w}×${item.h}` }), fmtDuration(item.duration), fmtDateSmart(item.createdAt)].filter(Boolean);
  const el = h("article.card", { dataset: { id: item.id, shape: tileShape(item) } },
    media,
    badgesFor(item),
    h("div.card-scrim", { "aria-hidden": "true" }),
    h("div.card-body", {}, h("h3.card-title", { text: item.title }), h("p.card-meta", {}, joinNodes(meta, " · "))),
    hit,
  );
  if (item.audioOnly) el.classList.add("card-audio");
  return { el, item };
}
/** Interleave nodes with a separator (text nodes) without innerHTML. */
function joinNodes(nodes, sep) {
  const out = [];
  nodes.forEach((n, i) => { if (i) out.push(sep); out.push(n); });
  return out;
}
/** Tile shape on the square-cell grid: wide = 2×1, tall = 1×2, solo = 1×1 (4:5 is cropped slightly). */
const tileShape = (item) => (item.w / item.h >= 1.5 ? "wide" : item.h / item.w >= 1.5 ? "tall" : "solo");
function badgesFor(item) {
  const badges = [];
  if (item.scene) badges.push(h("span.badge.badge-scene", { title: "Scene preset" }, icon("code"), sceneLabel(item.scene)));
  if (item.music) badges.push(h("span.badge.badge-music", { title: "Music style" }, icon("music"), item.music));
  if (item.vo) badges.push(h("span.badge.badge-vo", { title: "Voiceover" }, icon("mic"), "Voiceover"));
  if (item.audioOnly) badges.push(h("span.badge.badge-audio", { title: "Audio-only render" }, icon("audio"), "Audio"));
  if (item.filmId && item.chapter != null) badges.push(h("span.badge.badge-chapter", { title: "Part of a film" }, icon("film"), `Ch ${item.chapter}`));
  return badges.length ? h("div.card-badges", {}, badges) : null;
}

/* -- bento geometry: rows are square cells, so the row height = one column's width. --
 * Tiles are fixed by shape (2×1 / 1×2 / 1×1), so nothing has to be measured per card and
 * the layout can't shift: one number (--cell) is all JS contributes, re-set on resize. */
let LAST_CELL = 0;
function setCell() {
  const cs = getComputedStyle(grid);
  const tracks = cs.gridTemplateColumns.split(/\s+/).filter(Boolean);
  const cell = tracks.length ? parseFloat(tracks[0]) : 0;
  if (!cell) return;
  const n = tracks.length;
  if (cell !== LAST_CELL) { LAST_CELL = cell; grid.style.setProperty("--cell", `${cell}px`); }
  grid.classList.toggle("is-single", n < 2);
}

/** Loading skeleton tiles shown until the manifest arrives. */
function showSkeletonGrid() {
  const shapes = ["wide", "wide", "tall", "solo", "wide", "solo", "solo", "wide"];
  grid.replaceChildren();
  shapes.forEach((shape, i) => grid.append(h("article.card.is-skeleton", { dataset: { shape }, style: { "animation-delay": `${(i % 4) * 90}ms` } },
    h("div.card-media", {}, h("div.skeleton", { style: { position: "absolute", inset: "0", "border-radius": "0" } })),
    h("div.card-body", {}, h("div.skeleton.skeleton-line.w60"), h("div.skeleton.skeleton-line.w90")),
  )));
  setCell();
}

/* ---------------------------------------------------------- hover previews */
/**
 * Hover → muted preview. Two IntersectionObservers gate it: a preview may only play
 * while ≥60% of the card is on screen (VISIBLE_RATIO), at most MAX_PLAYING play at once
 * (oldest is evicted), paused previews are unloaded shortly after the pointer leaves
 * and any card that scrolls out of the NEAR_MARGIN has its video removed entirely.
 */
const preview = (() => {
  const playing = new Set();
  const cards = new WeakMap();
  const canPreview = () => mediaPrefs.fine.matches && !mediaPrefs.reduce.matches;
  const vis = new IntersectionObserver((entries) => {
    for (const en of entries) {
      const s = cards.get(en.target);
      if (!s) continue;
      s.visible = en.intersectionRatio >= VISIBLE_RATIO;
      evaluate(s);
    }
  }, { threshold: [0, VISIBLE_RATIO] });
  const near = new IntersectionObserver((entries) => {
    for (const en of entries) {
      const s = cards.get(en.target);
      if (!s) continue;
      s.near = en.isIntersecting;
      if (!s.near) unload(s);
      else evaluate(s);
    }
  }, { rootMargin: NEAR_MARGIN, threshold: 0 });

  function evaluate(s) {
    const want = s.hover && s.visible && s.near && canPreview() && !state.modalOpen && !s.failed && !s.item.audioOnly;
    if (want) start(s);
    else stop(s);
  }
  function start(s) {
    if (s.failed) return;
    if (s.timer) { clearTimeout(s.timer); s.timer = 0; }
    if (!s.video) {
      if (playing.size >= MAX_PLAYING) {
        const oldest = playing.values().next().value;
        if (oldest && oldest !== s) unload(oldest);
      }
      const video = h("video.card-video", { "aria-hidden": "true", tabindex: "-1", muted: "", loop: "", playsinline: "", preload: "auto" });
      video.muted = true;
      video.addEventListener("playing", () => s.el.classList.add("is-playing"));
      video.addEventListener("error", () => { s.failed = true; unload(s); });
      attachMedia(video, s.item.url);
      $(".card-media", s.el).append(video);
      s.video = video;
    }
    playing.delete(s);
    playing.add(s);
    const p = s.video.play();
    p?.catch(() => stop(s));
  }
  function stop(s) {
    s.el.classList.remove("is-playing");
    playing.delete(s);
    if (!s.video) return;
    s.video.pause();
    if (!s.timer) s.timer = setTimeout(() => { s.timer = 0; if (!s.hover) unload(s); }, UNLOAD_DELAY);
  }
  function unload(s) {
    if (s.timer) { clearTimeout(s.timer); s.timer = 0; }
    s.el.classList.remove("is-playing");
    playing.delete(s);
    if (!s.video) return;
    s.video.pause();
    detachMedia(s.video);
    s.video.removeAttribute("src");
    s.video.load();
    s.video.remove();
    s.video = null;
  }
  function observe({ el, item }) {
    const s = { el, item, video: null, visible: false, near: false, hover: false, failed: false, timer: 0 };
    cards.set(el, s);
    el.addEventListener("pointerenter", (e) => {
      if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
      s.hover = true;
      evaluate(s);
    });
    el.addEventListener("pointerleave", () => { s.hover = false; evaluate(s); });
    const hit = $(".card-hit", el);
    hit.addEventListener("focus", () => {
      try { s.hover = hit.matches(":focus-visible"); } catch { s.hover = true; }
      evaluate(s);
    });
    hit.addEventListener("blur", () => { s.hover = false; evaluate(s); });
    vis.observe(el);
    near.observe(el);
  }
  function reset(els) {
    for (const el of els) {
      const s = cards.get(el);
      if (!s) continue;
      vis.unobserve(el);
      near.unobserve(el);
      unload(s);
      cards.delete(el);
    }
    playing.clear();
  }
  const pauseAll = () => { for (const s of [...playing]) stop(s); };
  return { observe, reset, pauseAll, canPreview };
})();
document.addEventListener("visibilitychange", () => { if (document.hidden) preview.pauseAll(); });

/* ------------------------------------------------------------- the player */
const player = $("#player");
const playerVideo = $("#player-video");
const playerAudio = $("#player-audio");
let modal = null;
let closing = false;
let lastFocus = null;

const shareUrl = (kind, id) => `${location.origin}${location.pathname}#${kind === "film" ? "f" : "v"}-${encodeURIComponent(id)}`;
const currentMedia = () => (modal?.item.audioOnly ? playerAudio : playerVideo);

function openModal({ kind, item, seek = 0 }, opener = null) {
  if (!player.open) lastFocus = opener && opener.isConnected ? opener : document.activeElement;
  stopMedia();
  preview.pauseAll();
  modal = { kind, item, seek, chapters: kind === "film" ? item.chapters.filter((c) => num(c.start) != null) : [], current: -1 };
  state.modalOpen = true;

  $("#player-eyebrow").textContent = kind === "film"
    ? `Film · ${item.aspect} · ${plural(item.chapters.length, "chapter")}`
    : `Render · ${item.aspect}${item.audioOnly ? " · audio only" : ""}${item.version ? ` · ${item.version}` : ""}`;
  $("#player-title").textContent = item.title;
  const concept = $("#player-concept");
  concept.textContent = item.concept || "";
  concept.hidden = !item.concept;

  const media = currentMedia();
  playerVideo.hidden = item.audioOnly;
  playerAudio.hidden = !item.audioOnly;
  const stage = $("#player-stage");
  stage.classList.toggle("is-audio", item.audioOnly);
  stage.style.setProperty("--w", item.audioOnly ? 16 : item.w);
  stage.style.setProperty("--h", item.audioOnly ? 3 : item.h);
  detachMedia(media);
  attachMedia(media, item.url, { autoplay: true });
  if (seek > 0) seekWhenReady(media, seek);

  renderPlayerBody();
  if (!player.open) player.showModal();
  history.replaceState(null, "", shareUrl(kind, item.id));
  media.focus({ preventScroll: true });
}

function renderPlayerBody() {
  const { kind, item } = modal;
  const actions = $("#player-actions");
  actions.replaceChildren();
  append(actions, [
    item.parts?.length
      ? h("details.btn-parts",
        {},
        h("summary.btn.btn-secondary", {}, icon("download"), `Download (${item.parts.length} parts)`),
        h("div.btn-parts-list", { text: "Byte parts of the MP4 — join them for the full file:" }),
        ...item.parts.map((p, i) => h("a.btn.btn-ghost", { href: p.url, download: `${item.id}.part_${String(i).padStart(2, "0")}.bin` }, `Part ${i + 1} · ${fmtBytes(p.bytes)}`)),
        h("code.cmd", { text: `cat ${item.id}.part_*.bin > ${item.id}.mp4` }))
      : h("a.btn.btn-secondary", { href: item.url, download: `${item.id}.${item.audioOnly ? "mp3" : "mp4"}` }, icon("download"), "Download"),
    copyButton(shareUrl(kind, item.id), "Copy link"),
    copyButton(item.url, "Copy video URL"),
    item.releaseUrl ? h("a.btn.btn-ghost", { href: item.releaseUrl, target: "_blank", rel: "noopener noreferrer" }, "Release", icon("external")) : null,
    item.audioUrl && !item.audioOnly ? h("a.btn.btn-ghost", { href: item.audioUrl, download: `${item.id}.mp3` }, icon("audio"), "Audio track") : null,
  ]);

  const facts = $("#player-facts");
  const F = (label, value) => { if (value == null || value === "") return; facts.append(h("div", {}, h("dt", { text: label }), h("dd", {}, value))); };
  facts.replaceChildren();
  if (kind === "video") {
    F("Scene", item.scene ? sceneLabel(item.scene) : null);
    F("Music", item.music);
    F("Voiceover", item.vo ? "Yes" : null);
    F("Format", `${item.w}×${item.h}${item.fps ? ` · ${item.fps} fps` : ""}`);
    F("Duration", fmtDuration(item.duration));
    F("Published", fmtDate(item.createdAt));
    F("Render time", item.renderSeconds != null ? fmtSeconds(item.renderSeconds) : null);
    if (item.filmId) {
      const film = state.filmsById.get(item.filmId);
      const link = h("button.link-button", { type: "button" }, film ? film.title : `Film ${item.filmId}`);
      link.addEventListener("click", () => { if (film && film.url) openModal({ kind: "film", item: film }, link); });
      facts.append(h("div", {}, h("dt", { text: item.chapter != null ? `Chapter ${item.chapter} of` : "Part of" }), h("dd", {}, link)));
    }
  } else {
    F("Chapters", plural(item.chapters.length, "chapter"));
    F("Transition", item.transition.type === "cut" && !item.transition.duration ? "Cut" : `${item.transition.type} · ${item.transition.duration}s`);
    F("Aspect", item.aspect);
    F("Duration", fmtDuration(item.duration));
    F("File size", fmtBytes(item.bytes));
    F("Published", fmtDate(item.createdAt));
  }
  $("#player-tags").replaceChildren(...item.tags.map((t) => h("span.badge", { text: t })));
  const warnings = $("#player-warnings");
  const notes = item.warnings || [];
  warnings.replaceChildren(...notes.map((w) => h("span", {}, w)));
  warnings.hidden = !notes.length;

  const aside = $("#player-chapters");
  const hasChapters = modal.chapters.length > 0;
  $(".player-body").classList.toggle("no-chapters", !hasChapters);
  aside.hidden = !hasChapters;
  if (!hasChapters) return;
  aside.replaceChildren(
    h("h3", { text: "Chapters" }),
    h("ol.chapter-list", {}, modal.chapters.map((c, i) => {
      const b = h("button", { type: "button", "data-start": c.start, "aria-current": i === 0 ? "true" : "false" },
        h("time", { text: fmtDuration(c.start) }), h("span", { text: c.title }), c.scene ? h("em", { text: sceneLabel(c.scene) }) : null);
      b.addEventListener("click", () => seekChapter(c.start));
      return h("li", {}, b);
    })),
    h("p.player-kbd", {}, "Shortcuts: ", h("kbd", {}, "←"), " ", h("kbd", {}, "→"), " seek · ", h("kbd", {}, "M"), " mute · ", h("kbd", {}, "1"), "–", h("kbd", {}, "9"), " chapter"),
  );
}

function seekChapter(start) {
  const media = currentMedia();
  if (!media) return;
  seekWhenReady(media, Number(start) || 0);
  media.play().catch(() => {});
}
/** Highlight the chapter under the playhead (bind once; timeupdate fires ~4×/s). */
playerVideo.addEventListener("timeupdate", () => {
  if (!modal || !modal.chapters.length) return;
  let i = -1;
  for (let k = 0; k < modal.chapters.length; k++) if (playerVideo.currentTime >= modal.chapters[k].start - 0.05) i = k;
  if (i === modal.current || i < 0) return;
  modal.current = i;
  $("#player-chapters").querySelectorAll(".chapter-list button").forEach((b, k) => b.setAttribute("aria-current", String(k === i)));
});
player.addEventListener("keydown", (e) => {
  const media = currentMedia();
  if (!modal || !media || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.target === media) return; // native controls own the keyboard there
  if (e.target.closest?.("input, select, textarea")) return; // form fields keep their arrow keys
  const onButton = Boolean(e.target.closest?.("button, a")); // Space/Enter belong to a focused control
  const duration = Number.isFinite(media.duration) ? media.duration : 0;
  switch (e.key) {
    case "ArrowLeft": media.currentTime = Math.max(0, media.currentTime - 5); e.preventDefault(); break;
    case "ArrowRight": media.currentTime = Math.min(duration, media.currentTime + 5); e.preventDefault(); break;
    case "m": media.muted = !media.muted; e.preventDefault(); break;
    case " ": if (!onButton) { media.paused ? media.play() : media.pause(); e.preventDefault(); } break;
    case "Home": media.currentTime = 0; e.preventDefault(); break;
    case "End": media.currentTime = duration; e.preventDefault(); break;
    default:
      if (/^[1-9]$/.test(e.key) && !onButton && modal.chapters.length) {
        const c = modal.chapters[Number(e.key) - 1];
        if (c) { seekChapter(c.start); e.preventDefault(); }
      }
  }
});

function stopMedia() {
  for (const m of [playerVideo, playerAudio]) {
    m.pause();
    detachMedia(m);
    m.removeAttribute("src");
    m.load();
    m.muted = false; // sound on by default next time
  }
}
function closeModal() {
  if (!player.open || closing) return;
  closing = true;
  player.classList.add("is-closing");
  const done = (e) => {
    if (e?.animationName && e.animationName !== "player-out") return; // ignore the still-running open animation
    if (!closing) return;
    closing = false;
    player.classList.remove("is-closing");
    player.close();
    stopMedia();
    state.modalOpen = false;
    modal = null;
    history.replaceState(null, "", `${location.pathname}${location.search}`);
    if (lastFocus?.isConnected) lastFocus.focus({ preventScroll: true });
    lastFocus = null;
  };
  player.addEventListener("animationend", done, { once: true });
  setTimeout(done, 260); // reduced-motion (≈0s animation) or interrupted animation
}
const FOCUSABLE = "button:not([disabled]), a[href], select:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex='-1'])";
/** Keep Tab cycling inside the modal (native dialogs hand focus to the browser UI after the last control). */
player.addEventListener("keydown", (e) => {
  if (e.key !== "Tab") return;
  const items = [...player.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  const active = document.activeElement;
  if (e.shiftKey && (active === first || !player.contains(active))) { last.focus(); e.preventDefault(); }
  else if (!e.shiftKey && active === last) { first.focus(); e.preventDefault(); }
});
player.addEventListener("cancel", (e) => { e.preventDefault(); closeModal(); });
player.addEventListener("click", (e) => { if (e.target === player) closeModal(); });
$("[data-close]", player).addEventListener("click", closeModal);

/* Deep links: #v-<jobId> opens a render, #f-<filmId> a film. */
function parseHash() {
  const m = /^#([vf])-(.+)$/.exec(location.hash);
  if (!m) return null;
  let id;
  try { id = decodeURIComponent(m[2]); } catch { return null; }
  const kind = m[1] === "f" ? "film" : "video";
  const item = (kind === "film" ? state.filmsById : state.videosById).get(id);
  return item && item.url ? { kind, item } : null;
}
window.addEventListener("hashchange", () => {
  const target = parseHash();
  if (target && !(modal && modal.item === target.item)) openModal(target);
  else if (!target && player.open) closeModal();
});

/* ---------------------------------------------------------------- connect */
function initConnect() {
  // every .btn-copy button copies its data-copy (or the text of data-copy-target)
  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".btn-copy");
    if (!btn) return;
    const text = btn.dataset.copy ?? ($(btn.dataset.copyTarget)?.textContent ?? "");
    if (text) copyText(text, btn);
  });
  initTabs();
  initTry();
}
function initTabs() {
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const select = (tab, focus = false) => {
    tabs.forEach((t) => {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      const pane = document.getElementById(t.getAttribute("aria-controls"));
      if (pane) pane.hidden = !on;
    });
    if (focus) tab.focus();
  };
  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => select(tab));
    tab.addEventListener("keydown", (e) => {
      let j = null;
      if (e.key === "ArrowRight") j = (i + 1) % tabs.length;
      else if (e.key === "ArrowLeft") j = (i - 1 + tabs.length) % tabs.length;
      else if (e.key === "Home") j = 0;
      else if (e.key === "End") j = tabs.length - 1;
      if (j == null) return;
      e.preventDefault();
      select(tabs[j], true);
    });
  });
}

/* "Try the live API" — read-only calls, only on click. */
const tryOut = $("#try-out");
const tryStatus = $("#try-status");
let tryAbort = null;
let lastCurl = "";
const CURLS = {
  health: `curl -s ${API.rest}/health`,
  openapi: `curl -s ${API.openapi}`,
  tools: `curl -s -X POST ${API.mcp} -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
};

function initTry() {
  document.querySelectorAll("[data-api]").forEach((btn) => btn.addEventListener("click", () => runTry(btn.dataset.api, btn)));
}
async function runTry(kind, btn) {
  tryAbort?.abort();
  tryAbort = new AbortController();
  const signal = tryAbort.signal;
  const label = { health: "GET /health", tools: "POST /mcp · tools/list", openapi: "GET /openapi.json" }[kind];
  lastCurl = CURLS[kind];
  document.querySelectorAll("[data-api]").forEach((b) => b.classList.toggle("is-busy", b === btn));
  tryStatus.className = "try-status is-busy";
  tryStatus.textContent = `Requesting ${label}…`;
  tryOut.classList.remove("is-idle");
  tryOut.replaceChildren(h("span.try-meta", { text: `// requesting ${label} …` }));
  try {
    const result = kind === "tools" ? await mcpTools(signal) : await simpleGet(kind, signal);
    renderTry(result);
  } catch (err) {
    if (err?.name === "AbortError") return;
    renderFailure(err);
  } finally {
    document.querySelectorAll("[data-api]").forEach((b) => b.classList.remove("is-busy"));
    tryAbort = null;
  }
}
async function http(url, init, signal) {
  const started = performance.now();
  const res = await fetch(url, { ...init, signal });
  const ct = res.headers.get("content-type") || "";
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = ct.includes("text/event-stream") ? parseSSE(text) : null; }
  return { res, ok: res.ok, status: res.status, statusText: res.statusText || (res.ok ? "OK" : ""), ct, ms: Math.round(performance.now() - started), json, text };
}
/** MCP Streamable HTTP servers may answer SSE frames; take the last JSON-RPC message. */
function parseSSE(text) {
  let out = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    try { out = JSON.parse(line.slice(5).trim()); } catch { /* partial frame */ }
  }
  return out;
}
async function simpleGet(kind, signal) {
  const url = kind === "health" ? `${API.rest}/health` : API.openapi;
  const r = await http(url, { method: "GET", headers: { Accept: "application/json" } }, signal);
  let note = "";
  if (kind === "health" && r.json) note = r.json.ok ? `Service healthy · RenderKit ${r.json.version ?? ""} · queue ${r.json.queue?.active ?? 0} active / ${r.json.queue?.queued ?? 0} queued` : "Service reports a problem";
  if (kind === "openapi" && r.status === 404) note = "Not deployed on this endpoint yet — the OpenAPI schema ships with the v2 control plane.";
  if (kind === "openapi" && r.json?.paths) note = `${r.json.info?.title ?? "API"} ${r.json.info?.version ?? ""} · ${Object.keys(r.json.paths).length} paths: ${Object.keys(r.json.paths).join(", ")}`;
  return { ...r, label: kind === "health" ? "GET /health" : "GET /openapi.json", note };
}
async function mcpTools(signal) {
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  const post = (body, extra = {}) => http(API.mcp, { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body) }, signal);
  let session = null, note = "";
  try {
    const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "renderkit-gallery", version: "2.0" } } });
    if (init.ok && init.json?.result) {
      session = init.res.headers.get("mcp-session-id"); // only readable if the server exposes it via CORS
      const s = init.json.result;
      note = `Server: ${s.serverInfo?.name ?? "renderkit"} ${s.serverInfo?.version ?? ""} · protocol ${s.protocolVersion ?? "?"}`;
      if (session) note += ` · session ${session.slice(0, 8)}…`;
      await post({ jsonrpc: "2.0", method: "notifications/initialized" }, session ? { "Mcp-Session-Id": session } : {}).catch(() => {});
    } else if (!init.ok) {
      note = `initialize → HTTP ${init.status}; falling back to a stateless tools/list`;
    }
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    note = "initialize failed; falling back to a stateless tools/list";
  }
  const list = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, session ? { "Mcp-Session-Id": session } : {});
  const tools = list.json?.result?.tools;
  if (Array.isArray(tools)) note += `\nTools (${tools.length}): ${tools.map((t) => t.name).join(", ")}`;
  return { ...list, label: "POST /mcp · tools/list", note, json: list.json ?? { notice: "No JSON-RPC body in response", raw: list.text.slice(0, 2000) } };
}
function renderTry(r) {
  const ok = r.ok && !r.json?.error;
  tryStatus.className = `try-status ${ok ? "is-ok" : "is-err"}`;
  tryStatus.textContent = `${r.label} → ${r.status} ${ok ? "OK" : r.statusText || "error"} · ${r.ms} ms`;
  const head = `${r.label}  ·  HTTP ${r.status} ${r.statusText}  ·  ${r.ms} ms${r.ct ? `  ·  ${r.ct.split(";")[0]}` : ""}`;
  const limit = 7000;
  let body;
  try { body = JSON.stringify(r.json ?? JSON.parse(r.text), null, 2); } catch { body = r.text || "(empty body)"; }
  const truncated = body.length > limit;
  if (truncated) body = `${body.slice(0, limit)}\n\n… ${(body.length - limit).toLocaleString()} more characters truncated`;
  tryOut.replaceChildren(h("span.try-meta" + (ok ? ".is-ok" : ".is-err"), { text: head }));
  if (r.note) tryOut.append(document.createTextNode(`// ${r.note}\n`));
  tryOut.append(document.createTextNode(body + "\n"));
  if (truncated || r.label.startsWith("GET")) {
    tryOut.append(h("a", { href: r.res.url || "", target: "_blank", rel: "noopener noreferrer" }, "Open raw response ↗"));
  }
  tryOut.scrollIntoView({ block: "nearest", behavior: mediaPrefs.reduce.matches ? "auto" : "smooth" });
}
function renderFailure(err) {
  tryStatus.className = "try-status is-err";
  tryStatus.textContent = "Request failed — nothing reached the control plane";
  tryOut.replaceChildren(
    h("span.try-meta.is-err", { text: `// ${err?.message || err}` }),
    document.createTextNode("\n\nThe browser could not reach the control plane (CORS, an extension, or an offline network). No job was submitted. The same read-only call from a terminal:\n\n"),
    document.createTextNode(lastCurl),
  );
}

/* ------------------------------------------------------------------ search */
function initSearch() {
  const input = $("#search"), clear = $("#search-clear"), form = $("#search-form");
  const apply = debounce(() => { state.query = input.value; applyQuery(); }, 140);
  input.addEventListener("input", () => { clear.hidden = !input.value; apply(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && input.value) { e.preventDefault(); input.value = ""; state.query = ""; clear.hidden = true; applyQuery(); }
  });
  clear.addEventListener("click", () => { input.value = ""; state.query = ""; clear.hidden = true; applyQuery(); input.focus(); });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    state.query = input.value;
    applyQuery();
    $("#renders").scrollIntoView({ behavior: mediaPrefs.reduce.matches ? "auto" : "smooth", block: "start" });
  });
  $("#sort").addEventListener("change", (e) => { state.sort = e.target.value; applyView(); });
}

/* --------------------------------------------------------------------- boot */
const sentinelObserver = new IntersectionObserver((entries) => {
  if (entries.some((e) => e.isIntersecting)) fill();
}, { rootMargin: "600px 0px" });

let booted = false;
async function init() {
  if (!booted) { // static wiring first, so every button works while the manifest is in flight
    initConnect();
    initSearch();
    sentinelObserver.observe(sentinel);
    // the only geometry JS owns: square rows need --cell = column width, re-set on resize
    new ResizeObserver(() => setCell()).observe(grid);
    showSkeletonGrid();
    booted = true;
  }
  try {
    await loadManifests();
  } catch (err) {
    console.error("[gallery] init failed", err);
    state.error = err;
  }
  renderHero();
  renderFilms();
  renderChips();
  applyView();
  const target = parseHash();
  if (target) openModal(target);
}
init();
