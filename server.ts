import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import express from "express";
import { createServer as createViteServer } from "vite";

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const ROOT_DIR = process.cwd();

const ALLOWED_BLUEPRINT_FILES = [
  "edge/worker.js",
  "edge/wrangler.toml",
  "worker/synth_library.scd",
  "worker/audio_sc.js",
  "worker/tts_kokoro.js",
  "worker/renderer.js",
  "worker/run.sh",
  "docs/index.html",
  "docs/app.js",
  "docs/llms.txt",
  "docs/videos.json",
  "scripts/install_snapshot.sh",
  "scripts/create_snapshot.sh",
  ".github/workflows/deploy.yml",
  ".env.example",
] as const;

interface JobRecord {
  jobId: string;
  state:
    | "queued"
    | "creating"
    | "uploading"
    | "rendering"
    | "uploading_to_github"
    | "updating_gallery"
    | "cleanup"
    | "done"
    | "failed"
    | "timeout";
  title: string;
  concept: string;
  aspect: "9:16" | "16:9" | "1:1";
  width: number;
  height: number;
  fps: number;
  duration: number;
  mode: "instabox-live" | "studio-local";
  warnings: string[];
  cutTimes: number[];
  createdAt: string;
  updatedAt: string;
  videoUrl?: string;
  releaseUrl?: string;
  galleryUrl?: string;
  error?: string;
  payload?: Record<string, unknown>;
}

const jobs = new Map<string, JobRecord>();
const studioGallery: Array<Record<string, unknown>> = [];
let activeJobId: string | null = null;

const RENDER_VIDEO_TOOL = {
  name: "render_video",
  description:
    "Render a deterministic, code-to-video + SuperCollider NRT audio + Kokoro TTS job on RenderKit's InstaBox Free Tier farm.",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string" },
      concept: { type: "string" },
      beats: { type: "number", default: 3 },
      aspect: { type: "string", enum: ["9:16", "16:9", "1:1"], default: "16:9" },
      html: { type: "string", description: "Scene HTML (required unless visual.scene is set)" },
      css: { type: "string" },
      js: { type: "string" },
      width: { type: "number", default: 1280 },
      height: { type: "number", default: 720 },
      fps: { type: "number", default: 30 },
      duration: { type: "number", default: 5 },
      gpu: { type: "boolean", default: false },
      voiceover: {
        type: "object",
        properties: {
          text: { type: "string" },
          voice: { type: "string", default: "af_heart" },
        },
      },
      audio: {
        type: "object",
        properties: {
          scd: { type: "string" },
          bpm: { type: "number", default: 120 },
          graph: { type: "array", items: { type: "object" } },
        },
      },
      visual: {
        type: "object",
        properties: {
          scene: { type: "string" },
          params: { type: "object" },
        },
      },
      rhythm: {
        type: "object",
        properties: {
          cutTimes: { type: "array", items: { type: "number" } },
          accelerando: { type: "object" },
          beatLock: { type: "boolean", default: true },
        },
      },
      timeline: { type: "array", items: { type: "object" } },
    },
    required: ["html"],
  },
};

function expandRhythm(
  rhythm: Record<string, unknown> | undefined,
  timeline: Array<Record<string, unknown>>,
  duration: number
): number[] {
  let cuts: number[] = Array.isArray(rhythm?.cutTimes)
    ? (rhythm.cutTimes as unknown[]).map((n) => Number(n)).filter((n) => !Number.isNaN(n))
    : [];

  const acc = rhythm?.accelerando as Record<string, unknown> | undefined;
  if (acc) {
    const start = Number(acc.start ?? 0.5);
    const end = Math.min(duration, Number(acc.end ?? duration));
    const from = Math.max(0.1, Number(acc.from ?? 0.8));
    const to = Math.max(0.08, Number(acc.to ?? 0.15));
    let t = start;
    while (t < end) {
      cuts.push(Number(t.toFixed(3)));
      const progress = Math.min(1, Math.max(0, (t - start) / Math.max(0.01, end - start)));
      t += from + (to - from) * progress;
    }
  }

  if (rhythm?.beatLock !== false && timeline.length > 0 && cuts.length > 0) {
    const eventTimes = timeline.map((e) => Number(e.time)).filter((n) => !Number.isNaN(n));
    cuts = cuts.map((c) => {
      let best = c;
      let bestDist = 0.18;
      for (const et of eventTimes) {
        const dist = Math.abs(et - c);
        if (dist < bestDist) {
          bestDist = dist;
          best = et;
        }
      }
      return best;
    });
  }

  return Array.from(new Set(cuts.filter((c) => c >= 0 && c <= duration))).sort((a, b) => a - b);
}

function validatePayload(raw: unknown) {
  if (!raw || typeof raw !== "object") {
    return { status: 400, error: "Request body must be a JSON object." };
  }
  const body = raw as Record<string, unknown>;
  if (body.gpu === true) {
    return { status: 402, error: "GPU requires InstaBox Pro. Free Tier supports CPU rendering only." };
  }

  const visual = (body.visual as Record<string, unknown> | undefined) || {};
  const html =
    typeof body.html === "string" && body.html.trim().length > 0
      ? body.html
      : typeof visual.scene === "string" && visual.scene.trim().length > 0
        ? `<canvas id="rk-canvas"></canvas>`
        : "";

  if (!html) {
    return { status: 400, error: 'Missing required field "html" (or visual.scene).' };
  }

  const rawW = Number(body.width);
  const rawH = Number(body.height);
  const aspect: "9:16" | "16:9" | "1:1" =
    body.aspect === "9:16" || body.aspect === "16:9" || body.aspect === "1:1"
      ? body.aspect
      : rawH > rawW
        ? "9:16"
        : rawW && rawW === rawH
          ? "1:1"
          : "16:9";

  const defaults = aspect === "9:16" ? { w: 720, h: 1280 } : aspect === "1:1" ? { w: 720, h: 720 } : { w: 1280, h: 720 };
  const width = rawW || defaults.w;
  const height = rawH || defaults.h;
  const fps = Math.min(60, Math.max(1, Number(body.fps) || 30));
  const duration = Math.min(120, Math.max(0.5, Number(body.duration) || 5));

  const warnings: string[] = [];
  if (fps > 30 && duration > 15) {
    warnings.push("60 fps with duration > 15s may approach the 25-minute free-tier CPU render budget.");
  }

  const timeline = Array.isArray(body.timeline) ? [...(body.timeline as Array<Record<string, unknown>>)] : [];
  const audio = (body.audio as Record<string, unknown> | undefined) || {};
  const graph = Array.isArray(audio.graph) ? [...(audio.graph as Array<Record<string, unknown>>)] : [];

  const hasT0Transient =
    timeline.some((e) => Number(e.time) <= 0.05) ||
    graph.some((n) => Number(n.time ?? n.start ?? 99) <= 0.05);

  if (!hasT0Transient) {
    warnings.push("Viral Contract: No audio transient near t=0; injected default t=0 impact transient.");
    timeline.unshift({ time: 0, type: "impact", intensity: 1.0, synth: "rk_impact", freq: 58, dur: 0.45 });
  }

  const rhythm = (body.rhythm as Record<string, unknown> | undefined) || {};
  const cutTimes = expandRhythm(rhythm, timeline, duration);
  if (duration <= 10 && cutTimes.length > 5) {
    warnings.push(`Cognitive budget: ${cutTimes.length} cuts in ${duration}s exceeds recommended <= 5 cuts.`);
  }

  return {
    warnings,
    normalized: {
      ...body,
      title: String(body.title || body.concept || "Untitled RenderKit Scene"),
      concept: String(body.concept || "Procedural audiovisual composition"),
      aspect,
      width,
      height,
      fps,
      duration,
      html,
      timeline,
      cutTimes,
      audio: { bpm: Number(audio.bpm) || 120, scd: audio.scd || "", graph },
    },
  };
}

function advanceLocalJobLifecycle(jobId: string) {
  const stages: Array<{ state: JobRecord["state"]; delayMs: number }> = [
    { state: "creating", delayMs: 450 },
    { state: "uploading", delayMs: 450 },
    { state: "rendering", delayMs: 900 },
    { state: "uploading_to_github", delayMs: 450 },
    { state: "updating_gallery", delayMs: 350 },
    { state: "cleanup", delayMs: 300 },
    { state: "done", delayMs: 250 },
  ];

  let elapsed = 0;
  for (const step of stages) {
    elapsed += step.delayMs;
    setTimeout(() => {
      const rec = jobs.get(jobId);
      if (!rec) return;
      rec.state = step.state;
      rec.updatedAt = new Date().toISOString();
      if (step.state === "done") {
        rec.galleryUrl = `${process.env.GALLERY_BASE_URL || "/"}`;
        rec.releaseUrl = `https://github.com/${process.env.GITHUB_REPO || "owner/renderkit"}/releases/tag/videos-v1`;
        rec.videoUrl = `studio://${jobId}`;
        studioGallery.unshift({
          id: jobId,
          title: rec.title,
          concept: rec.concept,
          aspect: rec.aspect,
          width: rec.width,
          height: rec.height,
          duration: rec.duration,
          fps: rec.fps,
          createdAt: rec.createdAt,
          payload: rec.payload,
        });
        if (activeJobId === jobId) {
          activeJobId = null;
        }
      }
    }, elapsed);
  }
}

function submitJob(rawBody: unknown, origin: string): { status: number; body: Record<string, unknown> } {
  if (activeJobId) {
    return {
      status: 429,
      body: { error: "free tier: one job at a time", activeJob: activeJobId },
    };
  }

  const check = validatePayload(rawBody);
  if ("error" in check) {
    return { status: check.status ?? 400, body: { error: check.error } };
  }

  const jobId = `job_${crypto.randomBytes(6).toString("hex")}`;
  const now = new Date().toISOString();
  const hasInstaBox = Boolean(process.env.INSTABOX_API_KEY && process.env.GH_PAT && process.env.GITHUB_REPO);

  const record: JobRecord = {
    jobId,
    state: "queued",
    title: check.normalized.title,
    concept: check.normalized.concept,
    aspect: check.normalized.aspect,
    width: check.normalized.width,
    height: check.normalized.height,
    fps: check.normalized.fps,
    duration: check.normalized.duration,
    mode: hasInstaBox ? "instabox-live" : "studio-local",
    warnings: check.warnings,
    cutTimes: check.normalized.cutTimes,
    createdAt: now,
    updatedAt: now,
    payload: check.normalized,
  };

  jobs.set(jobId, record);
  activeJobId = jobId;
  advanceLocalJobLifecycle(jobId);

  return {
    status: 202,
    body: {
      jobId,
      state: "queued",
      mode: record.mode,
      statusUrl: `${origin}/status/${jobId}`,
      warnings: check.warnings,
    },
  };
}

function buildLlmsTxt(origin: string) {
  const staticPath = path.resolve(ROOT_DIR, "docs", "llms.txt");
  const base = fs.existsSync(staticPath) ? fs.readFileSync(staticPath, "utf8") : "# RenderKit v1";
  return `Active Endpoint: ${origin}\n\n${base}`;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));

  // RenderKit Control Plane Routes
  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      tier: "instabox-free",
      version: "1.0.0",
      activeJob: activeJobId,
      liveInstaBoxConfigured: Boolean(process.env.INSTABOX_API_KEY && process.env.GH_PAT),
    });
  });

  app.get("/llms.txt", (req, res) => {
    const origin = `${req.protocol}://${req.get("host")}`;
    res.type("text/plain; charset=utf-8").send(buildLlmsTxt(origin));
  });

  app.post("/render", (req, res) => {
    const origin = `${req.protocol}://${req.get("host")}`;
    const result = submitJob(req.body, origin);
    res.status(result.status).json(result.body);
  });

  app.get("/status/:jobId", (req, res) => {
    const rec = jobs.get(req.params.jobId);
    if (!rec) {
      res.status(404).json({ error: "Job not found" });
      return;
    }
    const { payload: _omitted, ...publicRecord } = rec;
    res.json(publicRecord);
  });

  app.post("/mcp", (req, res) => {
    const rpc = req.body;
    if (!rpc || typeof rpc !== "object") {
      res.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    const { id = null, method, params = {} } = rpc as {
      id?: unknown;
      method?: string;
      params?: Record<string, unknown>;
    };

    if (method === "initialize") {
      res.json({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "renderkit-v1", version: "1.0.0" },
        },
      });
      return;
    }

    if (method === "notifications/initialized") {
      res.status(202).end();
      return;
    }

    if (method === "tools/list") {
      res.json({ jsonrpc: "2.0", id, result: { tools: [RENDER_VIDEO_TOOL] } });
      return;
    }

    if (method === "tools/call") {
      if (params.name !== "render_video") {
        res.status(404).json({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Unknown tool: ${String(params.name)}` },
        });
        return;
      }
      const origin = `${req.protocol}://${req.get("host")}`;
      const submission = submitJob(params.arguments || {}, origin);
      res.status(submission.status >= 400 ? submission.status : 200).json({
        jsonrpc: "2.0",
        id,
        result: {
          isError: submission.status >= 400,
          content: [{ type: "text", text: JSON.stringify(submission.body) }],
        },
      });
      return;
    }

    res.status(404).json({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${String(method)}` },
    });
  });

  // Studio UI helper endpoints
  app.get("/api/jobs", (_req, res) => {
    const list = Array.from(jobs.values())
      .map(({ payload: _omitted, ...rest }) => rest)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    res.json({ activeJobId, jobs: list });
  });

  app.get("/api/videos", (_req, res) => {
    let manifest: Array<Record<string, unknown>> = [];
    const manifestPath = path.resolve(ROOT_DIR, "docs", "videos.json");
    if (fs.existsSync(manifestPath)) {
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      } catch {
        manifest = [];
      }
    }
    res.json({
      manifestCount: manifest.length,
      studioCount: studioGallery.length,
      videos: [...studioGallery, ...manifest],
    });
  });

  app.get("/api/blueprint", (_req, res) => {
    const files = ALLOWED_BLUEPRINT_FILES.map((relPath) => {
      const absPath = path.resolve(ROOT_DIR, relPath);
      if (!absPath.startsWith(ROOT_DIR + path.sep) || !fs.existsSync(absPath)) {
        return { path: relPath, content: "" };
      }
      return {
        path: relPath,
        content: fs.readFileSync(absPath, "utf8"),
      };
    });
    res.json({ files });
  });

  if (process.env.NODE_ENV === "production") {
    const distDir = path.resolve(ROOT_DIR, "dist");
    app.use(express.static(distDir));
    app.get("/{*splat}", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`RenderKit v1 Control Plane + Studio listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
