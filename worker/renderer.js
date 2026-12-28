#!/usr/bin/env node
/**
 * RenderKit v1 — Deterministic Frame-by-Frame Playwright + FFmpeg Pipe Renderer
 * - Boots Headless Chrome with CPU Vulkan flags (no X server)
 * - Injects Virtual Clock (__RK__, __SEEK__), Shared Timeline (__EVENTS__, __CUTS__, __SEED__),
 *   and Shader/Motion/Safe-Zone helpers
 * - Validates Frame 0 is non-blank (Three-Second Contract)
 * - Pipes raw PNG frames directly into FFmpeg libx264
 */

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { chromium } from "playwright";

function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function buildInjectedRuntime(payload, events) {
  const width = Number(payload.width) || 1280;
  const height = Number(payload.height) || 720;
  const fps = Number(payload.fps) || 30;
  const duration = Number(payload.duration) || 5;
  const seed = hashSeed(String(payload.jobId || payload.concept || "renderkit"));
  const cuts = Array.isArray(payload.rhythm?.cutTimes) ? payload.rhythm.cutTimes : [];
  const aspect = payload.aspect || (height > width ? "9:16" : width === height ? "1:1" : "16:9");

  return `
    window.__SEED__ = ${seed};
    window.__EVENTS__ = ${JSON.stringify(events || [])};
    window.__CUTS__ = ${JSON.stringify(cuts)};
    window.__RK__ = {
      width: ${width},
      height: ${height},
      fps: ${fps},
      duration: ${duration},
      aspect: ${JSON.stringify(aspect)},
      seed: ${seed},
      frame: 0,
      time: 0,
      safeZone: ${JSON.stringify(
        aspect === "9:16"
          ? { topPct: 0.1, bottomPct: 0.2, hookZoneY: 0.28 }
          : { topPct: 0.06, bottomPct: 0.08, hookZoneY: 0.4 }
      )}
    };

    // Deterministic PRNG & Motion/Color Helpers (No Templates)
    window.__RK_HELPERS__ = {
      rand(n) {
        const x = Math.sin(window.__SEED__ * 0.001 + n * 12.9898) * 43758.5453;
        return x - Math.floor(x);
      },
      spring(t, stiffness = 180, damping = 18) {
        if (t <= 0) return 0;
        const w = Math.sqrt(stiffness);
        const zeta = damping / (2 * w);
        if (zeta < 1) {
          const wd = w * Math.sqrt(1 - zeta * zeta);
          return 1 - Math.exp(-zeta * w * t) * (Math.cos(wd * t) + (zeta * w / wd) * Math.sin(wd * t));
        }
        return 1 - Math.exp(-w * t) * (1 + w * t);
      },
      eventEnergy(time, decay = 0.28) {
        let energy = 0;
        for (const ev of window.__EVENTS__) {
          const dt = time - ev.time;
          if (dt >= 0 && dt < 1.5) {
            energy += (ev.intensity ?? ev.amp ?? 0.8) * Math.exp(-dt / decay);
          }
        }
        return Math.min(1.5, energy);
      },
      cutIndex(time) {
        let idx = 0;
        for (let i = 0; i < window.__CUTS__.length; i++) {
          if (time >= window.__CUTS__[i]) idx = i + 1;
        }
        return idx;
      },
      seededPalette() {
        const h0 = (window.__SEED__ % 360);
        const h1 = (h0 + 137) % 360;
        return {
          primary: \`hsl(\${h0}, 82%, 58%)\`,
          secondary: \`hsl(\${h1}, 78%, 54%)\`,
          ink: "#F4F4F5",
          canvas: "#050505"
        };
      }
    };

    window.__SEEK__ = async (frame) => {
      const time = frame / ${fps};
      window.__RK__.frame = frame;
      window.__RK__.time = time;

      document.getAnimations().forEach((anim) => {
        anim.pause();
        anim.currentTime = time * 1000;
      });

      if (typeof window.renderFrame === "function") {
        await window.renderFrame(time, frame, window.__RK__);
      }
      if (typeof window.renderOverlay === "function") {
        await window.renderOverlay(time, frame, window.__RK__);
      }
    };
  `;
}

function buildSceneDocument(payload, events) {
  const runtime = buildInjectedRuntime(payload, events);
  const shaderSource = payload.visual?.scene ? JSON.stringify(payload.visual.scene) : "null";

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: ${payload.width}px;
      height: ${payload.height}px;
      overflow: hidden;
      background: #050505;
      position: relative;
    }
    ${payload.css || ""}
  </style>
</head>
<body>
  ${payload.html}
  <script>${runtime}</script>
  <script>
    const __SHADER_SRC__ = ${shaderSource};
    if (__SHADER_SRC__ && typeof window.renderFrame !== "function") {
      const canvas = document.getElementById("rk-canvas") || document.querySelector("canvas") || (() => {
        const c = document.createElement("canvas");
        document.body.appendChild(c);
        return c;
      })();
      canvas.width = window.__RK__.width;
      canvas.height = window.__RK__.height;
      const gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true });
      if (gl) {
        const vsSrc = \`#version 300 es
          in vec2 a_pos;
          void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }\`;
        const vs = gl.createShader(gl.VERTEX_SHADER);
        gl.shaderSource(vs, vsSrc);
        gl.compileShader(vs);
        const fs = gl.createShader(gl.FRAGMENT_SHADER);
        gl.shaderSource(fs, __SHADER_SRC__);
        gl.compileShader(fs);
        const prog = gl.createProgram();
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.linkProgram(prog);
        gl.useProgram(prog);
        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
        const loc = gl.getAttribLocation(prog, "a_pos");
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

        window.renderFrame = (time, frame, rk) => {
          gl.viewport(0, 0, rk.width, rk.height);
          const uTime = gl.getUniformLocation(prog, "u_time");
          const uRes = gl.getUniformLocation(prog, "u_resolution");
          const uEnergy = gl.getUniformLocation(prog, "u_energy");
          const uSeed = gl.getUniformLocation(prog, "u_seed");
          const uCut = gl.getUniformLocation(prog, "u_cut");
          const uProg = gl.getUniformLocation(prog, "u_progress");
          if (uTime) gl.uniform1f(uTime, time);
          if (uRes) gl.uniform2f(uRes, rk.width, rk.height);
          if (uEnergy) gl.uniform1f(uEnergy, window.__RK_HELPERS__.eventEnergy(time));
          if (uSeed) gl.uniform1f(uSeed, (rk.seed % 10000) / 10000);
          if (uCut) gl.uniform1f(uCut, window.__RK_HELPERS__.cutIndex(time));
          if (uProg) gl.uniform1f(uProg, Math.min(1, Math.max(0, time / Math.max(0.001, rk.duration))));
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        };
      }
    }
  </script>
  <script>${payload.js || ""}</script>
</body>
</html>`;
}

export async function renderFramesToVideo(payload, events, outDir) {
  const width = Number(payload.width) || 1280;
  const height = Number(payload.height) || 720;
  const fps = Number(payload.fps) || 30;
  const duration = Number(payload.duration) || 5;
  const totalFrames = Math.max(1, Math.round(fps * duration));
  const isPreview = width <= 1280 && height <= 1280;

  const sceneHtmlPath = path.join(outDir, "scene.html");
  const videoOnlyPath = path.join(outDir, "video_only.mp4");
  fs.writeFileSync(sceneHtmlPath, buildSceneDocument(payload, events), "utf8");

  const chromePath = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) =>
    fs.existsSync(p)
  );
  const browser = await chromium.launch({
    headless: true,
    ...(chromePath ? { executablePath: chromePath } : {}),
    args: [
      "--headless=new",
      "--no-sandbox",
      "--ignore-gpu-blocklist",
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--enable-webgl",
      "--disable-dev-shm-usage",
      "--disable-background-timer-throttling",
    ],
  });

  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await page.goto(`file://${sceneHtmlPath}`, { waitUntil: "networkidle" });

  const ffmpegArgs = [
    "-y",
    "-f", "image2pipe",
    "-vcodec", "png",
    "-r", String(fps),
    "-i", "-",
    "-c:v", "libx264",
    "-preset", isPreview ? "ultrafast" : "veryfast",
    "-crf", isPreview ? "28" : "23",
    "-pix_fmt", "yuv420p",
    "-movflags", "+faststart",
    videoOnlyPath,
  ];

  const ffmpeg = spawn("ffmpeg", ffmpegArgs, { stdio: ["pipe", "inherit", "inherit"] });

  const ffmpegDone = new Promise((resolve, reject) => {
    ffmpeg.on("close", (code) => {
      if (code === 0) resolve(videoOnlyPath);
      else reject(new Error(`FFmpeg exited with code ${code}`));
    });
    ffmpeg.on("error", reject);
  });

  try {
    for (let frame = 0; frame < totalFrames; frame++) {
      await page.evaluate((f) => window.__SEEK__(f), frame);
      const pngBuffer = await page.screenshot({ type: "png" });

      if (frame === 0 && payload.hook?.requireNonBlankFrame0 !== false) {
        // Basic non-empty buffer guard for Frame 0 contract
        if (pngBuffer.length < 1500) {
          throw new Error("Three-Second Contract failed: Frame 0 appears visually blank.");
        }
      }

      if (!ffmpeg.stdin.write(pngBuffer)) {
        await new Promise((r) => ffmpeg.stdin.once("drain", r));
      }
    }
    ffmpeg.stdin.end();
    await ffmpegDone;
  } finally {
    await browser.close();
  }

  return videoOnlyPath;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const payloadPath = process.argv[2];
  const outDir = process.argv[3] || "/data/job/out";
  const eventsPath = process.argv[4];
  const payload = JSON.parse(fs.readFileSync(payloadPath, "utf8"));
  const events = eventsPath && fs.existsSync(eventsPath)
    ? JSON.parse(fs.readFileSync(eventsPath, "utf8"))
    : payload.timeline || [];

  renderFramesToVideo(payload, events, outDir)
    .then((videoOnlyPath) => console.log(JSON.stringify({ videoOnlyPath })))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
