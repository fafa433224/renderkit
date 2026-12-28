/* Audio-reactive scenes (bars are simulated from bpm + SFX timing): waveform, spectrum-ring, radial-tunnel. */
import { TAU, clamp, num, pick, withAlpha, type Frame, type PreviewInput, type SceneRenderer } from "../engine";

const BANDS = 72;
/** Simulated spectrum (0..1) per band from the frame's pulses. */
function spectrum(I: PreviewInput, f: Frame, smooth: number, cur: Float32Array): Float32Array {
  const t = f.t;
  for (let i = 0; i < BANDS; i++) {
    const pos = i / (BANDS - 1);
    const wob = 0.5 + 0.5 * Math.sin(t * (2 + i * 0.35) + i * 1.7) * Math.cos(t * (1.1 + i * 0.12));
    let e = 0.08 + 0.22 * wob;
    if (!I.audio.muted) {
      e += f.bass * 1.2 * Math.exp(-pos * 7) * (0.6 + 0.4 * wob);
      e += f.mid * 0.9 * Math.exp(-(((pos - 0.42) / 0.22) ** 2)) * (0.5 + 0.5 * wob);
      e += f.high * 0.8 * Math.exp(-(((pos - 0.8) / 0.18) ** 2)) * (0.4 + 0.6 * wob);
      e += f.sfx * 0.5 * (0.3 + 0.7 * wob);
    }
    cur[i] = cur[i] + (clamp(e, 0, 1) - cur[i]) * (1 - smooth * 0.92);
  }
  return cur;
}
let cur = new Float32Array(BANDS).fill(0.1);
let hist: Float32Array[] = [];

export const waveform: SceneRenderer = {
  dispose() { cur = new Float32Array(BANDS).fill(0.1); hist = []; },
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const style = pick(p.style, ["bars", "line", "mirror", "dots", "mirrored-line", "fill"] as const, "bars");
    const smooth = clamp(num(p.smooth, 0.6), 0, 1);
    const history = clamp(Math.round(num(p.history, 96)), 16, 240);
    const P = I.palette.colors;
    ctx.fillStyle = withAlpha(I.bg, style.includes("line") ? 0.35 : 1);
    ctx.fillRect(0, 0, w, h);
    const spec = spectrum(I, f, smooth, cur);
    const bw = w / BANDS;
    const lineMode = style === "line" || style === "mirrored-line";
    if (lineMode) {
      hist.push(new Float32Array(spec));
      if (hist.length > history) hist.shift();
      const dx = (w * 0.5) / history;
      hist.forEach((row, k) => {
        const alpha = 0.06 + 0.5 * (k / history);
        ctx.strokeStyle = withAlpha(P[0], alpha);
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 0; i < BANDS; i++) {
          const x = w * 0.5 + (k - history / 2) * dx * 2, y = h / 2 - row[i] * h * 0.36;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        if (style === "mirrored-line") { for (let i = BANDS - 1; i >= 0; i--) ctx.lineTo(w * 0.5 + (k - history / 2) * dx * 2, h / 2 + row[i] * h * 0.36); }
        ctx.stroke();
      });
    }
    switch (style) {
      case "bars":
      case "mirror": {
        const mirror = style === "mirror";
        for (let i = 0; i < BANDS; i++) {
          const v = spec[i];
          const bh = Math.max(2, v * h * (mirror ? 0.4 : 0.7));
          const x = i * bw + bw * 0.18, bwid = bw * 0.64;
          const g = ctx.createLinearGradient(0, mirror ? h / 2 - bh : h - bh, 0, mirror ? h / 2 + bh : h);
          g.addColorStop(0, P[0]); g.addColorStop(1, withAlpha(P[2] || P[0], 0.5));
          ctx.fillStyle = g;
          if (mirror) ctx.fillRect(x, h / 2 - bh, bwid, bh * 2); else ctx.fillRect(x, h - bh, bwid, bh);
        }
        break;
      }
      case "dots": {
        ctx.fillStyle = P[0];
        for (let i = 0; i < BANDS; i++) { const v = spec[i]; ctx.beginPath(); ctx.arc(i * bw + bw / 2, h - v * h * 0.7, bw * 0.28, 0, TAU); ctx.fill(); }
        break;
      }
      case "fill":
      case "line":
      case "mirrored-line": {
        ctx.beginPath();
        for (let i = 0; i < BANDS; i++) { const x = i * bw + bw / 2, y = h * 0.5 - spec[i] * h * 0.36; if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); }
        if (style === "mirrored-line") { for (let i = BANDS - 1; i >= 0; i--) ctx.lineTo(i * bw + bw / 2, h * 0.5 + spec[i] * h * 0.36); ctx.closePath(); ctx.fillStyle = withAlpha(P[0], 0.25); ctx.fill(); }
        if (style === "fill") { ctx.lineTo(w, h * 0.5); ctx.lineTo(0, h * 0.5); ctx.closePath(); ctx.fillStyle = withAlpha(P[0], 0.35); ctx.fill(); }
        ctx.strokeStyle = P[0]; ctx.lineWidth = Math.max(1.5, h * 0.004); ctx.stroke();
        break;
      }
    }
    // centre line
    if (!lineMode) { ctx.fillStyle = withAlpha(I.ink, 0.12); ctx.fillRect(0, style === "mirror" ? h / 2 : h - 1, w, 1); }
  },
};

export const spectrumRing: SceneRenderer = {
  dispose() { cur = new Float32Array(BANDS).fill(0.1); },
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const bands = clamp(Math.round(num(p.bands, 96)), 24, 240);
    const radius = clamp(num(p.radius, 0.32), 0.1, 0.6);
    const mirror = p.mirror !== false;
    const P = I.palette.colors;
    ctx.fillStyle = withAlpha(I.bg, 0.45);
    ctx.fillRect(0, 0, w, h);
    const spec = spectrum(I, f, 0.5, cur);
    const cx = w / 2, cy = h / 2, m = Math.min(w, h), r = m * radius * (1 + 0.03 * f.beat);
    ctx.lineCap = "round";
    for (let i = 0; i < bands; i++) {
      const v = spec[Math.floor((i / bands) * BANDS)];
      const len = m * 0.02 + v * m * 0.2;
      const angs = mirror ? [(-i / bands) * TAU + Math.PI / 2, (i / bands) * TAU + Math.PI / 2] : [(i / bands) * TAU - Math.PI / 2];
      for (const a of angs) {
        ctx.strokeStyle = withAlpha(i % 9 === 0 ? P[1] : P[0], 0.5 + 0.5 * v);
        ctx.lineWidth = Math.max(1.5, (TAU * r) / bands * 0.55);
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
        ctx.lineTo(cx + Math.cos(a) * (r + len), cy + Math.sin(a) * (r + len));
        ctx.stroke();
      }
    }
    ctx.strokeStyle = withAlpha(P[1], 0.25); ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.stroke();
    const title = I.text.headline.trim() || I.text.lines[0]?.trim() || "";
    if (title) {
      ctx.font = `800 ${Math.round(m * 0.06)}px "Bricolage Grotesque", system-ui, sans-serif`;
      ctx.fillStyle = I.ink; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(title.toUpperCase(), cx, cy);
    }
  },
};

export const radialTunnel: SceneRenderer = {
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const sides = clamp(Math.round(num(p.shape, 0)), 0, 10);
    const rings = clamp(Math.round(num(p.rings, 24)), 6, 80);
    const rays = clamp(Math.round(num(p.rays, 18)), 0, 72);
    const P = I.palette.colors;
    ctx.fillStyle = withAlpha(I.bg, 0.3);
    ctx.fillRect(0, 0, w, h);
    const cx = w / 2, cy = h / 2, m = Math.max(w, h) * 0.75;
    const t = f.t * 0.5 * (1 + 0.8 * f.beat);
    ctx.lineJoin = "round";
    // rays
    for (let i = 0; i < rays; i++) {
      const a = (i / rays) * TAU + f.t * 0.05;
      ctx.strokeStyle = withAlpha(P[i % 3 === 0 ? 1 : 0], 0.08 + 0.08 * f.beat);
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(a) * m, cy + Math.sin(a) * m); ctx.stroke();
    }
    for (let i = rings; i >= 0; i--) {
      const z = ((i / rings) + fract(t)) % 1; // 0 far → 1 near
      if (z < 0.03) continue;
      const r = m * z * z + 2;
      const depth = 1 - z;
      ctx.strokeStyle = withAlpha(P[i % P.length], 0.08 + 0.7 * (1 - depth * depth));
      ctx.lineWidth = 1 + z * 3.5;
      ctx.beginPath();
      if (sides === 0) ctx.arc(cx, cy, r, 0, TAU);
      else for (let s = 0; s <= sides; s++) { const a = (s / sides) * TAU + Math.PI / 2 + f.t * 0.1 * (z > 0.5 ? 1 : -1); const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r; if (s === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); }
      ctx.stroke();
    }
    // core glow
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, m * 0.12);
    g.addColorStop(0, withAlpha(P[0], 0.5 + 0.5 * f.beat)); g.addColorStop(1, withAlpha(P[0], 0));
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, m * 0.12, 0, TAU); ctx.fill();
  },
};
function fract(x: number) { return x - Math.floor(x); }
