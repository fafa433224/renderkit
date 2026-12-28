/**
 * Unit tests for edge/lib/mcp.js — MCP Streamable HTTP transport (JSON-RPC 2.0): initialize, ping,
 * tools/list, tools/call, resources, prompts, notifications (→ 202), batches, errors, sessions.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createMcp, createSessions, toolList, RESOURCES, RESOURCE_TEMPLATES, PROMPTS } from "../../edge/lib/mcp.js";
import { TOOLS, callTool } from "../../edge/lib/tools.js";
import { VERSION, limits } from "../../edge/lib/config.js";

const ORIGIN = "https://rk.test";

function fakeQueue() {
  const calls = [];
  const jobs = { job_a: { id: "job_a", state: "rendering", progress: 40, stage: "frames" }, job_done: { id: "job_done", state: "done", result: { videoUrl: "https://x/y.mp4" } } };
  const call = async (op, args = {}) => {
    calls.push({ op, args });
    switch (op) {
      case "meta": return { ok: true, data: { active: "job_a", queued: 0, daily: { minutes: 2, max: 150, jobs: 4 }, throughput: { samples: 1, k: 2e-5 }, bundleHash: "h", snapshotName: "renderkit-v1" } };
      case "status": return { ok: true, data: { job: jobs[args.id] || null } };
      case "gallery": return { ok: true, data: { videos: [{ id: "v1" }], films: [{ id: "f1" }] } };
      case "submit": { const id = `job_new${calls.length}`; jobs[id] = { id, state: "queued" }; return { ok: true, data: { job: jobs[id], replay: false, warnings: args.warnings } }; }
      case "sessionAdd": return { ok: true, data: [args.jobId] };
      case "getFilm": return { ok: true, data: null };
      case "list": return { ok: true, data: { jobs: Object.values(jobs) } };
      case "cancel": case "retry": return { ok: true, data: { job: null } };
      default: return { ok: false, error: { code: "unknown_op", message: op } };
    }
  };
  return { call, calls, jobs };
}

function makeServer(opts = {}) {
  const q = fakeQueue();
  const sessions = opts.sessions || createSessions();
  const ctxBase = { version: VERSION, origin: ORIGIN, live: { studioUrl: `${ORIGIN}/`, galleryUrl: "https://fafa433224.github.io/renderkit/" }, env: {}, call: q.call, client: { agent: "unit" }, limitsObj: limits({}), waitJob: async (id) => q.jobs[id] || { id, state: "missing" } };
  const mcp = createMcp({ env: {}, ctxBase, call: q.call, callTool, live: ctxBase.live, sessions });
  return { mcp, q, sessions, ctxBase };
}

function request(text, headers = {}) {
  return new Request(`${ORIGIN}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", ...headers } });
}

/** Post a JSON-RPC message (or batch, or raw string) the way worker.js does: text read separately. */
async function rpc(mcp, body, headers = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const res = await mcp.handlePost(request(text, headers), text);
  const bodyText = await res.text();
  return { res, status: res.status, headers: res.headers, text: bodyText, json: res.headers.get("content-type")?.includes("json") && bodyText ? JSON.parse(bodyText) : null };
}

const msg = (method, params, id = 1) => ({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
const callToolMsg = (name, args = {}, id = 2) => msg("tools/call", { name, arguments: args }, id);

describe("lifecycle methods", () => {
  test("initialize: negotiates protocol, issues a session, describes server + capabilities", async () => {
    const { mcp, sessions } = makeServer();
    const r = await rpc(mcp, msg("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "test", version: "1" } }));
    assert.equal(r.status, 200);
    const sid = r.headers.get("mcp-session-id");
    assert.ok(sid && sessions.valid(sid), "Mcp-Session-Id header carries a valid session");
    assert.equal(r.json.jsonrpc, "2.0");
    assert.equal(r.json.id, 1);
    const { protocolVersion, capabilities, serverInfo, instructions } = r.json.result;
    assert.equal(protocolVersion, "2025-06-18");
    assert.equal(serverInfo.name, "renderkit");
    assert.equal(serverInfo.version, VERSION);
    assert.ok(capabilities.tools && capabilities.resources && capabilities.prompts && capabilities.logging);
    assert.equal(capabilities.tools.listChanged, false);
    assert.match(instructions, /get_capabilities/);
    for (const [requested, expected] of [["2024-11-05", "2024-11-05"], ["2025-03-26", "2025-03-26"], ["1999-01-01", "2025-06-18"], [undefined, "2025-06-18"]]) {
      const x = (await rpc(mcp, msg("initialize", { protocolVersion: requested }))).json.result.protocolVersion;
      assert.equal(x, expected, `${requested} → ${expected}`);
    }
    const fresh = makeServer();
    const again = await rpc(fresh.mcp, msg("initialize", { protocolVersion: "2025-06-18" }));
    assert.notEqual(again.headers.get("mcp-session-id"), sid, "every initialize issues a new session");
  });

  test("ping → empty result; logging/setLevel → empty result", async () => {
    const { mcp } = makeServer();
    assert.deepEqual((await rpc(mcp, msg("ping"))).json.result, {});
    assert.deepEqual((await rpc(mcp, msg("logging/setLevel", { level: "debug" }))).json.result, {});
  });

  test("tools/list advertises every tool with schemas and annotations", async () => {
    const { mcp } = makeServer();
    const r = (await rpc(mcp, msg("tools/list"))).json.result;
    assert.deepEqual(r.tools.map((t) => t.name), TOOLS.map((t) => t.name));
    assert.ok(!("nextCursor" in r), "no cursor without pagination");
    assert.deepEqual(r.tools, toolList());
    for (const t of r.tools) {
      assert.equal(t.inputSchema.type, "object");
      assert.ok(t.description.length > 20 && typeof t.title === "string");
    }
    assert.ok(r.tools.find((t) => t.name === "get_job").outputSchema);
    for (const t of r.tools) if (t.outputSchema) assert.equal(t.outputSchema.type, "object", `${t.name} output schema is an object`);
    const cursor = (await rpc(mcp, msg("tools/list", { cursor: "10" }))).json.result;
    assert.equal(cursor.nextCursor, null);
  });
});

describe("tools/call over the transport", () => {
  test("get_capabilities returns structured JSON in content[0].text + structuredContent", async () => {
    const { mcp, q } = makeServer();
    const r = (await rpc(mcp, callToolMsg("get_capabilities", { section: "scenes" }))).json;
    assert.equal(r.jsonrpc, "2.0");
    assert.equal(r.id, 2);
    assert.equal(r.result.isError, false);
    assert.ok(r.result.structuredContent.scenes.bokeh, "catalog in structuredContent");
    assert.deepEqual(JSON.parse(r.result.content[0].text), r.result.structuredContent, "content text is the same JSON");
    assert.equal(q.calls[0].op, "meta");
  });

  test("tools/call passes the session id from the request to the tool ctx", async () => {
    const { mcp, sessions, q } = makeServer();
    const sid = sessions.issue();
    const r = (await rpc(mcp, callToolMsg("render_video", { scene: "bokeh" }), { "mcp-session-id": sid })).json;
    assert.equal(r.result.isError, false);
    const add = q.calls.find((c) => c.op === "sessionAdd");
    assert.deepEqual(add.args, { sid, jobId: r.result.structuredContent.job.id }, "job registered for the session's progress stream");
  });

  test("tools/call with a bad tool name → JSON-RPC -32601 (not a tool error)", async () => {
    const { mcp } = makeServer();
    const r = (await rpc(mcp, callToolMsg("nope"))).json;
    assert.equal(r.error.code, -32601);
    assert.match(r.error.message, /Unknown tool "nope"/);
    assert.match(r.error.data.hint, /tools\/list/);
    assert.equal(r.id, 2);
  });

  test("tools/call with invalid arguments → isError result (JSON-RPC success)", async () => {
    const { mcp } = makeServer();
    const r = (await rpc(mcp, callToolMsg("get_job", {}))).json;
    assert.equal(r.error, undefined);
    assert.equal(r.result.isError, true);
    assert.equal(r.result.structuredContent.error.code, "missing_field");
    const bad = (await rpc(mcp, callToolMsg("render_video", { scene: "bokh" }))).json.result;
    assert.equal(bad.isError, true);
    assert.equal(bad.structuredContent.error.code, "unknown_scene");
  });

  test("tools/call without params.arguments defaults to {}", async () => {
    const { mcp } = makeServer();
    const r = (await rpc(mcp, msg("tools/call", { name: "list_gallery" }))).json.result;
    assert.equal(r.isError, false);
    assert.ok(Array.isArray(r.structuredContent.videos));
  });
});

describe("resources", () => {
  test("resources/list, resources/templates/list", async () => {
    const { mcp } = makeServer();
    assert.deepEqual((await rpc(mcp, msg("resources/list"))).json.result.resources, RESOURCES);
    assert.equal(RESOURCES.length, 4);
    for (const r of RESOURCES) assert.match(r.uri, /^renderkit:\/\//);
    assert.deepEqual((await rpc(mcp, msg("resources/templates/list"))).json.result.resourceTemplates, RESOURCE_TEMPLATES);
    assert.equal(RESOURCE_TEMPLATES[0].uriTemplate, "renderkit://job/{jobId}/status");
  });

  test("resources/read serves the manual, capabilities, galleries and job status", async () => {
    const { mcp } = makeServer();
    const manual = (await rpc(mcp, msg("resources/read", { uri: "renderkit://manual" }))).json.result.contents[0];
    assert.equal(manual.mimeType, "text/plain");
    assert.match(manual.text, /SFX CATALOG DETAIL/);
    const caps = (await rpc(mcp, msg("resources/read", { uri: "renderkit://capabilities" }))).json.result.contents[0];
    assert.equal(caps.mimeType, "application/json");
    assert.ok(JSON.parse(caps.text).scenes);
    const videos = (await rpc(mcp, msg("resources/read", { uri: "renderkit://gallery/videos" }))).json.result.contents[0];
    assert.deepEqual(JSON.parse(videos.text), [{ id: "v1" }]);
    const films = (await rpc(mcp, msg("resources/read", { uri: "renderkit://gallery/films" }))).json.result.contents[0];
    assert.deepEqual(JSON.parse(films.text), [{ id: "f1" }]);
    const job = (await rpc(mcp, msg("resources/read", { uri: "renderkit://job/job_a/status" }))).json.result.contents[0];
    assert.equal(JSON.parse(job.text).id, "job_a");
    assert.equal(JSON.parse(job.text).state, "rendering");
    const ghost = (await rpc(mcp, msg("resources/read", { uri: "renderkit://job/ghost/status" }))).json.result.contents[0];
    assert.equal(JSON.parse(ghost.text), null);
    const unknown = (await rpc(mcp, msg("resources/read", { uri: "renderkit://nope" }))).json;
    assert.equal(unknown.error.code, -32002);
    assert.equal(unknown.error.data.uri, "renderkit://nope");
  });
});

describe("prompts", () => {
  test("prompts/list and prompts/get render every prompt with its arguments", async () => {
    const { mcp, q } = makeServer();
    assert.deepEqual((await rpc(mcp, msg("prompts/list"))).json.result.prompts, PROMPTS);
    assert.deepEqual(PROMPTS.map((p) => p.name), ["render-a-video", "direct-a-film", "sound-design", "fix-my-render"]);
    const a = (await rpc(mcp, msg("prompts/get", { name: "render-a-video", arguments: { topic: "coffee", duration: 8, aspect: "9:16" } }))).json.result;
    assert.equal(a.messages[0].role, "user");
    assert.equal(a.messages[0].content.type, "text");
    const text = a.messages[0].content.text;
    assert.match(text, /"coffee"/);
    assert.match(text, /of 8s/);
    assert.match(text, /in 9:16/);
    assert.match(text, /RENDER SPEC/, "the spec section is embedded");
    assert.match(text, new RegExp(ORIGIN), "the live origin is embedded");
    assert.match(text, /Call get_capabilities first/);
    const film = (await rpc(mcp, msg("prompts/get", { name: "direct-a-film", arguments: { topic: "city", chapters: 3 } }))).json.result.messages[0].content.text;
    assert.match(film, /"city"/);
    assert.match(film, /3 chapters/);
    assert.match(film, /FILMS/);
    const sound = (await rpc(mcp, msg("prompts/get", { name: "sound-design", arguments: { mood: "calm" } }))).json.result.messages[0].content.text;
    assert.match(sound, /"calm"/);
    const noArgs = (await rpc(mcp, msg("prompts/get", { name: "render-a-video" }))).json.result;
    assert.match(noArgs.messages[0].content.text, /\(topic\)/);
    assert.equal(noArgs.description, "render-a-video prompt", "description names the prompt");
    assert.equal(q.calls.length, 0, "prompt rendering never touches the queue (except fix-my-render)");
  });

  test("prompts/get fix-my-render embeds the failing job when job_id is given", async () => {
    const { mcp } = makeServer();
    const withJob = (await rpc(mcp, msg("prompts/get", { name: "fix-my-render", arguments: { job_id: "job_a" } }))).json.result;
    assert.match(withJob.messages[0].content.text, /"id": "job_a"/);
    assert.match(withJob.messages[0].content.text, /render_budget_exceeded/);
    const noJob = (await rpc(mcp, msg("prompts/get", { name: "fix-my-render" }))).json.result.messages[0].content.text;
    assert.doesNotMatch(noJob, /Last job:/);
    const unknown = (await rpc(mcp, msg("prompts/get", { name: "nope" }))).json;
    assert.equal(unknown.error.code, -32602);
    assert.match(unknown.error.message, /render-a-video/);
  });
});

describe("notifications, batches and protocol errors", () => {
  test("notifications → 202 Accepted with no body", async () => {
    const { mcp } = makeServer();
    for (const method of ["notifications/initialized", "notifications/cancelled", "notifications/progress", "notifications/roots/list_changed"]) {
      const r = await rpc(mcp, { jsonrpc: "2.0", method, params: { x: 1 } });
      assert.equal(r.status, 202, method);
      assert.equal(r.text, "");
    }
  });

  test("unknown method → -32601; malformed message → -32600; invalid JSON → 400 -32700", async () => {
    const { mcp } = makeServer();
    const unknown = (await rpc(mcp, msg("resources/subscribe", { uri: "x" }))).json;
    assert.equal(unknown.error.code, -32601);
    assert.match(unknown.error.message, /Method not found: resources\/subscribe/);
    assert.equal((await rpc(mcp, msg("completion/complete", { ref: {} }))).json.error.code, -32601, "completion is explicitly refused");
    const badVersion = (await rpc(mcp, { jsonrpc: "1.0", id: 3, method: "ping" })).json;
    assert.equal(badVersion.error.code, -32600);
    const noMethod = (await rpc(mcp, { jsonrpc: "2.0", id: 4 })).json;
    assert.equal(noMethod.error.code, -32600);
    assert.equal(noMethod.id, 4);
    const noId = (await rpc(mcp, { jsonrpc: "2.0", method: 5 })).json;
    assert.equal(noId.error.code, -32600);
    assert.equal(noId.id, null);
    const parse = await rpc(mcp, "{not json");
    assert.equal(parse.status, 400);
    assert.equal(parse.json.error.code, -32700);
    assert.equal(parse.json.id, null);
    const notObject = (await rpc(mcp, "[1,2]")).json;
    assert.equal(notObject.length, 2);
    assert.ok(notObject.every((r) => r.error.code === -32600), "array of non-messages → per-item errors");
  });

  test("batches: results in order, notifications dropped, a lone notification batch → 202", async () => {
    const { mcp, sessions } = makeServer();
    const r = await rpc(mcp, [msg("ping", undefined, 1), { jsonrpc: "2.0", method: "notifications/initialized" }, msg("tools/list", undefined, 2)]);
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.json));
    assert.deepEqual(r.json.map((x) => x.id), [1, 2]);
    assert.equal(r.json[0].result && "result" in r.json[0], true);
    assert.equal(r.json[1].result.tools.length, TOOLS.length);
    const onlyNotifications = await rpc(mcp, [{ jsonrpc: "2.0", method: "notifications/a" }, { jsonrpc: "2.0", method: "notifications/b" }]);
    assert.equal(onlyNotifications.status, 202);
    const withInit = await rpc(mcp, [msg("ping", undefined, 5), msg("initialize", { protocolVersion: "2025-06-18" }, 6)]);
    const sid = withInit.headers.get("mcp-session-id");
    assert.ok(sid && sessions.valid(sid), "a session created inside a batch is returned in the header");
    const mixed = await rpc(mcp, [msg("ping", undefined, 1), { jsonrpc: "2.0", id: 9, method: "nope" }]);
    assert.deepEqual(mixed.json.map((x) => (x.error ? x.error.code : "ok")), ["ok", -32601]);
  });

  test("content negotiation: SSE when the client only accepts text/event-stream, JSON otherwise", async () => {
    const { mcp } = makeServer();
    const sse = await rpc(mcp, msg("ping"), { Accept: "text/event-stream" });
    assert.equal(sse.status, 200);
    assert.match(sse.headers.get("content-type"), /text\/event-stream/);
    assert.match(sse.text, /^event: message\ndata: \{"jsonrpc":"2\.0","id":1,"result":\{\}\}\n\n$/);
    const both = await rpc(mcp, msg("ping"), { Accept: "application/json, text/event-stream" });
    assert.match(both.headers.get("content-type"), /application\/json/);
    const batchSse = await rpc(mcp, [msg("ping", undefined, 1), msg("ping", undefined, 2)], { Accept: "text/event-stream" });
    assert.equal((batchSse.text.match(/event: message/g) || []).length, 2, "one SSE event per result");
  });

  test("response headers: MCP-Protocol-Version echoed, Cache-Control no-store, no session without initialize", async () => {
    const { mcp } = makeServer();
    const r = await rpc(mcp, msg("ping"), { "MCP-Protocol-Version": "2025-06-18" });
    assert.equal(r.headers.get("mcp-protocol-version"), "2025-06-18");
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(r.headers.get("mcp-session-id"), null);
    const plain = await rpc(mcp, msg("ping"));
    assert.equal(plain.headers.get("mcp-protocol-version"), null);
  });
});

describe("sessions", () => {
  test("session ids are opaque, time-stamped and valid for 2 h", () => {
    const s = createSessions();
    const sid = s.issue();
    assert.match(sid, /^s[0-9a-z]{6,12}\.[A-Za-z0-9_-]{16,40}$/);
    assert.equal(s.valid(sid), sid);
    assert.notEqual(s.issue(), s.issue());
    for (const bad of ["", "x", "sabc.def", "s" + "a".repeat(20), "s1234567890123." + "A".repeat(18)]) assert.equal(s.valid(bad), null, JSON.stringify(bad));
    const now = Date.now();
    const stale = `s${(now - 3 * 3600 * 1000).toString(36)}.${"A".repeat(20)}`;
    assert.equal(s.valid(stale), null, "expired session");
    const fresh = `s${now.toString(36)}.${"A".repeat(20)}`;
    assert.equal(s.valid(fresh), fresh);
  });
});
