import { useEffect, useMemo, useRef, useState } from "react";
import { computeEventEnergy, hashSeed } from "../lib/renderkitRuntime";
import type { AspectRatio, TimelineEvent } from "../types/renderkit";

interface ShaderCanvasProps {
  shaderSource: string;
  aspect: AspectRatio;
  frame: number;
  fps: number;
  seedKey: string;
  events: TimelineEvent[];
  cutTimes: number[];
  headlineText?: string;
  sublineText?: string;
  showSafeZones?: boolean;
  className?: string;
}

const VERTEX_SHADER = `#version 300 es
in vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

export function ShaderCanvas({
  shaderSource,
  aspect,
  frame,
  fps,
  seedKey,
  events,
  cutTimes,
  headlineText = "",
  sublineText = "",
  showSafeZones = false,
  className = "",
}: ShaderCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const glStateRef = useRef<{
    gl: WebGL2RenderingContext;
    program: WebGLProgram;
  } | null>(null);
  const [shaderError, setShaderError] = useState<string | null>(null);

  const seedValue = useMemo(() => (hashSeed(seedKey) % 10000) / 10000, [seedKey]);
  const renderDims = aspect === "9:16" ? { w: 360, h: 640 } : aspect === "1:1" ? { w: 480, h: 480 } : { w: 640, h: 360 };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true, antialias: false });
    if (!gl) {
      setShaderError("WebGL2 is not available in this browser context.");
      return;
    }

    const vs = gl.createShader(gl.VERTEX_SHADER);
    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    if (!vs || !fs) return;

    gl.shaderSource(vs, VERTEX_SHADER);
    gl.compileShader(vs);
    if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
      setShaderError(gl.getShaderInfoLog(vs) || "Vertex shader compilation failed.");
      return;
    }

    gl.shaderSource(fs, shaderSource);
    gl.compileShader(fs);
    if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      setShaderError(gl.getShaderInfoLog(fs) || "Fragment shader compilation failed.");
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return;
    }

    const program = gl.createProgram();
    if (!program) return;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      setShaderError(gl.getProgramInfoLog(program) || "Shader program link failed.");
      gl.deleteProgram(program);
      return;
    }

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, "a_pos");
    if (loc >= 0) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    }

    setShaderError(null);
    glStateRef.current = { gl, program };

    return () => {
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (buf) gl.deleteBuffer(buf);
      glStateRef.current = null;
    };
  }, [shaderSource]);

  useEffect(() => {
    const state = glStateRef.current;
    const canvas = canvasRef.current;
    if (!state || !canvas) return;

    const { gl, program } = state;
    const time = frame / Math.max(1, fps);
    const energy = computeEventEnergy(events, time);
    let cutIdx = 0;
    for (let i = 0; i < cutTimes.length; i++) {
      if (time >= cutTimes[i]) cutIdx = i + 1;
    }

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(program);

    const uTime = gl.getUniformLocation(program, "u_time");
    const uRes = gl.getUniformLocation(program, "u_resolution");
    const uEnergy = gl.getUniformLocation(program, "u_energy");
    const uSeed = gl.getUniformLocation(program, "u_seed");
    const uCut = gl.getUniformLocation(program, "u_cut");

    if (uTime) gl.uniform1f(uTime, time);
    if (uRes) gl.uniform2f(uRes, canvas.width, canvas.height);
    if (uEnergy) gl.uniform1f(uEnergy, energy);
    if (uSeed) gl.uniform1f(uSeed, seedValue);
    if (uCut) gl.uniform1f(uCut, cutIdx);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }, [frame, fps, events, cutTimes, seedValue, shaderError, renderDims.w, renderDims.h]);

  const time = frame / Math.max(1, fps);
  const energy = computeEventEnergy(events, time);
  const scaleSpring = 1 + Math.min(0.14, energy * 0.06);

  return (
    <div
      className={`relative overflow-hidden bg-[#050505] border border-zinc-800 rounded-xl ${className}`}
      style={{
        aspectRatio: aspect === "9:16" ? "9 / 16" : aspect === "1:1" ? "1 / 1" : "16 / 9",
      }}
    >
      <canvas
        ref={canvasRef}
        width={renderDims.w}
        height={renderDims.h}
        className="w-full h-full block object-cover"
      />

      {/* Deterministic Kinetic Typography Layer */}
      {(headlineText || sublineText) && (
        <div
          className={`pointer-events-none absolute inset-x-6 flex flex-col items-center text-center ${
            aspect === "9:16" ? "top-[24%]" : "inset-y-0 justify-center"
          }`}
          style={{
            transform: `scale(${scaleSpring.toFixed(4)})`,
            transition: "transform 60ms linear",
          }}
        >
          <div className="bg-gradient-to-t from-black/75 via-black/45 to-black/20 px-4 py-2.5 rounded-lg backdrop-blur-[2px]">
            {headlineText && (
              <div className="font-display text-lg md:text-xl font-bold tracking-tight text-zinc-50 drop-shadow">
                {headlineText}
              </div>
            )}
            {sublineText && (
              <div className="text-xs text-zinc-200/90 mt-0.5">{sublineText}</div>
            )}
          </div>
        </div>
      )}

      {/* Aspect-Aware Safe Zone Overlay */}
      {showSafeZones && (
        <div className="pointer-events-none absolute inset-0 text-[11px] font-mono text-[#F2B705]">
          <div
            className="absolute inset-x-0 top-0 border-b border-dashed border-[#F2B705]/60 bg-[#F2B705]/10 px-2.5 py-1"
            style={{ height: aspect === "9:16" ? "10%" : "6%" }}
          >
            Top platform overlay safe margin ({aspect === "9:16" ? "10%" : "6%"})
          </div>
          {aspect === "9:16" && (
            <div className="absolute inset-x-4 top-[18%] h-[18%] border border-dashed border-zinc-200/40 rounded flex items-start justify-end p-1.5 text-zinc-200/80">
              Upper-third hook zone
            </div>
          )}
          <div
            className="absolute inset-x-0 bottom-0 border-t border-dashed border-[#F2B705]/60 bg-[#F2B705]/10 px-2.5 py-1 flex items-end"
            style={{ height: aspect === "9:16" ? "20%" : "8%" }}
          >
            Bottom platform UI exclusion ({aspect === "9:16" ? "20%" : "8%"})
          </div>
        </div>
      )}

      {shaderError && (
        <div className="absolute inset-0 bg-zinc-950/95 p-4 flex flex-col justify-center text-xs font-mono text-red-400 overflow-auto">
          <div className="font-semibold text-red-300 mb-1">GLSL Compile Error</div>
          <pre className="whitespace-pre-wrap">{shaderError}</pre>
        </div>
      )}
    </div>
  );
}
