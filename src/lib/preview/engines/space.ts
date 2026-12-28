/* Space / 3D-ish scenes: starfield, orbitals, neon-wireframe. */
import { TAU, clamp, glowSprite, num, pick, prng, str, withAlpha, type Frame, type PreviewInput, type SceneRenderer } from "../engine";

// ---------------------------------------------------------------- starfield
interface Star { x: number; y: number; z: number }
let stars: Star[] = [], starKey = "";
export const starfield: SceneRenderer = {
  dispose() { stars = []; starKey = ""; },
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const density = clamp(Math.round(num(p.density, 700)), 100, 4000);
    const warp = clamp(num(p.warp, 1), 0, 3);
    const nebula = clamp(num(p.nebula, 0.7), 0, 1);
    const n = Math.min(density, 2200);
    const key = `${n}:${I.seed}`;
    if (key !== starKey) {
      starKey = key;
      const rnd = prng(I.seed + 21);
      stars = Array.from({ length: n }, () => ({ x: rnd() * 2 - 1, y: rnd() * 2 - 1, z: rnd() * 0.9 + 0.1 }));
    }
    const P = I.palette.colors;
    // nebula backdrop
    ctx.fillStyle = I.bg;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < 3; i++) {
      const nx = w * (0.5 + 0.35 * Math.sin(f.t * 0.07 + i * 2.1)), ny = h * (0.5 + 0.3 * Math.cos(f.t * 0.05 + i * 1.7));
      const r = Math.max(w, h) * 0.55;
      const g = ctx.createRadialGradient(nx, ny, 0, nx, ny, r);
      g.addColorStop(0, withAlpha(P[(i * 2) % P.length], 0.22 * nebula));
      g.addColorStop(1, withAlpha(P[(i * 2) % P.length], 0));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    const speed = (0.22 + 0.75 * warp * (1 + 0.8 * f.beat)) * f.dt;
    const focal = 0.9, cx = w / 2, cy = h / 2, m = Math.min(w, h) / 2;
    ctx.lineCap = "round";
    for (let i = 0; i < stars.length; i++) {
      const s = stars[i];
      const pz = s.z;
      s.z -= speed * (0.5 + (i % 7) * 0.07);
      if (s.z <= 0.02) { s.x = Math.random() * 2 - 1; s.y = Math.random() * 2 - 1; s.z = 1; continue; }
      const px = (s.x / s.z) * focal * m + cx, py = (s.y / s.z) * focal * m + cy;
      const qx = (s.x / pz) * focal * m + cx, qy = (s.y / pz) * focal * m + cy;
      if (px < -m || px > w + m || py < -m || py > h + m) { s.x = Math.random() * 2 - 1; s.y = Math.random() * 2 - 1; s.z = 1; continue; }
      const b = (1 - s.z) ** 1.5;
      ctx.strokeStyle = withAlpha(i % 9 === 0 ? P[1] : i % 5 === 0 ? P[0] : "#ffffff", 0.25 + 0.75 * b);
      ctx.lineWidth = 0.6 + 1.8 * b;
      ctx.beginPath(); ctx.moveTo(qx, qy); ctx.lineTo(px, py); ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over";
  },
};

// ---------------------------------------------------------------- orbitals
let orbKey = "";
let orbBodies: { a: number; e: number; sp: number; ph: number; r: number; c: number }[] = [];
export const orbitals: SceneRenderer = {
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const bodies = clamp(Math.round(num(p.bodies, 6)), 1, 16);
    const ecc = clamp(num(p.eccentric, 0.35), 0, 0.8);
    const tilt = clamp(num(p.tilt, 0.5), 0, 1);
    const key = `${bodies}:${I.seed}`;
    if (key !== orbKey) {
      orbKey = key;
      const rnd = prng(I.seed + 33);
      orbBodies = Array.from({ length: bodies }, (_, i) => ({ a: 0.16 + (i / bodies) * 0.3 + rnd() * 0.03, e: ecc * (0.6 + rnd() * 0.6), sp: (0.5 / Math.sqrt(0.2 + (i / bodies) * 0.6)) * (0.8 + rnd() * 0.4), ph: rnd() * TAU, r: 0.012 + rnd() * 0.02, c: i % 5 }));
    }
    const P = I.palette.colors;
    // trails
    ctx.fillStyle = withAlpha(I.bg, 0.16);
    ctx.fillRect(0, 0, w, h);
    const cx = w / 2, cy = h / 2, m = Math.min(w, h);
    const squash = 0.3 + tilt * 0.7;
    // central star
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, m * 0.09 * (1 + 0.15 * f.beat));
    g.addColorStop(0, "#fff8e1"); g.addColorStop(0.4, withAlpha(P[1], 0.9)); g.addColorStop(1, withAlpha(P[1], 0));
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, m * 0.09 * (1 + 0.15 * f.beat), 0, TAU); ctx.fill();
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < orbBodies.length; i++) {
      const b = orbBodies[i];
      const th = f.t * b.sp + b.ph;
      const r = (b.a * (1 - b.e * b.e)) / (1 + b.e * Math.cos(th));
      const x = cx + Math.cos(th) * r * m, y = cy + Math.sin(th) * r * m * squash;
      // orbit
      ctx.strokeStyle = withAlpha(P[0], 0.14);
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.ellipse(cx, cy, b.a * m, b.a * m * squash, 0, 0, TAU); ctx.stroke();
      const rr = b.r * m * (1 + 0.3 * f.beat);
      const sprite = glowSprite(P[b.c], 32);
      ctx.drawImage(sprite, x - rr * 3, y - rr * 3, rr * 6, rr * 6);
      ctx.fillStyle = lighten(P[b.c]);
      ctx.beginPath(); ctx.arc(x, y, rr * 0.8, 0, TAU); ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";
  },
};
function lighten(hex: string): string {
  const n = parseInt(hex.replace("#", ""), 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return `rgb(${Math.round(r + (255 - r) * 0.5)},${Math.round(g + (255 - g) * 0.5)},${Math.round(b + (255 - b) * 0.5)})`;
}

// ---------------------------------------------------------------- neon-wireframe
type Pt = [number, number, number];
let wf: { lines: Pt[][]; key: string } | null = null;
function buildShape(shape: string, density: number): Pt[][] {
  const d = 1 + density;
  const lines: Pt[][] = [];
  const push = (fn: (u: number) => Pt, n: number, closed = true, step = 1) => {
    const pts: Pt[] = [];
    for (let i = 0; i <= n; i += step) pts.push(fn((i / n) * TAU));
    if (closed) pts.push(fn(0));
    lines.push(pts);
  };
  switch (shape) {
    case "icosphere":
      for (let la = 1; la < 18 * d; la++) { const phi = (la / (18 * d)) * Math.PI; push((u) => [Math.sin(phi) * Math.cos(u), Math.cos(phi), Math.sin(phi) * Math.sin(u)], 36 * d); }
      for (let lo = 0; lo < 12 * d; lo++) { const u0 = (lo / (12 * d)) * TAU; push((v) => [Math.sin(v) * Math.cos(u0), Math.cos(v), Math.sin(v) * Math.sin(u0)], 36 * d, false); }
      break;
    case "mobius":
      for (let k = 0; k < 9 * d; k++) { const v = k / (9 * d) - 0.5; push((u) => { const c = 1 + v * Math.cos(u / 2); return [c * Math.cos(u), v * Math.sin(u / 2), c * Math.sin(u)]; }, 90 * d); }
      break;
    case "helix":
      for (let s = 0; s < 4 * d; s++) { const off = (s / (4 * d)) * TAU; push((u) => [Math.cos(u * 3 + off), u * 0.5 - 1, Math.sin(u * 3 + off)], 120 * d, false, 2); }
      break;
    case "grid":
    case "wave-surface":
      for (let i = 0; i <= 16 * d; i++) { const x = i / (8 * d) - 1; push((u) => [x, u * 0.5 - 1, Math.sin(x * 6) * Math.cos((u * 0.5 - 1) * 6) * 0.25], 40 * d, false, 2); }
      for (let j = 0; j <= 16 * d; j++) { const z = j / (8 * d) - 1; push((u) => [u * 0.5 - 1, z, Math.cos((u * 0.5 - 1) * 6) * Math.sin(z * 6) * 0.25], 40 * d, false, 2); }
      break;
    case "lissajous":
      for (let s = 0; s < 3 * d; s++) { const o = s * 0.7; push((u) => [Math.sin(3 * u + o), Math.sin(4 * u), Math.sin(5 * u + o)], 180 * d); }
      break;
    case "superquadric":
      for (let la = 1; la < 14 * d; la++) { const phi = (la / (14 * d)) * Math.PI; const sp = Math.sign(Math.sin(phi)) * Math.abs(Math.sin(phi)) ** 0.4; push((u) => [sp * Math.sign(Math.cos(u)) * Math.abs(Math.cos(u)) ** 0.4, Math.sign(Math.cos(phi)) * Math.abs(Math.cos(phi)) ** 0.4, sp * Math.sign(Math.sin(u)) * Math.abs(Math.sin(u)) ** 0.4], 40 * d); }
      break;
    case "gyroid": {
      const rnd = prng(3);
      for (let i = 0; i < 220 * d; i++) {
        const pts: Pt[] = [];
        for (let k = 0; k < 6; k++) { let x = rnd() * 4 - 2, y = rnd() * 4 - 2, z = rnd() * 4 - 2; for (let it = 0; it < 6; it++) { const v = Math.sin(x) * Math.cos(y) + Math.sin(y) * Math.cos(z) + Math.sin(z) * Math.cos(x); x -= v * 0.3; } pts.push([x, y, z]); }
        lines.push(pts);
      }
      break;
    }
    default: { // torus-knot
      const pq: Record<string, [number, number]> = { "torus-knot": [2, 3] };
      const [pp, q] = pq[shape] || [2, 3];
      for (let s = 0; s < 2 * d; s++) { const off = (s / (2 * d)) * 0.3; push((u) => { const r = Math.cos(q * u) + 2; return [r * Math.cos(pp * u + off), Math.sin(q * u) * 1.2, r * Math.sin(pp * u + off)]; }, 200 * d, true, 2); }
    }
  }
  return lines;
}
export const neonWireframe: SceneRenderer = {
  dispose() { wf = null; },
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const shape = pick(p.shape, ["torus-knot", "icosphere", "mobius", "helix", "gyroid", "grid", "wave-surface", "lissajous", "superquadric"] as const, "torus-knot");
    const density = clamp(Math.round(num(p.density, 1)), 0, 2);
    const fog = clamp(num(p.fog, 0.6), 0, 1);
    const trails = clamp(num(p.trails, 0), 0, 0.95);
    const key = `${shape}:${density}:${I.seed}`;
    if (!wf || wf.key !== key) wf = { lines: buildShape(shape, density), key };
    const P = I.palette.colors;
    ctx.fillStyle = withAlpha(I.bg, trails > 0.05 ? 0.08 + (1 - trails) * 0.6 : 1);
    ctx.fillRect(0, 0, w, h);
    const m = Math.min(w, h) * 0.3;
    const ax = f.t * 0.35, ay = f.t * 0.5 + 0.6;
    const ca = Math.cos(ax), sa = Math.sin(ax), cb = Math.cos(ay), sb = Math.sin(ay);
    const cx = w / 2, cy = h / 2;
    const project = (x: number, y: number, z: number): [number, number, number] => {
      const y1 = y * ca - z * sa, z1 = y * sa + z * ca;
      const x2 = x * cb + z1 * sb, z2 = -x * sb + z1 * cb;
      const s = 3 / (3 - z2);
      return [cx + x2 * m * s * (1 + 0.04 * f.beat), cy + y1 * m * s, z2];
    };
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.globalCompositeOperation = "lighter";
    for (let li = 0; li < wf.lines.length; li++) {
      const pts = wf.lines[li];
      const col = P[li % P.length];
      for (let pass = 0; pass < 2; pass++) {
        ctx.lineWidth = pass === 0 ? 3.5 * I.common.glow : 1.1;
        ctx.strokeStyle = withAlpha(col, pass === 0 ? 0.1 * I.common.glow : 0.95);
        ctx.beginPath();
        let started = false;
        let alphaSum = 0;
        for (let i = 0; i < pts.length; i++) {
          const [px, py, z] = project(pts[i][0], pts[i][1], pts[i][2]);
          if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
          alphaSum += z;
        }
        ctx.stroke();
        // depth fog: overlay by average z (cheap approximation per polyline)
        if (pass === 1) {
          const avg = alphaSum / pts.length; // -1..1 (near = +)
          const a = clamp(0.45 + (1 - avg) * fog * 0.4, 0, 0.95);
          ctx.strokeStyle = withAlpha(I.bg, 1 - a);
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
      }
    }
    ctx.globalCompositeOperation = "source-over";
  },
};
