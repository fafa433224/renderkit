#!/usr/bin/env node
/**
 * RenderKit v2 — InstaBox + GitHub API emulator (local development / E2E tests, zero deps).
 *
 * Emulates the subset of the InstaBox REST API the control plane (edge/lib/instabox.js,
 * edge/queue.js) uses, plus the GitHub Releases/Contents subset of edge/lib/github.js, so the
 * whole render pipeline (control plane → render machine → publish) runs on a developer machine.
 *
 *   npm run mock                                   # http://127.0.0.1:8790
 *   node scripts/instabox-mock.js --port 8790 --data ./test/out/mock --boot-ms 1000
 *
 * Point the control plane at it (wrangler dev --var / .dev.vars):
 *   INSTABOX_API_BASE=http://127.0.0.1:8790/v1     GITHUB_API_BASE=http://127.0.0.1:8790/gh
 *   INSTABOX_API_KEY=any-value                     GH_PAT=any-token   GITHUB_REPO=owner/repo
 *   SNAPSHOT_ID=<a snapshot name, default "renderkit-v1">
 *
 * How it works:
 *  - Machines are records with a virtual lifecycle creating → starting → running (runtime.ready
 *    after --boot-ms). The default snapshot "renderkit-v1" exists so edge/queue.js snapshotId()
 *    resolves it by name.
 *  - Virtual filesystem: absolute sandbox paths /data/... map to <dataDir>/data/... . In every
 *    exec, each literal "/data" token of the command string is rewritten to the mapped host path
 *    (word-boundary regex), the command runs locally in /bin/bash with cwd = mapped /data (or the
 *    mapped cwd), env RK_JOB_DIR defaults to the mapped /data/job, and the JSON env object in the
 *    emulator's own env var RK_MOCK_ENV (e.g. LD_LIBRARY_PATH, QT_QPA_PLATFORM for a rootless
 *    SuperCollider) is passed through. PUT/GET files are stored under the same mapping.
 *  - exec runs real commands on this host — it is a local emulator, never expose it publicly
 *    (binds to 127.0.0.1 by default; use --host to change).
 *  - Deleting a machine removes its virtual disk (keep it with --keep-data for debugging).
 *  - The GitHub subset stores release assets under <dataDir>/gh/assets/ (served at
 *    http://127.0.0.1:PORT/ghasset/<name>) and repo contents under <dataDir>/gh/<owner>/<repo>/.
 *
 * Options: --port 8790 | --host 127.0.0.1 | --data DIR | --boot-ms 1000 | --key KEY (pin the API key;
 * default: any non-empty X-API-Key) | --gh-token TOKEN (pin the GitHub bearer; default: any) |
 * --idle-seconds N (delete idle machines; 0 = off) | --quiet | --latency-ms N | --fail-rate 0..1
 * (random exec failures with retryable 503 host_unavailable, for transient-retry testing) |
 * --node-modules DIR (linked into the sandbox as /data/renderkit/worker/node_modules, so the
 * runtime bootstrap skips npm install; default: worker/node_modules or /tmp/rk-tools/node_modules
 * when present; --no-node-modules disables) | --snapshot NAME (repeatable) | --env K=V (repeatable)
 * | --keep-data | --public-url URL (base for asset URLs when behind a proxy).
 * Runtime knobs: POST /__mock/config {"latencyMs":0,"failRate":0.3,"bootMs":1000,"idleSeconds":0,
 * "env":{"RK_CHROME":"/nonexistent"}} (env overrides every exec — fault injection; null clears),
 * GET /__mock/state, POST /__mock/reset (InstaBox API key required).
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");

const ORG = { id: "org_renderkit", name: "renderkit", tier: "free", kind: "personal" };
const TEMPLATE = { id: "agent-browser", version: "2026-12-01.1", digest: "sha256:mock", kernel: "linux-6.8" };
const B32 = "abcdefghijklmnopqrstuvwxyz234567";
const MAX_EXEC_OUTPUT = 1024 * 1024; // InstaBox keeps the first 1 MiB of stdout / stderr
const MAX_FILES_TEXT = 256 * 1024;
const LEASE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (t) => new Date(t).toISOString();
/** InstaBox-style ids: prefix + 26 lowercase base32 characters (`m_` + 26, `op_` + 26 …). */
const rid = (prefix) => prefix + "_" + base32(crypto.randomBytes(17)).slice(0, 26);
const now = () => Date.now();

// ---------------------------------------------------------------- options / CLI
export function defaultOptions() {
  return {
    port: 8790,
    host: "127.0.0.1",
    dataDir: path.join(repoRoot, "test", "out", "mock"),
    bootMs: 1000,
    key: null,
    ghToken: null,
    idleSeconds: 0,
    quiet: false,
    latencyMs: 0,
    failRate: 0,
    keepData: false,
    nodeModules: null,
    noNodeModules: false,
    publicUrl: null,
    snapshots: ["renderkit-v1"],
    mockEnv: {},
  };
}

const USAGE = `Usage: node scripts/instabox-mock.js [options]

  --port N            listen port (default 8790; 0 = random)      --host H        bind address (default 127.0.0.1)
  --data DIR         data directory (default test/out/mock)        --boot-ms N     machine boot time (default 1000)
  --key KEY          require this X-API-Key (default: any non-empty value)
  --gh-token TOKEN   require this GitHub bearer token (default: any non-empty value)
  --idle-seconds N   delete a machine after N idle seconds (default 0 = off)
  --quiet            no request log                                 --latency-ms N  add N ms to every request
  --fail-rate 0..1   randomly fail exec calls with retryable 503 host_unavailable
  --node-modules DIR link DIR into the sandbox as /data/renderkit/worker/node_modules
                      (default: worker/node_modules or /tmp/rk-tools/node_modules if present; --no-node-modules disables)
  --snapshot NAME    add a snapshot to GET /v1/snapshots (repeatable; default: renderkit-v1)
  --env K=V          extra env for exec'd commands (repeatable; also read from the RK_MOCK_ENV JSON env var)
  --keep-data        keep the virtual disk when a machine is deleted (debugging)
  --public-url URL   base URL used for asset links (default http://127.0.0.1:PORT)`;

export function parseArgs(argv, base = defaultOptions()) {
  const o = { ...base, snapshots: [...base.snapshots], mockEnv: { ...base.mockEnv } };
  const num = (v, name) => {
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error(`--${name} needs a number, got ${v}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    switch (a) {
      case "--port": o.port = num(next(), "port"); break;
      case "--host": o.host = next(); break;
      case "--data": case "--data-dir": o.dataDir = path.resolve(next()); break;
      case "--boot-ms": o.bootMs = num(next(), "boot-ms"); break;
      case "--key": case "--api-key": o.key = next(); break;
      case "--gh-token": case "--github-token": o.ghToken = next(); break;
      case "--idle": case "--idle-seconds": o.idleSeconds = num(next(), "idle-seconds"); break;
      case "--quiet": o.quiet = true; break;
      case "--latency-ms": o.latencyMs = num(next(), "latency-ms"); break;
      case "--fail-rate": o.failRate = Math.min(1, Math.max(0, num(next(), "fail-rate"))); break;
      case "--node-modules": o.nodeModules = path.resolve(next()); o.noNodeModules = false; break;
      case "--no-node-modules": o.noNodeModules = true; break;
      case "--snapshot": o.snapshots.push(next()); break;
      case "--env": {
        const kv = next();
        const eq = kv.indexOf("=");
        if (eq <= 0) throw new Error(`--env expects KEY=VALUE, got ${kv}`);
        o.mockEnv[kv.slice(0, eq)] = kv.slice(eq + 1);
        break;
      }
      case "--keep-data": o.keepData = true; break;
      case "--public-url": o.publicUrl = String(next()).replace(/\/+$/, ""); break;
      case "--help": case "-h": o.help = true; break;
      default:
        if (a.startsWith("-")) throw new Error(`Unknown option ${a}\n\n${USAGE}`);
        o.dataDir = path.resolve(a);
    }
  }
  return o;
}

// ---------------------------------------------------------------- state
function defaultNodeModules() {
  for (const dir of [path.join(repoRoot, "worker", "node_modules"), "/tmp/rk-tools/node_modules"]) {
    try {
      if (fs.statSync(path.join(dir, "playwright")).isDirectory()) return dir;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

export function createMockState() {
  return {
    machines: new Map(), // id → machine record
    operations: new Map(), // id → operation record
    idempotency: new Map(), // key → { fingerprint, status, body }
    leases: new Map(), // machineId → Map(leaseId → expiresAt)
    releases: new Map(), // `${owner}/${repo}` → Map(tag → release)
    assets: new Map(), // asset id → { repo: [owner, name], releaseId, ...meta }
  };
}

// ---------------------------------------------------------------- helpers
function json(res, status, body, headers = {}) {
  const text = body === null || body === undefined ? "" : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(text), ...headers });
  res.end(text);
}

function instaboxError(res, status, code, message, extra = {}) {
  const body = {
    error: {
      code,
      message,
      requestId: rid("req"),
      retryable: !!extra.retryable,
      operationId: extra.operationId ?? null,
      docs_url: `https://instabox.sh/docs/errors#${code.replace(/_/g, "-")}`,
      ...(extra.retryAfterSeconds ? { retryAfterSeconds: extra.retryAfterSeconds } : {}),
      ...(extra.hint ? { hint: extra.hint } : {}),
    },
  };
  const headers = {};
  if (extra.retryAfterSeconds) headers["Retry-After"] = String(extra.retryAfterSeconds);
  json(res, status, body, headers);
}

function githubError(res, status, message, extra = {}) {
  json(res, status, { message, documentation_url: "https://docs.github.com/rest", status: String(status), ...extra });
}

async function readBody(req, limit = 5 * 1024 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const err = new Error("too_large");
      err.code = "too_large";
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const buf = await readBody(req, 64 * 1024 * 1024);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString("utf8"));
  } catch {
    const err = new Error("bad_json");
    err.code = "bad_json";
    throw err;
  }
}

function pipeToFile(req, file) {
  return new Promise((resolve, reject) => {
    // Atomic like InstaBox: bytes go to a temp file renamed over `path` once everything arrived.
    const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${now()}.tmp`);
    const out = fs.createWriteStream(tmp);
    let size = 0;
    req.on("data", (c) => (size += c.length));
    let settled = false;
    const done = (err) => {
      if (settled) return;
      settled = true;
      if (err) {
        out.destroy();
        try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
        reject(err);
        return;
      }
      try {
        fs.renameSync(tmp, file);
        resolve(size);
      } catch (e) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
        reject(e);
      }
    };
    out.on("error", done);
    req.on("error", done);
    out.on("finish", () => done());
    req.on("aborted", () => done(new Error("aborted")));
    req.pipe(out);
  });
}

/** "ls -l" style mode string, e.g. drwxr-xr-x / -rw-r--r--. */
function lsMode(mode, isDir) {
  const rwx = (n) => ["r", "w", "x"].map((c, i) => (n & (4 >> i) ? c : "-")).join("");
  return (isDir ? "d" : "-") + rwx((mode >> 6) & 7) + rwx((mode >> 3) & 7) + rwx(mode & 7);
}

function gitBlobSha(buf) {
  return crypto.createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
}

/** Sub-directories of dir whose names are safe path components (empty when dir is missing). */
function safeDirs(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && /^[\w.-]+$/.test(e.name)).map((e) => e.name);
}

function base32(buf) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out;
}

// "/data" token: start or a non-word / non-path char before, not followed by a word char (so
// /database and $RK stay untouched, "/data/job", cd /data && …, P=/data/job/x, > /data/job/log match)
const DATA_TOKEN_RE = /(^|[^\w$.\/])\/data(?![\w$-])/g;

// ---------------------------------------------------------------- server
export async function createMockServer(opts = {}) {
  const o = { ...defaultOptions(), ...opts };
  o.snapshots = [...(opts.snapshots || o.snapshots)];
  o.mockEnv = { ...(opts.mockEnv || o.mockEnv) };
  if (opts.env && typeof opts.env === "object") Object.assign(o.mockEnv, opts.env);
  try {
    const fromEnv = process.env.RK_MOCK_ENV ? JSON.parse(process.env.RK_MOCK_ENV) : null;
    if (fromEnv && typeof fromEnv === "object") Object.assign(o.mockEnv, fromEnv);
  } catch {
    console.warn("instabox-mock: RK_MOCK_ENV is not JSON — ignored");
  }
  if (!o.noNodeModules && !o.nodeModules) o.nodeModules = defaultNodeModules();

  const dataDir = path.resolve(o.dataDir);
  const dataRoot = path.join(dataDir, "data"); // host path of the sandbox's /data
  const ghRoot = path.join(dataDir, "gh");
  const assetDir = path.join(ghRoot, "assets");
  fs.mkdirSync(ghRoot, { recursive: true });
  fs.mkdirSync(assetDir, { recursive: true });

  const state = createMockState();
  const counters = { machine: 0, operation: 0, release: 0, asset: 0 };
  // knobs.env: extra/overriding env for every exec (set through POST /__mock/config {"env": {...}}, null clears).
  const knobs = { latencyMs: o.latencyMs, failRate: o.failRate, bootMs: o.bootMs, idleSeconds: o.idleSeconds, env: {} };

  // Snapshots: ids are stable so a --var SNAPSHOT_ID=<id> survives restarts.
  const snapshots = o.snapshots.map((name, i) => {
    const id = "sn_" + base32(crypto.createHash("sha256").update(`renderkit-mock:${name}`).digest()).slice(0, 26);
    return {
      id,
      name,
      orgId: ORG.id,
      sourceMachineId: "m_" + "2".repeat(26),
      sourceSnapshotSeq: 0,
      template: TEMPLATE,
      rootSizeBytes: 4 * 1024 ** 3,
      dataSizeBytes: 20 * 1024 ** 3,
      createdAt: iso(Date.parse("2026-12-01T00:00:00Z") + i),
      status: "ready",
      guestUser: "dev",
      visibility: "private",
      defaultSpec: { vcpus: 4, memMiB: 8192, persistentDiskGiB: 20 },
    };
  });

  // ---- persistence (GitHub side survives restarts; machines are ephemeral)
  const ghRepoDir = (owner, name) => path.join(ghRoot, owner, name);
  const ghMetaFile = (owner, name) => path.join(ghRepoDir(owner, name), "meta.json");
  function loadGhMeta() {
    if (!fs.existsSync(ghRoot)) return;
    for (const owner of safeDirs(ghRoot)) {
      for (const name of safeDirs(path.join(ghRoot, owner))) {
        const file = ghMetaFile(owner, name);
        if (!fs.existsSync(file)) continue;
        try {
          const meta = JSON.parse(fs.readFileSync(file, "utf8"));
          const rel = new Map();
          for (const r of meta.releases || []) {
            rel.set(r.tag_name, { ...r, repo: [owner, name], assets: [] });
            counters.release = Math.max(counters.release, r.id);
          }
          for (const a of meta.assets || []) {
            counters.asset = Math.max(counters.asset, a.id);
            if (!fs.existsSync(assetFile(a.name))) continue; // asset bytes are gone
            const record = { repo: [owner, name], meta: a };
            state.assets.set(a.id, record);
            const r = rel.get(meta.releases.find((x) => x.id === a.release_id)?.tag_name);
            if (r) r.assets.push(record);
          }
          state.releases.set(repoKey(owner, name), rel);
        } catch {
          /* ignore corrupt meta */
        }
      }
    }
  }
  function saveGhMeta(owner, name) {
    const rel = state.releases.get(repoKey(owner, name));
    if (!rel) return;
    const releases = [...rel.values()].map((r) => ({ id: r.id, tag_name: r.tag_name, name: r.name, body: r.body, created_at: r.created_at }));
    const assets = [];
    for (const r of rel.values()) for (const a of r.assets) assets.push({ ...a.meta, release_id: r.id });
    fs.mkdirSync(ghRepoDir(owner, name), { recursive: true });
    fs.writeFileSync(ghMetaFile(owner, name), JSON.stringify({ releases, assets }, null, 1));
  }
  loadGhMeta();

  // ---- virtual disk. Machines do not survive a restart of the emulator: start from a clean
  // disk (unless --keep-data, which preserves it for post-mortem debugging).
  if (!o.keepData) wipeDisk();
  function ensureDisk() {
    fs.mkdirSync(path.join(dataRoot, "home"), { recursive: true });
    if (o.nodeModules && !o.noNodeModules) {
      const link = path.join(dataRoot, "renderkit", "worker", "node_modules");
      try {
        fs.mkdirSync(path.dirname(link), { recursive: true });
        if (!fs.existsSync(link)) fs.symlinkSync(o.nodeModules, link, "dir");
      } catch (err) {
        console.warn(`instabox-mock: cannot link node_modules → ${o.nodeModules}: ${err.message}`);
      }
    }
  }
  function wipeDisk() {
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }

  /** sandbox absolute path → host path (null when outside /data). */
  /** sandbox absolute path → host path (null when outside /data or containing ".."). */
  function mapPath(virtual) {
    if (typeof virtual !== "string" || !virtual.startsWith("/")) return null;
    if (virtual.split("/").includes("..")) return null;
    const clean = path.posix.normalize(virtual);
    if (clean !== "/data" && !clean.startsWith("/data/")) return null;
    const host = clean === "/data" ? dataRoot : path.resolve(dataRoot, clean.slice("/data/".length));
    return host === dataRoot || host.startsWith(dataRoot + path.sep) ? host : null;
  }
  function virtualPath(host) {
    const rel = path.relative(dataRoot, host).split(path.sep).join("/");
    return rel ? `/data/${rel}` : "/data";
  }
  function rewriteCmd(cmd) {
    return cmd.replace(DATA_TOKEN_RE, (_m, before) => `${before}${dataRoot}`);
  }

  // ---- machines
  function machineView(m) {
    const t = now();
    const age = t - m.createdAt;
    const deleted = !!m.deletedAt;
    const ready = !deleted && age >= knobs.bootMs;
    const stateName = deleted ? "deleted" : age < knobs.bootMs / 2 ? "creating" : ready ? "running" : "starting";
    return {
      id: m.id,
      name: m.name,
      desiredState: deleted ? "stopped" : "running",
      state: stateName,
      revision: m.revision,
      operationId: m.operationId,
      template: TEMPLATE,
      snapshot: { id: m.snapshotId },
      image: { id: m.snapshotId },
      spec: { vcpus: m.vcpus, memMiB: m.memMiB, persistentDiskGiB: 20 },
      storage: { sizeGiB: 20, mountPath: "/data", persistent: true, synced: true, snapshotSeq: 0 },
      runtime: { ready },
      autoSuspendAfterSeconds: 1800,
      maxRunMinutes: 480,
      runStartedAt: ready ? iso(m.createdAt + knobs.bootMs) : null,
      cooldownUntil: null,
      metadata: m.metadata,
      vault: false,
      guestUser: "dev",
      orgId: ORG.id,
      free: true,
      envNames: [],
      oomKills: 0,
      createdAt: iso(m.createdAt),
      updatedAt: iso(m.updatedAt),
      readyAt: ready ? iso(m.createdAt + knobs.bootMs) : undefined,
      deleteAt: m.deleteAt ? iso(m.deleteAt) : undefined,
    };
  }
  function operationView(op) {
    const done = now() >= op.doneAt;
    return {
      id: op.id,
      machineId: op.machineId,
      type: op.type,
      state: done ? "succeeded" : "running",
      error: null,
      createdAt: iso(op.createdAt),
      updatedAt: iso(done ? op.doneAt : op.createdAt),
      phase: done ? "" : op.type === "create" ? "booting" : "deleting",
      ...(op.trigger ? { trigger: op.trigger } : {}),
      ...(done && op.type === "create" && !op.machine.deletedAt ? { machine: machineView(op.machine) } : {}),
    };
  }
  function findMachine(ref) {
    const id = String(ref || "").toLowerCase();
    for (const m of state.machines.values()) {
      if (m.deletedAt) continue;
      if (m.id === id || m.name === id) return m;
    }
    return null;
  }
  function touch(m) {
    m.lastActivityAt = now();
  }
  function deleteMachine(m, trigger = "user_delete") {
    m.deletedAt = now();
    m.revision += 1;
    m.updatedAt = m.deletedAt;
    if (!o.keepData) wipeDisk();
    state.leases.delete(m.id);
    const op = {
      id: rid("op"),
      machineId: m.id,
      type: "delete",
      trigger,
      createdAt: m.deletedAt,
      doneAt: m.deletedAt,
      machine: m,
    };
    state.operations.set(op.id, op);
    m.operationId = op.id;
    return op;
  }

  // ---- local exec (spawnSync semantics, async so the server stays responsive)
  function runLocal(cmd, { cwd, env, timeoutMs }) {
    return new Promise((resolve) => {
      let out = [];
      let err = [];
      let outSize = 0;
      let errSize = 0;
      let truncated = false;
      let child;
      try {
        child = spawn("/bin/bash", ["-c", cmd], { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
      } catch (e) {
        resolve({ stdout: "", stderr: `spawn failed: ${e.message}`, exitCode: 255, timedOut: false, truncated: false });
        return;
      }
      let timedOut = false;
      let settled = false;
      const timer = timeoutMs > 0 ? setTimeout(() => {
        timedOut = true;
        try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } }
      }, timeoutMs) : null;
      const push = (arr, which, chunk) => {
        const size = which === "out" ? outSize : errSize;
        const keep = Math.min(chunk.length, Math.max(0, MAX_EXEC_OUTPUT - size));
        if (keep < chunk.length) truncated = true;
        if (keep > 0) {
          arr.push(chunk.subarray(0, keep));
          if (which === "out") outSize += keep;
          else errSize += keep;
        }
      };
      child.stdout.on("data", (c) => push(out, "out", c));
      child.stderr.on("data", (c) => push(err, "err", c));
      child.on("error", (e) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve({ stdout: "", stderr: `spawn failed: ${e.message}`, exitCode: 255, timedOut: false, truncated: false });
      });
      child.on("close", (code, signal) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        let exitCode = code;
        if (timedOut) exitCode = 124;
        else if (code === null) exitCode = signal && /^SIG[A-Z0-9]+$/.test(signal) ? 128 + ({ SIGKILL: 9, SIGTERM: 15, SIGINT: 2, SIGPIPE: 13, SIGHUP: 1 }[signal] || 0) : 255;
        const outBuf = Buffer.concat(out);
        const errBuf = Buffer.concat(err);
        const stdout = outBuf.toString("utf8");
        const stderr = errBuf.toString("utf8");
        const invalidUtf8 = Buffer.compare(Buffer.from(stdout, "utf8"), outBuf) !== 0 || Buffer.compare(Buffer.from(stderr, "utf8"), errBuf) !== 0;
        resolve({
          stdout,
          stderr,
          exitCode,
          timedOut,
          truncated,
          ...(timedOut ? { signal: "SIGKILL" } : {}),
          ...(invalidUtf8 ? { invalidUtf8: true } : {}),
        });
      });
    });
  }

  const running = (m) => m && !m.deletedAt && now() - m.createdAt >= knobs.bootMs;

  // ---------------------------------------------------------------- InstaBox routes
  async function instabox(req, res, url) {
    const p = url.pathname;
    const key = req.headers["x-api-key"] || String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!key || (o.key && key !== o.key)) {
      instaboxError(res, 401, o.key && key ? "invalid_key" : "missing_key", "create an API key at https://dashboard.instabox.sh/api-keys and send it as \"Authorization: Bearer <key>\" or \"X-API-Key: <key>\"", {
        hint: "instabox-mock accepts any X-API-Key unless --key pins one.",
      });
      return;
    }
    let m;

    if (p === "/v1/snapshots" && req.method === "GET") return json(res, 200, { snapshots });
    if ((m = /^\/v1\/snapshots\/((?:sn|im)_[a-z0-9]+)$/.exec(p)) && req.method === "GET") {
      const s = snapshots.find((x) => x.id === m[1]);
      return s ? json(res, 200, s) : instaboxError(res, 404, "not_found", "snapshot not found");
    }
    if (p === "/v1/usage" && req.method === "GET") {
      const live = [...state.machines.values()].filter((x) => !x.deletedAt);
      return json(res, 200, {
        computedAt: iso(now()),
        logicalBytes: 0,
        storedBytes: 0,
        exclusiveBytes: 0,
        machines: live.length,
        snapshots: snapshots.length,
        images: snapshots.length,
        allocatedDiskGiB: live.length ? 20 : 0,
        freeMaxRunMinutes: 480,
        limits: { maxMachines: 1, maxSnapshots: 5, maxStoredGiB: 200, maxImages: 5, liveSnapshots: true, orgSecrets: false, unlimited: null, machineSpec: { vcpus: 4, memMiB: 8192, persistentDiskGiB: 20 }, machineSpecs: [{ vcpus: 4, memMiB: 8192, persistentDiskGiB: 20 }] },
        org: ORG,
      });
    }
    if ((m = /^\/v1\/operations\/(op_[a-z0-9]+)$/.exec(p)) && req.method === "GET") {
      const op = state.operations.get(m[1]);
      return op ? json(res, 200, operationView(op)) : instaboxError(res, 404, "not_found", "operation not found");
    }

    if (p === "/v1/machines" && req.method === "GET") {
      const limit = Math.max(1, Math.min(500, Number(url.searchParams.get("limit")) || 100));
      const filters = url.searchParams.getAll("metadata").map((f) => {
        const i = f.indexOf(":");
        return i < 0 ? [f, ""] : [f.slice(0, i), f.slice(i + 1)];
      });
      let list = [...state.machines.values()].filter((x) => !x.deletedAt).filter((x) => filters.every(([k, v]) => String(x.metadata?.[k]) === v));
      list.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
      const cursor = url.searchParams.get("cursor");
      let offset = 0;
      if (cursor) {
        try {
          offset = Number(Buffer.from(cursor, "base64url").toString("utf8")) || 0;
        } catch {
          offset = 0;
        }
      }
      const page = list.slice(offset, offset + limit);
      const next = offset + limit < list.length ? Buffer.from(String(offset + limit)).toString("base64url") : null;
      return json(res, 200, { machines: page.map(machineView), nextCursor: next });
    }

    if (p === "/v1/machines" && req.method === "POST") {
      const idem = req.headers["idempotency-key"];
      if (!idem) return instaboxError(res, 400, "bad_request", "Missing Idempotency-Key header (1-200 printable ASCII characters).");
      let body;
      try {
        body = await readJson(req);
      } catch (e) {
        return instaboxError(res, 400, "bad_request", e.code === "too_large" ? "Body too large." : "Body is not valid JSON.");
      }
      const fingerprint = JSON.stringify(body);
      const prior = state.idempotency.get(idem);
      if (prior) {
        if (prior.fingerprint !== fingerprint) return instaboxError(res, 409, "idempotency_conflict", "This Idempotency-Key was used with a different request.");
        return json(res, prior.status, prior.body);
      }
      const body_ = body || {};
      const known = new Set(["snapshotId", "templateId", "vcpus", "memMiB", "persistentDiskGiB", "rootDiskGiB", "deleteAfterSeconds", "maxRunMinutes", "autoSuspendAfterSeconds", "metadata", "name", "env", "desiredState", "imageId", "gpu", "private", "failFast", "guestUser"]);
      const legacy = new Set(["timeoutSeconds", "onTimeout", "timeout"]);
      for (const k of Object.keys(body || {})) {
        if (known.has(k)) continue;
        if (legacy.has(k)) return instaboxError(res, 400, "unknown_field", `Unknown body key "${k}": the lifetime timeout retired on 2026-10-20; use deleteAfterSeconds, maxRunMinutes or autoSuspendAfterSeconds instead.`);
        return instaboxError(res, 400, "unknown_field", `Unknown body key "${k}". Known keys: ${[...known].join(", ")}.`);
      }
      if (body_.vcpus !== undefined && body_.vcpus !== 4) return instaboxError(res, 400, "spec_not_allowed", "sandbox sizes are fixed on the free plan (4 vCPUs, 8 GiB memory); leave the size fields out.");
      if (body_.memMiB !== undefined && body_.memMiB !== 8192) return instaboxError(res, 400, "spec_not_allowed", "sandbox sizes are fixed on the free plan (4 vCPUs, 8 GiB memory); leave the size fields out.");
      if (body_.deleteAfterSeconds !== undefined && body_.deleteAfterSeconds !== 0 && (body_.deleteAfterSeconds < 60 || body_.deleteAfterSeconds > 86400)) return instaboxError(res, 400, "bad_request", "deleteAfterSeconds must be 60-86400 (or 0).");
      if (body_.templateId && body_.snapshotId) return instaboxError(res, 400, "bad_request", "At most one of templateId and snapshotId.");
      const snapshot = body_.snapshotId ? snapshots.find((s) => s.id === body_.snapshotId) : null;
      if (body_.snapshotId && !snapshot) return instaboxError(res, 400, "bad_request", `Unknown snapshot "${body_.snapshotId}". Snapshots: ${snapshots.map((s) => s.name).join(", ")}.`);
      counters.machine += 1;
      counters.operation += 1;
      const t = now();
      const mid = rid("m");
      const metadata = body_.metadata && typeof body_.metadata === "object" ? body_.metadata : {};
      const machine = {
        id: mid,
        name: typeof body_.name === "string" && body_.name ? body_.name.toLowerCase() : `box-${mid.slice(2, 10)}`,
        createdAt: t,
        updatedAt: t,
        revision: 1,
        vcpus: 4,
        memMiB: 8192,
        snapshotId: snapshot ? snapshot.id : TEMPLATE.id,
        metadata,
        deleteAfterSeconds: body_.deleteAfterSeconds || 0,
        deleteAt: body_.deleteAfterSeconds ? t + body_.deleteAfterSeconds * 1000 : null,
        lastActivityAt: t,
        deletedAt: null,
        operationId: null,
      };
      const op = { id: rid("op"), machineId: mid, type: "create", createdAt: t, doneAt: t + knobs.bootMs, machine, trigger: null };
      state.operations.set(op.id, op);
      machine.operationId = op.id;
      state.machines.set(mid, machine);
      ensureDisk();
      const reply = operationView(op);
      state.idempotency.set(idem, { fingerprint, status: 202, body: reply });
      return json(res, 202, reply);
    }

    if ((m = /^\/v1\/machines\/([^/]+)\/exec$/.exec(p)) && req.method === "POST") {
      const machine = findMachine(m[1]);
      if (!machine) return instaboxError(res, 404, "not_found", "machine not found");
      if (!running(machine)) return instaboxError(res, 409, "machine_not_running", "The sandbox is not running.");
      touch(machine);
      let body;
      try {
        body = await readJson(req);
      } catch (e) {
        return instaboxError(res, 400, "bad_request", e.code === "too_large" ? "Body too large." : "Body is not valid JSON.");
      }
      const hasCmd = typeof body.cmd === "string" && body.cmd.length > 0;
      const hasArgv = Array.isArray(body.argv);
      if (hasCmd === hasArgv) return instaboxError(res, 400, "bad_request", "Set exactly one of cmd and argv.");
      if (hasCmd && body.cmd.length > 65536) return instaboxError(res, 400, "bad_request", "cmd is longer than 64 KiB.");
      const timeoutSeconds = body.timeoutSeconds === undefined ? 60 : Number(body.timeoutSeconds);
      if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 600) return instaboxError(res, 400, "bad_request", "timeoutSeconds must be 1-600.");
      const envs = body.envs && typeof body.envs === "object" ? body.envs : {};
      for (const [k, v] of Object.entries(envs)) {
        if (!ENV_NAME_RE.test(k) || typeof v !== "string") return instaboxError(res, 400, "bad_request", `envs: bad entry ${JSON.stringify(k)}`);
      }
      if (knobs.failRate > 0 && Math.random() < knobs.failRate) {
        return instaboxError(res, 503, "host_unavailable", "The sandbox cannot be reached right now (injected by instabox-mock --fail-rate).", { retryable: true, retryAfterSeconds: 1 });
      }
      let cwd = dataRoot;
      if (body.cwd !== undefined) {
        const mapped = mapPath(body.cwd);
        if (!mapped || !fs.existsSync(mapped)) {
          return json(res, 200, { stdout: "", stderr: `bash: line 0: cd: ${body.cwd}: No such file or directory\n`, exitCode: 1, timedOut: false, truncated: false });
        }
        cwd = mapped;
      }
      fs.mkdirSync(cwd, { recursive: true });
      // Runtime env precedence: per-request envs > /__mock/config "env" knob (fault injection) > --env / RK_MOCK_ENV.
      const env = { ...process.env, ...o.mockEnv, ...knobs.env, ...envs, RK_MOCK: "1" };
      if (!env.RK_JOB_DIR) env.RK_JOB_DIR = path.join(dataRoot, "job");
      if (!env.HOME) env.HOME = path.join(dataRoot, "home");
      let cmd = hasCmd ? rewriteCmd(body.cmd) : null;
      if (hasArgv) {
        // argv runs without a shell: emulate by exec'ing the resolved program through bash.
        const argv = body.argv.map((a) => String(a));
        if (!argv[0]) return instaboxError(res, 400, "bad_request", "argv[0] must not be empty.");
        cmd = "exec " + argv.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(" ");
      }
      const result = await runLocal(cmd, { cwd, env, timeoutMs: timeoutSeconds * 1000 });
      return json(res, 200, result);
    }

    if ((m = /^\/v1\/machines\/([^/]+)\/files$/.exec(p))) {
      const machine = findMachine(m[1]);
      if (!machine) return instaboxError(res, 404, "not_found", "machine not found");
      if (!running(machine)) return instaboxError(res, 409, "machine_not_running", "The sandbox is not running.");
      touch(machine);
      const qPath = url.searchParams.get("path") || "/";
      if (req.method === "GET") {
        const host = mapPath(qPath);
        if (!host) return instaboxError(res, 404, "not_found", `Path not found: ${qPath}`);
        let st;
        try {
          st = fs.statSync(host);
        } catch {
          return instaboxError(res, 404, "not_found", `Path not found: ${qPath}`);
        }
        const vpath = virtualPath(host);
        if (st.isDirectory()) {
          const names = fs.readdirSync(host).slice(0, 5000);
          const entries = names
            .map((name) => {
              const fp = path.join(host, name);
              let es;
              try { es = fs.lstatSync(fp); } catch { return null; }
              let type = es.isDirectory() ? "dir" : es.isFile() ? "file" : es.isSymbolicLink() ? "symlink" : "other";
              let size = 0;
              let target;
              if (type === "symlink") {
                try { target = fs.readlinkSync(fp); } catch { target = undefined; }
                try { const rs = fs.statSync(fp); if (rs.isDirectory()) type = "dir"; else if (rs.isFile()) { type = "file"; size = rs.size; } } catch { /* broken link */ }
              } else size = type === "file" ? es.size : 0;
              return { name, type, size, mode: lsMode(es.mode, type === "dir"), modTime: iso(es.mtimeMs), ...(target !== undefined ? { target } : {}) };
            })
            .filter(Boolean)
            .sort((a, b) => (a.type === "dir") === (b.type === "dir") ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1);
          return json(res, 200, { path: vpath, type: "dir", size: 0, mode: lsMode(st.mode, true), modTime: iso(st.mtimeMs), entries, truncated: false });
        }
        if (!st.isFile()) return json(res, 200, { path: vpath, type: "other", size: st.size, mode: lsMode(st.mode, false), modTime: iso(st.mtimeMs), truncated: false });
        const buf = fs.readFileSync(host);
        const cut = buf.subarray(0, MAX_FILES_TEXT);
        const text = cut.toString("utf8");
        const binary = Buffer.compare(Buffer.from(text, "utf8"), cut) !== 0;
        return json(res, 200, { path: vpath, type: "file", size: st.size, mode: lsMode(st.mode, false), modTime: iso(st.mtimeMs), ...(binary ? { binary: true, content: "" } : { content: text }), truncated: st.size > MAX_FILES_TEXT });
      }
      if (req.method === "PUT") {
        if (typeof qPath !== "string" || !qPath.startsWith("/") || qPath.endsWith("/") || Buffer.byteLength(qPath) > 4096) return instaboxError(res, 400, "bad_request", "path must be an absolute file path (at most 4096 bytes, not ending in \"/\".");
        const host = mapPath(qPath);
        if (!host) return instaboxError(res, 404, "not_found", `Path not found: ${qPath}`);
        const parents = /^(1|true)$/i.test(url.searchParams.get("parents") || "");
        let st = null;
        try { st = fs.statSync(host); } catch { st = null; }
        if (st && st.isDirectory()) return instaboxError(res, 409, "not_a_file", `${qPath} is a directory.`);
        if (!st && !parents && !fs.existsSync(path.dirname(host))) return instaboxError(res, 404, "missing_parent", `Parent directory of ${qPath} does not exist (pass parents=true to create it).`);
        const modeQ = url.searchParams.get("mode");
        if (modeQ && !/^0?[0-7]{3}$/.test(modeQ)) return instaboxError(res, 400, "bad_request", "mode must be octal like 0755.");
        if (parents) {
          try {
            fs.mkdirSync(path.dirname(host), { recursive: true });
          } catch (e) {
            if (e.code === "ENOTDIR" || e.code === "EEXIST") return instaboxError(res, 409, "not_a_file", "A parent of the path is a file.");
            throw e;
          }
        }
        let size;
        try {
          size = await pipeToFile(req, host);
        } catch (e) {
          if (e.code === "ENOENT") return instaboxError(res, 404, "missing_parent", `Parent directory of ${qPath} does not exist (pass parents=true to create it).`);
          return instaboxError(res, 500, "internal", `Write failed: ${e.message}`);
        }
        let mode = "0644";
        try {
          const targetMode = modeQ ? parseInt(modeQ, 8) : st ? fs.statSync(host).mode & 0o777 : 0o644;
          fs.chmodSync(host, targetMode);
          mode = targetMode.toString(8).padStart(4, "0");
        } catch { /* keep default */ }
        const bytes = fs.readFileSync(host);
        return json(res, st ? 200 : 201, { path: virtualPath(host), size, sha256: crypto.createHash("sha256").update(bytes).digest("hex"), mode, created: !st });
      }
      return instaboxError(res, 405, "bad_request", `Method ${req.method} not allowed on ${p}.`);
    }

    if ((m = /^\/v1\/machines\/([^/]+)\/files\/content$/.exec(p)) && (req.method === "GET" || req.method === "HEAD")) {
      const machine = findMachine(m[1]);
      if (!machine) return instaboxError(res, 404, "not_found", "machine not found");
      if (!running(machine)) return instaboxError(res, 409, "machine_not_running", "The sandbox is not running.");
      touch(machine);
      const qPath = url.searchParams.get("path");
      const host = qPath ? mapPath(qPath) : null;
      if (!host) return instaboxError(res, 404, "not_found", `File not found: ${qPath}`);
      let st;
      try { st = fs.statSync(host); } catch { return instaboxError(res, 404, "not_found", `File not found: ${qPath}`); }
      if (!st.isFile()) return instaboxError(res, 409, "not_a_file", `${qPath} is not a regular file.`);
      const etag = `"${st.size}-${st.ino}-${Math.round(st.mtimeMs * 1e6)}"`;
      const headers = {
        "Accept-Ranges": "bytes",
        ETag: etag,
        "X-Instabox-File-Path": encodeURIComponent(virtualPath(host)),
        "X-Instabox-File-Mode": (st.mode & 0o777).toString(8).padStart(4, "0"),
        "Content-Type": "application/octet-stream",
      };
      const range = req.headers.range;
      const rm = range && /^bytes=(\d*)-(\d*)$/.exec(String(range));
      if (rm && (rm[1] || rm[2])) {
        let start = rm[1] ? Number(rm[1]) : Math.max(0, st.size - Number(rm[2]));
        let end = rm[1] && rm[2] ? Math.min(Number(rm[2]), st.size - 1) : st.size - 1;
        if (!rm[1]) { start = Math.max(0, st.size - Number(rm[2])); end = st.size - 1; }
        if (start >= st.size) {
          res.writeHead(416, { "Content-Type": "application/json", "Content-Range": `bytes */${st.size}` });
          return res.end(JSON.stringify({ error: { code: "bad_request", message: "range starts past the end of the file", requestId: rid("req"), retryable: false, operationId: null, docs_url: "https://instabox.sh/docs/errors#bad-request" } }));
        }
        res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Content-Length": end - start + 1 });
        if (req.method === "HEAD") return res.end();
        return fs.createReadStream(host, { start, end }).pipe(res);
      }
      res.writeHead(200, { ...headers, "Content-Length": st.size });
      if (req.method === "HEAD" || st.size === 0) return res.end();
      fs.createReadStream(host).pipe(res);
      return;
    }

    if ((m = /^\/v1\/machines\/([^/]+)\/activity-leases\/([^/]+)$/.exec(p)) && (req.method === "PUT" || req.method === "DELETE")) {
      const machine = findMachine(m[1]);
      if (!machine) return instaboxError(res, 404, "not_found", "machine not found");
      if (!LEASE_ID_RE.test(m[2])) return instaboxError(res, 400, "bad_request", "leaseID must match ^[A-Za-z0-9_-]{1,64}$.");
      if (!running(machine)) return instaboxError(res, 409, "machine_not_running", "The sandbox is not running.");
      touch(machine);
      let leases = state.leases.get(machine.id) || new Map();
      state.leases.set(machine.id, leases);
      if (req.method === "DELETE") {
        const existed = leases.delete(m[2]);
        if (!existed) return instaboxError(res, 404, "not_found", "lease not found");
        res.writeHead(204);
        return res.end();
      }
      let body = {};
      try { body = await readJson(req); } catch { body = {}; }
      const ttl = body.ttlSeconds === undefined || body.ttlSeconds === 0 ? 300 : Number(body.ttlSeconds);
      if (!Number.isInteger(ttl) || ttl < 0 || ttl > 3600) return instaboxError(res, 400, "bad_request", "ttlSeconds must be 0-3600.");
      const expiresAt = now() + ttl * 1000;
      if (!leases.has(m[2]) && leases.size >= 128) return instaboxError(res, 429, "quota_exceeded", "At most 128 active task leases per machine.");
      leases.set(m[2], expiresAt);
      return json(res, 200, { id: m[2], machineId: machine.id, expiresAt: iso(expiresAt) });
    }

    if ((m = /^\/v1\/machines\/([^/]+)$/.exec(p))) {
      if (req.method === "GET") {
        const machine = findMachine(m[1]);
        return machine ? json(res, 200, machineView(machine)) : instaboxError(res, 404, "not_found", "machine not found");
      }
      if (req.method === "DELETE") {
        const idem = req.headers["idempotency-key"];
        if (!idem) return instaboxError(res, 400, "bad_request", "Missing Idempotency-Key header.");
        const confirm = req.headers["x-confirm-delete"];
        const machine = findMachine(m[1]);
        const prior = state.idempotency.get(idem);
        if (prior) {
          if (prior.fingerprint !== `DELETE ${p}`) return instaboxError(res, 409, "idempotency_conflict", "This Idempotency-Key was used with a different request.");
          return json(res, prior.status, prior.body);
        }
        if (!machine) return instaboxError(res, 404, "not_found", "machine not found");
        const confirmed = String(confirm || "").toLowerCase();
        if (confirmed !== machine.id && confirmed !== machine.name) {
          return instaboxError(res, 409, "delete_confirmation_required", `Send X-Confirm-Delete: ${machine.id} (the sandbox's ID or name) to delete it.`);
        }
        const reply = operationView(deleteMachine(machine));
        state.idempotency.set(idem, { fingerprint: `DELETE ${p}`, status: 202, body: reply });
        return json(res, 202, reply);
      }
      return instaboxError(res, 405, "bad_request", `Method ${req.method} not supported on ${p}.`);
    }

    return instaboxError(res, 404, "not_found", `No route for ${req.method} ${p}.`);
  }

  // ---------------------------------------------------------------- GitHub routes
  function ghBase() {
    return o.publicUrl || `http://127.0.0.1:${server.address().port}`;
  }
  function repoKey(owner, name) {
    return `${owner}/${name}`;
  }
  function releasesFor(owner, name) {
    let rel = state.releases.get(repoKey(owner, name));
    if (!rel) {
      rel = new Map();
      state.releases.set(repoKey(owner, name), rel);
    }
    return rel;
  }
  function assetView(a) {
    const [owner, name] = a.repo;
    const meta = a.meta;
    return {
      id: meta.id,
      name: meta.name,
      label: null,
      uploader: { login: "renderkit-mock", id: 1, type: "Bot" },
      content_type: meta.content_type,
      state: "uploaded",
      size: meta.size,
      digest: `sha256:${meta.sha256}`,
      download_count: 0,
      created_at: meta.created_at,
      updated_at: meta.updated_at,
      url: `${ghBase()}/gh/repos/${owner}/${name}/releases/assets/${meta.id}`,
      browser_download_url: assetUrl(meta.name),
    };
  }
  function assetUrl(name) {
    return `${o.publicUrl || ghBase()}/ghasset/${encodeURIComponent(name)}`;
  }
  function assetFile(name) {
    return path.join(assetDir, name.replace(/[\\/]/g, "_"));
  }
  function releaseView(r) {
    const [owner, name] = r.repo;
    const base = ghBase();
    return {
      id: r.id,
      tag_name: r.tag_name,
      target_commitish: "main",
      name: r.name,
      body: r.body,
      draft: false,
      prerelease: false,
      created_at: r.created_at,
      published_at: r.created_at,
      html_url: `https://github.example/${owner}/${name}/releases/tag/${r.tag_name}`,
      url: `${base}/gh/repos/${owner}/${name}/releases/${r.id}`,
      assets_url: `${base}/gh/repos/${owner}/${name}/releases/${r.id}/assets`,
      upload_url: `${base}/gh/repos/${owner}/${name}/releases/${r.id}/assets{?name,label}`,
      author: { login: "renderkit-mock", id: 1, type: "Bot" },
      assets: (r.assets || []).map((a) => assetView(a)),
    };
  }
  function fileJson(owner, name, relPath, buf) {
    const base = ghBase();
    const sha = gitBlobSha(buf);
    const html = `https://github.example/${owner}/${name}/blob/main/${relPath}`;
    return {
      type: "file",
      encoding: "base64",
      size: buf.length,
      name: path.posix.basename(relPath),
      path: relPath,
      content: buf.toString("base64"),
      sha,
      url: `${base}/gh/repos/${owner}/${name}/contents/${relPath}`,
      html_url: html,
      git_url: `https://github.example/${owner}/${name}/git/blobs/${sha}`,
      download_url: `${o.publicUrl || base}/ghasset/contents/${encodeURIComponent(`${owner}/${name}/${relPath}`)}`,
      _links: { git: `https://github.example/${owner}/${name}/git/blobs/${sha}`, html, self: `${base}/gh/repos/${owner}/${name}/contents/${relPath}` },
    };
  }
  function contentsPath(owner, name, relPath) {
    const clean = path.posix.normalize(relPath).replace(/^\.\//, "").replace(/^\/+/, "");
    const base = path.join(ghRepoDir(owner, name), "contents");
    const host = path.resolve(base, clean);
    return clean.startsWith("..") || !host.startsWith(base + path.sep) && host !== base ? null : { clean, host };
  }

  async function github(req, res, url) {
    const p = url.pathname;
    const auth = String(req.headers.authorization || "");
    const token = /^(?:Bearer|token)\s+(.+)$/i.exec(auth)?.[1] || auth;
    if (!token || (o.ghToken && token !== o.ghToken)) return githubError(res, 401, "Bad credentials");
    let m;

    if ((m = /^\/gh\/repos\/([\w.-]+)\/([\w.-]+)\/releases\/tags\/([^/]+)$/.exec(p)) && req.method === "GET") {
      const r = releasesFor(m[1], m[2]).get(decodeURIComponent(m[3]));
      return r ? json(res, 200, releaseView(r)) : githubError(res, 404, "Not Found");
    }
    if ((m = /^\/gh\/repos\/([\w.-]+)\/([\w.-]+)\/releases$/.exec(p))) {
      const rel = releasesFor(m[1], m[2]);
      if (req.method === "GET") return json(res, 200, [...rel.values()].map(releaseView));
      if (req.method === "POST") {
        let body;
        try { body = await readJson(req); } catch { return githubError(res, 400, "Problems parsing JSON"); }
        const tag = typeof body.tag_name === "string" ? body.tag_name : "";
        if (!/^[\w.-]+$/.test(tag)) return githubError(res, 422, "Validation Failed", { errors: [{ resource: "Release", field: "tag_name", code: "invalid" }] });
        const existing = rel.get(tag);
        if (existing) return json(res, 200, releaseView(existing)); // get-or-create by tag_name
        counters.release += 1;
        const r = { id: counters.release, repo: [m[1], m[2]], tag_name: tag, name: body.name || `RenderKit ${tag}`, body: body.body || "", created_at: iso(now()), assets: [] };
        rel.set(tag, r);
        saveGhMeta(m[1], m[2]);
        return json(res, 201, releaseView(r));
      }
    }
    if ((m = /^\/gh\/repos\/([\w.-]+)\/([\w.-]+)\/releases\/(\d+)$/.exec(p)) && req.method === "GET") {
      const r = [...releasesFor(m[1], m[2]).values()].find((x) => x.id === Number(m[3]));
      return r ? json(res, 200, releaseView(r)) : githubError(res, 404, "Not Found");
    }
    if ((m = /^\/gh\/repos\/([\w.-]+)\/([\w.-]+)\/releases\/(\d+)\/assets$/.exec(p))) {
      const owner = m[1];
      const name = m[2];
      const release = [...releasesFor(owner, name).values()].find((x) => x.id === Number(m[3]));
      if (!release) return githubError(res, 404, "Not Found");
      if (req.method === "GET") {
        const perPage = Math.max(1, Math.min(100, Number(url.searchParams.get("per_page")) || 30));
        const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
        const list = release.assets.map(assetView);
        return json(res, 200, list.slice((page - 1) * perPage, page * perPage));
      }
      if (req.method === "POST") {
        const assetName = url.searchParams.get("name");
        if (!assetName || /[\\/]/.test(assetName) || assetName.length > 255) return githubError(res, 422, "Validation Failed", { errors: [{ resource: "ReleaseAsset", field: "name", code: "invalid" }] });
        let size;
        try {
          size = await pipeToFile(req, assetFile(assetName));
        } catch (e) {
          return githubError(res, 500, `Upload failed: ${e.message}`);
        }
        // Replacing an asset of the same name: drop the old record (as the control plane also does).
        for (const a of [...release.assets]) {
          if (a.meta.name !== assetName) continue;
          release.assets.splice(release.assets.indexOf(a), 1);
          state.assets.delete(a.meta.id);
        }
        const buf = fs.readFileSync(assetFile(assetName));
        counters.asset += 1;
        const record = { repo: [owner, name], meta: { id: counters.asset, name: assetName, content_type: req.headers["content-type"] || "application/octet-stream", size, sha256: crypto.createHash("sha256").update(buf).digest("hex"), created_at: iso(now()), updated_at: iso(now()) } };
        state.assets.set(record.meta.id, record);
        release.assets.push(record);
        saveGhMeta(owner, name);
        return json(res, 201, assetView(record));
      }
    }
    if ((m = /^\/gh\/repos\/([\w.-]+)\/([\w.-]+)\/releases\/assets\/(\d+)$/.exec(p))) {
      const record = state.assets.get(Number(m[3]));
      if (!record || record.repo[0] !== m[1] || record.repo[1] !== m[2]) return githubError(res, 404, "Not Found");
      if (req.method === "DELETE") {
        const release = [...releasesFor(m[1], m[2]).values()].find((x) => x.assets.includes(record));
        if (release) release.assets.splice(release.assets.indexOf(record), 1);
        state.assets.delete(Number(m[3]));
        fs.rmSync(assetFile(record.meta.name), { force: true });
        saveGhMeta(m[1], m[2]);
        res.writeHead(204);
        return res.end();
      }
      if (req.method === "GET") return json(res, 200, assetView(record));
    }
    if ((m = /^\/gh\/repos\/([\w.-]+)\/([\w.-]+)\/contents\/(.+)$/.exec(p))) {
      const owner = m[1];
      const name = m[2];
      const target = contentsPath(owner, name, decodeURIComponent(m[3]));
      if (!target) return githubError(res, 404, "Not Found");
      if (req.method === "GET") {
        let st;
        try { st = fs.statSync(target.host); } catch { return githubError(res, 404, "Not Found"); }
        if (st.isDirectory()) {
          const entries = [];
          for (const entry of fs.readdirSync(target.host, { withFileTypes: true })) {
            const es = fs.statSync(path.join(target.host, entry.name));
            entries.push({ type: entry.isDirectory() ? "dir" : "file", name: entry.name, path: `${target.clean}/${entry.name}`, size: entry.isDirectory() ? 0 : es.size, ...(entry.isDirectory() ? {} : { sha: gitBlobSha(fs.readFileSync(path.join(target.host, entry.name))) }) });
          }
          return json(res, 200, entries);
        }
        return json(res, 200, fileJson(owner, name, target.clean, fs.readFileSync(target.host)));
      }
      if (req.method === "PUT") {
        let body;
        try { body = await readJson(req); } catch { return githubError(res, 400, "Problems parsing JSON"); }
        if (typeof body.content !== "string" || !body.content) return githubError(res, 422, "Validation Failed", { errors: [{ resource: "Contents", field: "content", code: "missing" }] });
        let buf;
        const normalized = String(body.content).replace(/\s+/g, "");
        buf = Buffer.from(normalized, "base64");
        // Buffer.from ignores invalid characters; GitHub rejects content that is not base64.
        if (buf.toString("base64").replace(/=+$/, "") !== normalized.replace(/=+$/, "")) {
          return githubError(res, 422, "Validation Failed", { errors: [{ resource: "Contents", field: "content", code: "invalid" }], message: "content is not valid base64" });
        }
        if (typeof body.message !== "string" || !body.message) return githubError(res, 422, "Validation Failed", { errors: [{ resource: "Commit", field: "message", code: "missing" }] });
        if (body.branch && body.branch !== "main") return githubError(res, 422, "Branch not found", { errors: [{ resource: "Ref", field: "branch", code: "invalid" }] });
        const existing = fs.existsSync(target.host) ? fs.readFileSync(target.host) : null;
        if (existing && !body.sha) return githubError(res, 422, "Validation Failed", { errors: [{ resource: "Contents", field: "sha", code: "invalid" }], message: "sha wasn't supplied." });
        if (existing && body.sha !== gitBlobSha(existing)) return githubError(res, 409, "Conflict", { errors: [{ resource: "Contents", field: "sha", code: "mismatch" }], message: `${target.clean} sha ${body.sha} does not match the current ${gitBlobSha(existing)}` });
        fs.mkdirSync(path.dirname(target.host), { recursive: true });
        fs.writeFileSync(target.host, buf);
        const file = fileJson(owner, name, target.clean, buf);
        const commitSha = crypto.createHash("sha1").update(`commit ${body.message}\0${file.sha}${existing ? gitBlobSha(existing) : ""}${now()}`).digest("hex");
        const commit = {
          sha: commitSha,
          message: body.message,
          author: { date: iso(now()), name: "renderkit-mock", email: "mock@renderkit.local" },
          committer: { date: iso(now()), name: "renderkit-mock", email: "mock@renderkit.local" },
          url: `https://github.example/${owner}/${name}/git/commits/${commitSha}`,
          html_url: `https://github.example/${owner}/${name}/commit/${commitSha}`,
          tree: { sha: gitBlobSha(Buffer.from(`tree\0${file.sha}`)), url: `https://github.example/${owner}/${name}/git/trees/0` },
        };
        return json(res, existing ? 200 : 201, { content: file, commit });
      }
      if (req.method === "DELETE") {
        let body;
        try { body = await readJson(req); } catch { body = {}; }
        if (!fs.existsSync(target.host)) return githubError(res, 404, "Not Found");
        const existing = fs.readFileSync(target.host);
        if (body.sha && body.sha !== gitBlobSha(existing)) return githubError(res, 409, "Conflict", { message: "sha mismatch" });
        fs.rmSync(target.host, { force: true });
        return json(res, 200, { content: null, commit: { sha: crypto.createHash("sha1").update(`del ${target.clean} ${now()}`).digest("hex"), message: body.message || `Delete ${target.clean}` } });
      }
    }
    if ((m = /^\/gh\/repos\/([\w.-]+)\/([\w.-]+)$/.exec(p)) && req.method === "GET") {
      const [owner, name] = [m[1], m[2]];
      return json(res, 200, { id: counters.release + 1000, full_name: repoKey(owner, name), private: false, default_branch: "main", html_url: `https://github.example/${owner}/${name}`, owner: { login: owner } });
    }
    return githubError(res, 404, "Not Found");
  }

  // serve release assets at a stable URL: browser_download_url → GET /ghasset/<name>
  async function serveAsset(req, res, url) {
    const rest = decodeURIComponent(url.pathname.slice("/ghasset/".length));
    let file;
    if (rest.startsWith("contents/")) {
      const m = /^contents\/([\w.-]+)\/([\w.-]+)\/(.+)$/.exec(rest);
      const target = m && contentsPath(m[1], m[2], m[3]);
      file = target && fs.existsSync(target.host) && fs.statSync(target.host).isFile() ? target.host : null;
    } else {
      file = fs.existsSync(assetFile(rest)) ? assetFile(rest) : null;
    }
    if (!file) return githubError(res, 404, "Not Found");
    const st = fs.statSync(file);
    const meta = [...state.assets.values()].find((a) => a.meta.name === rest)?.meta;
    res.writeHead(200, { "Content-Type": meta?.content_type || "application/octet-stream", "Content-Length": st.size, "Cache-Control": "no-store" });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file).pipe(res);
  }

  function stateView() {
    return {
      knobs: { ...knobs },
      dataDir,
      dataRoot,
      nodeModules: o.noNodeModules ? null : o.nodeModules,
      snapshots: snapshots.map((s) => ({ id: s.id, name: s.name })),
      machines: [...state.machines.values()].map((m) => ({ ...machineView(m), lastActivityAt: m.lastActivityAt })),
      operations: [...state.operations.values()].map(operationView),
      leases: Object.fromEntries([...state.leases.entries()].map(([id, l]) => [id, [...l.entries()]])),
      releases: Object.fromEntries([...state.releases.entries()].map(([k, rel]) => [k, [...rel.values()].map(releaseView)])),
      assets: [...state.assets.values()].map(assetView),
      contents: listContents(),
      idempotencyKeys: state.idempotency.size,
    };
  }
  /** Paths of every repo file committed through the Contents API (e.g. "docs/videos.json"). */
  function listContents() {
    const out = [];
    for (const owner of safeDirs(ghRoot)) {
      for (const name of safeDirs(path.join(ghRoot, owner))) {
        const cdir = path.join(ghRoot, owner, name, "contents");
        if (!fs.existsSync(cdir)) continue;
        const walk = (dir, prefix) => {
          for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            if (e.isDirectory()) walk(path.join(dir, e.name), `${prefix}${e.name}/`);
            else if (e.isFile()) out.push(`${owner}/${name}:${prefix}${e.name}`);
          }
        };
        walk(cdir, "");
      }
    }
    return out;
  }

  async function admin(req, res, url) {
    const key = req.headers["x-api-key"] || String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!key || (o.key && key !== o.key)) return instaboxError(res, 401, "missing_key", "X-API-Key required for /__mock endpoints.");
    const p = url.pathname;
    if (p === "/__mock/config" && req.method === "POST") {
      const body = await readJson(req).catch(() => ({}));
      for (const k of ["latencyMs", "failRate", "bootMs", "idleSeconds"]) if (Number.isFinite(Number(body[k]))) knobs[k] = Number(body[k]);
      if (body.failRate !== undefined) knobs.failRate = Math.min(1, Math.max(0, knobs.failRate));
      if (body.env !== undefined) {
        if (body.env !== null && typeof body.env !== "object") return instaboxError(res, 400, "bad_request", "env must be an object of NAME=value or null to clear.");
        for (const [k, v] of Object.entries(body.env || {})) if (!ENV_NAME_RE.test(k) || typeof v !== "string") return instaboxError(res, 400, "bad_request", `env: bad entry ${JSON.stringify(k)}`);
        knobs.env = body.env === null ? {} : { ...knobs.env, ...body.env };
      }
      return json(res, 200, { ok: true, knobs });
    }
    if (p === "/__mock/state" && req.method === "GET") return json(res, 200, stateView());
    if (p === "/__mock/reset" && req.method === "POST") {
      for (const m of state.machines.values()) if (!m.deletedAt) deleteMachine(m, "admin_delete");
      state.operations.clear();
      state.idempotency.clear();
      state.releases.clear();
      state.assets.clear();
      counters.release = 0;
      counters.asset = 0;
      fs.rmSync(ghRoot, { recursive: true, force: true });
      fs.mkdirSync(assetDir, { recursive: true });
      return json(res, 200, { ok: true });
    }
    return instaboxError(res, 404, "not_found", `No route for ${req.method} ${p}.`);
  }

  // ---------------------------------------------------------------- request handling
  let reqCount = 0;
  async function handle(req, res) {
    const started = now();
    const url = new URL(req.url, "http://localhost");
    reqCount += 1;
    res.on("finish", () => {
      if (!o.quiet) console.log(`${req.method} ${url.pathname}${url.search} → ${res.statusCode} ${now() - started}ms`);
    });
    try {
      if (knobs.latencyMs > 0) await sleep(knobs.latencyMs);
      const p = url.pathname;
      if (p.startsWith("/__mock/")) return await admin(req, res, url);
      if (p.startsWith("/ghasset/")) return await serveAsset(req, res, url);
      if (p === "/gh" || p.startsWith("/gh/")) return await github(req, res, url);
      if (p.startsWith("/v1/")) return await instabox(req, res, url);
      if (p === "/" || p === "/healthz") return json(res, 200, { ok: true, product: "instabox-mock", instabox: `${ghBase()}/v1`, github: `${ghBase()}/gh`, dataDir });
      return instaboxError(res, 404, "not_found", `No route for ${req.method} ${p}.`);
    } catch (err) {
      console.error("instabox-mock: handler error", err?.stack || err);
      if (!res.headersSent) instaboxError(res, 500, "internal", `instabox-mock failed: ${err?.message || err}`);
      else res.destroy();
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error("instabox-mock: request failed", err?.stack || err);
      if (!res.headersSent) instaboxError(res, 500, "internal", "instabox-mock failed");
      else res.destroy();
    });
  });
  server.keepAliveTimeout = 120_000;
  server.headersTimeout = Math.max(60_000, server.keepAliveTimeout);
  server.requestTimeout = 0; // long uploads / long-poll style execs
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port, o.host, resolve);
  });
  const port = server.address().port;
  const url = o.publicUrl || `http://${o.host === "0.0.0.0" ? "127.0.0.1" : o.host}:${port}`;

  const reaper = setInterval(() => {
    const t = now();
    for (const m of state.machines.values()) {
      if (m.deletedAt) continue;
      if (m.deleteAt && t >= m.deleteAt) deleteMachine(m, "delete_at");
      else if (knobs.idleSeconds > 0 && t - m.lastActivityAt >= knobs.idleSeconds * 1000 && t - m.createdAt >= knobs.bootMs) deleteMachine(m, "idle");
      const leases = state.leases.get(m.id);
      if (leases) for (const [k, exp] of leases) if (t >= exp) leases.delete(k);
    }
  }, 1000);
  reaper.unref();

  return {
    server,
    port,
    url,
    host: o.host,
    dataDir,
    dataRoot,
    instaboxBase: `${url}/v1`,
    githubBase: `${url}/gh`,
    assetBase: url,
    knobs,
    state,
    snapshots,
    nodeModules: o.noNodeModules ? null : o.nodeModules,
    mapPath,
    get requestCount() {
      return reqCount;
    },
    stateView,
    async close() {
      clearInterval(reaper);
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(String(err.message || err));
    process.exit(2);
  }
  if (opts.help) {
    console.log(USAGE);
    process.exit(0);
  }
  const srv = await createMockServer(opts);
  console.log(`instabox-mock listening on ${srv.url}`);
  console.log(`  INSTABOX_API_BASE=${srv.instaboxBase}   GITHUB_API_BASE=${srv.githubBase}   assets: ${srv.assetBase}/ghasset/<name>`);
  console.log(`  data: ${srv.dataDir}   boot: ${opts.bootMs}ms   snapshots: ${srv.snapshots.map((s) => s.name).join(", ")}   node_modules: ${srv.nodeModules || "(none found; the runtime bootstrap will npm install)"}${process.env.RK_MOCK_ENV ? "   env: +RK_MOCK_ENV" : ""}`);
  if (!opts.quiet) {
    console.log(`  wrangler dev --var INSTABOX_API_BASE:${srv.instaboxBase} --var GITHUB_API_BASE:${srv.githubBase} --var INSTABOX_API_KEY:mock --var GH_PAT:mock --var GITHUB_REPO:fafa433224/renderkit --var SNAPSHOT_ID:${opts.snapshots[0]}`);
  }
  const shutdown = async (code) => {
    await srv.close().catch(() => {});
    process.exit(code);
  };
  process.on("SIGINT", () => shutdown(0));
  process.on("SIGTERM", () => shutdown(0));
}
