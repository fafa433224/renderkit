/**
 * RenderKit v2 — Cloudflare Worker entry (Plane A).
 * One URL = Studio SPA (static assets) + REST + MCP (Streamable HTTP) + manuals.
 * All state lives in the RenderKitQueue Durable Object (see queue.js).
 */
import { RenderKitQueue } from "./queue.js";
import { ASPECTS, CAPTION_POSITIONS, CAPTION_STYLES, KOKORO_VOICES, OUTPUTS, PALETTE_IDS, PRODUCT, QUALITY_PRESETS, VERSION, limits } from "./lib/config.js";
import { ApiError, agentName, errorBody, jsonResponse, readJsonBody, textResponse, userDigest } from "./lib/util.js";
import { estimateRender, validateFilm, validateSpec } from "./lib/validate.js";
import { buildFullManual, buildManual } from "./lib/manual.js";
import { createMcp, createSessions } from "./lib/mcp.js";
import { TOOLS, callTool } from "./lib/tools.js";
import { buildOpenApi } from "./lib/openapi.js";
import { COMMON_SCENE_PARAMS, SCENES, SCENE_IDS } from "../worker/lib/scene_index.js";
import { SFX_CATALOG, SFX_GROUPS } from "../worker/lib/sfx_catalog.js";
import { BASS_INSTRUMENTS, DRUM_PATTERNS, LEAD_INSTRUMENTS, MODES, MUSIC_STYLES, MUSIC_STYLE_IDS, PAD_INSTRUMENTS } from "../worker/lib/music_styles.js";
import { RUNTIME_HASH, RUNTIME_VERSION } from "./runtime-bundle.js";
import { createInstaBox } from "./lib/instabox.js";
import { createGitHub } from "./lib/github.js";

export { RenderKitQueue };

const ORIGIN_ALLOW = [
  "claude.ai", "claude.com", "anthropic.com", "claudeusercontent.com", "cursor.sh", "cursor.com", "cursor-cdn.com", "anysphere.co",
  "github.com", "github.dev", "githubusercontent.com", "vscode.dev", "visualstudio.com", "windsurf.com", "codeium.com",
  "gemini.google.com", "aistudio.google.com", "ai.google.dev", "notebooklm.google.com", "cloud.google.com", "google.com",
  "openai.com", "chatgpt.com", "chat.openai.com", "platform.openai.com", "developers.openai.com", "copilot.microsoft.com", "microsoft.com",
  "localhost", "127.0.0.1", "workers.dev", "github.io",
];
const TERMINAL = new Set(["done", "failed", "timeout", "cancelled"]);
const sessions = createSessions();
const cache = { meta: null, at: 0 };

function cors(extra = {}) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID, X-Requested-With, Idempotency-Key",
    "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version, Retry-After",
    "Access-Control-Max-Age": "86400",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    ...extra,
  };
}

function originAllowed(request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    const o = new URL(origin);
    const host = request.headers.get("host") || new URL(request.url).host;
    if (o.host === host) return true;
    return ORIGIN_ALLOW.some((d) => o.hostname === d || o.hostname.endsWith("." + d));
  } catch {
    return false;
  }
}

function queueStub(env) {
  return env.RENDERKIT_QUEUE.getByName("main");
}

async function rpc(env, op, args = {}) {
  const res = await queueStub(env).fetch(new Request("https://renderkit.local/rpc", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op, args }) }));
  let body;
  try {
    body = await res.json();
  } catch {
    throw new ApiError(502, "queue_unreachable", "Queue did not return JSON.");
  }
  if (!body.ok) {
    const e = body.error || {};
    const err = new ApiError(e.status || 500, e.code || "queue_error", e.message || "Queue error.", e);
    throw err;
  }
  return body.data;
}

/**
 * Finish a Worker-side upload of a large output. Durable Objects can send at most 100 MiB per request, so
 * outputs above the queue's directUploadMax() are handed over (takePublish) and posted from here with a
 * straight machine → GitHub pipe (no buffering). The cron pump runs it unbounded; request paths run it
 * opportunistically for small files with a short lease (waitUntil ends ~30 s after the response).
 */
async function uploadHandoff(env, { maxBytes = Infinity, leaseMs = 12 * 60_000, jobId = null, self = false } = {}) {
  const job = await rpc(env, "takePublish", { maxBytes, leaseMs, jobId, self }).catch((e) => ({ error: e?.message || String(e) }));
  if (!job || job.error) return { ok: false, error: job?.error || "nothing to upload" };
  const t0 = Date.now();
  try {
    const ib = createInstaBox(env);
    const gh = createGitHub(env);
    const release = await gh.ensureRenderRelease(job.releaseTag);
    // Ranged chunks (8 MiB, each retried) are copied straight into the upload body by pipeTo — no JS
    // buffering — through a FixedLengthStream so GitHub gets an exact Content-Length.
    const { readable, writable } = new FixedLengthStream(job.size);
    const upload = gh.uploadAsset(release, `${job.jobId}.${job.ext}`, readable, job.contentType, job.size, { retries: 1 });
    upload.catch((err) => writable.abort(err).catch(() => {}));
    const pumped = pumpRanged(ib, job, writable).catch((err) => {
      writable.abort(err).catch(() => {});
      throw err;
    });
    const [, asset] = await Promise.all([pumped, upload]);
    await rpc(env, "publishResult", { id: job.jobId, ok: true, asset: { id: asset.id, name: asset.name, browser_download_url: asset.browser_download_url } });
    const seconds = Math.round((Date.now() - t0) / 1000);
    console.log(`job ${job.jobId}: ${(job.size / 1048576).toFixed(1)} MB uploaded through the Worker in ${seconds} s (${(job.size / 1048576 / Math.max(1, seconds)).toFixed(1)} MB/s)`);
    return { ok: true, jobId: job.jobId, bytes: job.size, seconds };
  } catch (err) {
    console.error(`job ${job.jobId}: Worker-side upload failed after ${Math.round((Date.now() - t0) / 1000)} s: ${err?.message || err}`);
    const error = `${err?.code ? `${err.code}: ` : ""}${err?.message || err}`;
    await rpc(env, "publishResult", { id: job.jobId, ok: false, error }).catch(() => null);
    return { ok: false, error };
  }
}

const RANGE_CHUNK = 8 * 1024 * 1024; // Worker-side upload chunk

/** Copy the output to `writable` range by range; close at the end. A range that keeps failing aborts the upload. */
async function pumpRanged(ib, job, writable) {
  let etag = null;
  const t0 = Date.now();
  let n = 0;
  for (let offset = 0; offset < job.size; offset += RANGE_CHUNK) {
    const end = Math.min(job.size - 1, offset + RANGE_CHUNK - 1);
    const want = end - offset + 1;
    let done = false;
    for (let attempt = 1; attempt <= 4 && !done; attempt++) {
      let res;
      try {
        res = await ib.readRange(job.machineId, job.path, offset, end, etag);
      } catch (err) {
        if (attempt === 4) throw new Error(`range ${offset}-${end}: ${err.message}`);
        await sleep(500 * attempt);
        continue;
      }
      if (res.status !== 206) {
        if (attempt === 4) throw new Error(`range ${offset}-${end}: HTTP ${res.status}`);
        await sleep(500 * attempt);
        continue;
      }
      etag = etag || res.headers.get("etag");
      const len = Number(res.headers.get("content-length"));
      if (len && len !== want) throw new Error(`range ${offset}-${end}: short read (${len} bytes)`);
      try {
        // A failed pipe may have written part of the range: the body can no longer match its length, so the upload restarts as a whole.
        await res.body.pipeTo(writable, { preventClose: true });
        done = true;
      } catch (err) {
        throw new Error(`range ${offset}-${end}: stream broke after ${(offset / 1048576).toFixed(0)} MB (${err.message})`);
      }
    }
    n++;
    if (n % 4 === 0 || end === job.size - 1) console.log(`job ${job.jobId}: upload ${Math.round(((end + 1) / job.size) * 100)}% (${((end + 1) / 1048576).toFixed(0)} MB, ${((end + 1) / 1048576 / Math.max(0.1, (Date.now() - t0) / 1000)).toFixed(1)} MB/s)`);
  }
  await writable.close();
}

/** Pump the queue and finish a pending Worker-side upload when it is small enough to complete in this context. */
function kick(env, ctx) {
  ctx.waitUntil(
    (async () => {
      await rpc(env, "pump").catch(() => null);
      await uploadHandoff(env, { maxBytes: 16 * 1024 * 1024, leaseMs: 90_000 }).catch(() => null);
    })()
  );
}

async function metaInfo(env) {
  if (cache.meta && Date.now() - cache.at < 15000) return cache.meta;
  try {
    const m = await rpc(env, "meta");
    cache.meta = m;
    cache.at = Date.now();
    return m;
  } catch {
    return cache.meta || { throughput: { samples: 0, k: 2.7e-5 }, snapshotName: env.SNAPSHOT_ID || "renderkit-v1", daily: { minutes: 0, max: limits(env).dailyMachineMinutes }, active: null, queued: 0 };
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

async function waitJob(env, ctx, id, seconds) {
  const deadline = Date.now() + Math.min(55, Math.max(0, seconds)) * 1000;
  let job = (await rpc(env, "status", { id })).job;
  while (job && !TERMINAL.has(job.state) && Date.now() < deadline) {
    kick(env, ctx);
    await sleep(Math.min(2500, deadline - Date.now()));
    job = (await rpc(env, "status", { id })).job;
  }
  return job;
}

function liveInfo(env, origin) {
  const gh = env.GITHUB_REPO || "fafa433224/renderkit";
  const [owner, name] = gh.split("/");
  return {
    studioUrl: origin + "/",
    galleryUrl: env.GALLERY_BASE_URL || `https://${owner}.github.io/${name}/`,
    repoUrl: `https://github.com/${gh}`,
    repo: gh,
  };
}

async function capabilities(env, origin) {
  const L = limits(env);
  const m = await metaInfo(env);
  const info = m.runtimeInfo || null;
  return {
    version: VERSION,
    liveUrl: origin,
    mcpUrl: `${origin}/mcp`,
    limits: { maxClipSeconds: L.maxClipSeconds, maxFilmSeconds: L.maxFilmSeconds, maxJobMinutes: L.maxJobMinutes, maxSegments: L.maxSegments, maxBodyBytes: L.maxBodyBytes, dailyMachineMinutes: L.dailyMachineMinutes, jobsPerHourPerIp: L.jobsPerHourPerIp, jobsPerDayPerIp: L.jobsPerDayPerIp },
    queue: { active: m.active, queued: m.queued, dailyMachineMinutesUsed: m.daily?.minutes ?? 0, dailyMachineMinutesMax: m.daily?.max ?? L.dailyMachineMinutes, jobsToday: m.daily?.jobs ?? 0 },
    scenes: Object.fromEntries(SCENE_IDS.map((id) => [id, { desc: SCENES[id].desc, cost: SCENES[id].cost, webgl: !!SCENES[id].webgl, text: SCENES[id].text || false, params: SCENES[id].params }])),
    commonSceneParams: COMMON_SCENE_PARAMS,
    sfx: Object.fromEntries(Object.entries(SFX_CATALOG).map(([k, c]) => [k, { synth: c.synth, group: c.group, desc: c.desc, dur: c.dur, freq: c.freq, amp: c.amp, params: c.params, requires: c.requires }])),
    sfxGroups: SFX_GROUPS,
    musicStyles: Object.fromEntries(MUSIC_STYLE_IDS.map((id) => [id, { desc: MUSIC_STYLES[id].desc, bpm: MUSIC_STYLES[id].bpm, mode: MUSIC_STYLES[id].mode, progression: MUSIC_STYLES[id].progression, intensity: MUSIC_STYLES[id].intensity }])),
    drumPatterns: DRUM_PATTERNS,
    modes: Object.keys(MODES),
    instruments: { bass: BASS_INSTRUMENTS, pad: PAD_INSTRUMENTS, lead: LEAD_INSTRUMENTS },
    voices: KOKORO_VOICES,
    fonts: ["Bricolage Grotesque", "Plus Jakarta Sans", "JetBrains Mono"],
    palettes: PALETTE_IDS,
    quality: Object.fromEntries(Object.values(QUALITY_PRESETS).map((q) => [q.id, { desc: q.desc, crf: q.crf, capture: q.capture, supersample: q.supersample }])),
    captionStyles: CAPTION_STYLES,
    captionPositions: CAPTION_POSITIONS,
    aspects: Object.keys(ASPECTS),
    outputs: OUTPUTS,
    tools: TOOLS.map((t) => t.name),
    runtime: { version: VERSION, runtimeVersion: RUNTIME_VERSION, bundleHash: RUNTIME_HASH, snapshot: m.snapshotName || null, toolchain: info, throughput: m.throughput },
    estimates: { note: "estimate_render uses measured throughput when available", msPerPx: m.throughput?.k ?? 2.7e-5 },
  };
}

async function handle(request, env, ctx) {
  const url = new URL(request.url);
  const origin = url.origin;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const live = liveInfo(env, origin);

  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors() });
  if (!["GET", "HEAD", "POST", "DELETE", "PUT"].includes(request.method)) return jsonResponse(errorBody("method_not_allowed", "Unsupported method."), 405, cors());

  // ---- health & docs
  if (path === "/health" || path === "/healthz" || path === "/api/health") {
    const L = limits(env);
    let m = null;
    try {
      m = await rpc(env, "meta");
      cache.meta = m;
      cache.at = Date.now();
    } catch (e) {
      return jsonResponse({ ok: false, product: PRODUCT, version: VERSION, error: e.message, queue: { reachable: false } }, 503, cors());
    }
    return jsonResponse(
      {
        ok: true, product: PRODUCT, version: VERSION, runtimeVersion: RUNTIME_VERSION, runtimeHash: RUNTIME_HASH,
        instaboxConfigured: !!env.INSTABOX_API_KEY, githubConfigured: !!(env.GH_PAT && env.GITHUB_REPO), snapshot: m.snapshotName || env.SNAPSHOT_ID || L.snapshotFallback,
        queue: { active: m.active, queued: m.queued, busy: !!(m.active || m.queued) },
        budget: { dailyMachineMinutesUsed: m.daily?.minutes ?? 0, dailyMachineMinutesMax: m.daily?.max ?? L.dailyMachineMinutes, jobsToday: m.daily?.jobs ?? 0, maxJobMinutes: L.maxJobMinutes, maxClipSeconds: L.maxClipSeconds, maxFilmSeconds: L.maxFilmSeconds },
        runtime: m.runtimeInfo ? { checkedAt: new Date(m.runtimeInfo.at || Date.now()).toISOString(), ...(m.runtimeInfo.error ? { error: m.runtimeInfo.error } : {}) } : null,
        throughput: m.throughput || null,
        uptimeHint: "jobs are driven by Durable Object alarms; they progress without polling",
        links: { mcp: `${origin}/mcp`, manual: `${origin}/llms.txt`, fullManual: `${origin}/llms-full.txt`, openapi: `${origin}/openapi.json`, capabilities: `${origin}/api/capabilities`, gallery: `${origin}/api/gallery`, studio: live.studioUrl, publicGallery: live.galleryUrl, repo: live.repoUrl, tooling: { chrome: m.runtimeInfo?.chrome?.version ?? null, supercollider: m.runtimeInfo?.sc?.version ?? null, ffmpeg: m.runtimeInfo?.ffmpeg ?? null } },
      },
      200,
      cors()
    );
  }
  if (path === "/api/capabilities") return jsonResponse(await capabilities(env, origin), 200, cors({ "Cache-Control": "no-store" }));
  if (path === "/llms.txt") return textResponse(buildManual(origin, live), 200, "text/plain; charset=utf-8", cors({ "Cache-Control": "public, max-age=300" }));
  if (path === "/llms-full.txt") return textResponse(buildFullManual(origin, live), 200, "text/plain; charset=utf-8", cors({ "Cache-Control": "public, max-age=300" }));
  if (path === "/openapi.json") return jsonResponse(buildOpenApi(origin), 200, cors({ "Cache-Control": "public, max-age=300" }));
  if (path === "/mcp.json") return jsonResponse({ name: "renderkit", title: PRODUCT, description: "Code to video: scenes, music, SFX, voiceover, captions, films.", type: "http", url: `${origin}/mcp`, auth: "none", docs: `${origin}/llms.txt`, openapi: `${origin}/openapi.json` }, 200, cors());
  if (path === "/.well-known/oauth-protected-resource") return jsonResponse({ resource: origin, authorization_servers: [], bearer_methods_supported: ["header"], scopes_supported: [] }, 200, cors());
  if (path === "/api/openapi.json") return jsonResponse(buildOpenApi(origin), 200, cors());

  // ---- MCP (JSON-RPC over POST; SSE over GET; DELETE ends a session)
  if (path === "/mcp" || path === "/api/mcp") {
    if (!originAllowed(request) && request.method !== "GET") return jsonResponse(errorBody("origin_not_allowed", "This Origin is not permitted to call RenderKit."), 403, cors());
    if (request.method === "POST") {
      const digest = await userDigest(request);
      const client = { agent: agentName(request), digest };
      const L = limits(env);
      const m = await metaInfo(env);
      const idem = request.headers.get("idempotency-key") || null;
      const call = async (op, args) => {
        try { return { ok: true, data: await rpc(env, op, args) }; }
        catch (e) { return { ok: false, error: { code: e.code || "internal_error", message: e.message || String(e), ...(e.status ? { status: e.status } : {}) } }; }
      };
      const runner = createMcp({
        env, live, call, sessions,
        ctxBase: {
          version: VERSION, origin, live, env, call, client, limitsObj: L, throughputK: m.throughput?.k, idempotencyKey: idem, digest,
          waitJob: (id, s) => waitJob(env, ctx, id, s),
        },
        callTool: (name, args, c) => callTool(name, args, { ...c, limitsObj: L, throughputK: m.throughput?.k, waitJob: (id, s) => waitJob(env, ctx, id, s) }),
      });
      let text;
      try {
        text = await request.text();
        if (text.length > 2 * 1024 * 1024) throw new Error("too large");
      } catch {
        return jsonResponse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Body too large or unreadable." } }, 413, cors());
      }
      return runner.handlePost(request, text);
    }
    if (request.method === "GET") {
      const sid = request.headers.get("mcp-session-id") || "";
      if (!sessions.valid(sid) || !/text\/event-stream/.test(request.headers.get("accept") || "")) {
        return new Response(null, { status: 405, headers: cors({ Allow: "POST, GET, DELETE, OPTIONS" }) });
      }
      return progressStream(env, sid, request.signal);
    }
    if (request.method === "DELETE") return new Response(null, { status: 200, headers: cors() });
  }

  // ---- REST
  const L = limits(env);
  if (path === "/estimate" && request.method === "POST") {
    const raw = await readJsonBody(request, L.maxBodyBytes);
    const m = await metaInfo(env);
    try {
      const v = validateSpec(raw, { limits: L });
      const est = m.throughput?.k ? estimateRender(v.spec, L, m.throughput.k) : v.estimate;
      return jsonResponse({ valid: true, warnings: v.warnings, estimate: est, normalizedSpec: v.spec }, 200, cors());
    } catch (err) {
      if (err instanceof ApiError) return jsonResponse({ ...err.toBody(), valid: false, ...(err.extra?.estimate ? { estimate: err.extra.estimate, maxDurationSeconds: err.extra.maxDurationSeconds } : {}) }, err.status, cors());
      throw err;
    }
  }
  if (path === "/api/estimate" && request.method === "POST") {
    const raw = await readJsonBody(request, L.maxBodyBytes);
    const m = await metaInfo(env);
    try {
      const v = validateSpec(raw, { limits: L });
      const est = m.throughput?.k ? estimateRender(v.spec, L, m.throughput.k) : v.estimate;
      return jsonResponse({ valid: true, warnings: v.warnings, estimate: est, normalizedSpec: v.spec }, 200, cors());
    } catch (err) {
      if (err instanceof ApiError) return jsonResponse({ ...err.toBody(), valid: false }, err.status, cors());
      throw err;
    }
  }
  if ((path === "/render" || path === "/api/render") && request.method === "POST") {
    if (!originAllowed(request)) return jsonResponse(errorBody("origin_not_allowed", "This Origin is not permitted."), 403, cors());
    const wait = Math.min(55, Math.max(0, Number(url.searchParams.get("wait")) || 0));
    const raw = await readJsonBody(request, L.maxBodyBytes);
    const m = await metaInfo(env);
    const digest = await userDigest(request);
    const client = { agent: agentName(request), digest };
    const idem = request.headers.get("idempotency-key") || null;
    let v;
    try {
      v = validateSpec(raw, { limits: L });
      if (m.throughput?.k) v.estimate = estimateRender(v.spec, L, m.throughput.k);
    } catch (err) {
      if (err instanceof ApiError) return jsonResponse({ ...err.toBody(), valid: false, ...(err.extra?.maxDurationSeconds ? { maxDurationSeconds: err.extra.maxDurationSeconds } : {}) }, err.status, cors({ ...(err.code === "rate_limited" || err.code === "daily_budget_reached" ? { "Retry-After": "600" } : {}) }));
      throw err;
    }
    let res;
    try {
      res = await rpc(env, "submit", { spec: v.spec, warnings: v.warnings, estimate: v.estimate, client, idempotencyKey: idem, digest });
    } catch (err) {
      if (err instanceof ApiError) return jsonResponse(err.toBody(), err.status, cors({ "Retry-After": err.code === "rate_limited" || err.code === "daily_budget_reached" ? "600" : "30" }));
      throw err;
    }
    cache.at = 0;
    kick(env, ctx);
    const job = wait > 0 && res.job && !TERMINAL.has(res.job.state) ? await waitJob(env, ctx, res.job.id, wait) : res.job;
    return jsonResponse({ ...job, replay: res.replay, warnings: res.warnings || job.warnings, statusUrl: `${origin}/status/${job.id}`, estimate: v.estimate }, res.replay ? 200 : 202, cors({ Location: `${origin}/status/${job.id}` }));
  }
  // Internal: the Durable Object asks the Worker to upload a large output (Durable Objects are capped at
  // 100 MiB per request). Idempotent; the queue leases the job, so a stray call only ever speeds things up.
  if (path === "/api/publish" && request.method === "POST") {
    const body = await readJsonBody(request, 4096).catch(() => ({}));
    const out = await uploadHandoff(env, { jobId: typeof body?.jobId === "string" ? body.jobId : null, self: true });
    return jsonResponse(out, out.ok ? 200 : 409, cors());
  }
  if ((path === "/api/films" || path === "/films") && request.method === "POST") {
    if (!originAllowed(request)) return jsonResponse(errorBody("origin_not_allowed", "This Origin is not permitted."), 403, cors());
    const wait = Math.min(55, Math.max(0, Number(url.searchParams.get("wait")) || 0));
    const raw = await readJsonBody(request, L.maxBodyBytes);
    const client = { agent: agentName(request), digest: await userDigest(request) };
    let v;
    try {
      v = validateFilm(raw, { limits: L });
    } catch (err) {
      if (err instanceof ApiError) return jsonResponse(err.toBody(), err.status, cors());
      throw err;
    }
    const res = await rpc(env, "submitFilm", { film: v.film, warnings: v.warnings, estimate: v.estimate, client });
    cache.at = 0;
    kick(env, ctx);
    let film = res.film;
    if (wait > 0 && film && !["done", "failed"].includes(film.state)) {
      const deadline = Date.now() + wait * 1000;
      while (Date.now() < deadline) {
        kick(env, ctx);
        await sleep(Math.min(4000, deadline - Date.now()));
        film = await rpc(env, "getFilm", { id: film.id });
        if (["done", "failed"].includes(film?.state)) break;
      }
    }
    return jsonResponse({ ...film, warnings: res.warnings, estimate: v.estimate, statusUrl: `${origin}/films/${film.id}` }, 202, cors({ Location: `${origin}/films/${film.id}` }));
  }
  const filmMatch = /^\/(?:api\/)?films\/([\w-]+)$/.exec(path);
  if (filmMatch && request.method === "GET") {
    const film = await rpc(env, "getFilm", { id: filmMatch[1] });
    if (!film) return jsonResponse(errorBody("not_found", "Film not found."), 404, cors());
    return jsonResponse(film, 200, cors());
  }
  const jobMatch = /^\/(?:status|api\/status|jobs)\/([\w-]+)$/.exec(path);
  if (jobMatch && request.method === "GET") {
    const wait = Math.min(55, Math.max(0, Number(url.searchParams.get("wait")) || 0));
    const id = jobMatch[1];
    let job = await waitJob(env, ctx, id, wait);
    if (!job) return jsonResponse(errorBody("not_found", "Job not found."), 404, cors());
    if (job.state !== "done" && !TERMINAL.has(job.state)) kick(env, ctx);
    return jsonResponse(job, 200, cors({ ...(job.state === "queued" ? { "Retry-After": "3" } : {}) }));
  }
  if (jobMatch && request.method === "DELETE") {
    const out = await rpc(env, "cancel", { id: jobMatch[1] });
    if (!out.job) return jsonResponse(errorBody("not_found", "Job not found."), 404, cors());
    return jsonResponse(out.job, 200, cors());
  }
  const retryMatch = /^\/jobs\/([\w-]+)\/retry$/.exec(path);
  if (retryMatch && request.method === "POST") {
    if (!originAllowed(request)) return jsonResponse(errorBody("origin_not_allowed", "This Origin is not permitted."), 403, cors());
    const out = await rpc(env, "retry", { id: retryMatch[1] });
    if (out.error) return jsonResponse(errorBody(out.error.code, out.error.message), out.error.code === "not_retryable" ? 409 : out.error.code === "not_found" ? 404 : 400, cors());
    cache.at = 0;
    kick(env, ctx);
    return jsonResponse(out.job, 202, cors());
  }
  if ((path === "/api/jobs" || path === "/jobs") && request.method === "GET") {
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 20));
    const state = url.searchParams.get("state") || undefined;
    const out = await rpc(env, "list", { limit, state });
    return jsonResponse({ jobs: out.jobs }, 200, cors());
  }
  if ((path === "/api/films" || path === "/films") && request.method === "GET") {
    const out = await rpc(env, "listFilms", { limit: 50 });
    return jsonResponse({ films: out.films }, 200, cors());
  }
  if (path === "/api/gallery" || path === "/api/gallery/videos") {
    const data = await rpc(env, "gallery", {});
    return jsonResponse(data, 200, cors({ "Cache-Control": "public, max-age=60" }));
  }
  return jsonResponse(errorBody("not_found", `No route for ${request.method} ${path}. See ${origin}/llms.txt and ${origin}/openapi.json.`), 404, cors());
}

/** SSE: job progress notifications for a session (jobs submitted with this Mcp-Session-Id). */
function progressStream(env, sid, signal) {
  const enc = new TextEncoder();
  const seen = new Map();
  let timer = null;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(enc.encode(`: connected\n\n`));
      let lastPing = Date.now();
      const tick = async () => {
        try {
          const ids = await rpc(env, "sessionGet", { sid });
          for (const id of ids) {
            const job = (await rpc(env, "status", { id })).job;
            if (!job || TERMINAL.has(job.state)) continue;
            const key = `${job.state}:${job.stage}:${Math.round(job.progress / 2)}:${job.worker?.msg || ""}`;
            if (seen.get(id) === key) continue;
            seen.set(id, key);
            controller.enqueue(enc.encode(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", logger: "renderkit", data: { jobId: id, state: job.state, stage: job.stage, progress: job.progress, msg: job.worker?.msg || null } } })}\n\n`));
          }
          if (Date.now() - lastPing > 15000) {
            lastPing = Date.now();
            controller.enqueue(enc.encode(`: ping\n\n`));
          }
        } catch {
          /* transient */
        }
      };
      timer = setInterval(tick, 2500);
      tick();
      signal?.addEventListener("abort", () => {
        clearInterval(timer);
        try {
          controller.close();
        } catch { /* closed */ }
      });
      setTimeout(() => {
        clearInterval(timer);
        try {
          controller.close();
        } catch { /* closed */ }
      }, 10 * 60 * 1000);
    },
    cancel() {
      clearInterval(timer);
    },
  });
  return new Response(stream, { headers: cors({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" }) });
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        await rpc(env, "pump").catch((e) => console.error("cron pump failed", e?.message || e));
        // Large outputs (> the queue's direct upload limit) are uploaded from this context: Durable Objects can
        // send at most 100 MiB per request, the Worker's cron handler has 15 minutes.
        await uploadHandoff(env, {}).catch((e) => console.error("cron upload failed", e?.message || e));
      })()
    );
  },
  async fetch(request, env, ctx) {
    try {
      return await handle(request, env, ctx);
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      if (e instanceof ApiError) return jsonResponse(e.toBody(), e.status, cors());
      console.error("unhandled", e?.stack || e);
      return jsonResponse(errorBody("internal_error", "Unexpected server error."), 500, cors());
    }
  },
};
