/**
 * RenderKit v2 — RenderKitQueue Durable Object: the single coordinator.
 *
 * Strongly consistent job/film state in SQLite, a FIFO queue, and an alarm-driven
 * state machine that never depends on clients polling (v1 relied on KV + cron and
 * could lose or strand jobs). One render machine at a time (InstaBox free tier).
 *
 * Storage layout:
 *   SQL  jobs(id, created, state, json)   specs(id, created, json)   films(id, created, state, json)
 *   KV   queue (job ids), active ({jobId,...}), meta (budgets, rate limits, runtime info, dedupe, calibration)
 */
import { RUNTIME_FILES, RUNTIME_HASH, RUNTIME_VERSION } from "./runtime-bundle.js";
import { JOB_TYPE, TERMINAL_STATES, VERSION, limits } from "./lib/config.js";
import { InstaBoxError, createInstaBox } from "./lib/instabox.js";
import { createGitHub } from "./lib/github.js";
import { newId, nowIso, truncate } from "./lib/util.js";
import { buildRuntimeTarball } from "./lib/tar.js";

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, created INTEGER NOT NULL, state TEXT NOT NULL, json TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS jobs_created ON jobs(created DESC)",
  "CREATE TABLE IF NOT EXISTS specs (id TEXT PRIMARY KEY, created INTEGER NOT NULL, json TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS films (id TEXT PRIMARY KEY, created INTEGER NOT NULL, state TEXT NOT NULL, json TEXT NOT NULL)",
];

const STEP_MS = { creating: 3000, provisioning: 3000, rendering: 7000, publishing: 1500, cleanup: 1500, "capacity-wait": 15000 };
const CREATING_MAX_MS = 7 * 60 * 1000;
const PROVISION_MAX_MS = 10 * 60 * 1000;
const MAX_CAPACITY_RETRIES = 20;
const MAX_TRANSIENT_RETRIES = 6;
const QUEUE_MAX = 12;
const QUEUE_MAX_FILM = QUEUE_MAX + 12;
const LEASE_TTL_S = 3600;
const LEASE_REFRESH_MS = 48 * 60 * 1000;
const GALLERY_KEEP = 600;
const LIVE_STATES = new Set(["queued", "creating", "provisioning", "rendering", "publishing", "cleanup"]);
const OUT_CONTENT = { mp4: "video/mp4", mp3: "audio/mpeg", wav: "audio/wav" };
const PUBLISH_HANDOFF_MAX_MS = 20 * 60_000; // Worker-side upload of a large output must finish within this (retries included)

const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);
const hourKey = (d = new Date()) => `${dayKey(d)}T${String(d.getUTCHours()).padStart(2, "0")}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sortKeys(obj) {
  if (Array.isArray(obj)) return obj.map(sortKeys);
  if (obj && typeof obj === "object") {
    const out = {};
    for (const k of Object.keys(obj).sort()) out[k] = sortKeys(obj[k]);
    return out;
  }
  return obj;
}

function sha16(text) {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)).then((b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 16));
}

function isTransient(err) {
  return err instanceof InstaBoxError && (err.code === "network_error" || err.code === "host_unavailable" || err.status >= 500 && err.code !== "no_capacity");
}

/** Copy a byte source into a writable stream; resolves when complete, rejects on any error. */
async function pumpRanges(src, writable) {
  const writer = writable.getWriter();
  const reader = src.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await writer.write(value);
    }
    await writer.close();
  } catch (err) {
    await writer.abort(err).catch(() => {});
    throw err;
  }
}

/** What InstaBox currently has (for diagnosing vanished sandboxes). */
async function machineSnapshot(ib, mid) {
  try {
    const list = await ib.listMachines();
    return { at: nowIso(), expected: mid || null, machines: list.map((m) => ({ id: m.id, state: m.state, created: m.createdAt || m.created_at || null, meta: m.metadata || null, deleteAfter: m.deleteAfterSeconds ?? null, autoSuspend: m.autoSuspendedAt || null, abuse: m.abuseLock ? String(m.abuseLock.cooldownReason || m.abuseLock.reason || "locked") : null })) };
  } catch (err) {
    return { at: nowIso(), error: err.message };
  }
}

/** The sandbox disappeared under a running job (quota race, platform restart): start over with a fresh machine. */
function machineVanished(err) {
  return err instanceof InstaBoxError && (err.code === "not_found" || err.code === "machine_not_found" || err.code === "machine_not_running");
}

function parseTailingJson(text) {
  const s = String(text || "");
  const start = s.indexOf("{");
  if (start < 0) return null;
  const end = s.lastIndexOf("}");
  if (end <= start) return null;
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch {
    return null;
  }
}

function pickStats(raw) {
  const out = {};
  for (const k of ["frames", "fps", "msPerFrame", "captureMs", "audioMs", "voiceMs", "encodeMs", "totalMs", "pages", "pix", "cost", "durationSec", "sizeBytes", "outputExt", "segments", "width", "height"]) {
    if (raw[k] !== undefined && (typeof raw[k] === "number" || typeof raw[k] === "string")) out[k] = raw[k];
  }
  return out;
}

export function progressOf(j) {
  if (!j) return 0;
  if (j.state === "done") return 100;
  if (TERMINAL_STATES.has(j.state)) return j.progress || 0;
  switch (j.state) {
    case "queued": return 1;
    case "creating": return 3;
    case "provisioning": return 6;
    case "rendering": {
      const p = j.worker || {};
      const base = { machine: 6, runtime: 7, audio: 8, voice: 12, frames: 15, encode: 86, stitch: 20, download: 22, mix: 40, encode_stitch: 60 }[p.stage] ?? 15;
      if (p.stage === "frames" && Number(p.totalFrames)) return Math.round(base + (Number(p.frame) / Number(p.totalFrames)) * (86 - base));
      if (p.stage === "encode") return 86 + Math.round((Number(p.progress) || 0) * 0.12);
      if (p.stage === "stitch" && Number(p.totalFrames)) return Math.round(base + (Number(p.frame) / Number(p.totalFrames)) * (95 - base));
      return base;
    }
    case "publishing": return 97;
    case "cleanup": return 99;
    default: return 0;
  }
}

export function publicJob(j, queuePos = null) {
  if (!j) return null;
  const { machineId, runtimeInfo, published, manifestDone, pubRetries, hostRetries, capacityRetries, leaseAt, cleanupPending, specSha, machineSeconds, publishHandoff, videoUrl, publishedBytes, posterUrl, releaseUrl, ...rest } = j;
  if (rest.error) rest.error = { code: rest.error.code, message: rest.error.message, ...(rest.error.log ? { log: rest.error.log } : {}) };
  return { ...rest, progress: progressOf(j), queuePosition: j.state === "queued" ? queuePos : null };
}

function publicFilm(f) {
  if (!f) return null;
  const { estimate, segments, ...rest } = f;
  return { ...rest, chapters: (f.chapters || []).map((c) => ({ title: c.title, jobId: c.jobId || null, videoUrl: c.videoUrl || null, posterUrl: c.posterUrl || null, start: c.start || 0, end: c.end || 0, duration: c.duration || 0, scene: c.scene || null, width: c.width || null, height: c.height || null })) };
}

function manifestEntry(job, spec) {
  return {
    id: job.id, title: job.title, concept: job.concept, aspect: job.aspect, width: job.width, height: job.height, fps: job.fps, duration: job.duration,
    videoUrl: job.result?.videoUrl, posterUrl: job.result?.posterUrl || null, ...(job.result?.audioUrl ? { audioUrl: job.result.audioUrl } : {}),
    createdAt: nowIso(), tags: job.tags || [], scene: job.scene || null, musicStyle: spec?.audio?.music?.style || null, hasVoiceover: !!spec?.voiceover, version: "v2",
    filmId: job.filmId || null, chapter: job.chapter || null, renderSeconds: job.elapsedSec || null, output: job.outputExt || "mp4",
  };
}

function manifestFilm(film) {
  return {
    id: film.id, state: "done", title: film.title, concept: film.concept, aspect: film.aspect, duration: film.duration,
    transition: film.transition,
    chapters: (film.chapters || []).map((c) => ({ title: c.title, jobId: c.jobId || null, videoUrl: c.videoUrl || null, posterUrl: c.posterUrl || null, start: c.start || 0, end: c.end || 0, duration: c.duration || 0, scene: c.scene || null })),
    stitchJobId: film.stitchJobId || null, result: film.result, createdAt: film.createdAt, tags: film.tags || [], warnings: film.warnings || [],
  };
}

/** Clips may come from RenderKit/GitHub Pages/workers.dev over https. Local emulators (wrangler dev
 *  against a loopback GitHub mock) may also serve http://127.0.0.1 / localhost assets. */
export function allowedClipUrl(url, localEmulator = false) {
  try {
    const u = new URL(url);
    if (u.username || u.password) return false;
    if (u.protocol === "https:") return /(^|\.)(github\.com|githubusercontent\.com|github\.io|workers\.dev)$/.test(u.hostname);
    return localEmulator && u.protocol === "http:" && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname);
  } catch {
    return false;
  }
}

export function localEmulator(env) {
  try {
    return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(env?.GITHUB_API_BASE || "");
  } catch {
    return false;
  }
}

export class RenderKitQueue {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.ib = createInstaBox(env);
    this.gh = createGitHub(env);
    this.L = limits(env);
    this.sql = ctx.storage.sql;
    for (const stmt of SCHEMA) this.sql.exec(stmt);
    this.chain = Promise.resolve();
    this.tarball = null;
  }

  // ---------------------------------------------------------------- storage helpers
  /** All state-mutating work runs through this promise chain → strictly serialized in this DO. */
  serialize(fn) {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  getJob(id) {
    const rows = this.sql.exec("SELECT json FROM jobs WHERE id = ?", id).toArray();
    return rows.length ? JSON.parse(rows[0].json) : null;
  }
  putJob(job) {
    job.updatedAt = nowIso();
    this.sql.exec("INSERT INTO jobs (id, created, state, json) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state, json = excluded.json", job.id, Date.parse(job.createdAt) || Date.now(), job.state, JSON.stringify(job));
  }
  getSpec(id) {
    const rows = this.sql.exec("SELECT json FROM specs WHERE id = ?", id).toArray();
    return rows.length ? JSON.parse(rows[0].json) : null;
  }
  getFilm(id) {
    const rows = this.sql.exec("SELECT json FROM films WHERE id = ?", id).toArray();
    return rows.length ? JSON.parse(rows[0].json) : null;
  }
  putFilm(film) {
    film.updatedAt = nowIso();
    this.sql.exec("INSERT INTO films (id, created, state, json) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state, json = excluded.json", film.id, Date.parse(film.createdAt) || Date.now(), film.state, JSON.stringify(film));
  }
  async getQueue() {
    return (await this.ctx.storage.get("queue")) || [];
  }
  async getActive() {
    return (await this.ctx.storage.get("active")) || null;
  }
  async setActive(a) {
    if (a) await this.ctx.storage.put("active", a);
    else await this.ctx.storage.delete("active");
  }
  async getMeta() {
    return (await this.ctx.storage.get("meta")) || {};
  }
  async setMeta(patch) {
    const next = { ...(await this.getMeta()), ...patch };
    await this.ctx.storage.put("meta", next);
    return next;
  }
  async daily() {
    const meta = await this.getMeta();
    const d = meta.daily && meta.daily.day === dayKey() ? meta.daily : { day: dayKey(), minutes: 0, jobs: 0 };
    await this.ctx.storage.put("meta", { ...meta, daily: d });
    return d;
  }

  async schedule(delayOverride) {
    const active = await this.getActive();
    const queue = await this.getQueue();
    if (!active && !queue.length) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const delay = delayOverride ?? (active ? STEP_MS[active.wait] || STEP_MS[active.state] || 6000 : 2500);
    const next = Date.now() + delay;
    const existing = await this.ctx.storage.getAlarm();
    if (existing && existing <= next) return;
    await this.ctx.storage.setAlarm(next);
  }

  // ---------------------------------------------------------------- RPC surface
  async fetch(req) {
    let msg;
    try {
      msg = await req.json();
    } catch {
      return this.reply(null, { error: { code: "bad_rpc", message: "Queue RPC body must be JSON." } });
    }
    const { op, args = {} } = msg;
    try {
      switch (op) {
        case "submit": return this.reply(await this.serialize(() => this.submit(args)));
        case "submitFilm": return this.reply(await this.serialize(() => this.submitFilm(args)));
        case "status": return this.reply(await this.status(args.id));
        case "getSpec": return this.reply(this.getSpec(args.id));
        case "list": return this.reply(this.listJobs(args));
        case "listFilms": return this.reply(this.listFilms(args));
        case "getFilm": return this.reply(publicFilm(this.getFilm(args.id)));
        case "gallery": return this.reply(await this.galleryData(args));
        case "cancel": return this.reply(await this.serialize(() => this.cancel(args.id)));
        case "retry": return this.reply(await this.serialize(() => this.retry(args.id)));
        case "meta": return this.reply(await this.metaPublic());
        case "sessionAdd": return this.reply(await this.sessionAdd(args.sid, args.jobId));
        case "sessionGet": return this.reply(await this.sessionGet(args.sid));
        case "pump": return this.reply(await this.serialize(() => this.pump(false)));
        // Handshake ops run unserialized: the queue step awaits them (through the self binding) while in the chain.
        case "takePublish": return this.reply(await this.takePublish(args));
        case "publishResult": return this.reply(await this.publishResult(args));
        default: return this.reply(null, { error: { code: "unknown_op", message: `Unknown queue op ${op}` } });
      }
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      if (!e.status) console.error("queue op failed", op, e?.stack || e);
      return this.reply(null, { error: { code: e.code || "internal_error", message: e.message, ...(e.status ? { status: e.status } : {}), ...(e.extra || {}) } });
    }
  }

  reply(data, extra = {}) {
    return new Response(JSON.stringify(extra.error ? { ok: false, ...extra } : { ok: true, data }), { headers: { "Content-Type": "application/json" } });
  }

  // ---------------------------------------------------------------- submissions
  async checkBudgets(client, count, queueMax) {
    const daily = await this.daily();
    if (daily.minutes >= this.L.dailyMachineMinutes) {
      const err = new Error(`Daily render budget reached (${Math.round(daily.minutes)} of ${this.L.dailyMachineMinutes} machine-minutes used today). Resets at 00:00 UTC. Raise DAILY_MACHINE_MINUTES to allow more.`);
      err.code = "daily_budget_reached";
      err.status = 503;
      throw err;
    }
    const queue = await this.getQueue();
    if (queue.length + count > queueMax) {
      const err = new Error(`Queue is full (${queue.length} pending, one machine at a time). Retry in ~${queue.length * 2} minutes, or submit fewer/shorter jobs.`);
      err.code = "queue_full";
      err.status = 503;
      throw err;
    }
    if (client?.digest) {
      const meta = await this.getMeta();
      const ips = meta.ips || {};
      const rec = ips[client.digest] || { hour: hourKey(), nHour: 0, day: dayKey(), nDay: 0 };
      if (rec.hour !== hourKey()) { rec.hour = hourKey(); rec.nHour = 0; }
      if (rec.day !== dayKey()) { rec.day = dayKey(); rec.nDay = 0; }
      if (rec.nHour + count > this.L.jobsPerHourPerIp || rec.nDay + count > this.L.jobsPerDayPerIp) {
        const err = new Error(`Rate limit reached (${rec.nHour + count} jobs/hour, ${rec.nDay + count}/day per client; limit ${this.L.jobsPerHourPerIp}/hour, ${this.L.jobsPerDayPerIp}/day).`);
        err.code = "rate_limited";
        err.status = 429;
        throw err;
      }
      rec.nHour += count;
      rec.nDay += count;
      ips[client.digest] = rec;
      for (const k of Object.keys(ips)) if ((ips[k].day || "") < dayKey()) delete ips[k];
      await this.ctx.storage.put("meta", { ...meta, ips });
    }
  }

  async dedupeHit(digest, idempotencyKey) {
    if (!digest || !idempotencyKey) return null;
    const meta = await this.getMeta();
    const dedupe = meta.dedupe || {};
    const k = `${digest}:${idempotencyKey}`;
    const hit = dedupe[k];
    if (hit && hit.jobId && Date.now() - hit.at < 10 * 60 * 1000) {
      const job = this.getJob(hit.jobId);
      if (job) return { job, replay: true };
    }
    const next = { ...dedupe, [k]: { at: Date.now(), jobId: null } };
    for (const key of Object.keys(next)) if (Date.now() - next[key].at > 15 * 60 * 1000) delete next[key];
    await this.ctx.storage.put("meta", { ...meta, dedupe: next });
    return null;
  }

  async dedupeStore(digest, idempotencyKey, jobId) {
    if (!digest || !idempotencyKey) return;
    const meta = await this.getMeta();
    const dedupe = { ...(meta.dedupe || {}), [`${digest}:${idempotencyKey}`]: { at: Date.now(), jobId } };
    await this.ctx.storage.put("meta", { ...meta, dedupe });
  }

  newJob(spec, { type = JOB_TYPE.RENDER, filmId = null, chapter = null, warnings = [], estimate = null, client = {} } = {}) {
    const createdAt = nowIso();
    return {
      id: newId("job"), type, state: "queued", stage: null, createdAt, startedAt: null, finishedAt: null, elapsedSec: 0,
      title: spec.title, concept: spec.concept || "", tags: spec.tags || [], aspect: spec.aspect || null, width: spec.width || null, height: spec.height || null,
      fps: spec.fps || null, duration: spec.duration || null, quality: spec.quality?.id || spec.quality || null, scene: spec.scene?.id || null, output: spec.output || "mp4",
      filmId, chapter, warnings: warnings.slice(0, 30), error: null, result: null, stats: null, runtime: { version: VERSION, hash: RUNTIME_HASH, snapshot: null },
      estimate: estimate || null, client: { agent: truncate(client.agent || "", 80) }, worker: {}, capacityRetries: 0, transientRetries: 0,
    };
  }

  async submit({ spec, warnings = [], estimate, client = {}, idempotencyKey, digest }) {
    const replay = await this.dedupeHit(digest, idempotencyKey);
    if (replay) {
      const queue = await this.getQueue();
      return { job: publicJob(replay.job, queue.indexOf(replay.job.id) + 1), replay: true, warnings: replay.job.warnings };
    }
    await this.checkBudgets(client, 1, QUEUE_MAX);
    const job = this.newJob(spec, { warnings, estimate, client });
    this.sql.exec("INSERT INTO specs (id, created, json) VALUES (?, ?, ?)", job.id, Date.now(), JSON.stringify(sortKeys(spec)));
    this.putJob(job);
    const queue = await this.getQueue();
    queue.push(job.id);
    await this.ctx.storage.put("queue", queue);
    const daily = await this.daily();
    await this.ctx.storage.put("meta", { ...(await this.getMeta()), daily: { ...daily, jobs: (daily.jobs || 0) + 1 } });
    await this.dedupeStore(digest, idempotencyKey, job.id);
    await this.schedule(1500);
    const active = await this.getActive();
    return { job: publicJob(job, queue.length - (active ? 0 : 1)), replay: false, warnings: job.warnings };
  }

  async submitFilm({ film, warnings = [], estimate, client = {} }) {
    this.localEmulator = localEmulator(this.env);
    const renders = film.segments.filter((s) => s.kind === "render");
    const total = renders.length + 1;
    // Clips must be usable now: a film should never wait for its chapters to render only to fail at the stitch step.
    for (let i = 0; i < film.segments.length; i++) {
      const s = film.segments[i];
      if (s.kind !== "clip") continue;
      const src = s.jobId ? this.getJob(s.jobId) : null;
      const url = s.videoUrl || src?.result?.videoUrl || null;
      if (!url || !allowedClipUrl(url, this.localEmulator)) {
        const err = new Error(`Segment ${i + 1} (${s.name || "clip"}) has no usable video. Reference a finished RenderKit job ({ "jobId": "job_…" in state "done" }) or an https URL on github.com / githubusercontent.com / github.io / workers.dev.`);
        err.code = "clip_unavailable";
        err.status = 422;
        err.extra = { detail: { segment: i + 1, jobId: s.jobId || null, videoUrl: s.videoUrl || null, jobState: src?.state || null, jobHasVideo: !!src?.result?.videoUrl, allowedHosts: "github.com, githubusercontent.com, github.io, workers.dev" } };
        throw err;
      }
    }
    // A film is one creative request: it costs a few rate-limit credits (not one per chapter).
    const credits = Math.min(3, 1 + Math.ceil(renders.length / 4));
    await this.checkBudgets(client, credits, QUEUE_MAX_FILM);
    const createdAt = nowIso();
    const filmId = newId("film");
    const record = {
      id: filmId, state: "rendering", title: film.title, concept: film.concept, tags: film.tags, aspect: film.aspect, quality: film.quality,
      transition: film.transition, duration: film.duration, createdAt, finishedAt: null, warnings: warnings.slice(0, 40), error: null, result: null,
      estimate: estimate || null, segments: [], chapters: [], chapterJobs: [], stitchJobId: null,
    };
    const queue = await this.getQueue();
    let chapterIdx = 0;
    for (let i = 0; i < film.segments.length; i++) {
      const seg = film.segments[i];
      if (seg.kind === "clip") {
        const src = seg.jobId ? this.getJob(seg.jobId) : null;
        const videoUrl = seg.videoUrl || src.result.videoUrl;
        const posterUrl = src?.result?.posterUrl || null;
        const duration = seg.duration || src?.stats?.durationSec || src?.duration || null;
        const scene = src?.scene || null;
        record.segments.push({ kind: "clip", name: seg.name, jobId: seg.jobId || null, videoUrl, duration, scene, posterUrl });
        record.chapters.push({ title: seg.name || `Clip ${i + 1}`, jobId: seg.jobId || null, videoUrl, posterUrl, start: 0, end: 0, duration, scene, width: src?.width || null, height: src?.height || null });
        continue;
      }
      const job = this.newJob(seg.spec, { filmId, chapter: chapterIdx + 1, warnings: seg.warnings, estimate: seg.estimate, client });
      job.createdAt = createdAt;
      this.sql.exec("INSERT INTO specs (id, created, json) VALUES (?, ?, ?)", job.id, Date.now() + i, JSON.stringify(sortKeys(seg.spec)));
      this.putJob(job);
      queue.push(job.id);
      record.segments.push({ kind: "render", name: seg.name, jobId: job.id, videoUrl: null, duration: seg.spec.duration, scene: seg.spec.scene.id, posterUrl: null });
      record.chapterJobs.push({ id: job.id, title: seg.spec.title, state: "queued", progress: 1 });
      record.chapters.push({ title: seg.name || seg.spec.title, jobId: job.id, videoUrl: null, posterUrl: null, start: 0, end: 0, duration: seg.spec.duration, scene: seg.spec.scene.id, width: seg.spec.width, height: seg.spec.height });
      chapterIdx++;
    }
    await this.ctx.storage.put("queue", queue);
    if (!renders.length) await this.startStitch(record); // nothing to render: stitch right away
    else this.putFilm(record);
    const daily = await this.daily();
    await this.ctx.storage.put("meta", { ...(await this.getMeta()), daily: { ...daily, jobs: (daily.jobs || 0) + total } });
    await this.schedule(1500);
    return { film: publicFilm(record), replay: false, warnings: record.warnings };
  }

  // ---------------------------------------------------------------- queries
  async status(id) {
    const job = this.getJob(id);
    if (!job) return { job: null };
    const queue = await this.getQueue();
    return { job: publicJob(job, queue.indexOf(id) + 1) };
  }

  listJobs({ limit = 20, state } = {}) {
    const n = Math.min(100, Math.max(1, Number(limit) || 20));
    const rows = state
      ? this.sql.exec("SELECT json FROM jobs WHERE state = ? ORDER BY created DESC LIMIT ?", state, n).toArray()
      : this.sql.exec("SELECT json FROM jobs ORDER BY created DESC LIMIT ?", n).toArray();
    return { jobs: rows.map((r) => publicJob(JSON.parse(r.json))) };
  }

  listFilms({ limit = 50 } = {}) {
    const rows = this.sql.exec("SELECT json FROM films ORDER BY created DESC LIMIT ?", Math.min(200, limit)).toArray();
    return { films: rows.map((r) => publicFilm(JSON.parse(r.json))) };
  }

  async metaPublic() {
    const meta = await this.getMeta();
    const active = await this.getActive();
    const queue = await this.getQueue();
    const daily = await this.daily();
    return {
      active: active ? active.jobId : null,
      queued: queue.length,
      daily: { minutes: Math.round(daily.minutes * 10) / 10, max: this.L.dailyMachineMinutes, jobs: daily.jobs || 0 },
      runtimeInfo: meta.runtimeInfo || null,
      throughput: meta.throughput || { samples: 0, k: 2.7e-5 },
      snapshotId: meta.snapshotId || null,
      snapshotName: meta.snapshotName || this.env.SNAPSHOT_ID || this.L.snapshotFallback,
      releaseTag: this.L.releaseTag,
      bundleHash: RUNTIME_HASH,
    };
  }

  async galleryData() {
    const [v, f] = await Promise.all([this.gh.readTextFile("docs/videos.json"), this.gh.readTextFile("docs/films.json")]);
    let videos = [];
    let films = [];
    try { videos = JSON.parse(v.text || "[]"); } catch { videos = []; }
    try { films = JSON.parse(f.text || "[]"); } catch { films = []; }
    return { videos: Array.isArray(videos) ? videos : [], films: Array.isArray(films) ? films : [] };
  }

  // ---------------------------------------------------------------- MCP sessions (for progress streams)
  async sessionAdd(sid, jobId) {
    if (!sid || !jobId || sid.length > 200) return null;
    const meta = await this.getMeta();
    const sessions = meta.sessions || {};
    const cur = sessions[sid] || { jobs: [], at: Date.now() };
    cur.jobs = [...new Set([...cur.jobs, jobId])].slice(-20);
    cur.at = Date.now();
    sessions[sid] = cur;
    for (const k of Object.keys(sessions)) if (Date.now() - sessions[k].at > 2 * 3600 * 1000) delete sessions[k];
    await this.setMeta({ sessions });
    return cur.jobs;
  }

  async sessionGet(sid) {
    const meta = await this.getMeta();
    const cur = (meta.sessions || {})[sid];
    if (!cur) return [];
    if (cur.jobs.some((id) => LIVE_STATES.has(this.getJob(id)?.state))) cur.at = Date.now();
    return cur.jobs;
  }

  // ---------------------------------------------------------------- cancel / retry
  async cancel(id) {
    const job = this.getJob(id);
    if (!job) return { job: null };
    if (TERMINAL_STATES.has(job.state)) return { job: publicJob(job) };
    const queue = await this.getQueue();
    const idx = queue.indexOf(id);
    const active = await this.getActive();
    if (idx >= 0) {
      queue.splice(idx, 1);
      await this.ctx.storage.put("queue", queue);
      job.state = "cancelled";
      job.error = { code: "cancelled", message: "Cancelled by user while queued." };
      job.finishedAt = nowIso();
      this.putJob(job);
      await this.onChapterTerminal(job);
      await this.schedule();
      return { job: publicJob(job) };
    }
    if (active && active.jobId === id) {
      job.state = "cancelled";
      job.error = { code: "cancelled", message: "Cancelled by user." };
      job.finishedAt = nowIso();
      this.putJob(job);
      await this.failJob(job, job.error, active, true);
      return { job: publicJob(job) };
    }
    return { job: publicJob(job) };
  }

  async retry(id) {
    const job = this.getJob(id);
    if (!job) return { job: null };
    if (job.state !== "failed" && job.state !== "timeout") return { job: publicJob(job), error: { code: "not_retryable", message: "Only failed or timed-out jobs can be retried." } };
    const spec = this.getSpec(id);
    if (!spec) return { job: publicJob(job), error: { code: "spec_missing", message: "The spec of this job is no longer available; submit again." } };
    const res = await this.submit({ spec, warnings: job.warnings, estimate: job.estimate, client: job.client || {}, idempotencyKey: `retry-${id}-${Date.now()}`, digest: "retry" });
    return { job: res.job, replay: res.replay, retried: id };
  }

  // ---------------------------------------------------------------- state machine
  async alarm() {
    await this.serialize(() => this.pump(true));
  }

  async pump(fromAlarm) {
    try {
      const active = await this.getActive();
      if (!active) {
        const queue = await this.getQueue();
        if (!queue.length) {
          await this.ctx.storage.deleteAlarm();
          await this.cleanupPendingMachines();
          return;
        }
        const id = queue.shift();
        await this.ctx.storage.put("queue", queue);
        const job = this.getJob(id);
        if (!job || job.state !== "queued") return this.schedule(100);
        job.startedAt = nowIso();
        job.state = "creating";
        this.putJob(job);
        await this.setActive({ jobId: id, state: "creating", since: Date.now() });
        return this.stepCreating(job, { jobId: id, state: "creating", since: Date.now() });
      }
      const job = this.getJob(active.jobId);
      if (!job || TERMINAL_STATES.has(job.state)) {
        await this.setActive(null);
        await this.cleanupPendingMachines();
        return this.schedule(100);
      }
      if (!fromAlarm) {
        const last = (await this.ctx.storage.get("lastStepAt")) || 0;
        if (Date.now() - last < 3500) return;
      }
      await this.ctx.storage.put("lastStepAt", Date.now());
      switch (job.state) {
        case "creating": return this.stepCreating(job, active);
        case "provisioning": return this.stepProvisioning(job, active);
        case "rendering": return this.stepRendering(job, active);
        case "publishing": return this.stepPublishing(job, active);
        case "cleanup": return this.stepCleanup(job, active);
        default: return this.schedule();
      }
    } catch (err) {
      console.error("pump error", err?.stack || err);
      const active = await this.getActive();
      if (active) {
        const job = this.getJob(active.jobId);
        if (job && !TERMINAL_STATES.has(job.state)) {
          await this.failJob(job, { code: err.code || "internal_error", message: err.message || String(err), ...(err.log ? { log: err.log } : {}) }, active);
        } else {
          await this.setActive(null);
        }
      }
      return this.schedule();
    }
  }

  /** Snapshot id cached after first resolution (6h) — avoids an API call per job. */
  async snapshotId() {
    const meta = await this.getMeta();
    if (meta.snapshotId && Date.now() - (meta.snapshotAt || 0) < 6 * 3600 * 1000) return meta.snapshotId;
    const name = this.env.SNAPSHOT_ID || this.L.snapshotFallback;
    const id = await this.ib.resolveSnapshotId(name);
    await this.setMeta({ snapshotId: id, snapshotAt: Date.now(), snapshotName: name });
    return id;
  }

  async stepCreating(job, active) {
    try {
      const snapshotId = await this.snapshotId();
      job.runtime.snapshot = this.env.SNAPSHOT_ID || this.L.snapshotFallback;
      const { machineId } = await this.ib.createMachine({
        snapshotId,
        deleteAfterSeconds: Math.min(86400, Math.max(3600, (this.L.maxJobMinutes + 15) * 60)),
        metadata: { jobId: job.id, title: truncate(job.title, 60) },
        idempotencyKey: `${job.id}:${job.capacityRetries || 0}`,
      });
      job.machineId = machineId;
      job.state = "provisioning";
      this.putJob(job);
      await this.setActive({ jobId: job.id, state: "provisioning", since: active.since, machineId });
      return this.stepProvisioning(job, { jobId: job.id, state: "provisioning", since: active.since, machineId });
    } catch (err) {
      if (err instanceof InstaBoxError && (err.code === "no_capacity" || err.code === "kernel_unavailable" || err.code === "template_unavailable" || err.code === "rate_limited")) {
        job.capacityRetries = (job.capacityRetries || 0) + 1;
        job.worker = { stage: "machine", msg: `waiting for capacity (${job.capacityRetries})` };
        this.putJob(job);
        await this.setActive({ ...active, wait: "capacity-wait" });
        if (job.capacityRetries > MAX_CAPACITY_RETRIES) {
          return this.failJob(job, { code: "no_capacity", message: `InstaBox had no free capacity after ${MAX_CAPACITY_RETRIES} tries: ${err.message}` }, active);
        }
        return this.schedule();
      }
      if (err.code === "snapshot_not_found" || err.code === "missing_snapshot") await this.setMeta({ snapshotId: null });
      if (err instanceof InstaBoxError && err.code === "quota_exceeded") {
        // The free plan allows a single sandbox. The slot is usually held by the previous job's machine
        // while its deletion settles, or by a stale sandbox from an earlier session: wait with back-off
        // (deleting stale sandboxes once) instead of failing the job.
        job.capacityRetries = (job.capacityRetries || 0) + 1;
        if (!job.quotaCleanup) {
          job.quotaCleanup = true;
          let list = [];
          try { list = await this.ib.listMachines(); } catch { /* best effort */ }
          let freed = 0;
          for (const m of list) {
            if (!m || !m.id || m.id === active.machineId || m.state === "deleting") continue;
            try { await this.ib.deleteMachine(m.id); freed++; } catch { /* best effort */ }
          }
          if (freed) console.log(`freed ${freed} stale InstaBox sandbox for ${job.id}`);
        }
        job.worker = { stage: "machine", msg: `waiting for a free sandbox slot (${job.capacityRetries})` };
        this.putJob(job);
        await this.setActive({ ...active, wait: "capacity-wait" });
        if (job.capacityRetries > MAX_CAPACITY_RETRIES) {
          return this.failJob(job, { code: "quota_exceeded", message: `InstaBox still reports no free sandbox slot after ${MAX_CAPACITY_RETRIES} tries: ${err.message}` }, active);
        }
        return this.schedule(Math.min(20000, 3000 * job.capacityRetries));
      }
      return this.failJob(job, { code: err.code || "create_failed", message: err.message }, active);
    }
  }

  async stepProvisioning(job, active) {
    const mid = job.machineId;
    try {
      const m = await this.ib.getMachine(mid);
      if (["failed", "deleted", "error", "deleting"].includes(m.state)) throw new Error(`InstaBox machine entered state ${m.state}.`);
      if (!(m.state === "running" && m.runtime?.ready)) {
        if (Date.now() - active.since > PROVISION_MAX_MS) throw new Error("Machine did not become ready in 10 minutes.");
        return this.schedule();
      }
      try { await this.ib.activityLease(mid, job.id, LEASE_TTL_S); } catch { /* leases are best-effort */ }
      job.leaseAt = Date.now();
      const spec = await this.getSpec(job.id);
      if (!spec) throw new Error("Job spec is missing.");
      await this.ib.exec(mid, "mkdir -p /data/job/out /data/job/frames /data/renderkit", { timeoutSeconds: 30 });
      await this.ib.putFile(mid, "/data/job/payload.json", JSON.stringify({ jobId: job.id, spec }));
      if (!this.tarball) this.tarball = await buildRuntimeTarball(RUNTIME_FILES);
      await this.ib.putFile(mid, "/data/renderkit/rk-runtime.tgz", this.tarball.gz);
      const RK = `/data/renderkit/rk/${RUNTIME_HASH}`;
      job.stage = "runtime";
      this.putJob(job);
      await this.ib.exec(
        mid,
        [
          `set -e; RK=${RK}; mkdir -p "$RK"`,
          `tar -xzf /data/renderkit/rk-runtime.tgz -C "$RK"`,
          `cd "$RK"`,
          `rm -f node_modules; if [ -d /data/renderkit/worker/node_modules ]; then ln -s /data/renderkit/worker/node_modules node_modules; fi`,
          `node -e "import('playwright').then(()=>import('kokoro-js')).then(()=>process.exit(0)).catch(()=>process.exit(1))" || npm install --omit=dev --no-audit --no-fund --loglevel=error`,
        ].join(" && "),
        { timeoutSeconds: 600, cwd: "/data" }
      );
      job.runtime.hash = RUNTIME_HASH;
      job.runtime.version = RUNTIME_VERSION;
      const meta = await this.getMeta();
      const info = meta.runtimeInfo;
      if (!info || info.hash !== RUNTIME_HASH || Date.now() - (info.at || 0) > 6 * 3600 * 1000) {
        try {
          const pf = await this.ib.exec(mid, `bash ${RK}/run.sh preflight`, { timeoutSeconds: 300 });
          const parsed = parseTailingJson(pf.stdout) || { raw: truncate(pf.stdout, 3000), stderr: truncate(pf.stderr, 1500) };
          parsed.hash = RUNTIME_HASH;
          parsed.at = Date.now();
          parsed.snapshotName = job.runtime.snapshot;
          parsed.runtimeVersion = RUNTIME_VERSION;
          await this.setMeta({ runtimeInfo: parsed });
        } catch (err) {
          await this.setMeta({ runtimeInfo: { hash: RUNTIME_HASH, at: Date.now(), error: err.message } });
        }
      }
      await this.ib.exec(mid, `rm -f /data/job/exit /data/job/progress.json /data/job/stats.json; cd /data && setsid nohup bash ${RK}/run.sh ${job.type} /data/job/payload.json > /data/job/run.log 2>&1 < /dev/null &`, { timeoutSeconds: 30 });
      job.state = "rendering";
      job.stage = "machine";
      job.worker = { stage: "machine" };
      job.transientRetries = 0;
      this.putJob(job);
      await this.setActive({ jobId: job.id, state: "rendering", since: active.since, machineId: mid });
      return this.schedule();
    } catch (err) {
      if (machineVanished(err) && (job.machineLostRetries || 0) < 2) {
        job.machineLostRetries = (job.machineLostRetries || 0) + 1;
        job.machineId = null;
        job.state = "creating";
        job.stage = "machine";
        job.quotaCleanup = false;
        job.capacityRetries = 0;
        job.worker = { stage: "machine", msg: `render machine vanished; creating a new one (${job.machineLostRetries})` };
        this.putJob(job);
        await this.setActive({ jobId: job.id, state: "creating", since: Date.now(), machineId: null });
        return this.schedule(3000);
      }
      if (isTransient(err) && (job.transientRetries || 0) < MAX_TRANSIENT_RETRIES) {
        job.transientRetries = (job.transientRetries || 0) + 1;
        this.putJob(job);
        return this.schedule(5000);
      }
      return this.failJob(job, { code: err.code || "provision_failed", message: err.message || String(err) }, active);
    }
  }

  async stepRendering(job, active) {
    const mid = job.machineId;
    try {
      if (active.cancelled) return this.failJob(job, { code: "cancelled", message: "Cancelled by user." }, active);
      if (Date.now() - active.since > this.L.maxJobMinutes * 60 * 1000) {
        return this.failJob(job, { code: "timeout", message: `Job exceeded the ${this.L.maxJobMinutes}-minute machine budget. Reduce duration/resolution/fps or split a long video with render_film.`, timeout: true }, active);
      }
      if (Date.now() - (job.leaseAt || 0) > LEASE_REFRESH_MS) {
        try { await this.ib.activityLease(mid, job.id, LEASE_TTL_S); job.leaseAt = Date.now(); } catch { /* best effort */ }
      }
      const res = await this.ib.exec(mid, `P=/data/job/progress.json; E=/data/job/exit; [ -f "$P" ] && cat "$P"; echo; [ -f "$E" ] && echo "EXIT:$(cat "$E")" || echo "EXIT:"`, { timeoutSeconds: 45 });
      const lines = String(res.stdout || "").split("\n");
      let exitCode = null;
      for (const line of lines) {
        if (line.startsWith("EXIT:")) {
          const v = line.slice(5).trim();
          if (v !== "") exitCode = Number(v);
        }
      }
      const prog = parseTailingJson(lines.find((l) => l.trim().startsWith("{")) || "") || {};
      job.worker = { stage: prog.stage || job.worker?.stage || "frames", frame: prog.frame, totalFrames: prog.totalFrames, progress: prog.progress ?? job.worker?.progress ?? 0, msg: truncate(prog.msg || "", 200) };
      job.stage = job.worker.stage;
      if (exitCode === null) {
        this.putJob(job);
        return this.schedule();
      }
      if (!Number.isFinite(exitCode) || exitCode !== 0) {
        const log = await this.ib.exec(mid, "tail -c 6000 /data/job/run.log || true", { timeoutSeconds: 30 }).catch(() => ({ stdout: "" }));
        throw Object.assign(new Error(`Render worker exited with code ${exitCode}.`), { log: log.stdout, code: "render_failed" });
      }
      const stats = await this.ib.exec(mid, "cat /data/job/stats.json 2>/dev/null || echo '{}'", { timeoutSeconds: 30 });
      let parsed = {};
      try { parsed = JSON.parse(stats.stdout || "{}"); } catch { parsed = {}; }
      job.stats = pickStats(parsed);
      job.captions = Array.isArray(parsed.captions) ? parsed.captions.slice(0, 500) : [];
      job.outputExt = parsed.outputExt || (job.output === "mp3" ? "mp3" : job.output === "wav" ? "wav" : "mp4");
      job.state = "publishing";
      job.stage = "publish";
      this.putJob(job);
      await this.setActive({ ...active, state: "publishing" });
      return this.stepPublishing(job, { ...active, state: "publishing" });
    } catch (err) {
      if (machineVanished(err) && (job.machineLostRetries || 0) < 2) {
        job.machineLostRetries = (job.machineLostRetries || 0) + 1;
        job.vanishLog = [...(job.vanishLog || []), await machineSnapshot(this.ib, mid)];
        job.machineId = null;
        job.state = "creating";
        job.stage = "machine";
        job.quotaCleanup = false;
        job.capacityRetries = 0;
        job.worker = { stage: "machine", msg: `render machine vanished mid-render; starting over (${job.machineLostRetries})` };
        this.putJob(job);
        await this.setActive({ jobId: job.id, state: "creating", since: Date.now(), machineId: null });
        return this.schedule(3000);
      }
      if (isTransient(err) && (job.hostRetries || 0) < MAX_TRANSIENT_RETRIES) {
        job.hostRetries = (job.hostRetries || 0) + 1;
        this.putJob(job);
        return this.schedule(8000);
      }
      const detail = machineVanished(err) || err.code === "machine_not_running" ? await machineSnapshot(this.ib, mid) : undefined;
      return this.failJob(job, { code: err.code || "render_error", message: err.message, ...(err.log ? { log: err.log } : {}), ...(detail ? { detail } : {}) }, active);
    }
  }

  /**
   * Worker-side upload handshake. A Durable Object can send at most 100 MiB per request, so outputs above
   * directUploadMax() are handed to the Worker: takePublish() leases the pending job (so two pumps never
   * upload the same file), publishResult() records the outcome. maxBytes/leaseMs bound opportunistic callers
   * (request-path waitUntil: small files only, short lease); the cron passes unbounded values.
   */
  async takePublish(args = {}) {
    // JSON turns Infinity into null: coerce both bounds.
    const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
    const maxBytes = num(args.maxBytes, Infinity);
    const leaseMs = num(args.leaseMs, 12 * 60_000);
    const active = await this.getActive();
    if (!active) return null;
    const job = this.getJob(active.jobId);
    const h = job?.publishHandoff;
    if (!job || job.state !== "publishing" || !h || job.published || h.done) return null;
    if (args.jobId && args.jobId !== job.id) return null;
    if (h.selfPending && !args.self) return null; // the Durable Object is driving this upload itself
    if (h.size > maxBytes || Date.now() < h.leaseUntil) return null;
    if (args.self) delete h.selfPending;
    h.leaseUntil = Date.now() + leaseMs;
    h.pickedUp = h.pickedUp || Date.now();
    this.putJob(job);
    const ext = job.outputExt || "mp4";
    return { jobId: job.id, machineId: job.machineId, ext, path: `/data/job/out/out.${ext}`, size: h.size, releaseTag: this.L.releaseTag, contentType: OUT_CONTENT[ext] || "application/octet-stream" };
  }

  async publishResult({ id, ok, asset, error }) {
    const job = this.getJob(id);
    const h = job?.publishHandoff;
    if (!job || !h) return { ok: false, reason: "no_handoff" };
    const active = await this.getActive();
    h.leaseUntil = 0;
    if (ok && asset?.browser_download_url) {
      h.done = true;
      h.videoUrl = asset.browser_download_url;
      this.putJob(job);
      await this.schedule(500);
      return { ok: true };
    }
    h.attempts++;
    h.lastError = truncate(String(error || "upload failed"), 200);
    h.since = Date.now();
    this.putJob(job);
    console.error(`job ${job.id} worker upload failed (attempt ${h.attempts}): ${h.lastError}`);
    if (h.attempts >= 4) return this.failJob(job, { code: "publish_failed", message: `Uploading the ${Math.round(h.size / 1048576)} MB output failed ${h.attempts} times: ${h.lastError}` }, active);
    await this.schedule(5000);
    return { ok: false };
  }

  /** Files above this size are uploaded by the Worker (Durable Objects can send at most 100 MiB per request). */
  directUploadMax() {
    const n = Number(this.env.MAX_DIRECT_UPLOAD_BYTES);
    return Number.isFinite(n) && n > 0 ? n : 95 * 1024 * 1024;
  }

  async stepPublishing(job, active) {
    const mid = job.machineId;
    try {
      const gh = this.gh;
      if (!job.published) {
        const ext = job.outputExt || "mp4";
        const size = Number(String((await this.ib.exec(mid, `stat -c%s /data/job/out/out.${ext} 2>/dev/null || echo 0`, { timeoutSeconds: 20 })).stdout || "").trim()) || 0;
        if (size < 1000) throw Object.assign(new Error(`Rendered file is missing or too small (${size} bytes).`), { code: "output_missing" });
        if (job.publishHandoff?.done) {
          job.published = true;
          job.publishedVia = "worker";
          job.publishedBytes = job.publishHandoff.size;
          job.videoUrl = job.publishHandoff.videoUrl;
          job.publishHandoff = null;
          this.putJob(job);
        } else if (size > this.directUploadMax()) {
          // Large outputs cannot leave a Durable Object (100 MiB per request): the Worker uploads them from
          // its own request context. It is invoked through the self service binding (SELF) and runs the
          // machine → GitHub pipe; without the binding the upload waits for a pickup (takePublish: cron/pumps).
          if (!job.publishHandoff) job.publishHandoff = { since: Date.now(), size, attempts: 0, leaseUntil: 0, lastError: null, selfPending: false };
          if (this.env.SELF && Date.now() >= job.publishHandoff.leaseUntil && !job.publishHandoff.selfPending) {
            const h = job.publishHandoff;
            h.selfPending = true; // only the Worker call we are about to make may take this job (takePublish self)
            h.attempts++;
            job.worker = { stage: "publish", msg: `uploading ${(size / 1048576).toFixed(0)} MB through the Worker (attempt ${h.attempts})` };
            this.putJob(job);
            let outcome = { ok: false, error: "no answer from the Worker" };
            try {
              const res = await this.env.SELF.fetch("https://renderkit.internal/api/publish", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jobId: job.id }) });
              outcome = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
            } catch (err) {
              outcome = { ok: false, error: `self binding: ${err?.message || err}` };
            }
            // The Worker answered through takePublish/publishResult: re-read, they own the latest state.
            job = this.getJob(job.id) || job;
            if (job.publishHandoff) job.publishHandoff.selfPending = false;
            if (TERMINAL_STATES.has(job.state)) return; // publishResult already failed it
            const done = job.publishHandoff?.done;
            if (!done) {
              job.publishHandoff.leaseUntil = 0;
              job.publishHandoff.since = Date.now();
              job.publishHandoff.lastError = truncate(String(outcome.error || "upload failed"), 200);
              console.error(`job ${job.id} worker upload failed (attempt ${job.publishHandoff.attempts}): ${job.publishHandoff.lastError}`);
              this.putJob(job);
              if (job.publishHandoff.attempts >= 4) throw Object.assign(new Error(`Uploading the ${(size / 1048576).toFixed(0)} MB output failed ${job.publishHandoff.attempts} times: ${job.publishHandoff.lastError}`), { code: "publish_failed" });
              return this.schedule(4000 * job.publishHandoff.attempts);
            }
            return this.schedule(100);
          }
          const h = job.publishHandoff;
          const idle = Date.now() >= h.leaseUntil;
          if (idle && Date.now() - h.since > PUBLISH_HANDOFF_MAX_MS) throw Object.assign(new Error(`Large output (${(size / 1048576).toFixed(0)} MB) was not uploaded within ${Math.round(PUBLISH_HANDOFF_MAX_MS / 60000)} minutes: ${h.lastError || "no Worker pickup"}`), { code: "publish_timeout" });
          job.worker = { stage: "publish", msg: `uploading ${(size / 1048576).toFixed(0)} MB through the Worker${idle ? " (waiting for a pickup)" : " (in progress)"}${h.lastError ? ` — ${truncate(h.lastError, 80)}` : ""}` };
          this.putJob(job);
          return this.schedule(15000);
        } else {
          const release = await gh.ensureRenderRelease(this.L.releaseTag);
          // Large files: ranged chunks from the machine, pumped through a FixedLengthStream so the upload to
          // GitHub carries an exact Content-Length (GitHub rejects chunked upload bodies). The factory lets a
          // retried upload start over with a fresh stream.
          const bigThreshold = Number(this.env.BIG_ASSET_BYTES) || 16 * 1024 * 1024; // test knob
          const big = size > bigThreshold && typeof FixedLengthStream !== "undefined";
          let pumps = [];
          const bodyFactory = () => {
            const { readable, writable } = new FixedLengthStream(size);
            pumps.push(pumpRanges(this.ib.fileStreamRanged(mid, `/data/job/out/out.${ext}`, size), writable));
            return readable;
          };
          const body = big ? bodyFactory : (await this.ib.fileStream(mid, `/data/job/out/out.${ext}`)).body;
          const asset = await gh.uploadAsset(release, `${job.id}.${ext}`, big ? bodyFactory : body, OUT_CONTENT[ext] || "application/octet-stream", size);
          if (big) {
            const results = await Promise.allSettled(pumps);
            const failed = results.find((r) => r.status === "rejected");
            if (failed) throw Object.assign(new Error(`Asset stream failed: ${failed.reason?.message || failed.reason}`), { code: "publish_stream_failed" });
          }
          job.published = true;
          job.publishedVia = big ? "do-ranged" : "do";
          job.publishedBytes = size;
          job.videoUrl = asset.browser_download_url;
          job.releaseUrl = release.html_url;
          this.putJob(job);
        }
      }
      if (!job.result) {
        const release = await gh.ensureRenderRelease(this.L.releaseTag);
        const ext = job.outputExt || "mp4";
        let posterUrl = job.posterUrl || null;
        if (ext === "mp4" && !posterUrl) {
          const psize = Number(String((await this.ib.exec(mid, `stat -c%s /data/job/out/poster.jpg 2>/dev/null || echo 0`, { timeoutSeconds: 20 })).stdout || "").trim()) || 0;
          if (psize > 500) {
            const pstream = await this.ib.fileStream(mid, "/data/job/out/poster.jpg");
            posterUrl = (await gh.uploadAsset(release, `${job.id}.jpg`, pstream.body, "image/jpeg", psize).catch(() => null))?.browser_download_url || null;
          }
        }
        job.posterUrl = posterUrl;
        job.result = {
          videoUrl: job.videoUrl,
          posterUrl,
          bytes: job.publishedBytes || 0,
          durationSec: job.stats?.durationSec || job.duration,
          releaseUrl: job.releaseUrl || release.html_url,
          galleryUrl: this.galleryUrl(),
          ...(ext !== "mp4" ? { audioUrl: job.videoUrl } : {}),
          ...(job.captions?.length ? { captions: job.captions } : {}),
        };
        this.putJob(job);
      }
      if (!job.manifestDone) {
        if (job.type === JOB_TYPE.RENDER) {
          const cur = await gh.readTextFile("docs/videos.json");
          let list;
          try { list = JSON.parse(cur.text || "[]"); } catch { list = []; }
          if (!Array.isArray(list)) list = [];
          list.unshift(manifestEntry(job, this.getSpec(job.id)));
          await gh.commitTextFile("docs/videos.json", JSON.stringify(list.slice(0, GALLERY_KEEP), null, 2) + "\n", `feat(gallery): publish ${job.id}`);
        }
        job.manifestDone = true;
        this.putJob(job);
      }
      job.state = "cleanup";
      this.putJob(job);
      await this.setActive({ ...active, state: "cleanup" });
      return this.stepCleanup(job, { ...active, state: "cleanup" });
    } catch (err) {
      const networkish = !err.status || isTransient(err) || /network connection|fetch failed|econn|timed? ?out|unreachable|network_error/i.test(err.message || "");
      if ((networkish || err.status === 409 || err.status === 429 || err.status >= 500) && (job.pubRetries || 0) < 6) {
        job.pubRetries = (job.pubRetries || 0) + 1;
        job.worker = { stage: "publish", msg: `publishing retry ${job.pubRetries}: ${truncate(err.message, 100)}` };
        this.putJob(job);
        return this.schedule(4000 * job.pubRetries);
      }
      return this.failJob(job, { code: err.code || "publish_failed", message: err.message }, active);
    }
  }

  async stepCleanup(job, active) {
    await this.deleteMachine(job.machineId);
    job.machineId = null;
    job.state = "done";
    job.stage = null;
    job.finishedAt = nowIso();
    await this.chargeBudget(job);
    job.elapsedSec = Math.round((Date.now() - Date.parse(job.startedAt || job.createdAt)) / 1000);
    this.putJob(job);
    await this.setActive(null);
    await this.ctx.storage.delete("lastStepAt");
    await this.recordThroughput(job);
    await this.onChapterDone(job);
    await this.cleanupPendingMachines();
    return this.schedule(500);
  }

  async failJob(job, error, active, alreadyMarked = false) {
    const code = error.code || "failed";
    if (!alreadyMarked) {
      job.state = code === "timeout" ? "timeout" : code === "cancelled" ? "cancelled" : "failed";
      job.error = { code, message: truncate(error.message || "Job failed.", 1200), ...(error.log ? { log: truncate(String(error.log), 6000) } : {}), ...(error.detail ? { detail: error.detail } : {}), ...(job.vanishLog ? { vanishLog: job.vanishLog } : {}) };
      job.finishedAt = nowIso();
      job.stage = null;
    }
    if (job.startedAt) await this.chargeBudget(job);
    this.putJob(job);
    if (job.machineId) {
      await this.deleteMachine(job.machineId);
      job.machineId = null;
      this.putJob(job);
    }
    if (active) await this.setActive(null);
    await this.ctx.storage.delete("lastStepAt");
    await this.onChapterTerminal(job);
    await this.schedule(500);
    if (!alreadyMarked) console.error(`job ${job.id} ${job.state}: ${job.error.message}`);
  }

  async deleteMachine(mid) {
    if (!mid) return;
    try {
      await this.ib.deleteMachine(mid);
      const meta = await this.getMeta();
      if ((meta.pendingCleanup || []).length) await this.setMeta({ pendingCleanup: (meta.pendingCleanup || []).filter((x) => x !== mid) });
    } catch (err) {
      if (err.status === 404 || err.code === "not_found") return;
      // Never block the queue on cleanup: remember the machine and retry on every pump (and via cron).
      const meta = await this.getMeta();
      const pending = [...new Set([...(meta.pendingCleanup || []), mid])].slice(0, 50);
      await this.setMeta({ pendingCleanup: pending });
    }
  }

  async cleanupPendingMachines() {
    const meta = await this.getMeta();
    const pending = meta.pendingCleanup || [];
    if (!pending.length) return;
    const left = [];
    for (const mid of pending) {
      try {
        await this.ib.deleteMachine(mid);
      } catch (err) {
        if (!(err.status === 404 || err.code === "not_found")) left.push(mid);
      }
    }
    await this.setMeta({ pendingCleanup: left });
  }

  async chargeBudget(job) {
    const secs = Math.max(0, (Date.now() - Date.parse(job.startedAt || job.createdAt)) / 1000);
    const daily = await this.daily();
    job.machineSeconds = Math.round(secs);
    await this.ctx.storage.put("meta", { ...(await this.getMeta()), daily: { ...daily, minutes: (daily.minutes || 0) + secs / 60 } });
  }

  /** Calibrate the cost model from real renders: k (ms per pixel per unit cost), overhead excluded. */
  async recordThroughput(job) {
    const s = job.stats;
    if (!s || !s.pix || !s.msPerFrame || !s.pages || job.type !== JOB_TYPE.RENDER) return;
    if (Number(s.frames) < 240) return; // short clips are dominated by browser start-up, not pixels
    const cost = Number(s.cost) || 1;
    const parallel = 1 + (Number(s.pages) - 1) * 0.72;
    const perPageMs = Number(s.msPerFrame) * parallel;
    const k = Math.max(0, perPageMs - 11) / (Number(s.pix) * cost);
    if (!Number.isFinite(k) || k <= 0) return;
    const meta = await this.getMeta();
    const t = meta.throughput || { samples: 0, k: 2.7e-5 };
    const samples = t.samples + 1;
    const next = { samples, k: t.k * 0.7 + Math.min(5.4e-4, k) * 0.3 };
    await this.setMeta({ throughput: next });
  }

  // ---------------------------------------------------------------- films glue
  galleryUrl() {
    if (this.env.GALLERY_BASE_URL) return String(this.env.GALLERY_BASE_URL);
    const { owner, name } = this.gh.repoParts();
    return `https://${owner}.github.io/${name}/`;
  }

  async onChapterDone(job) {
    if (!job.filmId) return;
    const film = this.getFilm(job.filmId);
    if (!film) return;
    if (job.type === JOB_TYPE.STITCH) {
      film.state = job.result?.videoUrl ? "done" : "failed";
      film.finishedAt = nowIso();
      film.result = job.result?.videoUrl ? { videoUrl: job.result.videoUrl, posterUrl: job.result.posterUrl || null, bytes: job.result.bytes || 0, releaseUrl: job.result.releaseUrl || null, galleryUrl: this.galleryUrl() } : null;
      if (job.result?.videoUrl) film.duration = job.stats?.durationSec || film.duration;
      this.putFilm(film);
      if (film.state === "done") {
        const cur = await this.gh.readTextFile("docs/films.json");
        let list;
        try { list = JSON.parse(cur.text || "[]"); } catch { list = []; }
        list = [manifestFilm(film), ...(Array.isArray(list) ? list.filter((f) => f.id !== film.id) : [])];
        await this.gh.commitTextFile("docs/films.json", JSON.stringify(list.slice(0, 200), null, 2) + "\n", `feat(gallery): publish film ${film.id}`);
      }
      return;
    }
    const idx = film.chapterJobs.findIndex((c) => c.id === job.id);
    if (idx >= 0) film.chapterJobs[idx] = { ...film.chapterJobs[idx], state: "done", progress: 100, videoUrl: job.result?.videoUrl || null, posterUrl: job.result?.posterUrl || null };
    const segIdx = film.segments.findIndex((s) => s.jobId === job.id);
    const ch = film.chapters.find((c) => c.jobId === job.id);
    if (ch && job.result) {
      ch.videoUrl = job.result.videoUrl;
      ch.posterUrl = job.result.posterUrl || null;
      ch.duration = job.stats?.durationSec || ch.duration;
      ch.width = job.stats?.width || ch.width;
      ch.height = job.stats?.height || ch.height;
    }
    if (segIdx >= 0 && job.result) {
      film.segments[segIdx].videoUrl = job.result.videoUrl;
      film.segments[segIdx].posterUrl = job.result.posterUrl || null;
      film.segments[segIdx].duration = job.stats?.durationSec || film.segments[segIdx].duration;
    }
    const pending = film.chapterJobs.some((c) => !TERMINAL_STATES.has(c.state));
    if (!pending) return this.startStitch(film);
    this.putFilm(film);
  }

  /**
   * Every chapter is finished (or the film only references clips): resolve each segment to a
   * playable URL, lay out the chapter timeline and queue the stitch job. Any dead segment fails
   * the film here, with the reason in error.detail.
   */
  async startStitch(film) {
    this.localEmulator = localEmulator(this.env);
    const resolved = [];
    for (let i = 0; i < film.segments.length; i++) {
      const seg = film.segments[i];
      const src = seg.jobId ? this.getJob(seg.jobId) : null;
      const url = seg.kind === "clip" ? seg.videoUrl || src?.result?.videoUrl || null : src?.result?.videoUrl || null;
      if (!url || (seg.kind === "clip" && !allowedClipUrl(url, this.localEmulator))) {
        const fail = (code, msg) => ({ code, message: msg, detail: { segment: i + 1, kind: seg.kind, jobId: seg.jobId || null, videoUrl: seg.videoUrl || null, jobState: src?.state || null, jobHasVideo: !!src?.result?.videoUrl, urlTried: url || null, jobError: src?.error?.code || null } });
        film.state = "failed";
        film.error =
          seg.kind === "clip"
            ? fail("clip_unavailable", `Segment ${i + 1} (${seg.name || "clip"}): no usable video. Clips must reference a finished RenderKit job (jobId) or an https URL on github.com / githubusercontent.com / github.io / workers.dev.`)
            : fail("chapter_missing", `Chapter ${i + 1} has no rendered video.`);
        film.finishedAt = nowIso();
        this.putFilm(film);
        return;
      }
      const posterUrl = seg.kind === "clip" ? seg.posterUrl || src?.result?.posterUrl || null : src.result.posterUrl || null;
      const duration = seg.kind === "clip" ? seg.duration || src?.stats?.durationSec || src?.duration || null : src.stats?.durationSec || seg.duration;
      resolved.push({ url, posterUrl, title: seg.name || src?.title || `Segment ${i + 1}`, duration, width: src?.width || null, height: src?.height || null, fps: src?.fps || null, specFps: src ? this.getSpec(src.id)?.fps : null });
    }
    let t = 0;
    film.chapters = film.chapters.map((c, i) => {
      const r = resolved[Math.min(i, resolved.length - 1)] || {};
      const fade = i > 0 && film.transition.type !== "cut" ? film.transition.duration : 0;
      const start = Math.max(0, t - fade);
      t = start + (c.duration || r.duration || 0);
      return { ...c, videoUrl: r.url || c.videoUrl || null, posterUrl: r.posterUrl || c.posterUrl || null, start: Math.round(start * 100) / 100, end: Math.round(t * 1000) / 1000, ...(r.width ? { width: r.width } : {}), ...(r.height ? { height: r.height } : {}) };
    });
    film.segments = film.segments.map((seg, i) => ({ ...seg, videoUrl: resolved[i].url, posterUrl: resolved[i].posterUrl, duration: resolved[i].duration || seg.duration }));
    const total = Math.round(t * 100) / 100;
    film.duration = total;
    const first = resolved.find((r) => r.specFps) || resolved.find((r) => r.fps) || null;
    const width = resolved.find((r) => r.width)?.width || null;
    const height = resolved.find((r) => r.height)?.height || null;
    const stitchSpec = {
      title: film.title, transition: film.transition,
      segments: resolved.map(({ url, posterUrl, title, duration }) => ({ url, posterUrl, title, duration })),
      aspect: film.aspect, fps: first?.specFps || first?.fps || null, width, height,
    };
    const stitch = this.newJob(
      { title: film.title, concept: film.concept, duration: total, aspect: film.aspect, quality: film.quality, scene: { id: null }, output: "mp4" },
      { type: JOB_TYPE.STITCH, filmId: film.id, warnings: film.warnings || [], estimate: film.estimate || null }
    );
    stitch.outputExt = "mp4";
    stitch.fps = stitchSpec.fps;
    stitch.width = width;
    stitch.height = height;
    this.sql.exec("INSERT INTO specs (id, created, json) VALUES (?, ?, ?)", stitch.id, Date.now(), JSON.stringify(sortKeys(stitchSpec)));
    this.putJob(stitch);
    const queue = await this.getQueue();
    queue.push(stitch.id);
    await this.ctx.storage.put("queue", queue);
    film.stitchJobId = stitch.id;
    film.state = "stitching";
    this.putFilm(film);
  }

  async onChapterTerminal(job) {
    if (!job.filmId || job.state === "done") return;
    const film = this.getFilm(job.filmId);
    if (!film) return;
    if (job.type === JOB_TYPE.STITCH) {
      film.state = "failed";
      film.error = job.error || { code: "stitch_failed", message: "Stitch job ended without a result." };
      film.finishedAt = nowIso();
      this.putFilm(film);
      return;
    }
    const idx = film.chapterJobs.findIndex((c) => c.id === job.id);
    // Transient farm errors (quota, capacity, provisioning) requeue the chapter instead of failing the film.
    const TRANSIENT = new Set(["quota_exceeded", "no_capacity", "create_failed", "provision_failed", "provision_timeout", "machine_lost", "runtime_upload_failed", "network_error", "publish_failed", "output_missing", "not_found", "machine_not_running"]);
    if (job.state === "failed" && film.state !== "failed" && TRANSIENT.has(job.error?.code) && (job.filmRetries || 0) < 2) {
      const why = job.error?.code || "a transient error";
      job.filmRetries = (job.filmRetries || 0) + 1;
      job.state = "queued";
      job.error = null;
      job.finishedAt = null;
      job.machineId = null;
      job.stage = "queued";
      job.worker = { stage: "machine", msg: `retrying chapter after ${why} (${job.filmRetries})` };
      job.capacityRetries = 0;
      job.quotaCleanup = false;
      this.putJob(job);
      const q = await this.getQueue();
      q.unshift(job.id);
      await this.ctx.storage.put("queue", q);
      if (idx >= 0) film.chapterJobs[idx] = { ...film.chapterJobs[idx], state: "queued", progress: 1, error: null };
      this.putFilm(film);
      await this.schedule(1500);
      return;
    }
    if (idx >= 0) film.chapterJobs[idx] = { ...film.chapterJobs[idx], state: job.state, progress: 0, error: job.error || null };
    if (film.state !== "failed") {
      film.state = "failed";
      film.error = { code: "chapter_failed", message: `Chapter "${job.title}" ${job.state}: ${job.error?.message || ""}`.trim() };
      film.finishedAt = nowIso();
    }
    const queue = await this.getQueue();
    let changed = false;
    for (const c of film.chapterJobs) {
      if (TERMINAL_STATES.has(c.state)) continue;
      const qi = queue.indexOf(c.id);
      if (qi < 0) continue;
      queue.splice(qi, 1);
      changed = true;
      const other = this.getJob(c.id);
      if (other) {
        other.state = "cancelled";
        other.error = { code: "cancelled", message: "Cancelled: a sibling chapter failed." };
        other.finishedAt = nowIso();
        this.putJob(other);
      }
      c.state = "cancelled";
    }
    if (changed) await this.ctx.storage.put("queue", queue);
    this.putFilm(film);
  }
}

