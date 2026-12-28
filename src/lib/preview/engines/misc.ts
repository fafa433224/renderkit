/* Misc scenes: sunset-drive, data-story, generic fallback. */
import { TAU, clamp, easeOutCubic, fbm, font, num, pick, withAlpha, wrapText, type Frame, type PreviewInput, type SceneRenderer } from "../engine";

// ---------------------------------------------------------------- sunset-drive
export const sunsetDrive: SceneRenderer = {
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const sun = clamp(num(p.sun, 0.35), 0, 1);
    const grid = clamp(num(p.grid, 1), 0.1, 3);
    const stripes = clamp(num(p.stripes, 0.5), 0, 1);
    const P = I.palette.colors;
    const hy = h * 0.62;
    // sky
    const sky = ctx.createLinearGradient(0, 0, 0, hy);
    sky.addColorStop(0, I.bg); sky.addColorStop(0.55, withAlpha(P[2] || P[0], 0.35)); sky.addColorStop(1, withAlpha(P[1], 0.8));
    ctx.fillStyle = sky; ctx.fillRect(0, 0, w, hy + 1);
    // sun with stripes
    const cx = w / 2, cy = hy - sun * h * 0.5, r = h * 0.2;
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.clip();
    const sg = ctx.createLinearGradient(0, cy - r, 0, cy + r);
    sg.addColorStop(0, P[1]); sg.addColorStop(1, P[0]);
    ctx.fillStyle = sg; ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    ctx.fillStyle = I.bg;
    const bands = 9;
    for (let i = 0; i < bands; i++) {
      const yy = cy + (i / bands) * r * 1.05 - r * 0.08 * stripes * Math.sin(f.t * 2 + i);
      const gap = r * 0.02 + stripes * r * 0.08 * (i / bands);
      ctx.fillRect(cx - r, yy, r * 2, gap);
    }
    ctx.restore();
    // glow
    const g = ctx.createRadialGradient(cx, cy, r, cx, cy, r * 2.4);
    g.addColorStop(0, withAlpha(P[1], 0.25)); g.addColorStop(1, withAlpha(P[1], 0));
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, hy);
    // mountains
    for (let l = 0; l < 2; l++) {
      ctx.beginPath(); ctx.moveTo(0, hy);
      for (let i = 0; i <= 64; i++) { const x = (i / 64) * w; const v = fbm((i / 64) * 3 + l * 5 + 0.02 * f.t * (l + 1), l * 2, I.seed + 8, 3); ctx.lineTo(x, hy - (0.04 + v * 0.14 * (1 - l * 0.4)) * h); }
      ctx.lineTo(w, hy); ctx.closePath();
      ctx.fillStyle = l === 0 ? withAlpha(P[2] || P[0], 0.55) : "#09090b";
      ctx.fill();
    }
    // ground + perspective grid
    ctx.fillStyle = "#09090b"; ctx.fillRect(0, hy, w, h - hy);
    ctx.strokeStyle = withAlpha(P[0], 0.8); ctx.lineWidth = 1.2;
    for (let k = -14; k <= 14; k++) { ctx.beginPath(); ctx.moveTo(cx, hy); ctx.lineTo(cx + k * w * 0.14, h * 1.02); ctx.stroke(); }
    const rows = 14;
    const scroll = (f.t * 0.6 * grid * (1 + 0.6 * f.beat)) % 1;
    for (let i = 0; i < rows; i++) {
      const z = ((i + scroll) / rows) % 1;
      const y = hy + (h - hy) * z * z;
      ctx.strokeStyle = withAlpha(P[0], 0.15 + 0.7 * z);
      ctx.lineWidth = 1 + z * 2;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
    ctx.fillStyle = withAlpha(P[1], 0.9); ctx.fillRect(0, hy - 1, w, 2);
  },
};

// ---------------------------------------------------------------- data-story
interface Bar { label: string; value: number }
function dataOf(p: Record<string, unknown>) {
  const d = (p.data && typeof p.data === "object" ? p.data : {}) as Record<string, unknown>;
  const arr = (k: string): Bar[] => (Array.isArray(d[k]) ? (d[k] as unknown[]).map((x) => { const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>; return { label: String(o.label ?? ""), value: Number(o.value) || 0 }; }) : []);
  const stat = (d.stat && typeof d.stat === "object" ? d.stat : {}) as Record<string, unknown>;
  return { bars: arr("bars"), line: arr("line"), donut: arr("donut"), stat: { value: Number(stat.value) || 0, label: String(stat.label ?? ""), prefix: String(stat.prefix ?? ""), suffix: String(stat.suffix ?? ""), decimals: Number(stat.decimals) || 0 } };
}
const FALLBACK = { bars: [{ label: "Scenes", value: 21 }, { label: "SFX", value: 89 }, { label: "Styles", value: 15 }, { label: "Voices", value: 12 }], line: [], donut: [], stat: { value: 0, label: "", prefix: "", suffix: "", decimals: 0 } };
export const dataStory: SceneRenderer = {
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const mode = pick(p.mode, ["bars", "line", "donut", "stat", "combo"] as const, "bars");
    const labels = p.labels !== false;
    const animate = pick(p.animate, ["grow", "rise", "sweep", "count"] as const, "grow");
    const D = dataOf(p);
    const P = I.palette.colors;
    ctx.fillStyle = I.bg; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = withAlpha(P[0], 0.05); ctx.fillRect(0, 0, w, h * 0.14);
    const title = I.text.headline.trim() || I.text.lines[0]?.trim() || "";
    ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    if (title) { ctx.font = font("Bricolage Grotesque", 700, h * 0.06); ctx.fillStyle = I.ink; ctx.fillText(title, w * 0.06, h * 0.095); }
    const prog = clamp(f.t / Math.max(0.4, I.duration * 0.6), 0, 1);
    const ease = animate === "rise" ? easeOutCubic(prog) : prog;
    const drawBars = (bars: Bar[], x0: number, y0: number, bw: number, bh: number) => {
      if (!bars.length) return;
      const max = Math.max(1, ...bars.map((b) => b.value));
      const gap = bw * 0.02, wid = (bw - gap * (bars.length - 1)) / bars.length;
      bars.forEach((b, i) => {
        const k = animate === "sweep" ? clamp(prog * bars.length - i, 0, 1) : easeOutCubic(clamp((prog - i * 0.08) / 0.7, 0, 1));
        const hh = bh * (b.value / max) * (animate === "count" ? 1 : k);
        const x = x0 + i * (wid + gap), y = y0 + bh - hh;
        const g = ctx.createLinearGradient(0, y, 0, y0 + bh);
        g.addColorStop(0, P[i % P.length]); g.addColorStop(1, withAlpha(P[i % P.length], 0.35));
        ctx.fillStyle = g;
        const rad = wid * 0.15;
        roundRect(ctx, x, y, wid, hh, rad); ctx.fill();
        if (labels) {
          ctx.font = font("JetBrains Mono", 600, Math.max(8, h * 0.024)); ctx.fillStyle = I.ink; ctx.textAlign = "center";
          ctx.fillText(fmt(b.value * (animate === "count" ? ease : k), b.value), x + wid / 2, y - h * 0.012);
          ctx.font = font("Plus Jakarta Sans", 600, Math.max(8, h * 0.022)); ctx.fillStyle = withAlpha(I.ink, 0.7);
          ctx.fillText(b.label, x + wid / 2, y0 + bh + h * 0.035);
          ctx.textAlign = "left";
        }
      });
    };
    const drawLine = (pts: Bar[], x0: number, y0: number, bw: number, bh: number) => {
      if (pts.length < 2) return;
      const max = Math.max(1, ...pts.map((b) => b.value));
      const xy = pts.map((b, i) => [x0 + (i / (pts.length - 1)) * bw, y0 + bh - (b.value / max) * bh] as const);
      ctx.strokeStyle = P[0]; ctx.lineWidth = Math.max(2, h * 0.006); ctx.lineJoin = "round";
      ctx.beginPath();
      const n = animate === "sweep" ? Math.max(2, Math.ceil(xy.length * ease)) : xy.length;
      for (let i = 0; i < n; i++) { if (i === 0) ctx.moveTo(xy[i][0], xy[i][1]); else ctx.lineTo(xy[i][0], xy[i][1]); }
      ctx.stroke();
      ctx.fillStyle = P[0];
      for (let i = 0; i < n; i++) { ctx.beginPath(); ctx.arc(xy[i][0], xy[i][1], Math.max(2, h * 0.007), 0, TAU); ctx.fill(); }
      if (labels) {
        ctx.font = font("JetBrains Mono", 600, Math.max(8, h * 0.02)); ctx.fillStyle = withAlpha(I.ink, 0.65); ctx.textAlign = "center";
        xy.forEach(([x, y], i) => ctx.fillText(pts[i].label, x, y0 + bh + h * 0.035));
        ctx.textAlign = "left";
      }
    };
    const area = (y0: number, hh: number) => ({ x0: w * 0.06, y0: h * y0, bw: w * 0.88, bh: h * hh });
    switch (mode) {
      case "line": { const a = area(0.2, 0.65); drawLine(D.line.length ? D.line : FALLBACK.bars, a.x0, a.y0, a.bw, a.bh); break; }
      case "stat": {
        const s = D.stat.value ? D.stat : { value: 89, label: "synthesized sound effects", prefix: "", suffix: "", decimals: 0 };
        const v = (s.value * (animate === "grow" || animate === "rise" ? ease : animate === "count" ? easeOutCubic(prog) : prog));
        ctx.textAlign = "left";
        ctx.font = font("Bricolage Grotesque", 800, h * 0.22); ctx.fillStyle = I.ink;
        ctx.fillText(`${s.prefix}${v.toFixed(s.decimals)}${s.suffix}`, w * 0.08, h * 0.55);
        ctx.font = font("Plus Jakarta Sans", 500, h * 0.04); ctx.fillStyle = withAlpha(I.ink, 0.7);
        ctx.fillText(s.label, w * 0.08, h * 0.65);
        ctx.fillStyle = P[0]; ctx.fillRect(w * 0.08, h * 0.6, w * 0.3 * ease, Math.max(2, h * 0.008));
        break;
      }
      case "donut": {
        const pts = D.donut.length ? D.donut : FALLBACK.bars;
        const total = pts.reduce((n, b) => n + b.value, 0) || 1;
        const cx = w / 2, cy = h * 0.58, r = Math.min(w, h) * 0.3, th = r * 0.28;
        let a = -Math.PI / 2 + (animate === "sweep" ? 0 : 0);
        const sweep = animate === "sweep" ? ease : 1;
        pts.forEach((b, i) => {
          const span = (b.value / total) * TAU * (animate === "grow" || animate === "rise" ? ease : 1) * sweep;
          ctx.strokeStyle = P[i % P.length]; ctx.lineWidth = th; ctx.lineCap = "butt";
          ctx.beginPath(); ctx.arc(cx, cy, r - th / 2, a, a + span); ctx.stroke();
          a += span;
        });
        if (labels) { ctx.textAlign = "center"; ctx.font = font("JetBrains Mono", 600, h * 0.024); ctx.fillStyle = I.ink; ctx.fillText(String(pts.length), cx, cy + h * 0.01); }
        break;
      }
      case "combo": { drawBars(D.bars.length ? D.bars : FALLBACK.bars, w * 0.06, h * 0.16, w * 0.5, h * 0.68); drawLine(D.line.length ? D.line : FALLBACK.bars, w * 0.58, h * 0.16, w * 0.36, h * 0.68); break; }
      default: drawBars(D.bars.length ? D.bars : FALLBACK.bars, w * 0.06, h * (title ? 0.2 : 0.14), w * 0.88, h * (title ? 0.62 : 0.68));
    }
  },
};
function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rr, y); ctx.lineTo(x + w - rr, y); ctx.quadraticCurveTo(x + w, y, x + w, y + rr); ctx.lineTo(x + w, y + h - rr); ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - rr); ctx.lineTo(x, y + rr); ctx.quadraticCurveTo(x, y, x + rr, y); ctx.closePath();
}
function fmt(v: number, max: number) { return max >= 1000 ? Math.round(v).toLocaleString("en-US") : max >= 100 ? String(Math.round(v)) : v.toFixed(1); }

// ---------------------------------------------------------------- generic fallback
/** Animated placeholder for presets without a local port: palette gradient + scene card. */
export const generic = (id: string, desc: string): SceneRenderer => ({
  render(ctx, I, f) {
    const { w, h } = I;
    const P = I.palette.colors;
    ctx.fillStyle = I.bg; ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < 4; i++) {
      const a = f.t * 0.25 * (0.5 + i * 0.2) + (i * TAU) / 4;
      const x = w / 2 + Math.cos(a) * w * 0.32, y = h / 2 + Math.sin(a * 1.3) * h * 0.28;
      const r = Math.min(w, h) * 0.42;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, withAlpha(P[i % P.length], 0.28)); g.addColorStop(1, withAlpha(P[i % P.length], 0));
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    }
    ctx.globalCompositeOperation = "source-over";
    // scan lines
    ctx.fillStyle = withAlpha(I.ink, 0.03);
    for (let y = 0; y < h; y += 4) ctx.fillRect(0, y, w, 1);
    const label = id.replace(/-/g, " ");
    const m = Math.min(w, h);
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.font = font("Bricolage Grotesque", 800, m * 0.09);
    ctx.fillStyle = withAlpha(I.bg, 0.6); ctx.fillRect(w * 0.1, h / 2 - m * 0.1, w * 0.8, m * 0.2);
    ctx.fillStyle = I.ink;
    ctx.fillText(label.toUpperCase(), w / 2, h / 2);
    ctx.font = font("Plus Jakarta Sans", 500, m * 0.032);
    ctx.fillStyle = withAlpha(I.ink, 0.7);
    const lines = wrapText(ctx, desc, w * 0.72);
    lines.slice(0, 3).forEach((l, i) => ctx.fillText(l, w / 2, h / 2 + m * 0.16 + i * m * 0.045));
    ctx.font = font("JetBrains Mono", 600, m * 0.024);
    ctx.fillStyle = P[0];
    ctx.fillText("preview approximated · render for the real scene", w / 2, h - m * 0.05);
  },
});
