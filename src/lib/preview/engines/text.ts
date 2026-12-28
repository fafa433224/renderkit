/* Text-driven scenes: kinetic-type, typography-card, matrix-rain, ascii-field. */
import { TAU, applyCase, clamp, easeOutBack, easeOutCubic, fbm, font, noise2, num, pick, prng, str, withAlpha, type Frame, type PreviewInput, type SceneRenderer } from "../engine";

const SANS = '"Plus Jakarta Sans", system-ui, sans-serif';

function sceneText(I: PreviewInput): string[] {
  const lines = I.text.lines.map((l) => l.trim()).filter(Boolean);
  return lines.length ? lines : [I.text.headline.trim() || "RenderKit"].filter(Boolean);
}

// ---------------------------------------------------------------- kinetic-type
export const kineticType: SceneRenderer = {
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const motion = pick(p.motion, ["slam", "roll", "wipe", "mask", "stack", "zoom"] as const, "slam");
    const fontName = str(p.font, "Bricolage Grotesque");
    const weight = clamp(Math.round(num(p.weight, 800)), 300, 900);
    const caze = pick(p.case, ["upper", "title", "lower", "none"] as const, "upper");
    const align = pick(p.align, ["center", "left", "right"] as const, "center");
    const accent = pick(p.accent, ["index", "last", "first", "none", "all", "odd"] as const, "index");
    const cadence = num(p.cadence, 1);
    const outline = clamp(num(p.outline, 0), 0, 1);
    const stretch = clamp(num(p.stretch, 0), 0, 1);
    const lines = sceneText(I).map((l) => applyCase(l, caze));
    const P = I.palette.colors;

    ctx.fillStyle = I.bg;
    ctx.fillRect(0, 0, w, h);
    // faint accent block that moves with the bar
    ctx.fillStyle = withAlpha(P[2], 0.08 + 0.08 * f.bar);
    ctx.fillRect(0, h * (0.5 + 0.25 * Math.sin(f.t * 0.7)), w, h * 0.08);

    const slot = I.duration / Math.max(1, lines.length);
    const idx = Math.min(lines.length - 1, Math.floor(f.t / slot));
    const local = f.t - idx * slot;
    const words = lines[idx].split(/\s+/).filter(Boolean);
    const tmpl = (px: number) => font(fontName, weight, px);
    const single = motion === "slam" || motion === "roll";
    const fontSize = single
      ? fitWord(ctx, lines.flatMap((l) => l.split(/\s+/)), tmpl, w * 0.86, h * 0.26)
      : fitLines(ctx, lines, tmpl, w * 0.86, h * (motion === "stack" ? 0.11 : 0.17));
    ctx.font = tmpl(fontSize);
    ctx.textBaseline = "middle";
    const x = align === "left" ? w * 0.08 : align === "right" ? w * 0.92 : w / 2;
    ctx.textAlign = align;
    const pulse = 1 + 0.06 * f.beat;

    const isAccent = (i: number) => accent === "all" ? true : accent === "none" ? false : accent === "last" ? i === words.length - 1 : accent === "first" ? i === 0 : accent === "odd" ? i % 2 === 1 : i % 2 === 1;
    const outlineOnly = (i: number) => outline > 0 && (hash01(i + idx * 7) < outline || outline >= 1 && i % 2 === 0);
    const paint = (text: string, px: number, py: number, scale: number, alpha: number, i: number, sy = 1) => {
      ctx.save();
      ctx.globalAlpha = clamp(alpha, 0, 1);
      ctx.translate(px, py);
      ctx.scale(scale * pulse, scale * pulse * sy);
      if (I.common.glow > 1) { ctx.shadowColor = isAccent(i) ? P[0] : P[1]; ctx.shadowBlur = (I.common.glow - 1) * 18; }
      if (outlineOnly(i)) {
        ctx.strokeStyle = isAccent(i) ? P[0] : I.ink;
        ctx.lineWidth = Math.max(1, fontSize * 0.02);
        ctx.strokeText(text, 0, 0);
      } else {
        ctx.fillStyle = isAccent(i) ? P[0] : I.ink;
        ctx.fillText(text, 0, 0);
      }
      ctx.restore();
    };

    if (single) {
      const per = slot / Math.max(1, words.length);
      const wi = Math.min(words.length - 1, Math.floor(local / per));
      const k = clamp((local - wi * per) / 0.38, 0, 1);
      const e = easeOutCubic(k);
      const scale = motion === "slam" ? lerpScale(1.9, 1, easeOutBack(k)) : 1;
      const dy = motion === "roll" ? (1 - e) * h * 0.25 : 0;
      const sy = 1 + stretch * 0.5 * (1 - e);
      paint(words[wi], x, h / 2 + dy, scale, e, wi, sy);
    } else if (motion === "stack") {
      const rowH = fontSize * 1.15;
      const y0 = h / 2 - ((words.length - 1) * rowH) / 2;
      const per = Math.min(0.5 / cadence, slot * 0.6 / words.length);
      words.forEach((word, i) => {
        const k = clamp((local - i * per) / 0.4, 0, 1);
        if (k <= 0) return;
        const e = easeOutCubic(k);
        paint(word, x, y0 + i * rowH + (1 - e) * rowH * 0.9, 1, e, i, 1 + stretch * 0.4 * (1 - e));
      });
    } else {
      // line-based motions: wipe / mask / zoom
      const k = clamp(local / 0.55, 0, 1);
      const width = ctx.measureText(lines[idx]).width;
      const left = align === "left" ? x : align === "right" ? x - width : x - width / 2;
      if (motion === "wipe") {
        ctx.save();
        ctx.beginPath();
        ctx.rect(left - fontSize * 0.1, h / 2 - fontSize, (width + fontSize * 0.2) * easeOutCubic(k), fontSize * 2);
        ctx.clip();
        paint(lines[idx], x, h / 2, 1, 1, idx);
        ctx.restore();
        if (k < 1) { ctx.fillStyle = P[0]; ctx.fillRect(left + (width + fontSize * 0.2) * easeOutCubic(k), h / 2 - fontSize, w * 0.004, fontSize * 2); }
      } else if (motion === "mask") {
        const per = Math.min(0.5 / cadence, slot * 0.6 / words.length);
        ctx.font = tmpl(fontSize);
        let cx = left;
        words.forEach((word, i) => {
          const ww = ctx.measureText(word).width;
          const ki = clamp((local - i * per) / 0.4, 0, 1);
          if (ki > 0) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(cx - fontSize * 0.05, h / 2 - fontSize * (1 - easeOutCubic(ki)) * 0.9, ww + fontSize * 0.1, fontSize * 1.8 * easeOutCubic(ki));
            ctx.clip();
            paint(word, cx, h / 2, 1, 1, i);
            ctx.restore();
          }
          cx += ww + ctx.measureText(" ").width;
        });
      } else {
        // zoom: whole line, slow push
        const s = lerpScale(0.92, 1.08, local / slot);
        paint(lines[idx], x, h / 2, s, clamp(local / 0.3, 0, 1), idx);
      }
    }
  },
};
function lerpScale(a: number, b: number, t: number) { return a + (b - a) * clamp(t, 0, 1); }
function hash01(n: number) { const s = Math.sin(n * 12.9898) * 43758.5453; return s - Math.floor(s); }
function fitWord(ctx: CanvasRenderingContext2D, words: string[], tmpl: (px: number) => string, maxW: number, startPx: number): number {
  let size = startPx;
  for (let i = 0; i < 30; i++) {
    ctx.font = tmpl(size);
    if (Math.max(0, ...words.map((x) => ctx.measureText(x).width)) <= maxW || size < 12) break;
    size *= 0.92;
  }
  return Math.max(12, size);
}
function fitLines(ctx: CanvasRenderingContext2D, lines: string[], tmpl: (px: number) => string, maxW: number, startPx: number): number {
  let size = startPx;
  for (let i = 0; i < 30; i++) {
    ctx.font = tmpl(size);
    if (Math.max(0, ...lines.map((x) => ctx.measureText(x).width)) <= maxW || size < 12) break;
    size *= 0.92;
  }
  return Math.max(12, size);
}

// ---------------------------------------------------------------- typography-card
export const typographyCard: SceneRenderer = {
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const layout = pick(p.layout, ["editorial", "quote", "chapter", "numbered", "split", "minimal"] as const, "editorial");
    const reveal = pick(p.reveal, ["mask", "fade", "slide", "blur", "line"] as const, "mask");
    const rule = clamp(num(p.rule, 1), 0, 1);
    const number = p.number;
    const fontName = str(p.font, "Plus Jakarta Sans");
    const P = I.palette.colors;
    const lines = I.text.lines.map((l) => l.trim()).filter(Boolean);
    const headline = I.text.headline.trim() || lines[0] || "Headline";
    const sub = I.text.subline.trim();
    const body = lines.slice(I.text.headline.trim() ? 0 : 1);

    ctx.fillStyle = I.bg;
    ctx.fillRect(0, 0, w, h);
    // background wash
    ctx.fillStyle = withAlpha(P[0], 0.06);
    ctx.fillRect(0, 0, w, h * 0.6);
    if (layout === "chapter" && typeof number === "number") {
      ctx.font = font("Bricolage Grotesque", 800, h * 0.55);
      ctx.fillStyle = withAlpha(P[1], 0.12);
      ctx.textAlign = "right"; ctx.textBaseline = "alphabetic";
      ctx.fillText(String(Math.round(number)).padStart(2, "0"), w * 0.96, h * 0.9);
    }
    const margin = w * 0.09;
    const contentW = w - margin * 2;
    const centered = layout === "quote" || layout === "minimal";
    const k = (delay: number, dur = 0.6) => easeOutCubic(clamp((f.t - delay) / dur, 0, 1));
    ctx.textAlign = centered ? "center" : "left";
    ctx.textBaseline = "alphabetic";
    const x = centered ? w / 2 : margin;
    const revealText = (text: string, px: number, py: number, size: number, weight: number, color: string, kk: number, name = fontName) => {
      if (kk <= 0) return;
      ctx.save();
      ctx.font = font(name, weight, size);
      if (reveal === "mask") { ctx.beginPath(); ctx.rect(px - size, py - size * 1.05, size * 2 + contentW, size * 1.3 * kk); ctx.clip(); }
      if (reveal === "blur") ctx.filter = `blur(${(1 - kk) * 8}px)`;
      if (reveal === "fade") ctx.globalAlpha = kk;
      ctx.fillStyle = color;
      const dy = reveal === "slide" ? (1 - kk) * size * 0.5 : reveal === "mask" ? size * 0.08 * (1 - kk) : 0;
      ctx.fillText(text, px, py + dy);
      ctx.restore();
      if (reveal === "line" && kk > 0) {
        ctx.save(); ctx.font = font(name, weight, size);
        const ww = ctx.measureText(text).width;
        const lx = centered ? px - ww / 2 : px;
        ctx.fillStyle = P[0];
        ctx.fillRect(lx, py + size * 0.18, ww * kk, Math.max(1, size * 0.03));
        ctx.restore();
      }
    };
    const quote = layout === "quote" ? body.join(" ") : "";
    const headSize = fitHeadline(ctx, headline, contentW * 0.92, h * (layout === "minimal" ? 0.1 : 0.085), fontName);
    let y = h * (layout === "split" ? 0.42 : layout === "numbered" ? 0.3 : 0.44);
    if (rule > 0) {
      ctx.fillStyle = withAlpha(P[0], 0.8 * rule);
      ctx.fillRect(centered ? w / 2 - contentW * 0.08 * k(0.05, 0.4) : margin, y - headSize * 1.35, contentW * 0.16 * k(0.05, 0.4) * rule, Math.max(1, h * 0.004));
    }
    if (layout === "quote") {
      ctx.font = font("Bricolage Grotesque", 800, h * 0.16);
      ctx.fillStyle = withAlpha(P[0], 0.6);
      ctx.fillText("“", w / 2 - contentW * 0.42, y - headSize * 0.9);
    }
    revealText(quote || headline, x, y, headSize, 700, I.ink, k(0.15));
    if (layout === "split") {
      // right column list
      ctx.textAlign = "left";
      ctx.font = font(fontName, 500, h * 0.026);
      ctx.fillStyle = withAlpha(I.ink, 0.75);
      body.slice(0, 5).forEach((l, i) => { const kk = k(0.7 + i * 0.12); if (kk > 0) { ctx.globalAlpha = kk; ctx.fillText(l, w * 0.52, h * 0.42 + i * h * 0.05); ctx.globalAlpha = 1; } });
      ctx.textAlign = "left";
    }
    if (sub) revealText(sub, centered ? w / 2 : margin, y + headSize * 0.62, h * 0.032, 500, withAlpha(I.ink, 0.65), k(0.55), SANS);
    if (layout === "numbered" || layout === "editorial") {
      ctx.textAlign = "left";
      const rows = body.slice(0, 6);
      const rowY = y + headSize * (sub ? 1.3 : 0.9);
      rows.forEach((l, i) => {
        const kk = k(0.8 + i * 0.14);
        if (kk <= 0) return;
        ctx.globalAlpha = kk;
        ctx.font = font("JetBrains Mono", 600, h * 0.026);
        ctx.fillStyle = P[0];
        ctx.fillText(String(i + 1).padStart(2, "0"), margin, rowY + i * h * 0.055);
        ctx.font = font(fontName, 500, h * 0.03);
        ctx.fillStyle = I.ink;
        ctx.fillText(l, margin + w * 0.07, rowY + i * h * 0.055);
        ctx.globalAlpha = 1;
      });
    }
    // progress bar (open loop)
    ctx.fillStyle = withAlpha(I.ink, 0.1);
    ctx.fillRect(margin, h * 0.92, contentW, Math.max(1, h * 0.004));
    ctx.fillStyle = P[0];
    ctx.fillRect(margin, h * 0.92, contentW * f.progress, Math.max(1, h * 0.004));
  },
};
function fitHeadline(ctx: CanvasRenderingContext2D, text: string, maxW: number, startPx: number, name: string): number {
  let size = startPx;
  for (let i = 0; i < 24; i++) {
    ctx.font = font(name, 700, size);
    if (ctx.measureText(text).width <= maxW || size < 12) break;
    size *= 0.92;
  }
  return Math.max(12, size);
}

// ---------------------------------------------------------------- matrix-rain
interface Rain { y: number[]; speed: number[]; rnd: () => number }
export const matrixRain: SceneRenderer = {
  resize() { (this as { state?: Rain }).state = undefined; },
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const columns = clamp(Math.round(num(p.columns, 70)), 20, 200);
    const rate = clamp(num(p.rate, 1), 0.2, 4);
    const glyphs = str(p.glyphs, "") || "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉ0123456789" + sceneText(I).join("").replace(/\s/g, "");
    const cw = w / columns;
    const fontSize = Math.max(7, cw * 1.05);
    const rows = Math.ceil(h / fontSize);
    const self = this as { state?: Rain };
    if (!self.state || self.state.y.length !== columns) {
      const rnd = prng(I.seed + 7);
      self.state = { y: Array.from({ length: columns }, () => -rnd() * rows * 2), speed: Array.from({ length: columns }, () => 0.5 + rnd()), rnd };
    }
    const st = self.state;
    const P = I.palette.colors;
    ctx.fillStyle = withAlpha(I.bg, 0.28);
    ctx.fillRect(0, 0, w, h);
    ctx.font = font("JetBrains Mono", 600, fontSize);
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    const adv = (f.dt * rate * 22 * (1 + 0.6 * f.beat));
    for (let c = 0; c < columns; c++) {
      st.y[c] += adv * st.speed[c];
      if (st.y[c] - 14 > rows) st.y[c] = -st.rnd() * rows * 1.5;
      const head = Math.floor(st.y[c]);
      for (let r = Math.max(0, head - 13); r <= Math.min(rows, head); r++) {
        const tail = head - r;
        const ch = glyphs[Math.floor(hash01(c * 31 + r * 7 + Math.floor(f.t * 2 + r) * 13) * glyphs.length)];
        ctx.fillStyle = tail === 0 ? lighten(P[0], 0.55) : withAlpha(tail < 3 ? P[0] : P[2] || P[0], Math.max(0.06, 0.9 - tail * 0.08));
        ctx.fillText(ch, c * cw + cw / 2, r * fontSize);
      }
    }
  },
};
function lighten(hex: string, t: number) {
  const n = parseInt(hex.replace("#", ""), 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return `rgb(${Math.round(r + (255 - r) * t)},${Math.round(g + (255 - g) * t)},${Math.round(b + (255 - b) * t)})`;
}

// ---------------------------------------------------------------- ascii-field
export const asciiField: SceneRenderer = {
  render(ctx, I, f) {
    const { w, h } = I;
    const p = I.params;
    const charset = str(p.charset, " .:-=+*#%@") || " .:-=+*#%@";
    const cell = clamp(Math.round(num(p.cell, 12)), 6, 32);
    const invert = p.invert === true;
    const cols = Math.ceil(w / cell), rows = Math.ceil(h / cell);
    ctx.fillStyle = I.bg;
    ctx.fillRect(0, 0, w, h);
    ctx.font = font("JetBrains Mono", 500, cell * 0.95);
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const t = f.t * 0.25;
    const P = I.palette.colors;
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const x = (i / cols) * 4, y = (j / rows) * 2.25;
        let v = fbm(x + t, y + Math.sin(t * 0.7) * 0.5, I.seed + 3, 2);
        v = v + 0.18 * Math.sin(x * 2 - t * 2) + 0.12 * f.bass;
        if (invert) v = 1 - v;
        const idx = clamp(Math.floor(v * charset.length), 0, charset.length - 1);
        const ch = charset[idx];
        if (ch === " ") continue;
        const depth = clamp((v - 0.35) * 2.2, 0, 1);
        ctx.fillStyle = depth > 0.7 ? P[1] : withAlpha(P[0], 0.35 + 0.65 * depth);
        ctx.fillText(ch, i * cell + cell / 2, j * cell + cell / 2);
      }
    }
  },
};
