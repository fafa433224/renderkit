/* Flow / organic scenes: liquid-blobs, particle-field, ink-smoke, bokeh. */
import { TAU, clamp, fbm, glowSprite, lerp, noise2, num, pick, prng, str, withAlpha, type Frame, type PreviewInput, type SceneRenderer } from "../engine";

// ---------------------------------------------------------------- liquid-blobs
interface Blob { phase: number; sp: number; rx: number; ry: number; r: number; c: number }
let blobs: Blob[] = [];
let blobKey = "";
export const liquidBlobs: SceneRenderer = {
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const count = clamp(Math.round(num(p.count, 7)), 2, 24);
    const softness = clamp(num(p.softness, 0.75), 0.1, 1);
    const warp = clamp(num(p.warp, 0.5), 0, 2);
    const blend = pick(p.blend, ["screen", "lighter", "multiply", "overlay"] as const, "screen");
    const key = `${count}:${I.seed}`;
    if (key !== blobKey) {
      blobKey = key;
      const rnd = prng(I.seed + 11);
      blobs = Array.from({ length: count }, (_, i) => ({ phase: rnd() * TAU, sp: 0.3 + rnd() * 0.5, rx: 0.12 + rnd() * 0.3, ry: 0.12 + rnd() * 0.3, r: 0.22 + rnd() * 0.22, c: i % 5 }));
    }
    const P = I.palette.colors;
    const m = Math.min(w, h);
    const t = f.t;
    ctx.fillStyle = I.bg;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = blend;
    for (let i = 0; i < blobs.length; i++) {
      const b = blobs[i];
      const nx = Math.sin(t * b.sp + b.phase) * w * b.rx + Math.cos(t * b.sp * 0.7 + b.phase * 2) * w * 0.06 * warp;
      const ny = Math.cos(t * b.sp * 0.8 + b.phase * 1.3) * h * b.ry + Math.sin(t * b.sp * 1.1 + b.phase) * h * 0.06 * warp;
      const wob = 1 + warp * 0.25 * (noise2(i * 3.1 + t * 0.5, i * 1.7, I.seed) - 0.5) * 2;
      const r = m * b.r * wob * (1 + 0.12 * f.beat);
      const cx = w / 2 + nx, cy = h / 2 + ny;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      const col = P[b.c];
      g.addColorStop(0, withAlpha(col, 0.95));
      g.addColorStop(0.1 + softness * 0.55, withAlpha(col, 0.85));
      g.addColorStop(0.82, withAlpha(col, 0.35 * softness + 0.1));
      g.addColorStop(1, withAlpha(col, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TAU);
      ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";
  },
};

// ---------------------------------------------------------------- particle-field
interface Part { x: number; y: number; vx: number; vy: number; c: number; life: number }
interface PFState { parts: Part[]; sprites: HTMLCanvasElement[]; w: number; h: number; lastBeat: number }
let pf: PFState | null = null;
export const particleField: SceneRenderer = {
  dispose() { pf = null; },
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const count = clamp(Math.round(num(p.count, 1400)), 100, 5000);
    const size = clamp(num(p.size, 2.2), 0.6, 8);
    const curl = clamp(num(p.curl, 1), 0.1, 4);
    const trailFade = clamp(num(p.trailFade, 0.22), 0.02, 0.95);
    const sprite = pick(p.sprite, ["glow", "dot", "spark", "ring"] as const, "glow");
    const burst = clamp(num(p.burst, 1), 0, 3);
    const n = Math.min(count, 2200);
    const P = I.palette.colors;
    if (!pf || pf.w !== w || pf.h !== h || pf.parts.length !== n || pf.sprites.length !== P.length) {
      const rnd = prng(I.seed + 5);
      pf = {
        w, h,
        parts: Array.from({ length: n }, () => ({ x: rnd(), y: rnd(), vx: 0, vy: 0, c: Math.floor(rnd() * P.length), life: rnd() })),
        sprites: P.map((c) => glowSprite(c, 32)),
        lastBeat: 0,
      };
    }
    const st = pf;
    const t = f.t * 0.35;
    // trails
    ctx.fillStyle = withAlpha(I.bg, trailFade);
    ctx.fillRect(0, 0, w, h);
    // burst on beat
    const beat = f.beat > 0.85 && f.t - st.lastBeat > 0.2;
    if (beat) st.lastBeat = f.t;
    const s = 3.2 * curl;
    ctx.globalCompositeOperation = sprite === "dot" ? "source-over" : "lighter";
    const glow = I.common.glow;
    for (let i = 0; i < st.parts.length; i++) {
      const q = st.parts[i];
      // curl of a noise potential (finite differences) in normalized space
      const e = 0.02;
      const n1 = noise2(q.x * s + t, q.y * s + i * 0.0001, I.seed), n2 = noise2(q.x * s + e + t, q.y * s + i * 0.0001, I.seed);
      const n3 = noise2(q.x * s + t, q.y * s + e + i * 0.0001, I.seed);
      q.vx += ((n1 - n2) * 60 * curl) * f.dt;
      q.vy += ((n3 - n1) * 60 * curl) * f.dt;
      if (beat && burst > 0) {
        const dx = q.x - 0.5, dy = q.y - 0.5, d = Math.sqrt(dx * dx + dy * dy) + 1e-4;
        const k = (burst * 1.5 * f.beat) / d;
        q.vx += (dx / d) * k * f.dt * 3; q.vy += (dy / d) * k * f.dt * 3;
      }
      q.vx *= 0.985; q.vy *= 0.985;
      q.x += q.vx * f.dt; q.y += q.vy * f.dt;
      if (q.x < -0.05) q.x = 1.05; if (q.x > 1.05) q.x = -0.05;
      if (q.y < -0.05) q.y = 1.05; if (q.y > 1.05) q.y = -0.05;
      const px = q.x * w, py = q.y * h;
      const sz = size * (1 + 0.4 * glow) * (h / 360);
      if (sprite === "dot") {
        ctx.fillStyle = P[q.c];
        ctx.fillRect(px - sz / 2, py - sz / 2, sz, sz);
      } else if (sprite === "spark") {
        ctx.strokeStyle = P[q.c];
        ctx.lineWidth = Math.max(1, sz * 0.35);
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px - q.vx * w * 0.08, py - q.vy * h * 0.08); ctx.stroke();
      } else if (sprite === "ring") {
        if (i % 3 === 0) { ctx.strokeStyle = withAlpha(P[q.c], 0.7); ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(px, py, sz * 1.2, 0, TAU); ctx.stroke(); }
      } else {
        ctx.globalAlpha = 0.75;
        ctx.drawImage(st.sprites[q.c], px - sz * 2, py - sz * 2, sz * 4, sz * 4);
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  },
};

// ---------------------------------------------------------------- ink-smoke
let ink: { c: HTMLCanvasElement; g: CanvasRenderingContext2D; w: number; h: number } | null = null;
export const inkSmoke: SceneRenderer = {
  dispose() { ink = null; },
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const density = clamp(num(p.density, 0.55), 0.1, 1);
    const contrast = clamp(num(p.contrast, 0.5), 0.1, 1);
    const flow = clamp(num(p.flow, 0.6), 0, 2);
    const gw = 160, gh = Math.max(40, Math.round((160 * h) / w));
    if (!ink || ink.w !== gw || ink.h !== gh) {
      const c = document.createElement("canvas"); c.width = gw; c.height = gh;
      ink = { c, g: c.getContext("2d")!, w: gw, h: gh };
    }
    const img = ink.g.createImageData(gw, gh);
    const d = img.data;
    const t = f.t * 0.12 * flow;
    const P = I.palette.colors;
    const [br, bg2, bb] = hex(I.bg), [r1, g1, b1] = hex(P[0]), [r2, g2, b2] = hex(P[2] || P[1]);
    const seed = I.seed + 9;
    for (let j = 0; j < gh; j++) {
      for (let i = 0; i < gw; i++) {
        const x = (i / gw) * 3.2, y = (j / gh) * 3.2 * (h / w);
        const wx = fbm(x * 0.8 + t, y * 0.8, seed, 2) * 2.4, wy = fbm(x * 0.8 + 5.2 - t * 0.8, y * 0.8 + 1.3, seed + 4, 2) * 2.4;
        let v = fbm(x + wx * density, y + wy * density, seed + 1, 3);
        v = clamp((v - 0.5) * (1.2 + contrast * 2.5) + 0.5, 0, 1);
        v = v * v;
        const k = (j * gw + i) * 4;
        d[k] = lerp(br, lerp(r1, r2, (i / gw) * 0.6 + 0.2 * Math.sin(t + j / gh * 3)), v);
        d[k + 1] = lerp(bg2, lerp(g1, g2, (i / gw) * 0.6 + 0.2 * Math.sin(t + j / gh * 3)), v);
        d[k + 2] = lerp(bb, lerp(b1, b2, (i / gw) * 0.6 + 0.2 * Math.sin(t + j / gh * 3)), v);
        d[k + 3] = 255;
      }
    }
    ink.g.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(ink.c, 0, 0, w, h);
  },
};
function hex(h: string): [number, number, number] {
  const n = parseInt(h.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// ---------------------------------------------------------------- bokeh
interface Bokeh { x: number; y: number; r: number; sp: number; ph: number; c: number; mote: boolean }
let bok: Bokeh[] = [], bokKey = "";
export const bokeh: SceneRenderer = {
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const count = clamp(Math.round(num(p.count, 90)), 10, 500);
    const size = clamp(num(p.size, 1), 0.3, 3);
    const depth = clamp(num(p.depth, 0.6), 0, 1);
    const key = `${count}:${I.seed}`;
    if (key !== bokKey) {
      bokKey = key;
      const rnd = prng(I.seed + 13);
      bok = Array.from({ length: count }, (_, i) => ({ x: rnd(), y: rnd(), r: 0.03 + rnd() * 0.1, sp: 0.2 + rnd() * 0.6, ph: rnd() * TAU, c: i % 5, mote: rnd() < 0.5 }));
    }
    const P = I.palette.colors;
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, I.bg);
    g.addColorStop(0.55, withAlpha(P[2] || P[0], 0.18));
    g.addColorStop(1, I.bg);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < bok.length; i++) {
      const b = bok[i];
      const t = f.t * b.sp;
      const x = ((b.x + Math.sin(t + b.ph) * 0.05) % 1) * w;
      const y = ((b.y - t * 0.03 * (0.4 + depth)) % 1 + 1) % 1 * h;
      const m = Math.min(w, h);
      const r = b.r * m * size * (b.mote ? 0.08 : 1) * (1 + 0.15 * f.beat * depth);
      const alpha = (b.mote ? 0.9 : 0.45) * (0.5 + 0.5 * Math.sin(t * 2 + b.ph));
      if (b.mote) {
        ctx.fillStyle = withAlpha(P[1] || P[0], alpha);
        ctx.beginPath(); ctx.arc(x, y, Math.max(0.6, r), 0, TAU); ctx.fill();
      } else {
        const rg = ctx.createRadialGradient(x, y, r * 0.55, x, y, r);
        rg.addColorStop(0, withAlpha(P[b.c], alpha * 0.9));
        rg.addColorStop(0.85, withAlpha(P[b.c], alpha));
        rg.addColorStop(1, withAlpha(P[b.c], 0));
        ctx.fillStyle = rg;
        ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
      }
    }
    ctx.globalCompositeOperation = "source-over";
  },
};
