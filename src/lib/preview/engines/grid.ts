/* Grid / landscape scenes: geo-grid, topography, paper-cutout, circuit-flow. */
import { TAU, clamp, darken, fbm, glowSprite, hash2, lerp, lighten, noise2, num, pick, prng, withAlpha, type Frame, type PreviewInput, type SceneRenderer } from "../engine";

// ---------------------------------------------------------------- geo-grid
export const geoGrid: SceneRenderer = {
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const pattern = pick(p.pattern, ["truchet", "hex", "dots", "mosaic", "triangles", "stripes", "weave", "circuit"] as const, "truchet");
    const scale = clamp(num(p.scale, 1), 0.3, 4);
    const wave = clamp(num(p.wave, 0.5), 0, 1);
    const cell = (Math.min(w, h) / 9) * scale;
    const P = I.palette.colors;
    ctx.fillStyle = I.bg;
    ctx.fillRect(0, 0, w, h);
    const cols = Math.ceil(w / cell) + 1, rows = Math.ceil(h / cell) + 1;
    const cx = w / 2, cy = h / 2, maxD = Math.hypot(w, h) / 2;
    ctx.lineCap = "round";
    for (let j = -1; j < rows; j++) {
      for (let i = -1; i < cols; i++) {
        const x = i * cell, y = j * cell;
        const hv = hash2(i, j, I.seed);
        const d = Math.hypot(x + cell / 2 - cx, y + cell / 2 - cy) / maxD;
        const wv = 0.5 + 0.5 * Math.sin(d * 7 - f.t * 3.2); // travelling wave
        const k = lerp(0.55, 1, wave * wv) * (1 + 0.2 * f.beat * wv);
        const col = hv < 0.12 ? P[0] : hv < 0.3 ? P[1] : P[2] || P[0];
        switch (pattern) {
          case "truchet": {
            ctx.strokeStyle = withAlpha(col, 0.55 * k);
            ctx.lineWidth = Math.max(1, cell * 0.07);
            ctx.beginPath();
            if (hv < 0.5) { ctx.arc(x, y, cell, 0, Math.PI / 2); ctx.moveTo(x + cell * 2, y + cell); ctx.arc(x + cell, y + cell, cell, Math.PI, Math.PI * 1.5); }
            else { ctx.arc(x + cell, y, cell, Math.PI / 2, Math.PI); ctx.moveTo(x, y + cell); ctx.arc(x, y + cell, cell, Math.PI * 1.5, TAU); }
            ctx.stroke();
            break;
          }
          case "hex": {
            const r = cell * 0.5;
            const ox = (j % 2) * r * 1.5;
            const hx = x + ox, hy = y;
            ctx.strokeStyle = withAlpha(col, 0.6 * k);
            ctx.lineWidth = Math.max(1, cell * 0.05);
            ctx.beginPath();
            for (let s = 0; s < 6; s++) { const a = (s / 6) * TAU + Math.PI / 6; const px = hx + Math.cos(a) * r, py = hy + Math.sin(a) * r; if (s === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py); }
            ctx.closePath(); ctx.stroke();
            if (hv < 0.1) { ctx.fillStyle = withAlpha(P[0], 0.5 * k); ctx.fill(); }
            break;
          }
          case "dots": {
            ctx.fillStyle = withAlpha(col, 0.85 * k);
            ctx.beginPath(); ctx.arc(x + cell / 2, y + cell / 2, cell * (0.08 + 0.22 * wv), 0, TAU); ctx.fill();
            break;
          }
          case "mosaic": {
            const g = hash2(i + 11, j + 7, I.seed);
            if (g > 0.55) break;
            ctx.fillStyle = withAlpha(g < 0.15 ? P[0] : P[Math.floor(g * 8) % P.length], 0.35 + 0.45 * k);
            const pad = cell * 0.06;
            ctx.fillRect(x + pad, y + pad, cell - pad * 2, cell - pad * 2);
            break;
          }
          case "triangles": {
            ctx.strokeStyle = withAlpha(col, 0.7 * k);
            ctx.lineWidth = Math.max(1, cell * 0.05);
            ctx.beginPath();
            if ((i + j) % 2 === 0) { ctx.moveTo(x, y + cell); ctx.lineTo(x + cell, y + cell); ctx.lineTo(x + cell, y); }
            else { ctx.moveTo(x, y); ctx.lineTo(x, y + cell); ctx.lineTo(x + cell, y); }
            ctx.closePath();
            if (hv < 0.2 * k) { ctx.fillStyle = withAlpha(P[0], 0.6 * k); ctx.fill(); }
            ctx.stroke();
            break;
          }
          case "stripes": {
            ctx.strokeStyle = withAlpha(hv < 0.1 ? P[0] : col, (0.25 + 0.6 * k) * 0.9);
            ctx.lineWidth = cell * (0.06 + 0.1 * wv);
            ctx.beginPath(); ctx.moveTo(x - cell * 0.2, y + cell * 1.2); ctx.lineTo(x + cell * 1.2, y - cell * 0.2); ctx.stroke();
            break;
          }
          case "weave": {
            ctx.lineWidth = Math.max(1, cell * 0.12);
            ctx.strokeStyle = withAlpha(col, 0.6 * k);
            ctx.beginPath(); ctx.moveTo(x, y + cell / 2); ctx.lineTo(x + cell, y + cell / 2); ctx.stroke();
            ctx.strokeStyle = withAlpha(P[(i + j) % P.length], 0.5 * k);
            ctx.beginPath(); ctx.moveTo(x + cell / 2, y); ctx.lineTo(x + cell / 2, y + cell); ctx.stroke();
            break;
          }
          default: { // circuit
            ctx.strokeStyle = withAlpha(col, 0.75 * k);
            ctx.lineWidth = Math.max(1, cell * 0.05);
            ctx.beginPath();
            if (hv < 0.25) { ctx.moveTo(x, y + cell / 2); ctx.lineTo(x + cell / 2, y + cell / 2); ctx.lineTo(x + cell / 2, y); }
            else if (hv < 0.5) { ctx.moveTo(x + cell / 2, y); ctx.lineTo(x + cell / 2, y + cell); }
            else if (hv < 0.75) { ctx.moveTo(x + cell / 2, y + cell / 2); ctx.lineTo(x + cell, y + cell / 2); }
            ctx.stroke();
            if (hv < 0.18) { ctx.fillStyle = withAlpha(P[0], 0.9 * k); ctx.beginPath(); ctx.arc(x + cell / 2, y + cell / 2, cell * 0.1, 0, TAU); ctx.fill(); }
          }
        }
      }
    }
  },
};

// ---------------------------------------------------------------- topography
export const topography: SceneRenderer = {
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const lines = clamp(Math.round(num(p.lines, 48)), 8, 160);
    const amp = clamp(num(p.amplitude, 1), 0.2, 3);
    const mode = pick(p.mode, ["ridge", "contour", "dots", "wire"] as const, "ridge");
    const P = I.palette.colors;
    ctx.fillStyle = I.bg;
    ctx.fillRect(0, 0, w, h);
    const t = f.t * 0.25;
    if (mode === "dots") {
      const cols = Math.ceil(w / 9), rows = Math.ceil(h / 9);
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
        const v = fbm((i / cols) * 4 + t * 0.3, (j / rows) * 2.5, I.seed + 2, 3);
        const r = 1 + v * 5 * amp;
        ctx.fillStyle = withAlpha(v > 0.62 ? P[0] : P[1], 0.25 + v * 0.7);
        ctx.beginPath(); ctx.arc(i * 9 + 4.5, j * 9 + 4.5, r, 0, TAU); ctx.fill();
      }
      return;
    }
    const horizon = h * 0.22;
    for (let l = 0; l < lines; l++) {
      const depth = l / lines; // 0 far → 1 near
      const yb = horizon + depth * (h * 0.78);
      const pts: [number, number][] = [];
      const n = 64;
      for (let i = 0; i <= n; i++) {
        const x = (i / n - 0.5) * w * 1.1;
        const v = fbm(x / w * 3 + l * 0.11 + t * 0.15 * (0.4 + depth), depth * 1.5 + l * 0.05, I.seed + 4, 3) - 0.5;
        pts.push([w / 2 + x, yb - v * amp * h * 0.16 * (0.3 + depth)]);
      }
      const col = P[l % P.length];
      if (mode === "contour") {
        // filled layers, far → near, so each ridge occludes the previous (contour map look)
        ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.lineTo(w * 1.1, h * 1.1); ctx.lineTo(-w * 0.1, h * 1.1); ctx.closePath();
        ctx.fillStyle = l % 2 ? darken(I.bg, 0.15) : lighten(I.bg, 0.05);
        ctx.fill();
        ctx.strokeStyle = withAlpha(col, 0.5 + 0.4 * depth); ctx.lineWidth = 1; ctx.stroke();
      } else {
        ctx.strokeStyle = withAlpha(col, 0.3 + 0.7 * depth);
        ctx.lineWidth = 0.6 + depth * 1.2;
        ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.stroke();
        if (mode === "wire") {
          ctx.strokeStyle = withAlpha(col, 0.12 * depth + 0.05);
          ctx.lineWidth = 0.5;
          for (let i = 0; i <= n; i += 4) { ctx.beginPath(); ctx.moveTo(pts[i][0], pts[i][1]); ctx.lineTo(pts[i][0], pts[i][1] + h * 0.78 / lines * 2.2); ctx.stroke(); }
        }
      }
    }
  },
};

// ---------------------------------------------------------------- paper-cutout
export const paperCutout: SceneRenderer = {
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const layers = clamp(Math.round(num(p.layers, 7)), 3, 12);
    const drift = clamp(num(p.drift, 1), 0, 3);
    const celestial = pick(p.celestial, ["sun", "moon", "none"] as const, "sun");
    const P = I.palette.colors;
    const t = f.t * 0.06 * drift;
    // sky
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, I.bg); sky.addColorStop(0.7, withAlpha(P[1], 0.22)); sky.addColorStop(1, withAlpha(P[0], 0.3));
    ctx.fillStyle = sky; ctx.fillRect(0, 0, w, h);
    if (celestial !== "none") {
      const cx = w * 0.68, cy = h * (0.3 + 0.02 * Math.sin(f.t * 0.3)), r = Math.min(w, h) * 0.11;
      const g = ctx.createRadialGradient(cx, cy, r, cx, cy, r * 3);
      g.addColorStop(0, withAlpha(P[2] || P[1], 0.35)); g.addColorStop(1, withAlpha(P[1], 0));
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = celestial === "sun" ? lighten(P[1], 0.3) : "#f4f4f5";
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.fill();
      if (celestial === "moon") { ctx.fillStyle = I.bg; ctx.beginPath(); ctx.arc(cx + r * 0.4, cy - r * 0.15, r * 0.85, 0, TAU); ctx.fill(); }
    }
    // layers far → near
    for (let l = 0; l < layers; l++) {
      const depth = l / (layers - 1);
      const yb = h * (0.45 + 0.55 * depth * depth);
      const shade = depth; // 0 far (light) → 1 near (dark)
      const col = mix(P[0], I.bg, 0.15 + shade * 0.8);
      ctx.beginPath();
      ctx.moveTo(-w * 0.1, h * 1.1);
      const n = 48;
      for (let i = 0; i <= n; i++) {
        const x = -w * 0.1 + (i / n) * w * 1.2;
        const v = fbm((x / w) * 2.2 + l * 0.37 + t * (0.3 + depth * 1.2), l * 0.21, I.seed + 6, 3);
        ctx.lineTo(x, yb - v * h * 0.12 * (1 + (1 - depth) * 0.8));
      }
      ctx.lineTo(w * 1.1, h * 1.1); ctx.closePath();
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.45)"; ctx.shadowBlur = 14; ctx.shadowOffsetY = -4;
      ctx.fillStyle = col; ctx.fill();
      ctx.restore();
      // sunlit rim
      ctx.strokeStyle = withAlpha(lighten(col, 0.2), 0.5); ctx.lineWidth = 1.5; ctx.stroke();
    }
  },
};
function mix(a: string, b: string, t: number) {
  const pa = parseInt(a.replace("#", ""), 16), pb = parseInt(b.replace("#", ""), 16);
  const ch = (sh: number) => Math.round(lerp((pa >> sh) & 255, (pb >> sh) & 255, t)).toString(16).padStart(2, "0");
  return `#${ch(16)}${ch(8)}${ch(0)}`;
}

// ---------------------------------------------------------------- circuit-flow
interface Trace { pts: [number, number][]; len: number }
interface Pulse { tr: number; u: number; sp: number; c: number }
let circ: { traces: Trace[]; pulses: Pulse[]; key: string } | null = null;
export const circuitFlow: SceneRenderer = {
  dispose() { circ = null; },
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const spacing = clamp(Math.round(num(p.spacing, 72)), 32, 200);
    const pulseCount = clamp(Math.round(num(p.pulses, 60)), 5, 300);
    const split = clamp(num(p.split, 0.4), 0, 1);
    const key = `${spacing}:${pulseCount}:${I.seed}:${w}x${h}`;
    if (!circ || circ.key !== key) {
      const rnd = prng(I.seed + 40);
      const cols = Math.ceil(w / spacing) + 1, rows = Math.ceil(h / spacing) + 1;
      const traces: Trace[] = [];
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
        if (rnd() > split * 0.9 + 0.1) continue;
        const pts: [number, number][] = [[i * spacing, j * spacing]];
        let x = i * spacing, y = j * spacing, dir = Math.floor(rnd() * 4);
        for (let s = 0; s < 3 + Math.floor(rnd() * 4); s++) {
          const len = spacing * (1 + Math.floor(rnd() * 3));
          dir = (dir + (rnd() < 0.5 ? 1 : 3)) % 4;
          if (rnd() < 0.35) dir = (dir + 2) % 4;
          if (dir === 0) x += len; else if (dir === 1) y += len; else if (dir === 2) x -= len; else y -= len;
          pts.push([x, y]);
        }
        let L = 0;
        for (let k = 1; k < pts.length; k++) L += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
        if (L > spacing) traces.push({ pts, len: L });
      }
      circ = { traces, pulses: Array.from({ length: Math.min(pulseCount, traces.length * 2) }, () => ({ tr: Math.floor(rnd() * Math.max(1, traces.length)), u: rnd(), sp: 0.25 + rnd() * 0.5, c: Math.floor(rnd() * 5) })), key };
    }
    const P = I.palette.colors;
    ctx.fillStyle = withAlpha(I.bg, 0.35);
    ctx.fillRect(0, 0, w, h);
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    for (const tr of circ.traces) {
      ctx.strokeStyle = withAlpha(P[0], 0.16);
      ctx.lineWidth = Math.max(1, spacing * 0.03);
      ctx.beginPath(); ctx.moveTo(tr.pts[0][0], tr.pts[0][1]);
      for (let k = 1; k < tr.pts.length; k++) ctx.lineTo(tr.pts[k][0], tr.pts[k][1]);
      ctx.stroke();
      for (const [x, y] of tr.pts) { ctx.fillStyle = withAlpha(P[1], 0.5); ctx.fillRect(x - 2, y - 2, 4, 4); }
    }
    ctx.globalCompositeOperation = "lighter";
    const speed = (0.2 + 0.5 * f.beat) * (1 + 0.3 * f.high);
    for (const pu of circ.pulses) {
      pu.u += f.dt * pu.sp * speed;
      if (pu.u > 1 || !circ.traces[pu.tr]) { pu.u = 0; pu.tr = Math.floor(Math.random() * circ.traces.length); }
      const tr = circ.traces[pu.tr]; if (!tr) continue;
      let target = pu.u * tr.len, acc = 0, x = tr.pts[0][0], y = tr.pts[0][1];
      for (let k = 1; k < tr.pts.length; k++) {
        const seg = Math.hypot(tr.pts[k][0] - tr.pts[k - 1][0], tr.pts[k][1] - tr.pts[k - 1][1]);
        if (acc + seg >= target) { const tt = (target - acc) / seg; x = lerp(tr.pts[k - 1][0], tr.pts[k][0], tt); y = lerp(tr.pts[k - 1][1], tr.pts[k][1], tt); break; }
        acc += seg; x = tr.pts[k][0]; y = tr.pts[k][1];
      }
      const r = spacing * 0.07 * I.common.glow;
      ctx.drawImage(glowSprite(P[pu.c]), x - r * 2.5, y - r * 2.5, r * 5, r * 5);
    }
    ctx.globalCompositeOperation = "source-over";
  },
};
