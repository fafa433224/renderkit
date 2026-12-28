/**
 * RenderKit v2 — typed API client (same origin: the control plane serves the Studio).
 * All endpoints are also documented at GET /openapi.json and in GET /llms.txt.
 */
import type { Capabilities, FilmInput, FilmRecord, GalleryData, Health, JobRecord, RenderSpecInput } from "../types/renderkit";

export class ApiError extends Error {
  status: number;
  code: string;
  body: Record<string, unknown>;
  constructor(status: number, code: string, message: string, body: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

async function request<T>(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T> {
  const ctrl = new AbortController();
  const timer = timeoutMs ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(path, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json", Accept: "application/json" } : { Accept: "application/json" },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    if (!res.ok) {
      const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
      throw new ApiError(res.status, err?.code || `http_${res.status}`, err?.message || text.slice(0, 200) || res.statusText, (data as Record<string, unknown>) || {});
    }
    return data as T;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export const api = {
  health: () => request<Health>("GET", "/health"),
  capabilities: () => request<Capabilities>("GET", "/api/capabilities"),

  /** Validate + cost-estimate a spec without submitting. Throws ApiError on 4xx. */
  estimate: (spec: RenderSpecInput) =>
    request<{ valid: true; warnings: string[]; estimate: import("../types/renderkit").Estimate }>("POST", "/estimate", spec),

  /** Submit a render. Returns the queued/running job (202). `wait` long-polls up to wait seconds. */
  render: (spec: RenderSpecInput, wait = 0) => request<JobRecord>("POST", `/render?wait=${wait}`, spec),

  /** Submit a multi-chapter film. */
  film: (film: FilmInput, wait = 0) => request<FilmRecord>("POST", `/api/films?wait=${wait}`, film),
  getFilm: (id: string) => request<FilmRecord>("GET", `/films/${encodeURIComponent(id)}`),

  status: (id: string, wait = 0) => request<JobRecord>("GET", `/status/${encodeURIComponent(id)}${wait ? `?wait=${wait}` : ""}`),
  listJobs: (limit = 20, state?: string) => request<{ jobs: JobRecord[] }>("GET", `/api/jobs?limit=${limit}${state ? `&state=${state}` : ""}`),
  cancel: (id: string) => request<JobRecord>("DELETE", `/jobs/${encodeURIComponent(id)}`),

  gallery: () => request<GalleryData>("GET", "/api/gallery"),

  /** Raw MCP JSON-RPC call (tools/list etc.). */
  mcp: (body: Record<string, unknown>) => request<Record<string, unknown>>("POST", "/mcp", body, 70000),
};

export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m ? `${m}:${String(r).padStart(2, "0")}` : `${r}s`;
}

export function formatBytes(b: number): string {
  if (b > 1e9) return `${(b / 1e9).toFixed(2)} GB`;
  if (b > 1e6) return `${(b / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(b / 1e3))} KB`;
}
