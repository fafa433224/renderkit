/**
 * RenderKit v2 — captions: cue list (for stats/overlay) + burned-in DOM overlay.
 *
 *   buildCaptions(vo, maxChars, duration) -> [{start,end,text,words:[[s,e,"word"],...]}]
 *   captionLayer(track, caps)             -> { css, html } overlay (window.__RK_CAPTIONS__.update(time))
 *
 * The overlay is a pure function of time (no CSS transitions / animations): __SEEK__ calls
 * window.__RK_CAPTIONS__.update(time) after renderFrame so DOM text stays crisp and seekable.
 */
const CHARS_PER_SEC = 14; // speech rule of thumb (validator uses the same figure)
const MIN_CUE = 0.45;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const round3 = (v) => Math.round(Number(v) * 1000) / 1000;

const SENTENCE_END = /[.!?。！？…]["')\]]?$/;
const CLAUSE_END = /[,;:—–-。，、]["')\]]?$/;

/** Weight of a word for intra-segment timing (longer words + trailing pauses take longer). */
function wordWeight(w) {
  let k = Math.max(1, w.length) + 0.25;
  if (SENTENCE_END.test(w)) k += 1.4;
  else if (CLAUSE_END.test(w)) k += 0.5;
  return k;
}

function splitWords(text) {
  return String(text || "").split(/\s+/).filter(Boolean);
}

/** Estimated speech duration (s) of a text (~14 chars/s incl. pauses). */
function estDur(text) {
  const words = splitWords(text);
  const k = words.reduce((s, w) => s + wordWeight(w), 0) || 1;
  return k / (CHARS_PER_SEC + 2);
}

/** Words of a segment with [start,end] times (measured segment duration, or estimated). */
function timedWords(text, start, dur) {
  const words = splitWords(text);
  const total = words.reduce((s, w) => s + wordWeight(w), 0) || 1;
  const out = [];
  let acc = 0;
  for (const w of words) {
    const a = (acc / total) * dur;
    acc += wordWeight(w);
    const b = (acc / total) * dur;
    out.push([round3(start + a), round3(start + b), w]);
  }
  return out;
}

function cleanText(t) {
  return String(t || "").replace(/\s+/g, " ").trim();
}

/**
 * Build the caption cue list from voiceover timing.
 * vo = { segments: [{ time, dur|duration|end, text }] } (TTS timing), or { text, leadIn, gap }
 * (timing estimated), or null → [].
 */
export function buildCaptions(vo, maxChars = 42, duration = 0) {
  if (!vo || typeof vo !== "object") return [];
  const maxC = clamp(Math.round(maxChars || 42), 16, 80);
  let segs;
  if (Array.isArray(vo.segments) && vo.segments.length) {
    segs = vo.segments
      .map((s) => {
        const text = cleanText(s.text ?? s.t ?? "");
        const start = Math.max(0, +s.time || +s.start || 0);
        const dur = Math.max(0.2, +s.dur || +s.duration || (+s.end ? +s.end - start : 0) || estDur(text));
        return { text, start: round3(start), dur: round3(dur) };
      })
      .filter((s) => s.text)
      .sort((a, b) => a.start - b.start);
  } else if (vo.text && typeof vo.text === "string") {
    // No measured timing: estimate sentence by sentence from leadIn using ~14 chars/s.
    const leadIn = +vo.leadIn || 0;
    const gap = Number.isFinite(+vo.gap) ? +vo.gap : 0.25;
    const sentences = cleanText(vo.text).match(/[^.!?。！？]+[.!?。！？]*["')\]]*|[^.!?。！？]+$/g) || [];
    segs = [];
    let t = leadIn;
    for (const raw of sentences) {
      const text = cleanText(raw);
      if (!text) continue;
      const d = estDur(text);
      segs.push({ text, start: round3(t), dur: round3(d) });
      t += d + gap;
    }
  } else return [];
  if (duration > 0) segs = segs.filter((s) => s.start < duration);
  if (!segs.length) return [];

  const cues = [];
  for (const seg of segs) {
    const words = timedWords(seg.text, seg.start, seg.dur);
    const n = words.length;
    if (!n) continue;
    // Balanced chunking (DP): minimise slack, prefer breaks after sentence / clause punctuation.
    const len = new Array(n + 1).fill(0);
    for (let i = 0; i < n; i++) len[i + 1] = len[i] + (i ? 1 : 0) + words[i][2].length;
    const cost = (i, j) => {
      const L = len[j] - len[i] + (j - i - 1);
      if (L > maxC) return Infinity;
      let c = (maxC - L) * (maxC - L);
      if (j < n) c += SENTENCE_END.test(words[j - 1][2]) ? 0 : CLAUSE_END.test(words[j - 1][2]) ? 60 : 260;
      return c;
    };
    const dp = new Array(n + 1).fill(Infinity), from = new Array(n + 1).fill(0);
    dp[0] = 0;
    for (let j = 1; j <= n; j++) for (let i = 0; i < j; i++) {
      const c = dp[i] + cost(i, j);
      if (c < dp[j]) { dp[j] = c; from[j] = i; }
    }
    const bounds = [];
    for (let j = n; j > 0; j = from[j]) bounds.push(j);
    bounds.push(0);
    for (let k = bounds.length - 2; k >= 0; k--) {
      const i = bounds[k + 1], j = bounds[k];
      cues.push({ start: words[i][0], end: words[j - 1][1], text: words.slice(i, j).map((w) => w[2]).join(" "), words: words.slice(i, j) });
    }
  }

  // Merge flashes, bridge tiny gaps, hold short cues a little longer.
  const merged = [];
  for (const c of cues) {
    const prev = merged[merged.length - 1];
    if (prev && (prev.end - prev.start < MIN_CUE || c.end - c.start < 0.3) && prev.text.length + 1 + c.text.length <= maxC && c.start - prev.end < 0.6) {
      prev.text += " " + c.text;
      prev.words = prev.words.concat(c.words);
      prev.end = c.end;
      continue;
    }
    merged.push(c);
  }
  const out = [];
  for (let i = 0; i < merged.length; i++) {
    const c = merged[i];
    const next = merged[i + 1];
    const gap = next ? next.start - c.end : Infinity;
    let end = gap < 0.2 ? c.end + Math.max(0, gap - 0.04) : c.end + 0.18;
    if (end - c.start < MIN_CUE && (!next || next.start - c.start >= MIN_CUE)) end = c.start + MIN_CUE;
    if (duration > 0) end = Math.min(end, duration);
    if (end > c.start) out.push({ start: round3(c.start), end: round3(end), text: c.text, words: c.words });
  }
  return out;
}

const STYLE_DEFAULTS = { style: "auto", position: "bottom", scale: 1, maxChars: 42, align: "center" };

/** Resolve "auto" → boxed for portrait (9:16 / 4:5), minimal otherwise. */
export function resolveCaptionStyle(caps = {}) {
  const c = { ...STYLE_DEFAULTS, ...caps };
  let style = c.style;
  if (style === "auto") {
    const portrait = c.aspect ? c.aspect === "9:16" || c.aspect === "4:5" : (+c.height || 0) > (+c.width || 0);
    style = portrait ? "boxed" : "minimal";
  }
  return { ...c, style };
}

/** Geometry of the caption block (fractions of height) per position + orientation. */
export function captionGeometry(position, portrait) {
  if (position === "top") return { anchor: "top", offset: portrait ? 0.1 : 0.055, maxWidth: portrait ? 0.8 : 0.84 };
  if (position === "center") return { anchor: "center", offset: 0, maxWidth: portrait ? 0.8 : 0.7 };
  // bottom = above the platform-UI zone (9:16 bottom 18%)
  return { anchor: "bottom", offset: portrait ? 0.2 : 0.06, maxWidth: portrait ? 0.8 : 0.84 };
}

/** Relative luminance of a #rrggbb colour (0..1). */
export function luminance(hex) {
  const n = parseInt(String(hex || "").replace("#", ""), 16);
  if (!Number.isFinite(n)) return 0;
  const lin = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

function cssEsc(s) {
  return String(s).replace(/[<>{}\\]/g, "");
}

/**
 * Overlay for a caption track.
 * caps = spec.captions + optional { aspect, width, height, accent, bg } (bg/accent from the palette).
 * Returns { css, html } to inject above the scene layer (inline styles, no network).
 */
export function captionLayer(track, caps = {}) {
  if (!Array.isArray(track) || !track.length) return { css: "", html: "" };
  const c = resolveCaptionStyle(caps);
  const W = +c.width || 1280;
  const H = +c.height || 720;
  const portrait = c.aspect ? c.aspect === "9:16" || c.aspect === "4:5" : H > W;
  const light = c.bg ? luminance(c.bg) > 0.5 : false;
  const scale = clamp(+c.scale || 1, 0.5, 2.5);
  const geo = captionGeometry(c.position, portrait);
  const style = c.style;
  const accent = cssEsc(c.accent || "#ffd166");
  const ink = light ? "#141018" : "#ffffff";

  // Typography: larger in portrait (mobile viewing), scaled by caps.scale.
  const basePx = (portrait ? 0.034 : 0.046) * H * scale;
  const maxWidth = Math.round(W * geo.maxWidth);
  const left = Math.round((W - maxWidth) / 2);
  const boxBg = light ? "rgba(255,255,255,.82)" : "rgba(8,8,16,.68)";
  const softShadow = light ? "0 1px 2px rgba(255,255,255,.75)" : "0 1px 2px rgba(0,0,0,.65), 0 0 16px rgba(0,0,0,.4)";

  const css = `
#rk-cap-wrap{position:absolute;left:${left}px;width:${maxWidth}px;z-index:60;pointer-events:none;display:flex;flex-direction:column;align-items:stretch;gap:${(0.3 * basePx).toFixed(1)}px;
  font-family:'Plus Jakarta Sans','Bricolage Grotesque',system-ui,sans-serif;font-weight:700;font-size:${basePx.toFixed(1)}px;line-height:1.26;color:${ink};
  text-align:${c.align === "left" ? "left" : c.align === "right" ? "right" : "center"};-webkit-font-smoothing:antialiased}
#rk-cap-wrap[data-anchor="bottom"]{bottom:${Math.round(H * (geo.offset + 0.02))}px}
#rk-cap-wrap[data-anchor="top"]{top:${Math.round(H * (geo.offset + 0.02))}px}
#rk-cap-wrap[data-anchor="center"]{top:50%;transform:translateY(-50%)}
.rk-cap{display:none;box-sizing:border-box;white-space:pre-wrap;overflow-wrap:break-word;padding:${(0.14 * basePx).toFixed(1)}px ${(0.2 * basePx).toFixed(1)}px;margin:0;text-shadow:${softShadow}}
.rk-cap.rk-on{display:block}
${style === "boxed" ? `.rk-cap{background:${boxBg};border-radius:${(0.3 * basePx).toFixed(1)}px;padding:${(0.34 * basePx).toFixed(1)}px ${(0.62 * basePx).toFixed(1)}px;text-shadow:${light ? "none" : "0 1px 2px rgba(0,0,0,.5)"}}` : ""}
${style === "karaoke" ? `.rk-cap{background:${boxBg};border-radius:${(0.3 * basePx).toFixed(1)}px;padding:${(0.34 * basePx).toFixed(1)}px ${(0.62 * basePx).toFixed(1)}px;text-shadow:${light ? "none" : "0 1px 2px rgba(0,0,0,.5)"}}
.rk-w{color:${light ? "rgba(20,16,24,.5)" : "rgba(255,255,255,.5)"}}
.rk-w.rk-done{color:${ink}}
.rk-w.rk-now{color:${light ? "#141018" : accent};font-weight:800}` : ""}
${style === "caption" ? `.rk-cap{background:${light ? "rgba(255,255,255,.85)" : "rgba(0,0,0,.78)"};font-weight:800;padding:${(0.22 * basePx).toFixed(1)}px ${(0.45 * basePx).toFixed(1)}px;margin:0 ${(0.08 * maxWidth).toFixed(0)}px;text-shadow:${light ? "none" : "-1px -1px 0 #000,1px -1px 0 #000,-1px 1px 0 #000,1px 1px 0 #000,0 2px 0 #000,0 -2px 0 #000,2px 0 0 #000,-2px 0 0 #000"}}` : ""}
${style === "lower-third" ? `.rk-cap-l{background:${boxBg};padding:${(0.42 * basePx).toFixed(1)}px ${(0.7 * basePx).toFixed(1)}px ${(0.42 * basePx).toFixed(1)}px ${(0.9 * basePx).toFixed(1)}px;border-left:${Math.max(4, Math.round(0.16 * basePx))}px solid ${accent};text-shadow:${light ? "none" : "0 1px 2px rgba(0,0,0,.5)"}}` : ""}
`;
  const cues = track.map((q) => ({ s: round3(q.start), e: round3(q.end), t: String(q.text || ""), w: Array.isArray(q.words) && q.words.length ? q.words : null }));
  const html = `<div id="rk-cap-wrap" data-anchor="${geo.anchor}"></div>
<script>(function () {
  var CUES = ${JSON.stringify(cues).replace(/</g, "\\u003c")};
  var STYLE = ${JSON.stringify(style)};
  var wrap = document.getElementById("rk-cap-wrap");
  var els = new Array(CUES.length);
  var shown = [];
  function ensure(i) {
    if (els[i]) return els[i];
    var q = CUES[i], d = document.createElement("div");
    d.className = "rk-cap" + (STYLE === "lower-third" ? " rk-cap-l" : "");
    if (q.w && STYLE === "karaoke") {
      for (var k = 0; k < q.w.length; k++) { var sp = document.createElement("span"); sp.className = "rk-w"; sp.textContent = (k ? " " : "") + q.w[k][2]; d.appendChild(sp); }
    } else d.textContent = q.t;
    els[i] = { el: d, words: q.w && STYLE === "karaoke" ? d.children : null, active: -1 };
    return els[i];
  }
  function place(i, e) {
    var ref = null;
    for (var s = 0; s < shown.length; s++) if (shown[s] > i) { ref = els[shown[s]].el; break; }
    wrap.insertBefore(e.el, ref);
  }
  function hideAll() {
    for (var s = 0; s < shown.length; s++) els[shown[s]].el.className = els[shown[s]].el.className.replace(" rk-on", "");
    shown = [];
  }
  window.__RK_CAPTIONS__ = {
    style: STYLE,
    update: function (time) {
      if (!(time > 0)) { if (shown.length) hideAll(); return; } // frame 0 is never covered
      var lo = 0, hi = CUES.length;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (CUES[mid].s <= time) lo = mid + 1; else hi = mid; }
      var keep = [];
      for (var j = Math.max(0, lo - 2); j < CUES.length && CUES[j].s <= time + 1e-6; j++) if (CUES[j].e > time + 1e-6 && keep.length < 2) keep.push(j);
      for (var s2 = shown.length - 1; s2 >= 0; s2--) if (keep.indexOf(shown[s2]) < 0) { els[shown[s2]].el.className = els[shown[s2]].el.className.replace(" rk-on", ""); shown.splice(s2, 1); }
      for (var k = 0; k < keep.length; k++) {
        var i = keep[k], e = ensure(i);
        if (shown.indexOf(i) < 0) { place(i, e); shown.push(i); shown.sort(function (a, b) { return a - b; }); }
        if (e.el.className.indexOf("rk-on") < 0) e.el.className += " rk-on";
        if (e.words) {
          var w = CUES[i].w, n = 0;
          for (var p = 0; p < w.length; p++) if (w[p][1] <= time + 1e-6) n = p + 1;
          if (n !== e.active) {
            e.active = n;
            for (var z = 0; z < e.words.length; z++) e.words[z].className = z < n ? "rk-w rk-done" : z === n ? "rk-w rk-now" : "rk-w";
          }
        }
      }
    }
  };
})();
</script>`;
  return { css, html };
}

export default { buildCaptions, captionLayer, resolveCaptionStyle, captionGeometry, luminance };
