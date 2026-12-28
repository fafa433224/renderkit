/* WebGL compile + draw of the user's GLSL fragment shader (scene "glsl"). */
import type { Frame, PreviewInput, SceneRenderer } from "./engine";

const UNIFORMS = ["u_time", "u_resolution", "u_energy", "u_beat", "u_cut", "u_seed", "u_bass", "u_mid", "u_high", "u_progress"] as const;
const VERT_300 = "#version 300 es\nin vec2 p;\nvoid main(){ gl_Position = vec4(p, 0.0, 1.0); }\n";
const VERT_100 = "attribute vec2 p;\nvoid main(){ gl_Position = vec4(p, 0.0, 1.0); }\n";
const HEADER_300 = "#version 300 es\nprecision highp float;\n";

export interface GlslCompile { ok: boolean; error: string | null; variant: "300 es" | "100 es" | null }

interface Prog { prog: WebGLProgram; vert: string; loc: Record<string, WebGLUniformLocation | null> }

function compile(gl: WebGL2RenderingContext, type: number, src: string): { shader: WebGLShader | null; log: string } {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) return { shader: null, log: gl.getShaderInfoLog(sh) || "compile error" };
  return { shader: sh, log: gl.getShaderInfoLog(sh) || "" };
}
function link(gl: WebGL2RenderingContext, vert: string, frag: string): { prog: WebGLProgram | null; log: string } {
  const v = compile(gl, gl.VERTEX_SHADER, vert), f = compile(gl, gl.FRAGMENT_SHADER, frag);
  if (!v.shader || !f.shader) return { prog: null, log: [f.log && `fragment: ${f.log}`, v.log && `vertex: ${v.log}`].filter(Boolean).join("\n") };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, v.shader); gl.attachShader(prog, f.shader); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { const log = gl.getProgramInfoLog(prog) || "link error"; gl.deleteProgram(prog); return { prog: null, log }; }
  return { prog, log: "" };
}

function build(gl: WebGL2RenderingContext, source: string): { prog: Prog | null; error: string | null; variant: "300 es" | "100 es" | null } {
  let src = source.trim();
  if (!src) return { prog: null, error: "Shader is empty.", variant: null };
  // ANGLE requires #version on the very first line: move it up if comments precede it.
  const vdir = /^#\s*version[^\n]*$/m.exec(src);
  if (vdir && vdir.index !== 0) src = `${vdir[0]}\n${(src.slice(0, vdir.index) + src.slice(vdir.index + vdir[0].length)).replace(/^\s+/, "")}`;
  const hasVersion = vdir !== null;
  const attempts: { frag: string; vert: string; variant: "300 es" | "100 es" }[] = hasVersion
    ? [{ frag: `${src}\n`, vert: VERT_300, variant: "300 es" }]
    : [{ frag: HEADER_300 + src + "\n", vert: VERT_300, variant: "300 es" }, { frag: `${src}\n`, vert: VERT_100, variant: "100 es" }];
  let lastErr = "compile failed";
  for (const a of attempts) {
    const r = link(gl, a.vert, a.frag);
    if (r.prog) {
      const loc = Object.fromEntries(UNIFORMS.map((u) => [u, gl.getUniformLocation(r.prog!, u)])) as Prog["loc"];
      return { prog: { prog: r.prog, vert: a.vert, loc }, error: null, variant: a.variant };
    }
    lastErr = r.log;
  }
  return { prog: null, error: lastErr, variant: null };
}

interface GlslState { gl: WebGL2RenderingContext | null; source: string; prog: Prog | null; error: string | null; variant: "300 es" | "100 es" | null; buf: WebGLBuffer | null; w: number; h: number; lastCompile: number }

export function createGlslRenderer(): SceneRenderer & { state: GlslState; recompile: (source: string) => GlslCompile } {
  const state: GlslState = { gl: null, source: "", prog: null, error: null, variant: null, buf: null, w: 0, h: 0, lastCompile: 0 };
  const ensure = (w: number, h: number) => {
    if (!state.gl) {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl2", { antialias: false, preserveDrawingBuffer: false, premultipliedAlpha: false });
      if (!gl) { state.error = "WebGL 2 is not available in this browser."; return null; }
      state.gl = gl;
      state.buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, state.buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    }
    const gl = state.gl;
    if (state.w !== w || state.h !== h) { gl.canvas.width = Math.max(1, w); gl.canvas.height = Math.max(1, h); state.w = w; state.h = h; }
    return gl;
  };
  const recompile = (source: string): GlslCompile => {
    const gl = state.gl;
    state.source = source;
    state.lastCompile = performance.now();
    if (!gl) return { ok: false, error: state.error, variant: null };
    if (state.prog) { gl.deleteProgram(state.prog.prog); state.prog = null; }
    const r = build(gl, source);
    state.prog = r.prog; state.error = r.error; state.variant = r.variant;
    return { ok: !!r.prog, error: r.error, variant: r.variant };
  };
  return {
    state,
    recompile,
    dispose() { if (state.prog && state.gl) state.gl.deleteProgram(state.prog.prog); if (state.buf && state.gl) state.gl.deleteBuffer(state.buf); state.gl?.getExtension("WEBGL_lose_context")?.loseContext(); state.gl = null; state.prog = null; },
    render(ctx, I, f) {
      const { w, h } = I;
      const gl = ensure(w, h);
      if (!gl) { ctx.fillStyle = I.bg; ctx.fillRect(0, 0, w, h); return; }
      const src = String(I.params.shader || "");
      if (src !== state.source && performance.now() - state.lastCompile > 220) recompile(src);
      if (!state.prog) { ctx.fillStyle = I.bg; ctx.fillRect(0, 0, w, h); return; }
      const p = state.prog;
      gl.viewport(0, 0, w, h);
      gl.useProgram(p.prog);
      const loc = gl.getAttribLocation(p.prog, "p");
      if (loc >= 0) { gl.bindBuffer(gl.ARRAY_BUFFER, state.buf); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0); }
      const muted = I.audio.muted;
      const vals: Record<string, number> = {
        u_time: f.t, u_energy: muted ? 0 : (f.bass + f.mid + f.high) / 3, u_beat: muted ? 0 : f.beat, u_cut: muted ? 0 : f.cut,
        u_seed: I.seed, u_bass: muted ? 0 : f.bass, u_mid: muted ? 0 : f.mid, u_high: muted ? 0 : f.high, u_progress: f.progress,
      };
      for (const u of UNIFORMS) {
        if (!p.loc[u]) continue;
        if (u === "u_resolution") gl.uniform2f(p.loc[u], w, h);
        else gl.uniform1f(p.loc[u], vals[u] ?? 0);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      ctx.drawImage(gl.canvas, 0, 0, w, h);
    },
  };
}
