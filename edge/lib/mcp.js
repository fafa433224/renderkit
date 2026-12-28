/**
 * RenderKit v2 — MCP Streamable HTTP transport (JSON-RPC 2.0), spec 2025-06-18 / 2025-03-26 / 2024-11-05.
 * Transport-agnostic: receives parsed messages and a small ctx from worker.js.
 */
import { buildFullManual, buildManual, manualSection } from "./manual.js";
import { TOOLS } from "./tools.js";
import { jsonResponse, sse, textResponse } from "./util.js";

const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SESSION_MAX_AGE_MS = 2 * 3600 * 1000;

export function toolList() {
  return TOOLS.map(({ name, title, description, inputSchema, outputSchema, annotations }) => ({ name, title, description, inputSchema, ...(outputSchema ? { outputSchema } : {}), annotations }));
}

export const RESOURCES = [
  { uri: "renderkit://manual", name: "RenderKit manual", mimeType: "text/plain", description: "Full agent manual (spec, scenes, audio, voice, captions, post, films, rules, SFX catalog)." },
  { uri: "renderkit://capabilities", name: "Capabilities", mimeType: "application/json", description: "Live catalogs + limits + queue load." },
  { uri: "renderkit://gallery/videos", name: "Gallery videos", mimeType: "application/json", description: "Published renders (newest first)." },
  { uri: "renderkit://gallery/films", name: "Gallery films", mimeType: "application/json", description: "Published films with chapter timelines." },
];
export const RESOURCE_TEMPLATES = [
  { uriTemplate: "renderkit://job/{jobId}/status", name: "Job status", mimeType: "application/json", description: "Live state of a job.", required: ["jobId"] },
];

export const PROMPTS = [
  { name: "render-a-video", description: "Plan and render one great clip with render_video.", arguments: [{ name: "topic", description: "What the clip is about", required: true }, { name: "duration", description: "Seconds (<=120)", required: false }, { name: "aspect", description: "16:9 | 9:16 | 1:1", required: false }] },
  { name: "direct-a-film", description: "Direct a long multi-chapter film with render_film.", arguments: [{ name: "topic", description: "Film subject", required: true }, { name: "chapters", description: "Rough chapter count", required: false }] },
  { name: "sound-design", description: "Design music + SFX for a scene.", arguments: [{ name: "mood", description: "Mood / genre", required: true }] },
  { name: "fix-my-render", description: "Diagnose a failed or ugly render and resubmit.", arguments: [{ name: "job_id", description: "Failed job id", required: false }] },
];

function rpcError(id, code, message, extra) {
  return { jsonrpc: "2.0", id, error: { code, message, ...(extra || {}) } };
}

function isNotification(msg) {
  return msg.id === undefined || msg.id === null;
}

function pack(resp, accept) {
  const wantsSse = /text\/event-stream/.test(accept || "") && !/application\/json/.test(accept || "");
  const body = Array.isArray(resp) ? resp.filter(Boolean) : [resp];
  if (!body.length) return new Response(null, { status: 202 });
  if (wantsSse) return textResponse(body.map((m) => sse("message", m)).join(""), 200, "text/event-stream");
  return jsonResponse(Array.isArray(resp) ? body : body[0]);
}

export function createMcp({ env, ctxBase, call, callTool, live, sessions }) {
  async function handleOne(msg, reqMeta) {
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return rpcError(msg && msg.id !== undefined ? msg.id : null, -32600, "Invalid Request: expected { jsonrpc: '2.0', id?, method, params? }.");
    }
    const { id, method, params = {} } = msg;
    const notify = isNotification(msg);
    if (method.startsWith("notifications/")) {
      if (method === "notifications/cancelled") return null;
      return null; // all notifications → 202 Accepted, no body
    }
    switch (method) {
      case "initialize": {
        const requested = String(params.protocolVersion || "");
        const protocolVersion = SUPPORTED.includes(requested) ? requested : SUPPORTED[0];
        const sessionId = sessions.issue();
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
              prompts: { listChanged: false },
              logging: {},
            },
            serverInfo: { name: "renderkit", version: ctxBase.version, title: "RenderKit — code to video" },
            instructions:
              "RenderKit turns a JSON spec into finished video (scenes, music, SFX, voiceover, captions, post FX, films). Start with get_capabilities and get_manual(section 'spec'), then render_video (or render_film for long videos). Pass wait<=55 to long-poll, or poll wait_for_job. Every tool returns structured JSON in content[0].text.",
          },
          _session: sessionId,
        };
      }
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list": {
        const cursor = params.cursor ? Number(params.cursor) : 0;
        return { jsonrpc: "2.0", id, result: { tools: toolList(), ...(cursor ? { nextCursor: null } : {}) } };
      }
      case "tools/call": {
        const name = params.name;
        const out = await callTool(name, params.arguments || {}, { ...ctxBase, sessionId: reqMeta.sessionId });
        if (out.jsonrpcError) return rpcError(id, out.jsonrpcError.code, out.jsonrpcError.message, { data: { hint: "Call tools/list for valid tool names." } });
        return { jsonrpc: "2.0", id, result: { ...out, ...(out.progress ? { _meta: { progress: out.progress } } : {}) } };
      }
      case "resources/list":
        return { jsonrpc: "2.0", id, result: { resources: RESOURCES } };
      case "resources/templates/list":
        return { jsonrpc: "2.0", id, result: { resourceTemplates: RESOURCE_TEMPLATES } };
      case "resources/read": {
        const uri = String(params.uri || "");
        if (uri === "renderkit://manual") return { jsonrpc: "2.0", id, result: { contents: [{ uri, mimeType: "text/plain", text: buildFullManual(ctxBase.origin, live) }] } };
        if (uri === "renderkit://capabilities") {
          const r = await callTool("get_capabilities", {}, { ...ctxBase });
          return { jsonrpc: "2.0", id, result: { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(r.structuredContent, null, 1) }] } };
        }
        if (uri === "renderkit://gallery/videos" || uri === "renderkit://gallery/films") {
          const r = await call("gallery", {});
          const list = uri.endsWith("videos") ? r.data?.videos || [] : r.data?.films || [];
          return { jsonrpc: "2.0", id, result: { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(list.slice(0, 50), null, 1) }] } };
        }
        const m = /^renderkit:\/\/job\/([\w-]+)\/status$/.exec(uri);
        if (m) {
          const r = await call("status", { id: m[1] });
          return { jsonrpc: "2.0", id, result: { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(r.data?.job || null, null, 1) }] } };
        }
        return rpcError(id, -32002, `Unknown resource "${uri}".`, { data: { uri } });
      }
      case "prompts/list":
        return { jsonrpc: "2.0", id, result: { prompts: PROMPTS } };
      case "prompts/get": {
        const name = String(params.name || "");
        const a = params.arguments || {};
        const manual = buildManual(ctxBase.origin, live);
        const spec = manualSection(manual, "spec") || "";
        const scenes = manualSection(manual, "scenes") || "";
        const audio = manualSection(manual, "audio") || "";
        const films = manualSection(manual, "films") || "";
        const rules = manualSection(manual, "rules") || "";
        const base = `You are directing a RenderKit render. Service: ${ctxBase.origin} (MCP at /mcp). Call get_capabilities first.\n\n`;
        const wrap = (text) => ({ jsonrpc: "2.0", id, result: { messages: [{ role: "user", content: { type: "text", text } }], ...(a ? { description: `${name} prompt` } : {}) } });
        if (name === "render-a-video") return wrap(`${base}Render ONE excellent clip about "${a.topic || "(topic)"}"${a.duration ? ` of ${a.duration}s` : ""}${a.aspect ? ` in ${a.aspect}` : ""}.\n1) One idea, one visual concept; pick a scene preset whose look matches the message (or write a custom scene).\n2) Compose a soundtrack (audio.music style + a few audio.sfx accents at cuts) and, if narrated, a voiceover <= 14 chars/s with captions.\n3) Keep frame 0 complete; use post FX subtly (vignette 0.25, grain 0.08).\n4) Submit render_video with wait=45, then wait_for_job until done. Inspect the result URLs in your answer.\n\n${spec}\n\n${scenes}\n\n${audio}\n\n${rules}`);
        if (name === "direct-a-film") return wrap(`${base}Direct a long film about "${a.topic || "(topic)"}" with ${a.chapters || "6"} chapters using render_film.\nPlan chapters of 20–60 s each (max 120 s), each a self-contained scene with its own music/voice; use text scenes for chapter titles; carry one visual system (same palette family, aspect and quality) across chapters; end with a closing chapter. Use defaults to share aspect/quality. Submit once, then poll the film (GET /films/{id} or wait) until state == done; report film.result.videoUrl and the chapter timeline.\n\n${films}\n\n${rules}`);
        if (name === "sound-design") return wrap(`${base}Design the soundtrack for mood "${a.mood || "(mood)"}": choose a music style (audio.music), set intensity sections aligned to the video's rhythm, and add 3–6 SFX accents (impacts on cuts, whooshes/risers into section changes, UI blips for text reveals). Mix levels: music 1, sfx 1, voice 1, duck 0.55. Then render_video (or render_audio to preview the sound alone).\n\n${audio}\n\n${manualSection(manual, "voice") || ""}`);
        if (name === "fix-my-render") {
          let jobText = "";
          if (a.job_id) {
            const r = await call("status", { id: a.job_id });
            jobText = `\nLast job:\n${JSON.stringify(r.data?.job || { error: "not found" }, null, 1)}\n`;
          }
          return wrap(`${base}Diagnose this RenderKit job and resubmit a corrected spec (retry_job only if the failure was transient, e.g. capacity/timeouts; fix the spec yourself for validation/render errors). Read error.code + error.log. Common fixes: render_budget_exceeded → lower fps/duration/quality or split with render_film; unknown_scene/unknown_sfx → see get_capabilities; voiceover cut → shorten text; blank frame 0 → avoid fade-in in the scene (use post.fadeIn instead).${jobText}\n\n${rules}`);
        }
        return rpcError(id, -32602, `Unknown prompt "${name}". Prompts: ${PROMPTS.map((p) => p.name).join(", ")}.`);
      }
      case "logging/setLevel":
        return { jsonrpc: "2.0", id, result: {} };
      case "completion/complete":
        return rpcError(id, -32601, "Argument completion is not supported.");
      default:
        return notify ? null : rpcError(id, -32601, `Method not found: ${method}`);
    }
  }

  return {
    async handlePost(req, text) {
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        return jsonResponse(rpcError(null, -32700, "Parse error: body is not valid JSON."), 400);
      }
      const msgs = Array.isArray(body) ? body : [body];
      const sessionId = req.headers.get("mcp-session-id") || "";
      const results = [];
      let newSession = null;
      for (const m of msgs) {
        const out = await handleOne(m, { sessionId });
        if (out && out._session) {
          newSession = out._session;
          delete out._session;
        }
        if (out) results.push(out);
      }
      const headers = { ...(newSession ? { "Mcp-Session-Id": newSession } : {}), ...(req.headers.get("mcp-protocol-version") ? { "MCP-Protocol-Version": req.headers.get("mcp-protocol-version") } : {}) };
      const resp = pack(results.length === 1 ? results[0] : results, req.headers.get("accept"));
      for (const [k, v] of Object.entries(headers)) resp.headers.set(k, v);
      resp.headers.set("Cache-Control", "no-store");
      return resp;
    },
  };
}

/** Session ids: opaque, timestamped, stateless (valid for 2 h). Sessions only scope progress streams. */
export function createSessions() {
  const b64url = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const RE = /^s[0-9a-z]{6,12}\.[A-Za-z0-9_-]{16,40}$/;
  return {
    issue() {
      return `s${Date.now().toString(36)}.${b64url(crypto.getRandomValues(new Uint8Array(18)))}`;
    },
    valid(sid) {
      if (!RE.test(String(sid || ""))) return null;
      const ts = parseInt(sid.slice(1).split(".")[0], 36);
      if (!Number.isFinite(ts) || Date.now() - ts > SESSION_MAX_AGE_MS) return null;
      return sid;
    },
  };
}
