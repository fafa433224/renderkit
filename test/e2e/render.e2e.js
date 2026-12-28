/**
 * RenderKit v2 — end-to-end test: the REAL control plane (`wrangler dev --local`: Worker + Durable Object +
 * SQLite + alarms) against scripts/instabox-mock.js (InstaBox + GitHub emulator), with the REAL render runtime
 * executed by the emulator on this machine (bootstrap → preflight → `bash run.sh render` → Playwright/Chrome
 * frames → SuperCollider audio → ffmpeg → release assets + docs/videos.json committed through the emulator).
 *
 *   npm run test:e2e                 # node --test test/e2e/*.e2e.js
 *
 * What the harness does
 *   1. Checks prerequisites and fails fast with the command to run: node_modules (wrangler), dist/index.html
 *      (npm run build), a current edge/runtime-bundle.js (rebuilt here when stale — generated file), Chrome and
 *      ffmpeg for the render tests. SuperCollider is optional: audio falls back to silence without it.
 *   2. Starts the emulator on a free port with a fresh data dir (test/out/e2e/mock, --keep-data so a failed
 *      job's run.log survives) and the local binaries injected through RK_MOCK_ENV: RK_CHROME, RK_SCLANG,
 *      RK_SCSYNTH, RK_SC_PLUGIN_PATH plus the LD_LIBRARY_PATH/QT_* a rootless SC install needs.
 *      Override with the plain RK_* variables or RK_E2E_RUNTIME_ENV='{"RK_CHROME":"..."}'.
 *   3. Starts `wrangler dev --local` with the emulator bound through --var (no .dev.vars needed) and a throwaway
 *      --persist-to dir, then runs the tests below against http://127.0.0.1:<port>.
 *
 * Knobs: RK_E2E_SKIP_RENDER=1 (control plane + MCP only) | RK_E2E_SKIP_FAULTS=1 (no failure injection) |
 * RK_E2E_JOB_TIMEOUT_MS (default 7 min per job) | RK_E2E_FILM_TIMEOUT_MS (default 15 min) |
 * RK_E2E_WORKER_PORT / RK_E2E_MOCK_PORT (default: first free port from 8787 / 8790) |
 * RK_E2E_EDGE_DIR (run the control plane from a copy of edge/, e.g. to try local fixes without touching the repo).
 * Artifacts: test/out/e2e/{mock.log,wrangler.log,<job>.mp4} and the emulator disk test/out/e2e/mock/data/.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// RK_E2E_EDGE_DIR: run `wrangler dev` from a copy of edge/ (e.g. a scratch tree with local fixes applied).
const EDGE = process.env.RK_E2E_EDGE_DIR ? path.resolve(process.env.RK_E2E_EDGE_DIR) : path.join(ROOT, "edge");
const OUT = path.join(ROOT, "test", "out", "e2e");
const MOCK_DATA = path.join(OUT, "mock");
const REPO = "fafa433224/renderkit";
const API_KEY = "e2e-instabox-key";
const GH_PAT = "e2e-github-token";
const SNAPSHOT = "renderkit-v1";
const RELEASE_TAG = "videos-v2";
const TERMINAL = new Set(["done", "failed", "timeout", "cancelled"]);

const flag = (k) => /^(1|true|yes)$/i.test(process.env[k] || "");
const num = (k, d) => (process.env[k] && Number.isFinite(Number(process.env[k])) ? Number(process.env[k]) : d);
const JOB_TIMEOUT = num("RK_E2E_JOB_TIMEOUT_MS", 7 * 60_000);
const FILM_TIMEOUT = num("RK_E2E_FILM_TIMEOUT_MS", 15 * 60_000);
const exists = (p) => !!p && fs.existsSync(p);
const which = (name) => {
  const r = spawnSync("which", [name], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
};
const firstExisting = (list) => list.find(exists) || null;

// ---------------------------------------------------------------- local render binaries
/** Local render binaries. Env overrides win; the /tmp paths are this sandbox's rigs (Chrome bundle, rootless SC). */
function findBinaries() {
  const scRoot = process.env.RK_SC_SYSROOT || "/tmp/rk-sc/sysroot";
  return {
    scRoot,
    chrome: firstExisting([process.env.RK_CHROME, "/home/z/.agent-browser/browsers/chrome-159.0.8154.112/chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"]),
    ffmpeg: which("ffmpeg"),
    ffprobe: which("ffprobe"),
    sclang: firstExisting([process.env.RK_SCLANG, "/usr/local/bin/sclang", "/usr/bin/sclang", path.join(scRoot, "usr", "bin", "sclang")]),
    scsynth: firstExisting([process.env.RK_SCSYNTH, "/usr/local/bin/scsynth", "/usr/bin/scsynth", path.join(scRoot, "usr", "bin", "scsynth")]),
  };
}

/** Env for everything the emulator exec's on behalf of the control plane (bootstrap, preflight, run.sh, pipeline). */
function runtimeEnv(b) {
  const env = {};
  if (b.chrome) env.RK_CHROME = b.chrome;
  if (b.sclang) env.RK_SCLANG = b.sclang;
  if (b.scsynth) env.RK_SCSYNTH = b.scsynth;
  const pluginDirs = [process.env.RK_SC_PLUGIN_PATH, "/tmp/rk-sc/plugins-mi", "/usr/lib/SuperCollider/plugins", "/usr/local/lib/SuperCollider/plugins", path.join(b.scRoot, "usr", "lib", "SuperCollider", "plugins")]
    .filter(Boolean)
    .flatMap((p) => p.split(":"))
    .filter(exists);
  if (pluginDirs.length) env.RK_SC_PLUGIN_PATH = [...new Set(pluginDirs)].join(":");
  if ([b.sclang, b.scsynth].some((bin) => bin && bin.startsWith(b.scRoot))) {
    const libs = [path.join(b.scRoot, "usr", "lib", "x86_64-linux-gnu"), path.join(b.scRoot, "usr", "lib"), process.env.LD_LIBRARY_PATH].filter(exists);
    if (libs.length) env.LD_LIBRARY_PATH = libs.join(":");
    env.QT_QPA_PLATFORM = "offscreen";
    for (const [k, p] of [
      ["QT_CONF_PATH", path.join(b.scRoot, "usr", "bin", "qt.conf")],
      ["QT_PLUGIN_PATH", path.join(b.scRoot, "usr", "lib", "x86_64-linux-gnu", "qt5", "plugins")],
    ]) {
      if (exists(p)) env[k] = p;
    }
  }
  try {
    fs.mkdirSync("/tmp/xdg-runtime", { recursive: true, mode: 0o700 });
    env.XDG_RUNTIME_DIR = "/tmp/xdg-runtime";
  } catch {
    /* Chrome copes without it */
  }
  if (process.env.RK_E2E_RUNTIME_ENV) Object.assign(env, JSON.parse(process.env.RK_E2E_RUNTIME_ENV));
  return env;
}

// ---------------------------------------------------------------- process plumbing
const procs = [];
/** Spawn detached (own process group so workerd/workerd children die with wrangler), tee output to a log file. */
function start(cmd, args, opts, logName) {
  const logPath = path.join(OUT, logName);
  const out = fs.createWriteStream(logPath, { flags: "w" });
  const lines = [];
  const child = spawn(cmd, args, { ...opts, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const tee = (chunk) => {
    const text = chunk.toString();
    out.write(text);
    for (const line of text.split("\n")) if (line.trim()) lines.push(line);
    if (lines.length > 800) lines.splice(0, lines.length - 800);
  };
  child.stdout.on("data", tee);
  child.stderr.on("data", tee);
  child.on("exit", () => out.end());
  const proc = { child, logPath, tail: (n = 60) => lines.slice(-n).join("\n") };
  procs.push(proc);
  return proc;
}

async function stop(proc) {
  const { child } = proc;
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((r) => child.once("exit", r));
    const signal = (sig) => {
      try {
        process.kill(-child.pid, sig);
      } catch {
        child.kill(sig);
      }
    };
    signal("SIGTERM");
    if (await Promise.race([exited.then(() => true), sleep(8000).then(() => false)])) return;
    signal("SIGKILL");
    await Promise.race([exited, sleep(3000)]);
  }
}

function freePort(preferred) {
  return new Promise((resolve) => {
    const attempt = (port) => {
      const s = net.createServer();
      s.once("error", () => (port ? attempt(0) : resolve(0)));
      s.listen(port, "127.0.0.1", () => {
        const p = s.address().port;
        s.close(() => resolve(p));
      });
    };
    attempt(preferred);
  });
}

async function waitUntil(label, timeoutMs, fn) {
  const t0 = Date.now();
  let lastError = null;
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fn();
      if (r) return r;
    } catch (err) {
      lastError = err;
    }
    await sleep(250);
  }
  throw new Error(`${label} not ready within ${Math.round(timeoutMs / 1000)} s${lastError ? ` (last error: ${lastError.message})` : ""}`);
}

// ---------------------------------------------------------------- prerequisites
function ensureDist() {
  const index = path.join(ROOT, "dist", "index.html");
  if (exists(index)) return;
  fs.mkdirSync(path.dirname(index), { recursive: true });
  fs.writeFileSync(index, "<!doctype html><meta charset=utf-8><title>RenderKit</title><p>Studio build pending — run npm run build.</p>\n");
  console.log("  e2e: dist/index.html was missing — wrote a placeholder (run `npm run build` for the real Studio)");
}

function ensureRuntimeBundle() {
  // The bundle lives next to the control plane: scripts/build_runtime.js of the same tree when EDGE is a copy.
  const tree = EDGE !== path.join(ROOT, "edge") && exists(path.join(path.dirname(EDGE), "scripts", "build_runtime.js")) ? path.dirname(EDGE) : ROOT;
  const script = path.join(tree, "scripts", "build_runtime.js");
  const check = spawnSync(process.execPath, [script, "--check"], { cwd: tree, encoding: "utf8", timeout: 60_000 });
  if (check.status === 0) return;
  const build = spawnSync(process.execPath, [script], { cwd: tree, encoding: "utf8", timeout: 180_000 });
  if (build.status !== 0) throw new Error(`node scripts/build_runtime.js failed:\n${build.stderr || build.stdout}`);
  console.log(`  e2e: edge/runtime-bundle.js was stale or missing — rebuilt (${(build.stderr || build.stdout).trim()})`);
}

function killOrphanRenders() {
  // Best effort: a job still mid-render when the harness dies (pipeline, sclang/scsynth, ffmpeg — all started
  // under the emulator's virtual disk, which is in their command lines). Chrome dies with its Playwright parent.
  try {
    spawnSync("pkill", ["-f", path.join(MOCK_DATA, "data")], { stdio: "ignore" });
  } catch {
    /* ignore */
  }
}

process.on("exit", () => {
  for (const p of procs) {
    try {
      process.kill(-p.child.pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(130));

// ---------------------------------------------------------------- shared state + helpers
let bins = null;
let skipRender = null;
let skipFaults = null;
let base = null;
let mockBase = null;
let mockProc = null;
let workerProc = null;
let health = null;

async function api(method, p, body, headers) {
  const res = await fetch(base + p, {
    method,
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(headers || {}) },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}
const mcp = (body, headers) =>
  api("POST", "/mcp", body, { Accept: "application/json, text/event-stream", "Content-Type": "application/json", ...(headers || {}) });

async function mockAdmin(p, body, method = "POST") {
  const res = await fetch(mockBase + p, { method, headers: { "X-API-Key": API_KEY, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json();
  assert.equal(res.status, 200, `${method} ${p} → ${JSON.stringify(json)}`);
  return json;
}
const mockConfig = (body) => mockAdmin("/__mock/config", body);
const mockState = () => mockAdmin("/__mock/state", null, "GET");
const liveMachines = (state) => state.machines.filter((m) => m.state !== "deleted");

/** Repo file as committed by the control plane through the Contents API (docs/videos.json, docs/films.json). */
async function repoFile(p) {
  const res = await fetch(`${mockBase}/gh/repos/${REPO}/contents/${p}`, { headers: { Authorization: `Bearer ${GH_PAT}` } });
  assert.equal(res.status, 200, `GET contents/${p} → ${res.status} (the manifest was not committed)`);
  const json = await res.json();
  assert.equal(json.type, "file");
  return Buffer.from(json.content, "base64").toString("utf8");
}

async function fetchBytes(url) {
  const res = await fetch(url);
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, type: res.headers.get("content-type") || "", headers: Object.fromEntries(res.headers), bytes, text: bytes.toString("utf8") };
}

/** The MP4 bytes behind a published result: the asset itself, or its byte parts joined (large outputs). */
async function mediaBytes(result) {
  if (!result.hls) return (await fetchBytes(result.videoUrl)).bytes;
  const parts = [];
  for (const p of result.mp4Parts) {
    const r = await fetchBytes(p.url);
    assert.equal(r.status, 200, `part ${p.url} resolves`);
    assert.equal(r.bytes.length, p.bytes, "part.bytes is the real size");
    parts.push(r.bytes);
  }
  return Buffer.concat(parts);
}

function tailFile(p, n = 60) {
  try {
    return fs.readFileSync(p, "utf8").split("\n").slice(-n).join("\n");
  } catch {
    return null;
  }
}

function report(where, job) {
  const parts = [
    `\n${where}: job ${job?.id} state=${job?.state} stage=${job?.stage} progress=${job?.progress}${job?.worker?.msg ? ` (${job.worker.msg})` : ""}`,
    `error: ${JSON.stringify(job?.error || null, null, 2)}`,
    `runtime: ${JSON.stringify(job?.runtime)} retries transient=${job?.transientRetries}`,
  ];
  const runLog = tailFile(path.join(MOCK_DATA, "data", "job", "run.log"), 80);
  if (runLog) parts.push(`---- runtime run.log (last 80 lines) ----\n${runLog}`);
  const errJson = tailFile(path.join(MOCK_DATA, "data", "job", "error.json"), 20);
  if (errJson) parts.push(`---- runtime error.json ----\n${errJson}`);
  parts.push(`---- emulator request log (last 80 lines) ----\n${mockProc.tail(80)}`);
  parts.push(`---- wrangler log (last 40 lines) ----\n${workerProc.tail(40)}`);
  parts.push(`logs: ${mockProc.logPath}, ${workerProc.logPath}; emulator disk: ${path.join(MOCK_DATA, "data")}`);
  return parts.join("\n");
}

/** Long-poll /status until the job is terminal; done (or any terminal state with expectFailure) → the job. */
async function waitForJob(id, timeoutMs, { expectFailure = false, label = "job" } = {}) {
  const t0 = Date.now();
  let last = { id, state: "?" };
  let lastLine = "";
  while (Date.now() - t0 < timeoutMs) {
    const r = await api("GET", `/status/${id}?wait=40`);
    if (r.status !== 200) throw new Error(`GET /status/${id} → ${r.status} ${r.text.slice(0, 300)}`);
    last = r.json;
    const line = `${last.state}/${last.stage || "-"} ${last.progress ?? 0}%${last.worker?.msg ? ` (${last.worker.msg})` : ""}`;
    if (line !== lastLine) {
      console.log(`    ${id} +${Math.round((Date.now() - t0) / 1000)}s ${line}`);
      lastLine = line;
    }
    if (TERMINAL.has(last.state)) {
      if (last.state === "done" || expectFailure) return last;
      throw new Error(report(`${label} did not finish`, last));
    }
    if (last.state === "queued") await sleep(1000);
  }
  throw new Error(report(`${label} ${id} did not reach a terminal state within ${Math.round(timeoutMs / 1000)} s`, last));
}

const tiny = (title, over = {}) => ({ scene: "bokeh", title, duration: 3, width: 640, height: 360, fps: 15, quality: "draft", ...over });

/** The published artifacts of a finished render: release asset (MP4 bytes == stat()ed size), poster, URLs. */
async function assertPublished(job, { minBytes = 1000 } = {}) {
  const { videoUrl, posterUrl, releaseUrl, bytes, durationSec, hls } = job.result;
  assert.ok(posterUrl, "a poster was uploaded");
  assert.match(posterUrl, new RegExp(`/ghasset/${job.id}\.jpg$`));
  const poster = await fetchBytes(posterUrl);
  assert.equal(poster.status, 200, "posterUrl resolves");
  assert.equal(poster.type, "image/jpeg");
  assert.ok(poster.bytes.length > 500, "poster has content");
  assert.equal(poster.bytes.readUInt16BE(0), 0xffd8, "JPEG SOI marker");
  assert.ok(typeof durationSec === "number" && Math.abs(durationSec - job.duration) < 0.2, `result.durationSec ≈ ${job.duration} (${durationSec})`);
  assert.equal(releaseUrl, `https://github.example/${REPO}/releases/tag/${RELEASE_TAG}`);
  let video;
  if (hls) {
    // Large output (MAX_DIRECT_UPLOAD_BYTES forced low): HLS stream served by the Worker + exact byte parts on the release.
    assert.match(videoUrl, new RegExp(`^${base}/v/${job.id}/index\.m3u8$`), "videoUrl is the Worker-served playlist");
    assert.ok(hls.segments.length >= 1 && hls.targetDuration >= 1, "segment list with a target duration");
    assert.equal(job.publishedVia, "do-hls");
    const playlist = await fetchBytes(videoUrl);
    assert.equal(playlist.status, 200, "playlist resolves");
    assert.match(playlist.type, /mpegurl/);
    assert.equal(playlist.headers["access-control-allow-origin"], "*", "playlist is CORS-readable");
    assert.match(playlist.text, /#EXT-X-PLAYLIST-TYPE:VOD/);
    assert.equal((playlist.text.match(/#EXTINF:/g) || []).length, hls.segments.length, "one #EXTINF per segment");
    const first = await fetchBytes(`${base}/v/${job.id}/seg_000.ts`);
    assert.equal(first.status, 200, "segment proxied by the Worker");
    assert.equal(first.type, "video/mp2t");
    assert.equal(first.headers["access-control-allow-origin"], "*", "segments are CORS-readable (hls.js)");
    assert.ok(first.bytes.length > 1000 && first.bytes.length === hls.segments[0].bytes, "segment bytes == bytes recorded");
    assert.equal((await fetchBytes(`${base}/v/${job.id}/seg_999.ts`)).status, 404, "unknown segment → 404");
    const ranged = await fetch(`${base}/v/${job.id}/seg_000.ts`, { headers: { Range: "bytes=0-99" } });
    assert.ok([200, 206].includes(ranged.status), "range requests pass through");
    video = { bytes: await mediaBytes(job.result) };
    assert.equal(video.bytes.length, bytes, "parts joined == result.bytes");
    assert.ok(job.result.mp4Parts.every((p) => p.bytes <= 95 * 1024 * 1024 && /ghasset\/.*\.bin$/.test(p.url)), "each part under the request cap and on the release");
  } else {
    assert.match(videoUrl, new RegExp(`^http://127\.0\.0\.1:\\d+/ghasset/${job.id}\\.mp4$`), "videoUrl points at the release asset");
    video = await fetchBytes(videoUrl);
    assert.equal(video.status, 200, "videoUrl resolves");
    assert.equal(video.type, "video/mp4");
    assert.equal(bytes, video.bytes.length, "result.bytes is the real asset size");
  }
  assert.ok(video.bytes.length >= minBytes, "asset is not empty");
  assert.equal(video.bytes.subarray(4, 8).toString("latin1"), "ftyp", "MP4 box structure");
  const mp4File = path.join(OUT, `${job.id}.mp4`);
  fs.writeFileSync(mp4File, video.bytes);
  return { mp4File, ...probe(mp4File) };
}

function probe(file) {
  if (!bins.ffprobe) return { info: null };
  const r = spawnSync(bins.ffprobe, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], { encoding: "utf8" });
  return { info: JSON.parse(r.stdout || "{}") };
}

function assertVideoStream(info, { width, height, fps, duration, tolerance = 0.2, label = "mp4" }) {
  assert.ok(info, "ffprobe is available");
  const video = (info.streams || []).find((s) => s.codec_type === "video");
  assert.ok(video, `${label}: has a video stream`);
  assert.equal(video.codec_name, "h264", `${label}: codec`);
  assert.equal(video.width, width, `${label}: width`);
  assert.equal(video.height, height, `${label}: height`);
  const [numr, den] = String(video.r_frame_rate).split("/").map(Number);
  assert.ok(Math.abs(numr / den - fps) < 0.1, `${label}: ${fps} fps (got ${video.r_frame_rate})`);
  assert.ok(Math.abs(Number(info.format.duration) - duration) < tolerance, `${label}: duration ≈ ${duration}s (got ${info.format.duration})`);
  return video;
}

// ---------------------------------------------------------------- suite
describe("RenderKit v2 end to end (wrangler dev --local + instabox-mock)", () => {
  before(async () => {
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.mkdirSync(OUT, { recursive: true });
    const wranglerBin = path.join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
    if (!exists(wranglerBin)) throw new Error("wrangler is not installed — run `npm ci` first");
    ensureDist();
    ensureRuntimeBundle();
    bins = findBinaries();
    skipRender = flag("RK_E2E_SKIP_RENDER") ? "RK_E2E_SKIP_RENDER=1" : !bins.chrome || !bins.ffmpeg ? `needs Chrome (RK_CHROME) and ffmpeg/ffprobe on PATH — found chrome=${bins.chrome || "none"} ffmpeg=${bins.ffmpeg || "none"} ffprobe=${bins.ffprobe || "none"}` : null;
    skipFaults = flag("RK_E2E_SKIP_FAULTS") ? "RK_E2E_SKIP_FAULTS=1" : null;
    const env = runtimeEnv(bins);
    console.log(`  e2e: chrome=${bins.chrome || "-"} ffmpeg=${bins.ffmpeg || "-"} sclang=${bins.sclang || "-"} scsynth=${bins.scsynth || "-"}\n  e2e: runtime env ${JSON.stringify(env)}`);

    // 1) emulator (InstaBox + GitHub) on a free port, fresh data dir, node_modules auto-linked from worker/node_modules
    const mockPort = await freePort(num("RK_E2E_MOCK_PORT", 8790));
    mockBase = `http://127.0.0.1:${mockPort}`;
    mockProc = start(
      process.execPath,
      [path.join(ROOT, "scripts", "instabox-mock.js"), "--port", String(mockPort), "--data", MOCK_DATA, "--boot-ms", "1000", "--key", API_KEY, "--gh-token", GH_PAT, "--keep-data"],
      { cwd: ROOT, env: { ...process.env, RK_MOCK_ENV: JSON.stringify(env) } },
      "mock.log",
    );
    await waitUntil("instabox-mock", 20_000, async () => (await fetch(`${mockBase}/healthz`)).ok);

    // 2) control plane: Worker + Durable Object through `wrangler dev --local`, emulator bound via --var (no .dev.vars)
    const workerPort = await freePort(num("RK_E2E_WORKER_PORT", 8787));
    const inspectorPort = await freePort(0);
    const vars = {
      INSTABOX_API_BASE: `${mockBase}/v1`,
      GITHUB_API_BASE: `${mockBase}/gh`,
      INSTABOX_API_KEY: API_KEY,
      GH_PAT,
      GITHUB_REPO: REPO,
      SNAPSHOT_ID: SNAPSHOT,
      GALLERY_BASE_URL: "https://fafa433224.github.io/renderkit/",
      JOBS_PER_HOUR_PER_IP: "40",
      JOBS_PER_DAY_PER_IP: "200",
      // lower it to force every asset through the ranged / FixedLengthStream upload path
      BIG_ASSET_BYTES: process.env.BIG_ASSET_BYTES || "16777216",
      // force every output to publish as HLS + byte parts: MAX_DIRECT_UPLOAD_BYTES=1000
      ...(process.env.MAX_DIRECT_UPLOAD_BYTES ? { MAX_DIRECT_UPLOAD_BYTES: process.env.MAX_DIRECT_UPLOAD_BYTES } : {}),
      PUBLIC_ORIGIN: `http://127.0.0.1:${workerPort}`,
    };
    const varArgs = Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`]);
    workerProc = start(
      process.execPath,
      [wranglerBin, "dev", "--local", "--port", String(workerPort), "--inspector-port", String(inspectorPort), "--persist-to", path.join(OUT, "wrangler-state"), "--log-level", "warn", ...varArgs],
      { cwd: EDGE, env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", WRANGLER_LOG: "warn", NO_COLOR: "1" } },
      "wrangler.log",
    );
    base = `http://127.0.0.1:${workerPort}`;
    await waitUntil("wrangler dev (/health)", 180_000, async () => {
      const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
      return r && r.ok;
    });
    health = (await api("GET", "/health")).json;
    console.log(`  e2e: control plane ${base} (runtime ${health.runtimeVersion}/${health.runtimeHash}), emulator ${mockBase}${skipRender ? `\n  e2e: render tests skipped (${skipRender})` : ""}`);
  });

  after(async () => {
    killOrphanRenders();
    if (workerProc) await stop(workerProc);
    if (mockProc) await stop(mockProc);
  });

  test("control plane boots against the emulator: health, capabilities, OpenAPI, manual, discovery", async () => {
    assert.equal(health.ok, true);
    assert.match(health.product, /^renderkit$/i);
    assert.equal(health.version, "2.0.0");
    assert.match(health.runtimeHash, /^[0-9a-f]{16}$/, "runtime hash of the bundle");
    assert.equal(health.instaboxConfigured, true);
    assert.equal(health.githubConfigured, true);
    assert.equal(health.snapshot, SNAPSHOT);
    assert.equal(health.queue.active, null, "idle");
    assert.equal(health.links.mcp, `${base}/mcp`);

    const caps = await api("GET", "/api/capabilities");
    assert.equal(caps.status, 200);
    const c = caps.json;
    assert.equal(c.version, "2.0.0");
    assert.ok(c.scenes.bokeh?.desc && c.scenes.glsl?.webgl, "scene presets");
    assert.ok(c.sfx.impact?.synth, "sfx catalog");
    assert.ok(c.musicStyles.cinematic?.bpm, "music styles");
    assert.ok(Array.isArray(c.voices) && c.voices.length >= 10, "kokoro voices");
    assert.ok(c.quality.draft?.crf !== undefined, "quality presets");
    assert.equal(c.limits.maxJobMinutes, 45);
    assert.equal(c.mcpUrl, `${base}/mcp`);

    const openapi = await api("GET", "/openapi.json");
    assert.equal(openapi.status, 200);
    assert.equal(openapi.json.openapi, "3.1.0");
    for (const p of ["/render", "/status/{jobId}", "/films/{filmId}", "/jobs/{jobId}/retry", "/mcp", "/api/jobs", "/api/gallery", "/health", "/llms.txt"]) assert.ok(openapi.json.paths[p], `paths has ${p}`);

    const llms = await api("GET", "/llms.txt");
    assert.equal(llms.status, 200);
    assert.match(llms.headers.get("content-type"), /text\/plain/);
    assert.match(llms.text, /curl -X POST .*\/render/);
    assert.match(llms.text, /render_video/);

    const mcpJson = await api("GET", "/mcp.json");
    assert.equal(mcpJson.json.url, `${base}/mcp`);
    assert.equal(mcpJson.json.type, "http");
    const wellKnown = await api("GET", "/.well-known/oauth-protected-resource");
    assert.equal(wellKnown.json.resource, base);

    const studio = await api("GET", "/");
    assert.equal(studio.status, 200, "Studio assets are bound");
    assert.match(studio.text, /<html/i);

    const nf = await api("GET", "/nope");
    assert.equal(nf.status, 404);
    assert.equal(nf.json.error.code, "not_found");
  });

  test("MCP over HTTP: initialize → tools/list → tools/call, notifications, errors, SSE negotiation", async () => {
    const init = await mcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "0" } } });
    assert.equal(init.status, 200, init.text);
    const sid = init.headers.get("mcp-session-id");
    assert.ok(sid, "session issued");
    assert.equal(init.headers.get("mcp-protocol-version"), null, "no protocol header to echo on initialize");
    assert.equal(init.json.result.serverInfo.name, "renderkit");
    assert.ok(init.json.result.capabilities.tools, "tools capability");

    const withSid = { "Mcp-Session-Id": sid, "MCP-Protocol-Version": "2025-06-18" };
    const notify = await mcp({ jsonrpc: "2.0", method: "notifications/initialized" }, withSid);
    assert.equal(notify.status, 202, "notifications are accepted without a body");
    assert.equal(notify.text, "");

    const list = await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" }, withSid);
    assert.equal(list.status, 200);
    assert.equal(list.headers.get("mcp-protocol-version"), "2025-06-18", "protocol header echoed");
    const names = list.json.result.tools.map((t) => t.name);
    assert.deepEqual([...names].sort(), ["cancel_job", "estimate_render", "get_capabilities", "get_job", "get_manual", "list_gallery", "list_jobs", "render_audio", "render_film", "render_video", "retry_job", "wait_for_job"]);

    const caps = await mcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_capabilities", arguments: {} } }, withSid);
    assert.equal(caps.status, 200);
    assert.ok(!caps.json.result.isError, JSON.stringify(caps.json.result));
    assert.ok(caps.json.result.structuredContent.scenes.bokeh, "structuredContent carries the catalogs");
    assert.ok(caps.json.result.content[0].text.includes("bokeh"), "text content mirrors it");

    const ping = await mcp({ jsonrpc: "2.0", id: 4, method: "ping" }, withSid);
    assert.deepEqual(ping.json.result, {});

    const badTool = await mcp({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "nope", arguments: {} } }, withSid);
    assert.equal(badTool.json.error.code, -32601);
    const badInput = await mcp({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "get_job", arguments: { nope: 1 } } }, withSid);
    assert.ok(badInput.json.result.isError && badInput.json.result.structuredContent.error.code === "missing_field", "argument errors are tool results, not protocol errors");

    const batch = await mcp([{ jsonrpc: "2.0", id: 7, method: "ping" }, { jsonrpc: "2.0", id: 8, method: "tools/list" }], withSid);
    assert.equal(batch.status, 200);
    assert.ok(Array.isArray(batch.json) && batch.json.length === 2, "batch → array");

    const sse = await mcp({ jsonrpc: "2.0", id: 9, method: "ping" }, { ...withSid, Accept: "text/event-stream" });
    assert.equal(sse.status, 200);
    assert.match(sse.headers.get("content-type"), /text\/event-stream/);
    assert.match(sse.text, /^event: message\ndata: /m);

    const noSession = await fetch(`${base}/mcp`, { headers: { Accept: "text/event-stream" } });
    assert.equal(noSession.status, 405, "GET without a live session is not a stream");
    const stream = await fetch(`${base}/mcp`, { headers: { Accept: "text/event-stream", "Mcp-Session-Id": sid }, signal: AbortSignal.timeout(3000) }).catch(() => null);
    if (stream) {
      assert.equal(stream.status, 200, "the session's progress stream opens");
      assert.match(stream.headers.get("content-type"), /text\/event-stream/);
      await stream.body?.cancel().catch(() => null);
    }
    const del = await fetch(`${base}/mcp`, { method: "DELETE", headers: withSid });
    assert.equal(del.status, 200);
  });

  test("REST validation answers with precise JSON errors; /estimate normalizes", async () => {
    const unknown = await api("POST", "/render", { scene: "bokehh" });
    assert.equal(unknown.status, 400, unknown.text);
    assert.equal(unknown.json.error.code, "unknown_scene");
    assert.match(unknown.json.error.message, /bokeh/, "names the closest scene");

    const gpu = await api("POST", "/render", { scene: "bokeh", gpu: true });
    assert.equal(gpu.status, 402, gpu.text);
    assert.equal(gpu.json.error.code, "gpu_unavailable");

    const notJson = await api("POST", "/render", "{not json");
    assert.equal(notJson.status, 400, notJson.text);
    assert.equal(notJson.json.error.code, "invalid_json");

    const est = await api("POST", "/estimate", tiny("estimate"));
    assert.equal(est.status, 200, est.text);
    assert.equal(est.json.valid, true);
    assert.equal(est.json.normalizedSpec.scene.id, "bokeh");
    assert.equal(est.json.normalizedSpec.fps, 15);
    assert.ok(est.json.estimate?.totalMinutes > 0, "estimate given");

    const ghost = await api("GET", "/status/job_nope");
    assert.equal(ghost.status, 404, `GET /status/<unknown id> → ${ghost.status} ${ghost.text}`);
    assert.equal(ghost.json.error.code, "not_found");
    const ghostFilm = await api("GET", "/films/film_nope");
    assert.equal(ghostFilm.status, 404, `GET /films/<unknown id> → ${ghostFilm.status} ${ghostFilm.text}`);
  });

  test("a job can be cancelled right after submission; its machine is released", { skip: skipFaults || false }, async () => {
    const res = await api("POST", "/render", tiny("E2E cancel"));
    assert.equal(res.status, 202, res.text);
    const id = res.json.id;
    assert.ok(["queued", "creating", "provisioning"].includes(res.json.state));
    const del = await api("DELETE", `/status/${id}`);
    assert.equal(del.status, 200, del.text);
    assert.equal(del.json.state, "cancelled");
    assert.equal(del.json.error.code, "cancelled");
    await waitUntil("machine release", 20_000, async () => !liveMachines(await mockState()).some((m) => m.metadata?.jobId === id));
    const after = await api("GET", `/status/${id}`);
    assert.equal(after.json.state, "cancelled");
    assert.equal(after.json.progress, 0);
  });

  test("render: tiny clip → done, published to the release, docs/videos.json committed, machine deleted", { timeout: JOB_TIMEOUT + 60_000, skip: skipRender || false }, async () => {
    const res = await api("POST", "/render", tiny("E2E bokeh"));
    assert.equal(res.status, 202, res.text);
    const job = res.json;
    assert.ok(job.id.startsWith("job_"));
    assert.ok(["queued", "creating", "provisioning"].includes(job.state), `fresh job state (${job.state})`);
    assert.equal(res.headers.get("location"), `${base}/status/${job.id}`);
    assert.equal(job.statusUrl, `${base}/status/${job.id}`);
    assert.ok(Array.isArray(job.warnings));
    assert.ok(job.estimate?.totalMinutes > 0);
    assert.equal(job.type, "render");
    assert.equal(job.scene, "bokeh");

    const done = await waitForJob(job.id, JOB_TIMEOUT, { label: "render" });
    assert.equal(done.state, "done");
    assert.equal(done.stage, null);
    assert.equal(done.progress, 100);
    assert.equal(done.error, null);
    assert.equal(done.runtime.hash, health.runtimeHash, "the job ran the current bundle");
    assert.equal(done.runtime.version, health.runtimeVersion);
    assert.ok(done.elapsedSec > 0);
    assert.ok(["do", "do-ranged", "do-hls"].includes(done.publishedVia), `publishedVia ${done.publishedVia}`);
    for (const k of ["frames", "fps", "durationSec", "sizeBytes", "outputExt", "totalMs", "msPerFrame", "pages"]) assert.ok(done.stats && k in done.stats, `stats.${k}`);
    assert.equal(done.stats.frames, 45, "3 s × 15 fps");
    assert.equal(done.stats.fps, 15);
    assert.ok(Math.abs(done.stats.durationSec - 3) < 0.05, `stats.durationSec (${done.stats.durationSec})`);
    assert.equal(done.stats.sizeBytes, done.result.bytes);
    assert.ok(done.stats.totalMs > 0 && done.stats.totalMs < 45 * 60_000);
    assert.ok(done.stats.msPerFrame > 0 && done.stats.msPerFrame < 10_000, `ms/frame ${done.stats.msPerFrame}`);

    const { info } = await assertPublished(done);
    if (info) {
      assertVideoStream(info, { width: 640, height: 360, fps: 15, duration: 3 });
      if (bins.sclang && bins.scsynth) assert.ok(info.streams.some((s) => s.codec_type === "audio"), "SuperCollider audio track muxed");
    }

    // published through the GitHub subset: manifest + release assets
    const videos = JSON.parse(await repoFile("docs/videos.json"));
    assert.equal(videos[0].id, done.id, "newest entry first");
    assert.equal(videos[0].videoUrl, done.result.videoUrl);
    assert.equal(videos[0].posterUrl, done.result.posterUrl);
    assert.equal(videos[0].scene, "bokeh");
    assert.equal(videos[0].version, "v2");
    assert.equal(videos[0].output, "mp4");
    const state = await mockState();
    const assets = state.assets.map((a) => a.name);
    assert.ok(assets.includes(`${done.id}.jpg`), `release assets ${JSON.stringify(assets)}`);
    if (done.result.hls) assert.ok(assets.includes(`${done.id}.seg_000.ts`) && assets.includes(`${done.id}.part_00.bin`), `HLS assets ${JSON.stringify(assets)}`);
    else assert.ok(assets.includes(`${done.id}.mp4`), `release assets ${JSON.stringify(assets)}`);
    const release = Object.values(state.releases).flat().find((r) => r.tag_name === RELEASE_TAG);
    assert.ok(release, "the videos-v2 release exists");
    assert.deepEqual(liveMachines(state), [], "the machine was deleted after cleanup");
    assert.ok(state.operations.some((o) => o.type === "delete" && o.state === "succeeded"), "a delete operation ran");

    const gallery = await api("GET", "/api/gallery");
    assert.equal(gallery.json.videos[0].id, done.id);
    const list = await api("GET", "/api/jobs?limit=5");
    assert.ok(Array.isArray(list.json.jobs), `GET /api/jobs lists jobs → ${list.status} ${list.text.slice(0, 200)}`);
    assert.ok(list.json.jobs.some((j) => j.id === done.id && j.state === "done"));
    const h2 = (await api("GET", "/health")).json;
    assert.ok(h2.budget.dailyMachineMinutesUsed > 0, "budget charged");
    assert.equal(h2.queue.active, null, "queue idle again");
    assert.ok(h2.runtime && !h2.runtime.error, `preflight stored (${JSON.stringify(h2.runtime)})`);
  });

  test("film: two tiny chapters are rendered one by one, stitched (cut) and published", { timeout: FILM_TIMEOUT, skip: skipRender || false }, async () => {
    const seg = (scene, name) => tiny(`E2E ${name}`, { scene, name, duration: 2 });
    const res = await api("POST", "/api/films", { title: "E2E film", transition: "cut", segments: [seg("bokeh", "One"), seg("starfield", "Two")] });
    assert.equal(res.status, 202, res.text);
    let film = res.json;
    assert.ok(film.id.startsWith("film_"));
    assert.equal(film.state, "rendering");
    assert.equal(film.chapters.length, 2);
    assert.equal(film.transition.type, "cut");
    assert.equal(res.headers.get("location"), `${base}/films/${film.id}`);

    const t0 = Date.now();
    let lastLine = "";
    while (Date.now() - t0 < FILM_TIMEOUT) {
      const r = await api("GET", `/films/${film.id}`);
      assert.equal(r.status, 200, r.text);
      film = r.json.film ?? r.json;
      const line = `${film.state} chapters=${film.chapters.map((c) => (c.videoUrl ? "done" : "pending")).join(",")} stitch=${film.stitchJobId ? "…" : "-"}`;
      if (line !== lastLine) {
        console.log(`    ${film.id} +${Math.round((Date.now() - t0) / 1000)}s ${line}`);
        lastLine = line;
      }
      if (["done", "failed"].includes(film.state)) break;
      await sleep(2000);
    }
    if (film.state !== "done") {
      const chapter = film.chapters.find((c) => c.jobId);
      const cj = chapter ? (await api("GET", `/status/${chapter.jobId}?wait=0`)).json : null;
      throw new Error(report(`film ${film.id} ended in "${film.state}": ${JSON.stringify(film.error)} (first chapter job below)`, cj || { id: "?", state: "?" }));
    }
    assert.equal(film.state, "done");
    assert.equal(film.chapters.length, 2);
    for (const [i, c] of film.chapters.entries()) {
      assert.ok(c.jobId && c.videoUrl && c.posterUrl, `chapter ${i} is published`);
      assert.equal(c.width, 640);
      assert.equal(c.height, 360);
      assert.equal(c.scene, ["bokeh", "starfield"][i]);
    }
    assert.equal(film.chapters[0].start, 0);
    assert.ok(Math.abs(film.chapters[0].end - 2) < 0.1);
    assert.ok(Math.abs(film.chapters[1].start - 2) < 0.1);
    assert.ok(Math.abs(film.chapters[1].end - 4) < 0.1);
    assert.ok(Math.abs(film.duration - 4) < 0.15, `film.duration ${film.duration}`);
    assert.ok(film.stitchJobId);

    const stitch = (await api("GET", `/status/${film.stitchJobId}`)).json;
    assert.equal(stitch.state, "done");
    assert.equal(stitch.type, "stitch");
    assert.equal(stitch.filmId, film.id);
    assert.equal(stitch.stats.outputExt, "mp4");
    assert.equal(stitch.result.videoUrl, film.result.videoUrl);

    assert.ok(film.result?.videoUrl && film.result.releaseUrl);
    const file = path.join(OUT, `${film.id}.mp4`);
    fs.writeFileSync(file, await mediaBytes(film.result));
    if (bins.ffprobe) assertVideoStream(probe(file).info, { width: 640, height: 360, fps: 15, duration: 4, tolerance: 0.3, label: "stitched film" });

    const films = JSON.parse(await repoFile("docs/films.json"));
    assert.equal(films[0].id, film.id);
    assert.equal(films[0].chapters.length, 2);
    const allFilms = await api("GET", "/api/films");
    assert.ok(Array.isArray(allFilms.json.films), `GET /api/films lists films → ${allFilms.status} ${allFilms.text.slice(0, 200)}`);
    assert.equal(allFilms.json.films[0].id, film.id);
    assert.ok((await api("GET", "/api/gallery")).json.films.some((f) => f.id === film.id));
    const allJobs = await api("GET", "/api/jobs?limit=20");
    assert.ok(Array.isArray(allJobs.json.jobs), `GET /api/jobs lists jobs → ${allJobs.status} ${allJobs.text.slice(0, 200)}`);
    const jobs = allJobs.json.jobs.filter((j) => j.filmId === film.id);
    assert.equal(jobs.length, 3, "two chapter renders + one stitch");
    assert.ok(jobs.every((j) => j.state === "done") && jobs.filter((j) => j.type === "stitch").length === 1);
    assert.deepEqual(liveMachines(await mockState()), [], "no machine left behind");
  });

  test("film built only from finished clips (jobId + videoUrl) stitches at once; dead references fail fast", { timeout: FILM_TIMEOUT, skip: skipRender || false }, async () => {
    const films = (await api("GET", "/api/films")).json.films;
    const src = films.find((f) => f.chapters?.length >= 2 && f.chapters.every((c) => c.videoUrl));
    assert.ok(src, "a finished multi-chapter film is needed as the clip source");
    const [a, b] = src.chapters;
    const bad = await api("POST", "/api/films", { title: "dead clip", segments: [{ name: "nope", jobId: "job_nope0000000" }] });
    assert.equal(bad.status, 422, bad.text);
    assert.equal(bad.json.error.code, "clip_unavailable");
    assert.equal(bad.json.error.detail.jobId, "job_nope0000000");
    assert.equal(bad.json.error.detail.jobState, null);

    // A chapter published as HLS (forced large-output mode) is a playlist URL: reference it by jobId (its byte parts are reassembled).
    const second = /\.m3u8([?#]|$)/.test(b.videoUrl) ? { jobId: b.jobId } : { videoUrl: b.videoUrl, duration: 2 };
    const res = await api("POST", "/api/films", { title: "E2E clip film", transition: { type: "fade", duration: 0.5 }, segments: [{ name: "by job", jobId: a.jobId }, { name: "second", ...second }] });
    assert.equal(res.status, 202, res.text);
    let film = res.json;
    assert.equal(film.state, "stitching", "nothing to render: the stitch is queued immediately");
    assert.equal(film.chapterJobs.length, 0);
    assert.equal(film.chapters.length, 2);
    assert.equal(film.chapters[0].jobId, a.jobId);
    assert.equal(film.chapters[0].videoUrl, a.videoUrl, "jobId clip resolved to its job's video");
    assert.equal(film.chapters[0].width, a.width);
    assert.equal(film.chapters[1].videoUrl, b.videoUrl);
    assert.ok(film.stitchJobId);

    const t0 = Date.now();
    while (Date.now() - t0 < FILM_TIMEOUT) {
      film = (await api("GET", `/films/${film.id}`)).json;
      if (["done", "failed"].includes(film.state)) break;
      await sleep(2000);
    }
    assert.equal(film.state, "done", JSON.stringify(film.error));
    assert.equal(film.chapters[0].start, 0);
    assert.ok(Math.abs(film.chapters[1].start - (a.duration - 0.5)) < 0.1, `chapter 2 starts after the overlap (${film.chapters[1].start})`);
    assert.ok(Math.abs(film.duration - (a.duration + 2 - 0.5)) < 0.2, `film.duration ${film.duration}`);
    const stitch = (await api("GET", `/status/${film.stitchJobId}`)).json;
    assert.equal(stitch.state, "done");
    assert.equal(stitch.stats.segments, 2);
    assert.equal(stitch.result.videoUrl, film.result.videoUrl);
    const file = path.join(OUT, `${film.id}.mp4`);
    fs.writeFileSync(file, await mediaBytes(film.result));
    if (bins.ffprobe) assertVideoStream(probe(file).info, { width: 640, height: 360, fps: 15, duration: a.duration + 1.5, tolerance: 0.3, label: "clip-only film" });
    const jobs = (await api("GET", "/api/jobs?limit=50")).json.jobs.filter((j) => j.filmId === film.id);
    assert.equal(jobs.length, 1, "a clip-only film runs exactly one job: the stitch");
    assert.deepEqual(liveMachines(await mockState()), [], "no machine left behind");
  });

  test("runtime failure → render_failed with the worker log; machine released; retry completes the job", { timeout: 2 * JOB_TIMEOUT + 60_000, skip: skipRender || skipFaults || false }, async () => {
    await mockConfig({ env: { RK_CHROME: "/nonexistent/chrome-e2e" } });
    let failedId;
    try {
      const res = await api("POST", "/render", tiny("E2E broken runtime"));
      const failed = await waitForJob(res.json.id, JOB_TIMEOUT, { expectFailure: true, label: "broken render" });
      assert.equal(failed.state, "failed");
      assert.equal(failed.error.code, "render_failed");
      assert.match(failed.error.message, /exited with code/);
      assert.ok(failed.error.log, "the tail of run.log comes back in error.log");
      assert.match(failed.error.log, /Chrome not found|RK_CHROME/);
      assert.ok(!failed.result);
      assert.equal(failed.progress, 0);
      assert.deepEqual(liveMachines(await mockState()), [], "machine deleted after the failure");
      failedId = failed.id;
    } finally {
      await mockConfig({ env: null });
    }

    const retry = await api("POST", `/jobs/${failedId}/retry`);
    assert.equal(retry.status, 202, retry.text);
    const again = retry.json;
    assert.notEqual(again.id, failedId, "retry submits a new job with the same spec");
    assert.equal(again.state, "queued");
    const done = await waitForJob(again.id, JOB_TIMEOUT, { label: "retried render" });
    assert.equal(done.state, "done");
    await assertPublished(done, { minBytes: 1000 });
    const refused = await api("POST", `/jobs/${done.id}/retry`);
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.json.error.code, "not_retryable");
    const listed = await api("GET", "/api/jobs?state=failed&limit=10");
    assert.ok(Array.isArray(listed.json.jobs), `GET /api/jobs?state=failed lists jobs → ${listed.status} ${listed.text.slice(0, 200)}`);
    assert.ok(listed.json.jobs.some((j) => j.id === failedId && j.error.code === "render_failed"));
  });

  test("InstaBox outage → transient retries, then a failed job with the upstream code; machine released; service healthy", { timeout: 240_000, skip: skipFaults || false }, async () => {
    await mockConfig({ failRate: 1 });
    let failed;
    try {
      const res = await api("POST", "/render", tiny("E2E instabox outage"));
      failed = await waitForJob(res.json.id, 240_000, { expectFailure: true, label: "outage" });
    } finally {
      await mockConfig({ failRate: 0 });
    }
    assert.equal(failed.state, "failed");
    assert.equal(failed.error.code, "host_unavailable");
    assert.match(failed.error.message, /instabox-mock/, "upstream message surfaced");
    assert.equal(failed.transientRetries, 6, "MAX_TRANSIENT_RETRIES exhausted before failing");
    const state = await mockState();
    assert.deepEqual(liveMachines(state), [], "the half-provisioned machine was deleted");
    const h = (await api("GET", "/health")).json;
    assert.equal(h.ok, true);
    assert.equal(h.queue.active, null, "queue idle");
    assert.equal((await api("POST", "/estimate", tiny("after outage"))).status, 200, "still accepting work");
  });

  test("MCP: render_video + wait_for_job drive a real render to completion", { timeout: JOB_TIMEOUT + 60_000, skip: skipRender || false }, async () => {
    const init = await mcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "0" } } });
    const withSid = { "Mcp-Session-Id": init.headers.get("mcp-session-id") };
    const call = (id, name, args) => mcp({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }, withSid);
    const started = await call(2, "render_video", { scene: "bokeh", title: "E2E via MCP", duration: 3, width: 640, height: 360, fps: 15, quality: "draft", wait: 5 });
    assert.equal(started.status, 200, started.text);
    assert.ok(!started.json.result.isError, JSON.stringify(started.json.result));
    const out = started.json.result.structuredContent;
    assert.ok(out.job.id.startsWith("job_"));
    assert.ok(out.estimate?.totalMinutes > 0 || out.job.estimate?.totalMinutes > 0);
    let job = out.job;
    for (let i = 0; i < 60 && !TERMINAL.has(job.state); i++) {
      const r = await call(10 + i, "wait_for_job", { ids: [job.id], maxSeconds: 50 });
      assert.ok(!r.json.result.isError, r.text);
      job = r.json.result.structuredContent.jobs[0];
    }
    assert.equal(job.state, "done", report("MCP render", job));
    await assertPublished(job, { minBytes: 1000 });
    const got = await call(99, "get_job", { id: job.id });
    assert.equal(got.json.result.structuredContent.jobs[0].state, "done");
  });
});
