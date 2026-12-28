/**
 * RenderKit v1 — Cloudflare Worker Control Plane (Plane A)
 * Single Agent-facing HTTPS URL for MCP Streamable HTTP, REST /render, /status/:jobId, and /llms.txt.
 *
 * Required Secrets (via `wrangler secret put`):
 * - INSTABOX_API_KEY
 * - GH_PAT
 * - GITHUB_REPO   (e.g. "owner/renderkit")
 * - SNAPSHOT_ID   (e.g. "renderkit-v1")
 *
 * Required KV Binding:
 * - RENDERKIT_KV
 */

const INSTABOX_API_BASE = "https://api.instabox.sh/v1";
const GITHUB_API_BASE = "https://api.github.com";
const MAX_GITHUB_ASSET_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB GitHub Releases asset cap
const HARD_TIMEOUT_MS = 25 * 60 * 1000; // 25 minutes
const KEEPALIVE_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes (anti-30m idle pause)
const POLL_INTERVAL_MS = 5000; // 5 seconds
const EGRESS_WARN_BYTES = 50 * 1024 * 1024 * 1024; // 50 GiB/month warning threshold

const RENDER_VIDEO_TOOL = {
  name: "render_video",
  description:
    "Render a deterministic, code-to-video + SuperCollider NRT audio + Kokoro TTS job on RenderKit's InstaBox Free Tier farm.",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", description: "Display title for the gallery entry" },
      concept: { type: "string", description: "One sentence the video communicates (One Idea, One Video)" },
      beats: { type: "number", default: 3, description: "Number of visual beats (recommended <= 4)" },
      aspect: { type: "string", enum: ["9:16", "16:9", "1:1"], default: "16:9" },
      html: { type: "string", description: "Scene HTML (required unless visual.scene is provided)" },
      css: { type: "string" },
      js: { type: "string" },
      width: { type: "number", default: 1280 },
      height: { type: "number", default: 720 },
      fps: { type: "number", default: 30 },
      duration: { type: "number", default: 5 },
      gpu: { type: "boolean", default: false, description: "Must be false on InstaBox Free Tier (returns 402 if true)" },
      hook: {
        type: "object",
        description: "Three-Second Contract metadata (non-blank frame 0 + open loop + t=0 audio transient)",
        properties: {
          openLoop: { type: "string" },
          requireNonBlankFrame0: { type: "boolean", default: true },
        },
      },
      rhythm: {
        type: "object",
        properties: {
          cutTimes: { type: "array", items: { type: "number" } },
          accelerando: {
            type: "object",
            properties: {
              start: { type: "number" },
              end: { type: "number" },
              from: { type: "number" },
              to: { type: "number" },
            },
          },
          beatLock: { type: "boolean", default: true },
        },
      },
      visual: {
        type: "object",
        properties: {
          scene: { type: "string", description: "GLSL fragment shader or procedural scene code" },
          params: { type: "object" },
          typography: {
            type: "object",
            properties: {
              headline: { type: "string" },
              subline: { type: "string" },
              reveal: { type: "string", enum: ["stagger", "spring", "wipe"], default: "spring" },
            },
          },
        },
      },
      timeline: {
        type: "array",
        description: "Shared timeline events injected as window.__EVENTS__ and scheduled in SuperCollider",
        items: {
          type: "object",
          properties: {
            time: { type: "number" },
            type: { type: "string" },
            intensity: { type: "number" },
            synth: { type: "string" },
            freq: { type: "number" },
            dur: { type: "number" },
          },
        },
      },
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
          scd: { type: "string", description: "SuperCollider score DSL" },
          bpm: { type: "number", default: 120 },
          graph: {
            type: "array",
            description: "Composable audio primitives (granular, physical, fm, spectral, procedural_ir, synthdef)",
            items: { type: "object" },
          },
        },
      },
    },
    required: ["html"],
  },
};

function corsHeaders(extra = {}) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id",
    ...extra,
  };
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: corsHeaders({
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    }),
  });
}

function buildLlmsTxt(origin, env) {
  const repo = env.GITHUB_REPO || "<owner>/<repo>";
  return `# RenderKit v1 — Agent Manual

Single Endpoint URL: ${origin}
GitHub Repository: ${repo}

## Endpoints
- GET  /llms.txt        This manual
- POST /mcp             MCP Streamable HTTP JSON-RPC (initialize, tools/list, tools/call)
- POST /render          REST submission (returns 202 { jobId, statusUrl })
- GET  /status/:jobId   Poll job state from KV until state === "done"
- GET  /health          Health check

## InstaBox Free Tier Limits & Guardrails
- Concurrency: 1 machine at a time. Concurrent POST /render returns 429.
- Compute: 4 vCPU, 8 GiB RAM, 20 GiB /data persistent disk, NO GPU.
- GPU requests ("gpu": true) are rejected with HTTP 402.
- Default sizing: 1280x720 (or 720x1280 for 9:16), 30 fps, 5s duration.
- Anti-idle keepalive: Worker sends no-op exec every 10 minutes.
- Hard timeout: 25 minutes per job.
- Ephemeral compute: InstaBox machine is ALWAYS deleted after streaming MP4 to GitHub Releases.

## Deterministic Virtual Clock & Shared Timeline Contract
Your scene executes inside Headless Chrome (Vulkan CPU rasterization) with:
- window.__RK__ = { width, height, fps, duration, frame, time }
- window.__SEEK__(frame) seeks Web Animations API + calls window.renderFrame(time, frame, __RK__)
- window.__EVENTS__ contains timeline audio/visual events synchronized with SuperCollider
- window.__CUTS__ contains expanded beatLock / accelerando cut timestamps
- window.__SEED__ is a deterministic 32-bit hash derived from jobId

## Viral-Ready Contract (No Templates, Pure Computation)
1. Three-Second Contract: Frame 0 must be visually complete (never blank) + audio transient at t=0.
2. One Idea, One Video: Set "concept" (1 sentence) and keep beats <= 4.
3. Aspect-Aware Framing: Declare "aspect" ("9:16", "16:9", "1:1"); keep text inside safe zones.
4. Clean Audio Chain: SuperCollider NRT renders with Median -> LeakDC -> Resample -> level-weighted tanh -> JPverb -> Compander -> Limiter(0.96, 0.01) -> LeakDC.

## Example REST Request
curl -X POST ${origin}/render \\
  -H "Content-Type: application/json" \\
  -d '{
    "title": "Kinetic Resonance",
    "concept": "Explain harmonic interference in 5 seconds.",
    "aspect": "9:16",
    "width": 720,
    "height": 1280,
    "fps": 30,
    "duration": 5,
    "html": "<canvas id=\\"c\\"></canvas>",
    "rhythm": { "accelerando": { "start": 0.6, "end": 4.5, "from": 0.8, "to": 0.2 }, "beatLock": true },
    "audio": { "bpm": 128, "graph": [{ "type": "rk_impact", "time": 0, "freq": 55 }] }
  }'
`;
}

function validateAndNormalizePayload(raw) {
  if (!raw || typeof raw !== "object") {
    return { errorStatus: 400, error: "Request body must be a JSON object." };
  }
  if (raw.gpu === true) {
    return { errorStatus: 402, error: "GPU requires InstaBox Pro. Free Tier supports CPU rendering only." };
  }

  const html = typeof raw.html === "string" && raw.html.trim().length > 0
    ? raw.html
    : raw.visual?.scene
      ? `<canvas id="rk-canvas"></canvas>`
      : "";

  if (!html) {
    return { errorStatus: 400, error: 'Missing required field "html" (or visual.scene).' };
  }

  const aspect = raw.aspect || (raw.height > raw.width ? "9:16" : raw.width === raw.height ? "1:1" : "16:9");
  const defaultDims = aspect === "9:16" ? { w: 720, h: 1280 } : aspect === "1:1" ? { w: 720, h: 720 } : { w: 1280, h: 720 };

  const width = Number(raw.width) || defaultDims.w;
  const height = Number(raw.height) || defaultDims.h;
  const fps = Math.min(60, Math.max(1, Number(raw.fps) || 30));
  const duration = Math.min(120, Math.max(0.5, Number(raw.duration) || 5));
  const warnings = [];

  if (fps > 30 && duration > 15) {
    warnings.push("60 fps with duration > 15s may approach the 25-minute free-tier CPU render budget.");
  }
  if (width > 1920 || height > 1920) {
    warnings.push("Resolutions above 1080p are slow on 4 vCPU without GPU; 720p/1080p recommended.");
  }

  // Expand accelerando & beatLock rhythm curve into cutTimes
  const timeline = Array.isArray(raw.timeline) ? [...raw.timeline] : [];
  const graph = Array.isArray(raw.audio?.graph) ? [...raw.audio.graph] : [];
  const hasT0Transient =
    timeline.some((e) => Number(e.time) <= 0.05) ||
    graph.some((n) => Number(n.time ?? n.start ?? 99) <= 0.05);

  if (!hasT0Transient) {
    warnings.push("Viral Contract: No audio transient detected near t=0; injecting default t=0 impact transient.");
    timeline.unshift({ time: 0, type: "impact", intensity: 1.0, synth: "rk_impact", freq: 58, dur: 0.45 });
  }

  const cutTimes = expandRhythm(raw.rhythm, timeline, duration);
  if (duration <= 10 && cutTimes.length > 5) {
    warnings.push(`Cognitive budget warning: ${cutTimes.length} cuts in ${duration}s exceeds recommended <= 5 cuts.`);
  }

  return {
    warnings,
    payload: {
      ...raw,
      title: raw.title || raw.concept || "Untitled RenderKit Scene",
      concept: raw.concept || "Procedural audiovisual composition",
      beats: Number(raw.beats) || Math.min(4, Math.max(1, cutTimes.length || 3)),
      aspect,
      html,
      css: raw.css || "",
      js: raw.js || "",
      width,
      height,
      fps,
      duration,
      hook: raw.hook || { openLoop: "Procedural reveal", requireNonBlankFrame0: true },
      rhythm: {
        ...(raw.rhythm || {}),
        cutTimes,
        beatLock: raw.rhythm?.beatLock ?? true,
      },
      timeline,
      audio: {
        bpm: Number(raw.audio?.bpm) || 120,
        scd: raw.audio?.scd || "",
        graph,
      },
    },
  };
}

function expandRhythm(rhythm, timeline, duration) {
  let cuts = Array.isArray(rhythm?.cutTimes) ? [...rhythm.cutTimes] : [];
  if (rhythm?.accelerando) {
    const start = Number(rhythm.accelerando.start ?? 0.5);
    const end = Math.min(duration, Number(rhythm.accelerando.end ?? duration));
    const from = Math.max(0.1, Number(rhythm.accelerando.from ?? 0.8));
    const to = Math.max(0.08, Number(rhythm.accelerando.to ?? 0.15));
    let t = start;
    while (t < end) {
      cuts.push(Number(t.toFixed(3)));
      const progress = Math.min(1, Math.max(0, (t - start) / Math.max(0.01, end - start)));
      const step = from + (to - from) * progress;
      t += step;
    }
  }
  if (rhythm?.beatLock !== false && timeline.length > 0 && cuts.length > 0) {
    const eventTimes = timeline.map((e) => Number(e.time)).filter((n) => !Number.isNaN(n));
    cuts = cuts.map((c) => {
      let best = c;
      let bestDist = 0.18; // snap within 180ms window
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

async function setJobState(env, jobId, patch) {
  const existing = (await env.RENDERKIT_KV.get(`job:${jobId}`, "json")) || {};
  const next = {
    ...existing,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  await env.RENDERKIT_KV.put(`job:${jobId}`, JSON.stringify(next), { expirationTtl: 60 * 60 * 24 * 7 });
  return next;
}

async function instaboxFetch(env, path, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set("X-API-Key", env.INSTABOX_API_KEY);
  const res = await fetch(`${INSTABOX_API_BASE}${path}`, { ...init, headers });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`InstaBox API ${init.method || "GET"} ${path} failed (${res.status}): ${text}`);
  }
  return res;
}

async function uploadFileToMachine(env, machineId, remotePath, content, mode = "0644") {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  await instaboxFetch(
    env,
    `/machines/${machineId}/files?path=${encodeURIComponent(remotePath)}&parents=true&mode=${mode}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: bytes,
    }
  );
}

async function execOnMachine(env, machineId, cmd, opts = {}) {
  const res = await instaboxFetch(env, `/machines/${machineId}/exec`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cmd, ...opts }),
  });
  return res.json();
}

async function deleteMachine(env, machineId) {
  if (!machineId) return;
  for (let attemptIdx = 0; attemptIdx < 6; attemptIdx++) {
    try {
      const res = await fetch(`${INSTABOX_API_BASE}/machines/${machineId}`, {
        method: "DELETE",
        headers: {
          "X-API-Key": env.INSTABOX_API_KEY,
          "X-Confirm-Delete": machineId,
          "Idempotency-Key": crypto.randomUUID(),
        },
      });
      if (res.ok || res.status === 404) {
        return;
      }
      const errText = await res.text();
      if (res.status === 409 && attemptIdx < 5) {
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }
      throw new Error(`Delete failed (${res.status}): ${errText}`);
    } catch (err) {
      console.error(`Delete attempt ${attemptIdx + 1} for ${machineId} failed:`, err);
      if (attemptIdx < 5) {
        await new Promise((r) => setTimeout(r, 3000));
      } else {
        throw err;
      }
    }
  }
}

async function ensureGitHubRelease(env, tagName) {
  const repo = env.GITHUB_REPO;
  const headers = {
    Authorization: `Bearer ${env.GH_PAT}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "RenderKit-v1-Worker",
  };
  const getRes = await fetch(`${GITHUB_API_BASE}/repos/${repo}/releases/tags/${tagName}`, { headers });
  if (getRes.ok) {
    return getRes.json();
  }
  const createRes = await fetch(`${GITHUB_API_BASE}/repos/${repo}/releases`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      tag_name: tagName,
      name: `RenderKit ${tagName}`,
      body: "Automated RenderKit v1 video asset storage.",
      draft: false,
      prerelease: false,
    }),
  });
  if (!createRes.ok) {
    throw new Error(`Failed to create GitHub Release ${tagName}: ${await createRes.text()}`);
  }
  return createRes.json();
}

async function streamMp4ToGitHubRelease(env, machineId, jobId, release) {
  // Stream directly from InstaBox /files/content endpoint into GitHub Releases without buffering in Worker memory
  const headRes = await execOnMachine(env, machineId, "stat -c%s /data/job/out/out.mp4", { noHistory: true });
  const totalBytes = Number(String(headRes.stdout || "").trim()) || 0;

  const uploadBase = release.upload_url.replace(/\{.*$/, "");

  if (totalBytes <= MAX_GITHUB_ASSET_BYTES || totalBytes === 0) {
    const fileRes = await instaboxFetch(
      env,
      `/machines/${machineId}/files/content?path=${encodeURIComponent("/data/job/out/out.mp4")}`
    );
    const assetName = `${jobId}.mp4`;
    const ghUpload = await fetch(`${uploadBase}?name=${encodeURIComponent(assetName)}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.GH_PAT}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "video/mp4",
        ...(totalBytes > 0 ? { "Content-Length": String(totalBytes) } : {}),
        "User-Agent": "RenderKit-v1-Worker",
      },
      body: fileRes.body, // Direct ReadableStream pass-through
    });
    if (!ghUpload.ok) {
      throw new Error(`GitHub Release upload failed (${ghUpload.status}): ${await ghUpload.text()}`);
    }
    const uploaded = await ghUpload.json();
    return {
      videoUrl: uploaded.browser_download_url,
      parts: [uploaded.browser_download_url],
      bytes: totalBytes || uploaded.size || 0,
    };
  }

  // > 2 GiB fallback: split on InstaBox disk into 1.9 GiB chunks and stream each part
  await execOnMachine(
    env,
    machineId,
    "split -b 1900M -d -a 3 /data/job/out/out.mp4 /data/job/out/part_"
  );
  const lsRes = await execOnMachine(env, machineId, "ls -1 /data/job/out/part_*");
  const partPaths = String(lsRes.stdout || "")
    .trim()
    .split("\n")
    .filter(Boolean);
  const parts = [];

  for (let i = 0; i < partPaths.length; i++) {
    const partPath = partPaths[i];
    const partStreamRes = await instaboxFetch(
      env,
      `/machines/${machineId}/files/content?path=${encodeURIComponent(partPath)}`
    );
    const assetName = `${jobId}.part${String(i).padStart(3, "0")}.mp4`;
    const ghUpload = await fetch(`${uploadBase}?name=${encodeURIComponent(assetName)}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.GH_PAT}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/octet-stream",
        "User-Agent": "RenderKit-v1-Worker",
      },
      body: partStreamRes.body,
    });
    if (!ghUpload.ok) {
      throw new Error(`Chunk upload failed (${ghUpload.status}): ${await ghUpload.text()}`);
    }
    const uploaded = await ghUpload.json();
    parts.push(uploaded.browser_download_url);
  }

  return { videoUrl: parts[0], parts, bytes: totalBytes };
}

async function appendVideoToManifest(env, entry) {
  const repo = env.GITHUB_REPO;
  const apiUrl = `${GITHUB_API_BASE}/repos/${repo}/contents/docs/videos.json`;
  const headers = {
    Authorization: `Bearer ${env.GH_PAT}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "RenderKit-v1-Worker",
  };

  let existing = [];
  let sha;
  const getRes = await fetch(apiUrl, { headers });
  if (getRes.ok) {
    const fileData = await getRes.json();
    sha = fileData.sha;
    const decoded = atob(String(fileData.content || "").replace(/\n/g, ""));
    existing = JSON.parse(decoded || "[]");
  }

  const next = [entry, ...existing];
  const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(next, null, 2) + "\n")));

  const putRes = await fetch(apiUrl, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: `feat(gallery): publish ${entry.id}`,
      content: encoded,
      ...(sha ? { sha } : {}),
    }),
  });
  if (!putRes.ok) {
    throw new Error(`Failed updating docs/videos.json: ${await putRes.text()}`);
  }
}

async function resolveSnapshotId(env, nameOrId) {
  if (!nameOrId || String(nameOrId).startsWith("sn_") || String(nameOrId).startsWith("im_")) {
    return nameOrId;
  }
  const res = await instaboxFetch(env, "/snapshots");
  const data = await res.json();
  const match = (data.snapshots || []).find((s) => s.name === nameOrId && s.status === "ready");
  if (!match) {
    throw new Error(`Snapshot '${nameOrId}' not found or not ready on InstaBox.`);
  }
  return match.id;
}

function isTerminalState(state) {
  return state === "done" || state === "failed" || state === "timeout";
}

function sanitizeJobForResponse(job) {
  if (!job) return job;
  const { payload: _drop, uploadResult: _up, createdAtMs: _c, lastKeepaliveMs: _k, ...pub } = job;
  return pub;
}

async function advanceJob(env, jobId) {
  const tickKey = `tick:${jobId}`;
  const existingTick = await env.RENDERKIT_KV.get(tickKey, "json");
  if (existingTick && existingTick.expiresAt > Date.now()) {
    return env.RENDERKIT_KV.get(`job:${jobId}`, "json");
  }

  await env.RENDERKIT_KV.put(tickKey, JSON.stringify({ expiresAt: Date.now() + 25000 }), {
    expirationTtl: 60,
  });

  let job = await env.RENDERKIT_KV.get(`job:${jobId}`, "json");
  if (!job || isTerminalState(job.state)) {
    await env.RENDERKIT_KV.delete(tickKey);
    return job;
  }

  const startedAt = job.createdAtMs || Date.parse(job.createdAt) || Date.now();
  let machineId = job.machineId || null;

  try {
    if (Date.now() - startedAt > HARD_TIMEOUT_MS) {
      await deleteMachine(env, machineId);
      await env.RENDERKIT_KV.delete("active_job");
      await env.RENDERKIT_KV.delete(`job_payload:${jobId}`);
      job = await setJobState(env, jobId, {
        state: "timeout",
        error: "Hard 25-minute render timeout exceeded.",
      });
      return job;
    }

    if (job.state === "queued") {
      const snapshotId = await resolveSnapshotId(env, env.SNAPSHOT_ID || "renderkit-v1");
      const createRes = await instaboxFetch(env, "/machines", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": jobId,
        },
        body: JSON.stringify({
          snapshotId,
          vcpus: 4,
          memMiB: 8192,
        }),
      });
      const machine = await createRes.json();
      machineId = machine.machineId || machine.machine?.id || machine.id;
      job = await setJobState(env, jobId, { state: "creating", machineId });
    }

    if (job.state === "creating") {
      const res = await instaboxFetch(env, `/machines/${job.machineId}`);
      const m = await res.json();
      if (m.state === "failed" || m.state === "deleted") {
        throw new Error(`InstaBox machine ${job.machineId} entered state ${m.state}`);
      }
      if (m.state === "running" && m.runtime?.ready !== false) {
        job = await setJobState(env, jobId, { state: "uploading" });
      } else {
        return job;
      }
    }

    if (job.state === "uploading") {
      const payload = await env.RENDERKIT_KV.get(`job_payload:${jobId}`, "json");
      if (!payload) {
        throw new Error(`Missing job payload in KV for ${jobId}`);
      }
      await execOnMachine(env, job.machineId, "mkdir -p /data/job/out /data/job/frames");
      await uploadFileToMachine(
        env,
        job.machineId,
        "/data/job/payload.json",
        JSON.stringify({ jobId, ...payload })
      );
      await execOnMachine(
        env,
        job.machineId,
        "setsid bash -c 'bash /data/renderkit/worker/run.sh /data/job/payload.json > /data/job/run.log 2>&1' </dev/null >/dev/null 2>&1 &"
      );
      job = await setJobState(env, jobId, {
        state: "rendering",
        lastKeepaliveMs: Date.now(),
      });
      return job;
    }

    if (job.state === "rendering") {
      const lastKeepalive = job.lastKeepaliveMs || startedAt;
      if (Date.now() - lastKeepalive >= KEEPALIVE_INTERVAL_MS) {
        await execOnMachine(env, job.machineId, "true", { noHistory: true });
        job = await setJobState(env, jobId, { lastKeepaliveMs: Date.now() });
      }

      const check = await execOnMachine(
        env,
        job.machineId,
        "if [ -f /data/job/exit ]; then cat /data/job/exit; else echo RUNNING; fi",
        { noHistory: true }
      );
      const out = String(check.stdout || "").trim();
      if (out === "RUNNING" || out === "") {
        return job;
      }
      const exitCode = Number(out);
      if (exitCode !== 0) {
        const logRes = await execOnMachine(env, job.machineId, "tail -n 60 /data/job/run.log || true", {
          noHistory: true,
        });
        throw new Error(`Render worker exited with code ${exitCode}: ${logRes.stdout || ""}`);
      }
      job = await setJobState(env, jobId, { state: "uploading_to_github" });
    }

    if (job.state === "uploading_to_github") {
      const release = await ensureGitHubRelease(env, "videos-v1");
      const uploadResult = await streamMp4ToGitHubRelease(env, job.machineId, jobId, release);

      const monthKey = `egress:${new Date().toISOString().slice(0, 7)}`;
      const prevEgress = Number(await env.RENDERKIT_KV.get(monthKey)) || 0;
      const nextEgress = prevEgress + uploadResult.bytes;
      await env.RENDERKIT_KV.put(monthKey, String(nextEgress), { expirationTtl: 60 * 60 * 24 * 35 });

      const warnings = [...(job.warnings || [])];
      if (nextEgress > EGRESS_WARN_BYTES) {
        warnings.push(`Monthly egress estimate ${(nextEgress / 1024 ** 3).toFixed(2)} GiB exceeds 50 GiB threshold.`);
      }

      job = await setJobState(env, jobId, {
        state: "updating_gallery",
        uploadResult,
        releaseUrl: release.html_url,
        egressBytes: uploadResult.bytes,
        warnings,
      });
    }

    if (job.state === "updating_gallery") {
      const meta = job.meta || {};
      const uploadResult = job.uploadResult;
      const manifestEntry = {
        id: jobId,
        title: meta.title || "Untitled RenderKit Scene",
        concept: meta.concept || "Procedural audiovisual composition",
        aspect: meta.aspect || "16:9",
        width: meta.width || 1280,
        height: meta.height || 720,
        duration: meta.duration || 5,
        videoUrl: uploadResult.videoUrl,
        ...(uploadResult.parts && uploadResult.parts.length > 1 ? { parts: uploadResult.parts } : {}),
        createdAt: new Date().toISOString(),
      };
      await appendVideoToManifest(env, manifestEntry);
      job = await setJobState(env, jobId, { state: "cleanup" });
    }

    if (job.state === "cleanup") {
      await deleteMachine(env, job.machineId);
      await env.RENDERKIT_KV.delete("active_job");
      await env.RENDERKIT_KV.delete(`job_payload:${jobId}`);

      const repoParts = (env.GITHUB_REPO || "owner/repo").split("/");
      const galleryUrl = env.GALLERY_BASE_URL || `https://${repoParts[0]}.github.io/${repoParts[1]}/`;
      job = await setJobState(env, jobId, {
        state: "done",
        videoUrl: job.uploadResult?.videoUrl,
        releaseUrl: job.releaseUrl,
        galleryUrl,
      });
    }

    return job;
  } catch (err) {
    console.error(`Job ${jobId} failed:`, err);
    try {
      await deleteMachine(env, machineId);
    } catch (cleanupErr) {
      console.error(`Cleanup error for machine ${machineId}:`, cleanupErr);
    }
    await env.RENDERKIT_KV.delete("active_job");
    await env.RENDERKIT_KV.delete(`job_payload:${jobId}`);
    job = await setJobState(env, jobId, {
      state: "failed",
      error: err instanceof Error ? err.message : String(err),
    });
    return job;
  } finally {
    await env.RENDERKIT_KV.delete(tickKey);
  }
}

async function handleRenderSubmission(rawPayload, env, ctx, origin) {
  const activeJob = await env.RENDERKIT_KV.get("active_job");
  if (activeJob) {
    return {
      status: 429,
      body: { error: "free tier: one job at a time", activeJob },
    };
  }

  const validated = validateAndNormalizePayload(rawPayload);
  if (validated.error) {
    return { status: validated.errorStatus, body: { error: validated.error } };
  }

  const jobId = `job_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const p = validated.payload;
  const nowMs = Date.now();

  await env.RENDERKIT_KV.put("active_job", jobId, { expirationTtl: 60 * 30 });
  await env.RENDERKIT_KV.put(`job_payload:${jobId}`, JSON.stringify(p), { expirationTtl: 60 * 60 * 24 });
  await setJobState(env, jobId, {
    jobId,
    state: "queued",
    createdAt: new Date(nowMs).toISOString(),
    createdAtMs: nowMs,
    warnings: validated.warnings,
    meta: {
      title: p.title,
      concept: p.concept,
      aspect: p.aspect,
      width: p.width,
      height: p.height,
      duration: p.duration,
    },
  });

  // Kick off machine provisioning immediately in the background
  ctx.waitUntil(advanceJob(env, jobId));

  return {
    status: 202,
    body: {
      jobId,
      state: "queued",
      statusUrl: `${origin}/status/${jobId}`,
      warnings: validated.warnings,
    },
  };
}

export default {
  async scheduled(event, env, ctx) {
    const activeJobId = await env.RENDERKIT_KV.get("active_job");
    if (activeJobId) {
      ctx.waitUntil(advanceJob(env, activeJobId));
    }
  },

  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);
    const origin = url.origin;

    if (request.method === "GET" && url.pathname === "/health") {
      return jsonResponse({ ok: true, tier: "instabox-free", version: "1.0.0" });
    }

    if (request.method === "GET" && url.pathname === "/llms.txt") {
      return new Response(buildLlmsTxt(origin, env), {
        status: 200,
        headers: corsHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
      });
    }

    if (request.method === "GET" && url.pathname.startsWith("/status/")) {
      const jobId = url.pathname.slice("/status/".length).trim();
      if (!jobId) return jsonResponse({ error: "Missing jobId" }, 400);
      let state = await env.RENDERKIT_KV.get(`job:${jobId}`, "json");
      if (!state) return jsonResponse({ error: "Job not found" }, 404);
      if (!isTerminalState(state.state)) {
        state = await advanceJob(env, jobId);
      }
      return jsonResponse(sanitizeJobForResponse(state));
    }

    if (request.method === "POST" && url.pathname === "/render") {
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: "Invalid JSON body" }, 400);
      }
      const result = await handleRenderSubmission(body, env, ctx, origin);
      return jsonResponse(result.body, result.status);
    }

    if (request.method === "POST" && url.pathname === "/mcp") {
      let rpc;
      try {
        rpc = await request.json();
      } catch {
        return jsonResponse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
      }

      const { id = null, method, params = {} } = rpc;

      if (method === "initialize") {
        return jsonResponse({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "renderkit-v1", version: "1.0.0" },
          },
        });
      }

      if (method === "notifications/initialized") {
        return new Response(null, { status: 202, headers: corsHeaders() });
      }

      if (method === "tools/list") {
        return jsonResponse({
          jsonrpc: "2.0",
          id,
          result: { tools: [RENDER_VIDEO_TOOL] },
        });
      }

      if (method === "tools/call") {
        if (params.name !== "render_video") {
          return jsonResponse({
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Unknown tool: ${params.name}` },
          }, 404);
        }
        const submission = await handleRenderSubmission(params.arguments || {}, env, ctx, origin);
        return jsonResponse({
          jsonrpc: "2.0",
          id,
          result: {
            isError: submission.status >= 400,
            content: [{ type: "text", text: JSON.stringify(submission.body) }],
          },
        }, submission.status >= 400 ? submission.status : 200);
      }

      return jsonResponse({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      }, 404);
    }

    return jsonResponse({ error: "Not found" }, 404);
  },
};
