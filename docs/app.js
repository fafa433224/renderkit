/**
 * RenderKit v1 — Zero-Lag GitHub Pages Gallery Runtime
 * - Renders 24 cards initially, then appends 24 per IntersectionObserver sentinel
 * - Enforces <= 60 active <video> elements in the DOM at any time
 * - Every <video> uses preload="none" & muted; plays only while intersecting viewport
 */

const BATCH_SIZE = 24;
const MAX_MOUNTED_VIDEOS = 60;

const gridEl = document.getElementById("grid");
const emptyEl = document.getElementById("empty");
const countEl = document.getElementById("video-count");
const sentinelEl = document.getElementById("sentinel");
const filterButtons = Array.from(document.querySelectorAll(".filter-btn"));

const lightbox = document.getElementById("lightbox");
const lbTitle = document.getElementById("lb-title");
const lbVideo = document.getElementById("lb-video");
const lbClose = document.getElementById("lb-close");

let allVideos = [];
let filteredVideos = [];
let renderedCount = 0;
let activeAspect = "all";

const playObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      const video = entry.target;
      if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
        video.play().catch(() => {});
      } else {
        video.pause();
        video.currentTime = 0;
      }
    }
  },
  { threshold: [0, 0.5, 0.85] }
);

function enforceDomBudget() {
  const cards = Array.from(gridEl.children);
  if (cards.length <= MAX_MOUNTED_VIDEOS) return;
  const excess = cards.length - MAX_MOUNTED_VIDEOS;
  for (let i = 0; i < excess; i++) {
    const oldCard = cards[i];
    const vid = oldCard.querySelector("video");
    if (vid) {
      playObserver.unobserve(vid);
      vid.pause();
      vid.removeAttribute("src");
      vid.load();
    }
    oldCard.remove();
  }
}

function createCard(item) {
  const card = document.createElement("article");
  card.className = "card";

  const mediaWrap = document.createElement("div");
  mediaWrap.className = "media-wrap";
  mediaWrap.style.aspectRatio = item.aspect === "9:16" ? "9 / 16" : item.aspect === "1:1" ? "1 / 1" : "16 / 9";

  const video = document.createElement("video");
  video.preload = "none";
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.src = item.videoUrl;
  mediaWrap.appendChild(video);

  const body = document.createElement("div");
  body.className = "card-body";

  const title = document.createElement("div");
  title.className = "card-title";
  title.textContent = item.title || item.id;

  const meta = document.createElement("div");
  meta.className = "card-meta";
  const dateLabel = item.createdAt ? new Date(item.createdAt).toLocaleDateString() : "";
  meta.textContent = `${item.aspect || "16:9"} · ${item.width || 1280}x${item.height || 720} · ${item.duration || 5}s${dateLabel ? ` · ${dateLabel}` : ""}`;

  body.appendChild(title);
  body.appendChild(meta);
  card.appendChild(mediaWrap);
  card.appendChild(body);

  card.addEventListener("click", () => openLightbox(item));
  playObserver.observe(video);
  return card;
}

function renderNextBatch() {
  if (renderedCount >= filteredVideos.length) return;
  const slice = filteredVideos.slice(renderedCount, renderedCount + BATCH_SIZE);
  const frag = document.createDocumentFragment();
  for (const item of slice) {
    frag.appendChild(createCard(item));
  }
  gridEl.appendChild(frag);
  renderedCount += slice.length;
  enforceDomBudget();
}

function applyFilter(aspect) {
  activeAspect = aspect;
  filterButtons.forEach((btn) => btn.classList.toggle("active", btn.dataset.aspect === aspect));
  filteredVideos = aspect === "all" ? allVideos : allVideos.filter((v) => v.aspect === aspect);

  Array.from(gridEl.querySelectorAll("video")).forEach((vid) => {
    playObserver.unobserve(vid);
    vid.pause();
  });
  gridEl.innerHTML = "";
  renderedCount = 0;

  countEl.textContent = `${filteredVideos.length} render${filteredVideos.length === 1 ? "" : "s"}`;
  emptyEl.hidden = filteredVideos.length > 0;
  renderNextBatch();
}

function openLightbox(item) {
  lbTitle.textContent = item.title || item.id;
  lbVideo.src = item.videoUrl;
  lightbox.classList.add("open");
  lbVideo.play().catch(() => {});
}

function closeLightbox() {
  lightbox.classList.remove("open");
  lbVideo.pause();
  lbVideo.removeAttribute("src");
  lbVideo.load();
}

lbClose.addEventListener("click", closeLightbox);
lightbox.addEventListener("click", (e) => {
  if (e.target === lightbox) closeLightbox();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeLightbox();
});

filterButtons.forEach((btn) => {
  btn.addEventListener("click", () => applyFilter(btn.dataset.aspect || "all"));
});

const sentinelObserver = new IntersectionObserver((entries) => {
  if (entries.some((e) => e.isIntersecting)) {
    renderNextBatch();
  }
});
sentinelObserver.observe(sentinelEl);

async function init() {
  try {
    const res = await fetch("./videos.json", { cache: "no-store" });
    const data = await res.json();
    allVideos = Array.isArray(data) ? data : [];
  } catch {
    allVideos = [];
  }
  applyFilter(activeAspect);
}

init();
