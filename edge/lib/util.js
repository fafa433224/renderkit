/** RenderKit v2 — shared pure utilities for the control plane (Workers-runtime safe). */

export function jsonResponse(body, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  return new Response(JSON.stringify(body, null, 2) + "\n", { status, headers });
}

export function textResponse(body, status = 200, type = "text/plain; charset=utf-8", extraHeaders = {}) {
  return new Response(body, { status, headers: new Headers({ "Content-Type": type, "Cache-Control": "no-store", ...extraHeaders }) });
}

export function errorBody(code, message, extra = {}) {
  return { error: { code, message, ...extra } };
}

export class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
  toBody() {
    return errorBody(this.code, this.message, this.extra);
  }
}

export function newId(prefix) {
  const hex = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${hex}`;
}

export function nowIso() {
  return new Date().toISOString();
}

/** Constant-time-ish string compare (works across runtimes). */
export function safeEqual(a, b) {
  const ab = new TextEncoder().encode(String(a || ""));
  const bb = new TextEncoder().encode(String(b || ""));
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Base64 helpers that handle UTF-8 and large inputs (no stack overflow). */
export function bytesToBase64(bytes) {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

export function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function utf8ToBase64(text) {
  return bytesToBase64(new TextEncoder().encode(text));
}

export function base64ToUtf8(b64) {
  return new TextDecoder("utf-8").decode(base64ToBytes(b64.replace(/\s+/g, "")));
}

export function truncate(s, n) {
  const str = String(s ?? "");
  return str.length > n ? str.slice(0, n - 1) + "…" : str;
}

export function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

export function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function toSafeInt(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return clamp(Math.round(n), min, max);
}

export function toNum(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return clamp(n, min, max);
}

export function cleanText(s, max) {
  // strip control chars (keep \n \t), normalize, trim, bound
  return String(s ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").replace(/\u200B/g, "").trim().slice(0, max);
}

export function isValidHexColor(s) {
  return typeof s === "string" && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(s);
}

/** Damerau–Levenshtein for "did you mean" hints. */
export function closest(word, candidates) {
  let best = null;
  let bestDist = Infinity;
  const w = String(word).toLowerCase();
  for (const c of candidates) {
    const d = levenshtein(w, c.toLowerCase());
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return bestDist <= Math.max(2, Math.floor(w.length / 3)) ? best : null;
}

export function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

export function parsePositiveInt(v, def) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : def;
}

export function timeToSeconds(str) {
  // RFC 3339 → epoch seconds
  const t = Date.parse(str);
  return Number.isFinite(t) ? t / 1000 : null;
}

export function userDigest(req) {
  // Privacy-preserving per-client key: salted hash of IP (+ agent) so raw IPs are never stored.
  const ip = (req?.headers && (req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip")) || "unknown").split(",")[0].trim();
  return sha256Hex(`rk-salt|${ip}`).then((h) => h.slice(0, 24));
}

export function agentName(req) {
  const ua = (req?.headers?.get("user-agent") || "").slice(0, 120);
  return ua || "unknown-agent";
}

export function sse(event, data, id) {
  return `event: ${event}\n${id !== undefined ? `id: ${id}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`;
}

export async function readJsonBody(req, maxBytes) {
  const len = Number(req.headers.get("content-length") || 0);
  if (len && len > maxBytes) throw new ApiError(413, "payload_too_large", `Request body exceeds ${(maxBytes / 1024).toFixed(0)} KiB.`);
  const text = await req.text();
  if (text.length > maxBytes) throw new ApiError(413, "payload_too_large", `Request body exceeds ${(maxBytes / 1024).toFixed(0)} KiB.`);
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json", "Request body is not valid JSON.");
  }
}

export function publicUrl(origin, path) {
  return `${origin}${path}`;
}
