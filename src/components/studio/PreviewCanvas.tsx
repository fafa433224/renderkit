import { useCallback, useEffect, useRef, useState } from "react";
import { Maximize2, Pause, Play, RotateCcw } from "lucide-react";
import type { Frame, PreviewInput, SceneRenderer } from "../../lib/preview/engine";
import { TAU, clamp, num, withAlpha } from "../../lib/preview/engine";
import { createGlslRenderer } from "../../lib/preview/glsl";
import { getRenderer, PORTED_SCENES } from "../../lib/preview";
import { getPalette } from "../../lib/palettes";
import { readableInk } from "../../lib/color";
import { STATIC, sceneDef, textRequirement, useCapabilities } from "../../lib/capabilities";
import { cn } from "../../lib/cn";
import { fmtClock, sceneLabel } from "../../lib/format";
import type { StudioSpec } from "../../lib/spec";

interface Props {
  spec: StudioSpec;
  onGlslError?: (err: string | null) => void;
  className?: string;
  /** hide the transport bar */
  bare?: boolean;
}

const PRE_SHIM = (seed: number, duration: number, fps: number, w: number, h: number, aspect: string, events: string, cuts: string) =>
  `window.__SEED__=${seed};window.__RK__={width:${w},height:${h},fps:${fps},duration:${duration},aspect:"${aspect}",seed:${seed},frame:0,time:0,safeZone:0.05};` +
  `window.__EVENTS__=${events};window.__CUTS__=${cuts};`;

/** Virtual clock for custom scenes: seeks WAAPI + calls window.renderFrame(time, frame, __RK__). */
const POST_SHIM = `(function(){
  var fps=window.__RK__.fps,dur=window.__RK__.duration,t=0,playing=true,speed=1,last=null,frame=0;
  function seek(time){t=((time%dur)+dur)%dur;frame=Math.round(t*fps);window.__RK__.time=t;window.__RK__.frame=frame;
    try{document.getAnimations().forEach(function(a){a.currentTime=t*1000;});}catch(e){}
    if(typeof window.renderFrame==="function"){try{window.renderFrame(t,frame,window.__RK__);}catch(e){console.error(e);}}}
  window.__SEEK__=function(f){seek(f/fps);};
  function loop(now){requestAnimationFrame(loop);if(last==null)last=now;var dt=Math.min(0.05,(now-last)/1000);last=now;
    if(playing){t=(t+dt*speed)%dur;seek(t);}}
  window.addEventListener("message",function(ev){var m=ev.data||{};if(m.type!=="rk-ctrl")return;
    if(typeof m.playing==="boolean")playing=m.playing;if(typeof m.time==="number")seek(m.time);if(typeof m.speed==="number")speed=m.speed;
    if(m.rerender)seek(t);});
  requestAnimationFrame(loop);seek(0);})();`;

const escapeScript = (s: string) => s.replace(/<\/script/gi, "<\\/script");

export function PreviewCanvas({ spec, onGlslError, className, bare }: Props) {
  const { caps } = useCapabilities();
  const capsRef = useRef(caps);
  capsRef.current = caps;
  const wrapRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef({ w: 640, h: 360 });
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const specRef = useRef(spec);
  specRef.current = spec;
  const timeRef = useRef(0);
  const playingRef = useRef(true);
  const rendererRef = useRef<SceneRenderer | null>(null);
  const rendererIdRef = useRef("");
  const [cssSize, setCssSize] = useState({ w: 640, h: 360 });
  const [playing, setPlaying] = useState(true);
  const [time, setTime] = useState(0);
  const [glslError, setGlslError] = useState<string | null>(null);
  const [customSrcdoc, setCustomSrcdoc] = useState<string | null>(null);
  const sceneId = spec.scene.id;
  const def = sceneDef(caps, sceneId);
  const descRef = useRef(def?.desc || "");
  descRef.current = def?.desc || "";
  const needsText = textRequirement(caps, sceneId) === "required";

  // measure the available box
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      boxRef.current = { w: r.width, h: r.height };
      setCssSize({ w: r.width, h: r.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // custom scene → sandboxed iframe document (debounced while typing)
  useEffect(() => {
    if (sceneId !== "custom") { setCustomSrcdoc(null); return; }
    const { scene } = spec;
    const [w, h] = STATIC.aspects[spec.aspect] || [1280, 720];
    const timer = window.setTimeout(() => {
      setCustomSrcdoc(
        `<!doctype html><html><head><meta charset="utf-8"><style>${scene.css}</style></head><body>${scene.html}` +
        `<script>${PRE_SHIM(spec.seed ?? 1, spec.duration, spec.fps, w, h, spec.aspect, JSON.stringify(spec.audio.sfx).replace(/</g, "\\u003c"), JSON.stringify(spec.rhythm.cuts))}</script>` +
        `<script>${escapeScript(scene.js)}</script><script>${escapeScript(POST_SHIM)}</script></body></html>`,
      );
    }, 200);
    return () => window.clearTimeout(timer);
  }, [sceneId, spec.scene.html, spec.scene.css, spec.scene.js, spec.aspect, spec.duration, spec.fps, spec.seed, spec.audio.sfx, spec.rhythm.cuts]);

  // drive the iframe's virtual clock
  const paramKey = `${sceneId}|${spec.common.palette}|${spec.common.bg}|${spec.common.speed}|${spec.common.intensity}|${spec.common.hueShift}|${spec.common.glow}|${spec.common.zoom}`;
  useEffect(() => {
    if (sceneId !== "custom" || !customSrcdoc) return;
    iframeRef.current?.contentWindow?.postMessage({ type: "rk-ctrl", playing, time: timeRef.current, speed: spec.common.speed, rerender: true }, "*");
  }, [sceneId, playing, customSrcdoc, spec.common.speed, paramKey]);

  // render loop (one for the lifetime of the component)
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let lastUi = 0;
    let lastErr: string | null | undefined;
    let size = { w: 0, h: 0 };
    const scene = document.createElement("canvas");
    const sctx = scene.getContext("2d")!;
    const temp = document.createElement("canvas");
    const tctx = temp.getContext("2d")!;
    const grain = makeGrain();

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const S = specRef.current;
      const id = S.scene.id;
      if (playingRef.current) timeRef.current = (timeRef.current + dt * S.common.speed) % S.duration;
      if (now - lastUi > 90) { lastUi = now; setTime(timeRef.current); }
      if (id === "custom") return; // the iframe draws itself
      const canvas = canvasRef.current;
      if (!canvas) return;
      // backing size: fitted css size × dpr, capped at the aspect's full resolution
      const [bw, bh] = STATIC.aspects[S.aspect] || [1280, 720];
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const fit = Math.max(0.1, Math.min(boxRef.current.w / bw, boxRef.current.h / bh));
      const W = clamp(Math.round((bw * fit * dpr) / 2) * 2, 320, bw);
      const H = clamp(Math.round((W * bh) / bw / 2) * 2, 180, bh);
      if (scene.width !== W || scene.height !== H) {
        scene.width = temp.width = W; scene.height = temp.height = H;
        size = { w: W, h: H };
        rendererRef.current?.resize?.(W, H);
      }
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; } // fresh canvas after a remount
      const ctx = canvas.getContext("2d")!;
      if (rendererIdRef.current !== id) {
        rendererRef.current?.dispose?.();
        rendererIdRef.current = id;
        rendererRef.current = id === "glsl" ? createGlslRenderer() : getRenderer(id, descRef.current);
        rendererRef.current.resize?.(size.w, size.h);
        timeRef.current = 0;
      }
      const renderer = rendererRef.current;
      if (!renderer) return;
      const palette = getPalette(S.common.palette, S.common.hueShift);
      const bg = S.common.bg || palette.bg;
      const bpm = S.audio.musicOn ? musicBpm(S, capsRef.current) : S.audio.bpm;
      const I: PreviewInput = {
        w: W, h: H, palette, bg, ink: readableInk(bg), text: S.text,
        params: id === "glsl" ? { shader: S.scene.shader } : S.scene.params,
        common: { speed: S.common.speed, intensity: S.common.intensity, glow: S.common.glow, zoom: S.common.zoom, kaleido: S.common.kaleido },
        fps: S.fps, duration: S.duration,
        audio: { bpm, muted: S.audio.mute, hasMusic: S.audio.musicOn, sfx: S.audio.sfx, cuts: S.rhythm.cuts },
        seed: S.seed ?? 1,
      };
      const f = computeFrame(I, timeRef.current, dt);
      sctx.save();
      sctx.fillStyle = bg;
      sctx.fillRect(0, 0, W, H);
      const z = S.common.zoom;
      if (z !== 1) { sctx.translate(W / 2, H / 2); sctx.scale(z, z); sctx.translate(-W / 2, -H / 2); }
      try { renderer.render(sctx, I, f); } catch (e) { console.warn("preview error", e); }
      sctx.restore();
      if (Math.round(S.common.kaleido) > 1) kaleido(sctx, tctx, W, H, Math.round(S.common.kaleido));

      // ---- post FX → visible canvas
      ctx.save();
      ctx.filter = `contrast(${S.post.contrast}) saturate(${S.post.saturation})`;
      ctx.drawImage(scene, 0, 0);
      ctx.restore();
      if (S.post.temperature) {
        ctx.globalCompositeOperation = "soft-light";
        ctx.fillStyle = withAlpha(S.post.temperature > 0 ? "#ff9a3c" : "#3c8cff", Math.abs(S.post.temperature) * 0.6);
        ctx.fillRect(0, 0, W, H);
        ctx.globalCompositeOperation = "source-over";
      }
      if (S.post.bloom > 0) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = S.post.bloom * 0.55;
        ctx.filter = "blur(6px) brightness(1.1)";
        ctx.drawImage(scene, 0, 0);
        ctx.restore();
      }
      if (S.post.vignette > 0) {
        const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) / 2);
        g.addColorStop(0, "rgba(0,0,0,0)");
        g.addColorStop(1, `rgba(0,0,0,${clamp(S.post.vignette, 0, 1) * 0.9})`);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
      }
      if (S.post.grain > 0) {
        ctx.globalAlpha = S.post.grain * 0.35;
        const ox = Math.floor(Math.random() * 128), oy = Math.floor(Math.random() * 128);
        for (let y = -oy; y < H; y += 128) for (let x = -ox; x < W; x += 128) ctx.drawImage(grain, x, y);
        ctx.globalAlpha = 1;
      }
      drawCaptions(ctx, S, W, H, timeRef.current);
      if (S.watermark.on && S.watermark.text.trim()) drawWatermark(ctx, S, W, H);
      if (S.post.letterbox > 0) { const bar = Math.round(H * S.post.letterbox); ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, bar); ctx.fillRect(0, H - bar, W, bar); }
      const err = (renderer as unknown as { state?: { error: string | null } }).state?.error ?? null;
      if (err !== lastErr) { lastErr = err; setGlslError(err); }
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); rendererRef.current?.dispose?.(); rendererRef.current = null; rendererIdRef.current = ""; };
  }, []);
  useEffect(() => { onGlslError?.(glslError); }, [glslError, onGlslError]);

  // css box keeping the spec aspect inside the measured container
  const [aw, ah] = STATIC.aspects[spec.aspect] || [1280, 720];
  const scale = Math.min(cssSize.w / aw, cssSize.h / ah);
  const cssW = Math.max(1, Math.floor(aw * scale)), cssH = Math.max(1, Math.floor(ah * scale));

  const toggle = useCallback(() => { playingRef.current = !playingRef.current; setPlaying(playingRef.current); }, []);
  const restart = useCallback(() => { timeRef.current = 0; playingRef.current = true; setPlaying(true); setTime(0); }, []);
  const seek = (v: number) => { timeRef.current = v; setTime(v); };

  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <div ref={wrapRef} className="relative flex h-full min-h-0 w-full items-center justify-center overflow-hidden rounded-xl border border-line rk-grid-bg">
        <div style={{ width: cssW, height: cssH }} className="relative overflow-hidden rounded-md bg-black shadow-[0_30px_80px_-30px_rgba(0,0,0,0.9)]">
          {sceneId === "custom" && customSrcdoc ? (
            <iframe ref={iframeRef} title="Custom scene preview" sandbox="allow-scripts" srcDoc={customSrcdoc} className="absolute inset-0 h-full w-full border-0 bg-black" />
          ) : (
            <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-label={`Preview of the ${sceneLabel(sceneId)} scene`} role="img" />
          )}
          {glslError && (
            <div className="absolute bottom-2 left-2 right-2 max-h-[45%] overflow-auto rounded-lg border border-err/40 bg-black/85 p-2.5 font-mono text-[10.5px] leading-[1.45] text-err backdrop-blur">
              <div className="mb-1 font-sans text-[10px] font-semibold uppercase tracking-wider text-err/90">Shader did not compile</div>
              <pre className="whitespace-pre-wrap">{glslError}</pre>
            </div>
          )}
          {sceneId === "custom" && !customSrcdoc && (
            <div className="absolute inset-0 flex items-center justify-center text-xs text-ink-3">Nothing to preview: add HTML or JS in the Scene tab.</div>
          )}
          {needsText && !spec.text.lines.some((l) => l.trim()) && !spec.text.headline.trim() && (
            <div className="pointer-events-none absolute left-2 top-2 rounded-md border border-warn/40 bg-black/70 px-2 py-1 text-[10px] font-medium text-warn backdrop-blur">
              This scene needs text · add lines in the Text tab
            </div>
          )}
        </div>
        <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-1.5">
          <span className="rounded-md border border-line bg-black/60 px-2 py-1 font-mono text-[10px] text-ink-2 backdrop-blur">{sceneLabel(sceneId)}</span>
          <span className="rounded-md border border-line bg-black/60 px-2 py-1 font-mono text-[10px] text-ink-3 backdrop-blur">{spec.aspect} · {spec.fps} fps</span>
          {sceneId !== "custom" && sceneId !== "glsl" && !PORTED_SCENES.includes(sceneId) && (
            <span className="rounded-md border border-warn/30 bg-black/60 px-2 py-1 text-[10px] text-warn backdrop-blur">placeholder</span>
          )}
        </div>
      </div>
      {!bare && (
        <div className="flex items-center gap-2">
          <button type="button" onClick={toggle} aria-label={playing ? "Pause preview" : "Play preview"} className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-ink transition-colors hover:border-line-2 hover:text-accent">
            {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          </button>
          <input
            type="range"
            role="slider"
            aria-label="Preview position"
            className="rk-range min-w-0 flex-1"
            min={0}
            max={spec.duration}
            step={0.01}
            value={time}
            onChange={(e) => seek(Number(e.target.value))}
            onPointerDown={() => { playingRef.current = false; }}
            onPointerUp={() => { playingRef.current = playing; }}
            style={{ ["--p" as string]: `${(time / spec.duration) * 100}%` }}
          />
          <span className="shrink-0 font-mono text-[11px] text-ink-2 tabular">{fmtClock(time, true)} <span className="text-ink-4">/ {fmtClock(spec.duration)}</span></span>
          <button type="button" onClick={restart} aria-label="Restart preview" className="rk-tip flex size-7 shrink-0 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink" data-tip="Restart">
            <RotateCcw className="size-3.5" />
          </button>
          <button type="button" onClick={() => (document.fullscreenElement ? document.exitFullscreen() : wrapRef.current?.requestFullscreen?.())} aria-label="Fullscreen preview" className="rk-tip hidden size-7 shrink-0 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink md:flex" data-tip="Fullscreen">
            <Maximize2 className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

function musicBpm(S: StudioSpec, caps: { musicStyles?: Record<string, { bpm?: number }> }): number {
  return S.audio.music.bpm || caps.musicStyles?.[S.audio.musicStyle]?.bpm || 120;
}

/** Audio pulses simulated from bpm / SFX / cuts (scaled by intensity; 0 when muted). */
export function computeFrame(I: PreviewInput, t: number, dt: number): Frame {
  const bpm = I.audio.bpm || 120;
  const beatLen = 60 / bpm;
  const ph = (t % beatLen) / beatLen;
  const barPh = (t % (beatLen * 4)) / (beatLen * 4);
  const scale = I.audio.muted ? 0 : clamp(I.common.intensity, 0, 2);
  let cut = 0;
  for (const c of I.audio.cuts || []) { const d = Math.abs(t - c); if (d < 0.3) cut = Math.max(cut, 1 - d * 3.3); }
  let sfx = 0;
  for (const e of I.audio.sfx || []) if (e.time <= t) sfx = Math.max(sfx, clamp(num(e.amp, 0.5), 0, 1.5) * Math.max(0, 1 - (t - e.time) * 3.5));
  const halfPh = (t % (beatLen / 2)) / (beatLen / 2);
  return {
    t, dt, frame: Math.round(t * I.fps), progress: t / I.duration,
    beat: Math.pow(1 - ph, 4) * scale,
    bar: Math.pow(1 - barPh, 3) * scale,
    bass: Math.pow(1 - ph, 4) * scale,
    mid: (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(TAU * t * (bpm / 60) * 0.5))) * scale,
    high: Math.pow(1 - halfPh, 3) * 0.8 * scale,
    cut: cut * scale,
    sfx: sfx * scale,
  };
}

function kaleido(s: CanvasRenderingContext2D, t: CanvasRenderingContext2D, W: number, H: number, k: number) {
  t.clearRect(0, 0, W, H);
  t.drawImage(s.canvas, 0, 0);
  s.clearRect(0, 0, W, H);
  const R = Math.hypot(W, H);
  s.save();
  s.translate(W / 2, H / 2);
  for (let i = 0; i < k; i++) {
    s.save();
    s.rotate((i * TAU) / k);
    s.beginPath();
    s.moveTo(0, 0);
    s.arc(0, 0, R, -Math.PI / k, Math.PI / k);
    s.closePath();
    s.clip();
    if (i % 2) s.scale(-1, 1);
    s.drawImage(t.canvas, -W / 2, -H / 2);
    s.restore();
  }
  s.restore();
}

function makeGrain(): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const img = g.createImageData(128, 128);
  for (let i = 0; i < img.data.length; i += 4) { const v = 128 + (Math.random() - 0.5) * 255; img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255; }
  g.putImageData(img, 0, 0);
  return c;
}

/** Burned-in caption preview for the active voiceover text/segment. */
function drawCaptions(ctx: CanvasRenderingContext2D, S: StudioSpec, W: number, H: number, t: number) {
  const c = S.captions;
  const vo = S.voice;
  const enabled = c.enabled === "on" || (c.enabled === "auto" && vo.on);
  if (!enabled || !vo.on) return;
  let text = "";
  if (vo.mode === "segments") {
    let cur: { time: number; text: string; gap: number | null } | null = null;
    for (const sgm of [...vo.segments].sort((a, b) => a.time - b.time)) if (sgm.time <= t) cur = sgm;
    if (cur && t - cur.time > cur.text.length / 14 + (cur.gap ?? 0.25)) cur = null;
    text = cur?.text ?? "";
  } else {
    const chars = vo.text.length;
    const speech = Math.min(S.duration - vo.leadIn, chars / 14);
    if (t >= vo.leadIn && t <= vo.leadIn + speech && chars) {
      const pos = ((t - vo.leadIn) / speech) * chars;
      const chunks = captionChunks(vo.text, c.maxChars);
      const cur = chunks.find((k) => pos >= k.start && pos < k.end) || chunks[chunks.length - 1];
      text = vo.text.slice(cur.start, cur.end).trim();
    }
  }
  if (!text) return;
  const size = 13 * c.scale * (H / 360);
  const x = c.align === "left" ? W * 0.06 : c.align === "right" ? W * 0.94 : W / 2;
  const y = c.position === "top" ? H * 0.1 : c.position === "center" ? H / 2 : H * 0.9;
  ctx.save();
  ctx.font = `600 ${size}px "Plus Jakarta Sans", system-ui, sans-serif`;
  ctx.textAlign = c.align;
  ctx.textBaseline = "middle";
  const tw = ctx.measureText(text).width;
  const style = c.style === "auto" ? "boxed" : c.style;
  if (style === "boxed" || style === "caption" || style === "lower-third") {
    const pad = size * 0.45;
    ctx.fillStyle = style === "caption" ? "rgba(0,0,0,0.85)" : "rgba(10,10,12,0.85)";
    const bx = x - (c.align === "center" ? tw / 2 + pad : c.align === "right" ? tw + pad : -pad);
    ctx.fillRect(bx, y - size * 0.9, tw + pad * 2, size * 1.8);
    if (style === "lower-third") { ctx.fillStyle = "#F2B705"; ctx.fillRect(bx, y + size * 0.9 - 2, tw + pad * 2, 2); }
  } else {
    ctx.shadowColor = "rgba(0,0,0,0.9)";
    ctx.shadowBlur = 6;
  }
  if (style === "karaoke") {
    const words = text.split(" ");
    const k = clamp((t % 2) / 2, 0, 1) * words.length;
    let wx = x - (c.align === "center" ? tw / 2 : c.align === "right" ? tw : 0);
    words.forEach((w, i) => { ctx.fillStyle = i < k ? "#F2B705" : "rgba(244,244,245,0.55)"; ctx.fillText(w, wx, y); wx += ctx.measureText(w + " ").width; });
  } else {
    ctx.fillStyle = "#F4F4F5";
    ctx.fillText(text, x, y);
  }
  ctx.restore();
}

/** Split text into caption lines at word boundaries (maxChars) → char ranges. */
function captionChunks(text: string, maxChars: number): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  let start = 0, lastEnd = 0;
  while ((m = re.exec(text))) {
    if (m.index + m[0].length - start > maxChars && m.index > start) { out.push({ start, end: lastEnd }); start = m.index; }
    lastEnd = m.index + m[0].length;
  }
  if (lastEnd > start) out.push({ start, end: lastEnd });
  return out.length ? out : [{ start: 0, end: text.length }];
}

function drawWatermark(ctx: CanvasRenderingContext2D, S: StudioSpec, W: number, H: number) {
  const size = Math.max(9, H * 0.028);
  const pad = H * 0.03;
  const pos = S.watermark.position;
  ctx.save();
  ctx.globalAlpha = S.watermark.opacity;
  ctx.font = `600 ${size}px "Plus Jakarta Sans", system-ui, sans-serif`;
  ctx.fillStyle = "#F4F4F5";
  ctx.shadowColor = "rgba(0,0,0,0.8)";
  ctx.shadowBlur = 4;
  ctx.textAlign = pos.includes("r") ? "right" : "left";
  ctx.textBaseline = pos.startsWith("t") ? "top" : "bottom";
  ctx.fillText(S.watermark.text, pos.includes("r") ? W - pad : pad, pos.startsWith("t") ? pad : H - pad);
  ctx.restore();
}
