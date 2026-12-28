/**
 * Unit tests for edge/lib/tools.js — callTool() against a fake queue RPC (ctx.call) covering every
 * MCP tool: render_video, render_film, render_audio, get_job, wait_for_job, cancel_job, retry_job,
 * list_jobs, list_gallery, get_capabilities, get_manual, estimate_render.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { TOOLS, callTool, toolResult, errorResult } from "../../edge/lib/tools.js";
import { limits } from "../../edge/lib/config.js";
import { MANUAL_SECTIONS } from "../../edge/lib/manual.js";
import { SCENE_IDS } from "../../worker/lib/scene_index.js";
import { SFX_GROUPS, SFX_TYPES } from "../../worker/lib/sfx_catalog.js";
import { MUSIC_STYLE_IDS } from "../../worker/lib/music_styles.js";

const TOOL_NAMES = ["render_video", "render_film", "render_audio", "get_job", "wait_for_job", "cancel_job", "retry_job", "list_jobs", "list_gallery", "get_capabilities", "get_manual", "estimate_render"];

/** A fake control plane: ctx.call(op, args) → { ok, data } | { ok: false, error } like the DO RPC. */
function fakeControl(opts = {}) {
  const jobs = opts.jobs || {};
  const films = opts.films || {};
  const gallery = opts.gallery || { videos: [{ id: "v1" }, { id: "v2" }], films: [{ id: "f1" }] };
  const meta = opts.meta || { active: "job_1", queued: 2, daily: { minutes: 1.5, max: 150, jobs: 3 }, runtimeInfo: { chrome: { version: "159" } }, throughput: { samples: 2, k: 3e-5 }, snapshotName: "renderkit-v1", bundleHash: "abc123" };
  const calls = [];
  let seq = 0;
  const call = async (op, args = {}) => {
    calls.push({ op, args });
    switch (op) {
      case "meta": return { ok: true, data: meta };
      case "submit": {
        if (opts.submitError) return { ok: false, error: { code: opts.submitError, message: "nope", status: 429 } };
        const id = `job_${String(++seq).padStart(2, "0")}`;
        jobs[id] = { id, state: "queued", warnings: args.warnings, stage: null, progress: 1 };
        return { ok: true, data: { job: jobs[id], replay: false, warnings: args.warnings } };
      }
      case "submitFilm": {
        const id = `film_${++seq}`;
        films[id] = { id, state: "rendering", chapterJobs: [{ id: "job_91" }, { id: "job_92" }], warnings: args.warnings };
        return { ok: true, data: { film: films[id], replay: false, warnings: args.warnings } };
      }
      case "status": return { ok: true, data: { job: jobs[args.id] || null } };
      case "getFilm": return { ok: true, data: films[args.id] || null };
      case "list": return { ok: true, data: { jobs: Object.values(jobs) } };
      case "gallery": return { ok: true, data: gallery };
      case "cancel": return { ok: true, data: { job: jobs[args.id] ? { ...jobs[args.id], state: "cancelled" } : null } };
      case "retry": {
        const j = jobs[args.id];
        if (!j) return { ok: true, data: { job: null, error: { code: "spec_missing", message: "no spec" } } };
        return { ok: true, data: { job: { ...j, state: "queued" }, replay: false, retried: args.id, error: j.state === "done" ? { code: "not_retryable", message: "Only failed or timed-out jobs can be retried." } : null } };
      }
      case "sessionAdd": return { ok: true, data: [args.jobId] };
      default: return { ok: false, error: { code: "unknown_op", message: `Unknown queue op ${op}` } };
    }
  };
  const ctx = {
    env: {},
    origin: "https://rk.test",
    live: { studioUrl: "https://rk.test/", galleryUrl: "https://fafa433224.github.io/renderkit/" },
    limitsObj: limits({}),
    call,
    client: { agent: "unit-test" },
    digest: "digest",
    idempotencyKey: "idem-1",
    sessionId: opts.sessionId,
    throughputK: opts.throughputK,
    waitJob: opts.waitJob || (async (id) => jobs[id] || { id, state: "missing" }),
  };
  return { ctx, calls, jobs, films, gallery, meta, ops: (op) => calls.filter((c) => c.op === op) };
}

const TINY = { scene: "bokeh", duration: 3, width: 640, height: 360, fps: 15, quality: "draft" };

describe("TOOLS registry", () => {
  test("defines the twelve tools with unique names and valid schemas", () => {
    assert.deepEqual(TOOLS.map((t) => t.name), TOOL_NAMES);
    for (const t of TOOLS) {
      assert.equal(typeof t.description, "string");
      assert.ok(t.description.length > 20, `${t.name} has a description`);
      assert.equal(t.inputSchema.type, "object");
      assert.ok(Array.isArray(t.inputSchema.required || []) || t.inputSchema.required === undefined);
      const ann = t.annotations;
      for (const k of ["destructiveHint", "idempotentHint", "openWorldHint", "readOnlyHint"]) assert.equal(typeof ann[k], "boolean", `${t.name}.${k} is a boolean`);
      assert.ok(ann.title === undefined || typeof ann.title === "string", `${t.name} annotation title`);
      assert.equal(typeof t.title, "string");
    }
    assert.ok(TOOLS.find((t) => t.name === "get_job").annotations.readOnlyHint);
    assert.equal(TOOLS.find((t) => t.name === "cancel_job").annotations.destructiveHint, true);
    assert.ok(TOOLS.find((t) => t.name === "get_job").outputSchema, "read tools document their output schema");
  });

  test("toolResult / errorResult shapes", () => {
    const r = toolResult({ a: 1, s: "x" });
    assert.deepEqual(r.content, [{ type: "text", text: '{\n "a": 1,\n "s": "x"\n}' }]);
    assert.deepEqual(r.structuredContent, { a: 1, s: "x" });
    assert.equal(r.isError, false);
    const e = errorResult("bad", "message", { field: "x" });
    assert.equal(e.isError, true);
    assert.deepEqual(e.structuredContent, { error: { code: "bad", message: "message", field: "x" } });
    assert.equal(toolResult("plain text").content[0].text, "plain text");
  });

  test("unknown tool → JSON-RPC -32601, no queue call", async () => {
    const f = fakeControl();
    const out = await callTool("nope", {}, f.ctx);
    assert.equal(out.jsonrpcError.code, -32601);
    assert.match(out.jsonrpcError.message, /Unknown tool "nope"/);
    assert.equal(f.calls.length, 0);
  });
});

describe("read-only tools", () => {
  test("get_capabilities: full catalog and narrowed sections", async () => {
    const f = fakeControl();
    const all = (await callTool("get_capabilities", {}, f.ctx)).structuredContent;
    assert.equal(all.version, "2.0.0");
    assert.deepEqual(Object.keys(all.scenes), [...SCENE_IDS]);
    assert.deepEqual(Object.keys(all.sfx), [...SFX_TYPES]);
    assert.deepEqual(Object.keys(all.musicStyles), [...MUSIC_STYLE_IDS]);
    assert.ok(all.voices.length >= 12);
    assert.ok(Array.isArray(all.palettes) && all.palettes.includes("ember"));
    assert.ok(all.drumPatterns && all.drumPatterns.kick);
    assert.deepEqual(all.instruments.bass, ["none", "auto", "sub", "reese", "acid", "pluck"]);
    assert.equal(all.limits.maxClipSeconds, 120);
    assert.equal(all.queue.dailyMachineMinutesUsed, 1.5);
    assert.equal(all.queue.jobsToday, 3);
    assert.equal(all.runtime.bundleHash, "abc123");
    assert.equal(all.runtime.snapshot, "renderkit-v1");
    assert.equal(all.runtime.toolchain.chrome.version, "159");
    assert.equal(all.runtime.throughput.k, 3e-5);
    assert.deepEqual(Object.keys(all.groups), Object.keys(SFX_GROUPS), "SFX group names are published");
    for (const type of SFX_TYPES) assert.ok(SFX_GROUPS[all.sfx[type].group], `${type} has a known group`);
    for (const [sec, has, lacks] of [["scenes", ["scenes", "commonSceneParams", "palettes"], ["sfx", "limits"]], ["sfx", ["sfx"], ["scenes", "musicStyles"]], ["music", ["musicStyles", "drumPatterns", "modes", "voices", "instruments"], ["scenes", "sfx"]], ["limits", ["limits", "queue"], ["scenes"]], ["runtime", ["runtime"], ["scenes", "limits"]]]) {
      const r = (await callTool("get_capabilities", { section: sec }, f.ctx)).structuredContent;
      for (const k of has) assert.ok(k in r, `${sec} has ${k}`);
      for (const k of lacks) assert.ok(!(k in r), `${sec} lacks ${k}`);
    }
    assert.equal(f.ops("meta").length, 6, "one meta call per invocation");
  });

  test("get_manual returns every section and rejects unknown sections", async () => {
    const f = fakeControl();
    for (const section of MANUAL_SECTIONS) {
      const r = (await callTool("get_manual", { section }, f.ctx)).structuredContent;
      assert.equal(r.section, section);
      assert.ok(r.text.length > 50, `${section} is non-empty`);
      if (section !== "all") assert.ok(r.text.length < 60000, `${section} is a slice`);
    }
    const spec = (await callTool("get_manual", { section: "spec" }, f.ctx)).structuredContent.text;
    assert.match(spec, /RENDER SPEC/);
    const start = (await callTool("get_manual", { section: "start" }, f.ctx)).structuredContent.text;
    assert.match(start, /https:\/\/rk\.test/, "the start section carries the live origin");
    assert.match((await callTool("get_manual", { section: "api" }, f.ctx)).structuredContent.text, /\/mcp/);
    const sfx = (await callTool("get_manual", { section: "sfx" }, f.ctx)).structuredContent.text;
    assert.match(sfx, /SFX CATALOG DETAIL/);
    const bad = await callTool("get_manual", { section: "nope" }, f.ctx);
    assert.equal(bad.isError, true);
    assert.equal(bad.structuredContent.error.code, "invalid_field");
    const dflt = (await callTool("get_manual", {}, f.ctx)).structuredContent;
    assert.equal(dflt.section, "all");
    assert.equal(f.calls.length, 0, "manual is served without the queue");
  });

  test("estimate_render: valid, invalid, missing spec, calibrated throughput", async () => {
    const f = fakeControl();
    const ok = (await callTool("estimate_render", { spec: TINY }, f.ctx)).structuredContent;
    assert.equal(ok.valid, true);
    assert.equal(ok.estimate.frames, 45);
    assert.equal(ok.normalizedSpec.scene.id, "bokeh");
    assert.ok(Array.isArray(ok.warnings));
    const bad = await callTool("estimate_render", { spec: { scene: "nope" } }, f.ctx);
    assert.equal(bad.isError, true);
    assert.equal(bad.structuredContent.valid, false);
    assert.equal(bad.structuredContent.error.code, "unknown_scene");
    assert.ok("hint" in bad.structuredContent.error, "validation errors carry a hint slot");
    const missing = (await callTool("estimate_render", {}, f.ctx)).structuredContent.error.code;
    assert.equal(missing, "missing_field");
    const over = (await callTool("estimate_render", { spec: { scene: "glsl", shader: "#version 300 es", duration: 120, fps: 60, width: 1920, height: 1080, quality: "high" } }, f.ctx)).structuredContent;
    assert.equal(over.valid, false);
    assert.equal(over.error.code, "render_budget_exceeded");
    assert.ok(over.estimate && over.maxDurationSeconds > 0, "budget errors carry the estimate");
    const g = fakeControl({ throughputK: 5.4e-4 });
    const slow = (await callTool("estimate_render", { spec: TINY }, g.ctx)).structuredContent.estimate;
    assert.ok(slow.msPerFrame > ok.estimate.msPerFrame, "measured throughput k feeds the estimate");
    assert.equal(f.calls.length, 0, "estimates never touch the queue");
  });

  test("get_job / wait_for_job", async () => {
    const f = fakeControl({ jobs: { job_a: { id: "job_a", state: "done" }, job_b: { id: "job_b", state: "rendering" } } });
    const many = (await callTool("get_job", { ids: ["job_a", "job_b", "ghost"] }, f.ctx)).structuredContent;
    assert.deepEqual(many.jobs.map((j) => j.state), ["done", "rendering", "missing"]);
    const one = (await callTool("get_job", { id: "job_a" }, f.ctx)).structuredContent;
    assert.equal(one.jobs[0].id, "job_a");
    for (const args of [{}, { ids: [] }, { ids: [1, 2] }]) {
      const r = (await callTool("get_job", args, f.ctx)).structuredContent.error.code;
      assert.equal(r, "missing_field");
    }
    const done = (await callTool("wait_for_job", { ids: ["job_a"], maxSeconds: 5 }, f.ctx)).structuredContent;
    assert.equal(done.done, true);
    assert.equal(done.jobs[0].state, "done");
    const started = Date.now();
    const pending = (await callTool("wait_for_job", { ids: ["job_b"], maxSeconds: 0.3 }, f.ctx)).structuredContent;
    assert.equal(pending.done, false);
    assert.ok(Date.now() - started < 5000, "returns once maxSeconds elapsed");
    assert.equal((await callTool("wait_for_job", { ids: ["ghost"], maxSeconds: 1 }, f.ctx)).structuredContent.done, true, "missing counts as terminal");
    assert.equal((await callTool("wait_for_job", {}, f.ctx)).structuredContent.error.code, "missing_field");
  });

  test("cancel_job / retry_job", async () => {
    const f = fakeControl({ jobs: { job_f: { id: "job_f", state: "failed" }, job_d: { id: "job_d", state: "done" } } });
    const c = (await callTool("cancel_job", { id: "job_f" }, f.ctx)).structuredContent;
    assert.equal(c.job.state, "cancelled");
    const nf = (await callTool("cancel_job", { id: "ghost" }, f.ctx)).structuredContent.error.code;
    assert.equal(nf, "not_found");
    assert.equal((await callTool("cancel_job", {}, f.ctx)).structuredContent.error.code, "missing_field");
    const r = (await callTool("retry_job", { id: "job_f" }, f.ctx)).structuredContent;
    assert.equal(r.job.state, "queued");
    assert.equal(r.retried, "job_f");
    const nr = (await callTool("retry_job", { id: "job_d" }, f.ctx)).structuredContent;
    assert.equal(nr.error.code, "not_retryable");
    assert.equal((await callTool("retry_job", { id: "ghost" }, f.ctx)).structuredContent.error.code, "spec_missing");
  });

  test("list_jobs passes limit and state filters; list_gallery filters by type and limit", async () => {
    const f = fakeControl({ jobs: { job_a: { id: "job_a", state: "done" } } });
    const r = (await callTool("list_jobs", { limit: 500, state: "done" }, f.ctx)).structuredContent;
    assert.equal(r.jobs.length, 1);
    assert.deepEqual(f.ops("list")[0].args, { limit: 100, state: "done" });
    await callTool("list_jobs", {}, f.ctx);
    assert.deepEqual(f.ops("list")[1].args, { limit: 20, state: undefined });
    const all = (await callTool("list_gallery", {}, f.ctx)).structuredContent;
    assert.equal(all.videos.length, 2);
    assert.equal(all.films.length, 1);
    const vids = (await callTool("list_gallery", { type: "videos", limit: 1 }, f.ctx)).structuredContent;
    assert.equal(vids.videos.length, 1);
    assert.ok(!("films" in vids));
    const films = (await callTool("list_gallery", { type: "films" }, f.ctx)).structuredContent;
    assert.equal(films.films.length, 1);
    assert.ok(!("videos" in films));
    const cap = (await callTool("list_gallery", { limit: 999 }, f.ctx)).structuredContent;
    assert.ok(cap.videos.length <= 200);
  });

  test("a failing queue RPC surfaces as an error result", async () => {
    const f = fakeControl();
    f.ctx.call = async () => ({ ok: false, error: { code: "queue_unreachable", message: "down" } });
    const r = await callTool("list_jobs", {}, f.ctx);
    assert.equal(r.isError, true);
    assert.equal(r.structuredContent.error.code, "queue_unreachable");
    const thrown = await callTool("get_job", { ids: ["x"] }, { ...f.ctx, call: async () => { throw new Error("boom"); } });
    assert.equal(thrown.isError, true);
    assert.equal(thrown.structuredContent.error.code, "internal_error");
    assert.match(thrown.structuredContent.error.message, /boom/);
  });
});

describe("render tools", () => {
  test("render_video validates, submits the normalized spec and returns job + hints", async () => {
    const f = fakeControl();
    const r = (await callTool("render_video", { ...TINY, wait: 0 }, f.ctx)).structuredContent;
    assert.ok(r.job.id.startsWith("job_"));
    assert.equal(r.replay, false);
    assert.ok(r.estimate.frames === 45);
    assert.ok(Array.isArray(r.next) && r.next[0].includes(r.job.id));
    const submit = f.ops("submit")[0].args;
    assert.equal(submit.spec.scene.id, "bokeh");
    assert.equal(submit.spec.duration, 3);
    assert.equal(submit.idempotencyKey, "idem-1");
    assert.equal(submit.client.agent, "unit-test");
    assert.ok(submit.warnings.length > 0);
    assert.equal(f.calls.find((c) => c.op === "pump"), undefined, "tools never pump");
  });

  test("render_video strips wait from the spec and long-polls when wait > 0", async () => {
    let polled = null;
    const f = fakeControl({ waitJob: async (id, s) => { polled = { id, s }; return { id, state: "done", result: { videoUrl: "https://x/y.mp4" } }; } });
    const r = (await callTool("render_video", { ...TINY, wait: 999 }, f.ctx)).structuredContent;
    assert.equal(r.job.state, "done");
    assert.deepEqual(polled, { id: r.job.id, s: 55 }, "wait is clamped to 55 s");
    assert.equal("wait" in f.ops("submit")[0].args.spec, false);
    const nowait = (await callTool("render_video", { ...TINY }, fakeControl().ctx)).structuredContent;
    assert.equal(nowait.job.state, "queued");
  });

  test("render_video with a session registers the job for progress streams", async () => {
    const f = fakeControl({ sessionId: "sabc.def" });
    const r = (await callTool("render_video", TINY, f.ctx)).structuredContent;
    assert.deepEqual(f.ops("sessionAdd").map((c) => c.args.sid), ["sabc.def"]);
    assert.equal(f.ops("sessionAdd")[0].args.jobId, r.job.id);
  });

  test("render_video error paths: validation, budget, queue errors", async () => {
    const f = fakeControl();
    const invalid = await callTool("render_video", { scene: "bokh" }, f.ctx);
    assert.equal(invalid.isError, true);
    assert.equal(invalid.structuredContent.error.code, "unknown_scene");
    assert.equal(invalid.structuredContent.error.field, "scene");
    assert.equal(invalid.structuredContent.error.hint, "bokeh");
    const budget = await callTool("render_video", { scene: "glsl", shader: "#version 300 es", duration: 120, fps: 60, width: 1920, height: 1080, quality: "high" }, f.ctx);
    assert.equal(budget.structuredContent.error.code, "render_budget_exceeded");
    assert.ok(budget.structuredContent.error.estimate.totalMinutes > 45);
    assert.ok(budget.structuredContent.error.maxDurationSeconds > 0);
    const gpu = await callTool("render_video", { scene: "bokeh", gpu: true }, f.ctx);
    assert.equal(gpu.structuredContent.error.code, "gpu_unavailable");
    const limited = await callTool("render_video", TINY, fakeControl({ submitError: "rate_limited" }).ctx);
    assert.equal(limited.isError, true);
    assert.equal(limited.structuredContent.error.code, "rate_limited");
    assert.equal(f.ops("submit").length, 0, "invalid specs never reach the queue");
  });

  test("render_video uses the measured throughput for the estimate when available", async () => {
    const plain = (await callTool("render_video", { scene: "bokeh" }, fakeControl().ctx)).structuredContent.estimate;
    const slow = (await callTool("render_video", { scene: "bokeh" }, fakeControl({ throughputK: 5.4e-4 }).ctx)).structuredContent.estimate;
    assert.ok(slow.msPerFrame > plain.msPerFrame);
    assert.ok(slow.totalMinutes > plain.totalMinutes);
  });

  test("render_film validates, submits and optionally polls the film", async () => {
    const f = fakeControl({ sessionId: "sfilm.sig" });
    const filmSpec = { title: "Two", transition: "fade", segments: [{ scene: "bokeh", duration: 2, name: "A" }, { scene: "starfield", duration: 3 }] };
    const r = (await callTool("render_film", { ...filmSpec, wait: 0 }, f.ctx)).structuredContent;
    assert.equal(r.film.id, "film_1");
    assert.equal(r.film.state, "rendering");
    assert.ok(r.estimate.chapters === 2);
    const submit = f.ops("submitFilm")[0].args;
    assert.equal(submit.film.title, "Two");
    assert.equal(submit.film.segments.length, 2);
    assert.equal(submit.film.segments[0].name, "A");
    assert.equal(submit.film.segments[1].name, "starfield");
    assert.equal(submit.film.duration, 5 - 0.5);
    assert.equal(submit.film.transition.type, "fade");
    assert.equal("wait" in submit.film, false);
    assert.deepEqual(f.ops("sessionAdd").map((c) => c.args.jobId), ["job_91", "job_92"], "chapter jobs join the session");
    const bad = (await callTool("render_film", { title: "x", segments: [] }, f.ctx)).structuredContent.error;
    assert.equal(bad.code, "missing_field");
    const badSeg = (await callTool("render_film", { title: "x", segments: [{ scene: "nope", duration: 2 }] }, f.ctx)).structuredContent.error;
    assert.equal(badSeg.code, "unknown_scene");
    assert.equal(f.ops("submitFilm").length, 1);
  });

  test("render_film with wait polls getFilm until done", async () => {
    let polls = 0;
    const f = fakeControl({});
    f.films.film_done = { id: "film_done", state: "rendering" };
    const base = f.ctx.call;
    f.ctx.call = async (op, args) => {
      if (op === "submitFilm") return base(op, args).then((r) => ({ ...r, data: { ...r.data, film: f.films.film_done } }));
      if (op === "getFilm") { polls++; return { ok: true, data: { ...f.films.film_done, state: polls >= 2 ? "done" : "rendering" } }; }
      return base(op, args);
    };
    const r = (await callTool("render_film", { title: "T", segments: [{ scene: "bokeh", duration: 2 }], wait: 999 }, f.ctx)).structuredContent;
    assert.equal(r.film.state, "done");
    assert.equal(polls, 2);
  });

  test("render_audio: music shortcut, audio requirement, output default", async () => {
    const f = fakeControl();
    const r = (await callTool("render_audio", { music: "lofi", duration: 20 }, f.ctx)).structuredContent;
    assert.ok(r.job.id);
    const spec = f.ops("submit")[0].args.spec;
    assert.equal(spec.output, "mp3");
    assert.equal(spec.scene.id, "audio");
    assert.equal(spec.audio.music.style, "lofi");
    assert.equal(spec.duration, 20);
    const wav = (await callTool("render_audio", { audio: { music: "house" }, output: "wav", voiceover: "Hello" }, f.ctx)).structuredContent.job.id;
    assert.ok(wav);
    const wavSpec = f.ops("submit")[1].args.spec;
    assert.equal(wavSpec.output, "wav");
    assert.equal(wavSpec.voiceover.text, "Hello");
    const none = (await callTool("render_audio", { duration: 10 }, f.ctx)).structuredContent.error.code;
    assert.equal(none, "missing_field");
    const bad = (await callTool("render_audio", { music: "polka" }, f.ctx)).structuredContent.error.code;
    assert.equal(bad, "invalid_field");
  });
});
