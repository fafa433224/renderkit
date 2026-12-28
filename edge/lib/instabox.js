/**
 * RenderKit v2 — InstaBox API client (Workers fetch, no SDK).
 * Errors are typed: `InstaBoxError.retryable` drives the queue's backoff.
 */
import { apiBases } from "./config.js";
import { bytesToBase64 } from "./util.js";

export class InstaBoxError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = "InstaBoxError";
    this.status = status;
    this.code = code;
    this.retryable = !!extra.retryable || status === 429 || status === 503;
    this.retryAfterSeconds = Number(extra.retryAfterSeconds) || (status === 429 || status === 503 ? 60 : 0);
    this.requestId = extra.requestId || null;
    this.operationId = extra.operationId || null;
  }
}

function parseError(status, text) {
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  const e = (body && (body.error || body)) || {};
  return new InstaBoxError(status, e.code || `http_${status}`, e.message || text.slice(0, 300) || `HTTP ${status}`, e);
}

export function createInstaBox(env) {
  const base = apiBases(env).instabox;
  const key = env.INSTABOX_API_KEY;

  async function call(method, path, { query, body, headers, timeoutMs, raw } = {}) {
    if (!key) throw new InstaBoxError(500, "missing_secret", "INSTABOX_API_KEY is not configured on the Worker.");
    const url = new URL(base + path);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, v);
    const h = new Headers({ "X-API-Key": key, Accept: "application/json", ...(headers || {}) });
    let res;
    try {
      res = await fetch(url, { method, headers: h, body: body === undefined ? undefined : body, ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}) });
    } catch (err) {
      throw new InstaBoxError(503, "network_error", `InstaBox ${method} ${path} unreachable: ${err?.message || err}`, { retryable: true });
    }
    if (!res.ok) throw parseError(res.status, await res.text());
    if (raw) return res;
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  return {
    async listSnapshots() {
      const d = await call("GET", "/snapshots");
      return (d && (d.snapshots || d)) || [];
    },
    async resolveSnapshotId(nameOrId) {
      const id = String(nameOrId || "");
      if (!id) throw new InstaBoxError(500, "missing_snapshot", "No SNAPSHOT_ID configured on the Worker.");
      if (/^(sn|im)_[a-z0-9]+$/.test(id)) return id;
      const list = await this.listSnapshots();
      const match = list.find((s) => s.name === id && (s.status === "ready" || s.status === undefined));
      if (!match) throw new InstaBoxError(404, "snapshot_not_found", `Snapshot "${id}" not found or not ready on InstaBox.`, { available: list.map((s) => `${s.name}:${s.status || "?"}`) });
      return match.id || match.snapshotId;
    },
    async createMachine({ snapshotId, vcpus = 4, memMiB = 8192, deleteAfterSeconds = 4200, name, metadata, idempotencyKey }) {
      const op = await call("POST", "/machines", {
        headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({ snapshotId, vcpus, memMiB, deleteAfterSeconds, ...(name ? { name } : {}), metadata: metadata || {} }),
      });
      // The create answer is an operation whose machineId is the new sandbox.
      const machineId = op.machineId || op.machine?.id || (op.machine && typeof op.machine === "string" ? op.machine : null);
      if (!machineId) {
        if (op.state === "failed") throw new InstaBoxError(503, op.error?.code || "create_failed", `Machine create failed: ${op.error?.message || "unknown"}`, { retryable: op.error?.retryable !== false });
        throw new InstaBoxError(502, "bad_create_response", `InstaBox create returned no machineId: ${JSON.stringify(op).slice(0, 200)}`);
      }
      return { machineId, operationId: op.id || null, operation: op };
    },
    async getMachine(id) {
      return call("GET", `/machines/${id}`);
    },
    /** Every sandbox of the org (free plan allows one at a time). */
    async listMachines() {
      const out = [];
      let cursor = null;
      for (let page = 0; page < 20; page++) {
        const d = await call("GET", "/machines", cursor ? { query: { cursor } } : undefined);
        const list = Array.isArray(d) ? d : (d && d.machines) || [];
        out.push(...list);
        cursor = d && d.nextCursor ? d.nextCursor : null;
        if (!cursor) break;
      }
      return out;
    },
    async deleteMachine(id) {
      return call("DELETE", `/machines/${id}`, {
        headers: { "X-Confirm-Delete": id, "Idempotency-Key": `del-${id}-${Date.now()}` },
      });
    },
    async exec(id, cmd, { timeoutSeconds = 60, noHistory = true, cwd, envs } = {}) {
      return call("POST", `/machines/${id}/exec`, {
        headers: { "Content-Type": "application/json", "X-Instabox-Exec-Keepalive": "1" },
        body: JSON.stringify({ cmd, timeoutSeconds: Math.min(600, Math.max(1, timeoutSeconds)), ...(noHistory ? { noHistory: true } : {}), ...(cwd ? { cwd } : {}), ...(envs ? { envs } : {}) }),
        timeoutMs: Math.min(600, Math.max(1, timeoutSeconds)) * 1000 + 15000,
      });
    },
    async putFile(id, path, bytes, { mode = "0644", parents = true } = {}) {
      return call("PUT", `/machines/${id}/files`, { query: { path, mode, parents }, headers: { "Content-Type": "application/octet-stream" }, body: bytes });
    },
    fileStream(id, path, timeoutMs = 0) {
      return call("GET", `/machines/${id}/files/content`, { query: { path }, raw: true, timeoutMs });
    },
    /** One byte range of a file as a raw 206 Response (see fileStreamRanged for the range semantics). */
    readRange(id, path, start, end, etag = null, timeoutMs = 120000) {
      return call("GET", `/machines/${id}/files/content`, { query: { path }, headers: { Range: `bytes=${start}-${end}`, ...(etag ? { "If-Range": etag } : {}) }, raw: true, timeoutMs });
    },
    /**
     * Large-file download as a ReadableStream of ranged chunks (InstaBox serves `Accept-Ranges: bytes`
     * with an ETag). Single-stream downloads of ~100 MB+ were dropped ("Network connection lost");
     * ranges are independent requests, so each one is retried and the upload keeps a bounded memory.
     */
    fileStreamRanged(id, path, size, { chunkSize = 8 * 1024 * 1024 } = {}) {
      let offset = 0;
      let etag = null;
      return new ReadableStream({
        async pull(controller) {
          if (offset >= size) {
            controller.close();
            return;
          }
          const end = Math.min(size - 1, offset + chunkSize - 1);
          let bytes = null;
          for (let attempt = 1; attempt <= 4 && !bytes; attempt++) {
            try {
              const res = await call("GET", `/machines/${id}/files/content`, { query: { path }, headers: { Range: `bytes=${offset}-${end}`, ...(etag ? { "If-Range": etag } : {}) }, raw: true, timeoutMs: 120000 });
              etag = etag || res.headers.get("etag");
              const buf = new Uint8Array(await res.arrayBuffer());
              if (buf.length !== end - offset + 1) throw new InstaBoxError(502, "short_read", `Range read returned ${buf.length} bytes for ${offset}-${end}.`);
              bytes = buf;
            } catch (err) {
              if (attempt === 4) {
                controller.error(err);
                return;
              }
              await new Promise((r) => setTimeout(r, 1000 * attempt));
            }
          }
          offset += bytes.length;
          controller.enqueue(bytes);
        },
      });
    },
    async activityLease(id, leaseId, ttlSeconds = 3600) {
      return call("PUT", `/machines/${id}/activity-leases/${encodeURIComponent(leaseId)}`, {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ttlSeconds: Math.min(3600, Math.max(30, ttlSeconds)) }),
      });
    },
    async releaseLease(id, leaseId) {
      try {
        return await call("DELETE", `/machines/${id}/activity-leases/${encodeURIComponent(leaseId)}`);
      } catch (err) {
        if (err.status === 404) return null;
        throw err;
      }
    },
    async usage() {
      try {
        return await call("GET", "/usage");
      } catch {
        return null;
      }
    },
  };
}

export { bytesToBase64 };
