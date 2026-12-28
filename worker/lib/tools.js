/**
 * RenderKit v2 — on-machine runtime helpers: tool discovery, progress, subprocess.
 * Local dev overrides (scripts/instabox-mock.js / local E2E): RK_SCLANG, RK_SCSYNTH,
 * RK_SC_PLUGIN_PATH, RK_CHROME, RK_JOB_DIR.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

export const JOB_DIR = process.env.RK_JOB_DIR || "/data/job";
export const OUT_DIR = path.join(JOB_DIR, "out");
export const RUNTIME_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

export function exists(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

export function which(name) {
  const dirs = (process.env.PATH || "/usr/local/bin:/usr/bin:/bin").split(":");
  for (const d of dirs) {
    const p = path.join(d, name);
    if (exists(p)) return p;
  }
  return null;
}

/** Find a binary: env override → candidates → PATH. Returns absolute path or null. */
export function findBinary(envName, candidates) {
  const override = envName && process.env[envName];
  if (override && exists(override)) return override;
  for (const c of candidates) if (exists(c)) return c;
  return which(path.basename(candidates[0]));
}

export const tools = {
  ffmpeg: () => findBinary("RK_FFMPEG", ["/usr/bin/ffmpeg"]),
  ffprobe: () => findBinary("RK_FFPROBE", ["/usr/bin/ffprobe"]),
  chrome: () => findBinary("RK_CHROME", ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"]),
  sclang: () => findBinary("RK_SCLANG", ["/usr/local/bin/sclang", "/usr/bin/sclang"]),
  scsynth: () => findBinary("RK_SCSYNTH", ["/usr/local/bin/scsynth", "/usr/bin/scsynth"]),
  curl: () => findBinary("RK_CURL", ["/usr/bin/curl"]),
};

export function log(...args) {
  console.log(new Date().toISOString().slice(11, 19), ...args);
}

export function die(message, code = 1) {
  console.error(`\nFATAL: ${message}`);
  process.exitCode = code;
  throw new Error(message);
}

/** Throttled progress.json writer (read by the control plane every few seconds). */
let lastProgressWrite = 0;
let lastProgress = null;
export function progress(stage, info = {}) {
  const now = Date.now();
  const p = { stage, at: now, ...info };
  if (stage === lastProgress?.stage && now - lastProgressWrite < 400) return; // throttle same-stage updates only
  lastProgress = p;
  lastProgressWrite = now;
  try {
    fs.writeFileSync(path.join(JOB_DIR, "progress.json"), JSON.stringify(p));
  } catch {
    /* best effort */
  }
}

export function forceProgress(stage, info = {}) {
  lastProgressWrite = 0;
  progress(stage, info);
}

export function writeStats(obj) {
  fs.writeFileSync(path.join(JOB_DIR, "stats.json"), JSON.stringify(obj, null, 2));
}

/** Run a command, inherit stdio (so ffmpeg/sclang output lands in run.log). Resolves {code}. */
export function run(cmd, args, { cwd, env, timeoutMs, capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: cwd || JOB_DIR,
      env: { ...process.env, ...(env || {}), QT_QPA_PLATFORM: "offscreen" },
      stdio: capture ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"],
    });
    let stdout = "";
    let stderr = "";
    if (capture) {
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
    }
    let timer = null;
    if (timeoutMs) {
      timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(Object.assign(new Error(`Command timed out after ${Math.round(timeoutMs / 1000)}s: ${cmd} ${args.join(" ").slice(0, 120)}`), { stdout: stdout.slice(-2000), stderr: stderr.slice(-2000), timeout: true }));
      }, timeoutMs);
    }
    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

export function shQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

export function ensureDirs() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
}

export function rmrf(p) {
  fs.rmSync(p, { recursive: true, force: true });
}

export function fileExists(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

export function dirExists(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function fileSize(p) {
  try {
    return fs.statSync(p).size;
  } catch {
    return 0;
  }
}

export function readJson(p, def = null) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return def;
  }
}

export function writeJson(p, obj) {
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
}

export function num(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

export function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

export function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < String(str).length; i++) {
    h ^= String(str).charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** mulberry32 PRNG — deterministic seeded RNG shared by every generator. */
export function mulberry32(a) {
  let t = (a >>> 0) || 1;
  return function () {
    t += 0x6d2b79f5;
    let r = t;
    r = Math.imul(r ^ (r >>> 15), r | 1);
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}
