/**
 * RenderKit v2 — GitHub client: Releases (video assets) + repo contents (gallery manifests).
 * All base64 handling is UTF-8 safe (v1 decoded manifests as Latin-1 and corrupted titles).
 */
import { apiBases } from "./config.js";
import { base64ToUtf8, utf8ToBase64 } from "./util.js";

export class GitHubError extends Error {
  constructor(status, message, body) {
    super(message);
    this.name = "GitHubError";
    this.status = status;
    this.body = body;
  }
}

function isRaw(body) {
  return body !== undefined && body !== null && (body instanceof Uint8Array || typeof body === "string" || typeof body.pipe === "function" || typeof body.getReader === "function");
}

export function createGitHub(env) {
  const base = apiBases(env).github;
  const repo = env.GITHUB_REPO;
  const token = env.GH_PAT;
  const headers = () => ({
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "RenderKit-v2-Worker",
    "X-GitHub-Api-Version": "2022-11-28",
  });

  async function req(method, path, { body, extraHeaders, timeoutMs } = {}) {
    if (!repo || !token) throw new GitHubError(500, "GITHUB_REPO / GH_PAT secrets are not configured.");
    let res;
    try {
      res = await fetch(base + path, {
        method,
        headers: { ...headers(), ...(isRaw(body) ? {} : { "Content-Type": "application/json" }), ...(extraHeaders || {}) },
        body: body === undefined ? undefined : isRaw(body) ? body : JSON.stringify(body),
        ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
      });
    } catch (err) {
      throw new GitHubError(503, `GitHub ${method} ${path} unreachable: ${err?.message || err}`);
    }
    if (!res.ok) {
      const text = await res.text();
      throw new GitHubError(res.status, `GitHub ${method} ${path} → ${res.status}: ${text.slice(0, 300)}`, text);
    }
    if (res.status === 204) return null;
    const ct = res.headers.get("content-type") || "";
    return ct.includes("json") ? res.json() : res.text();
  }

  async function withRetry(fn, tries = 3) {
    let last;
    for (let i = 0; i < tries; i++) {
      try {
        return await fn(i);
      } catch (err) {
        last = err;
        const transient = err instanceof GitHubError && (err.status === 429 || err.status >= 500 || err.status === 409);
        if (!transient || i === tries - 1) throw err;
        await new Promise((r) => setTimeout(r, 700 * (i + 1)));
      }
    }
    throw last;
  }

  return {
    repo,
    repoParts() {
      const [owner, name] = String(repo || "owner/repo").split("/");
      return { owner, name };
    },
    /** The release that receives rendered outputs (same metadata from the Durable Object and the Worker). */
    async ensureRenderRelease(tag) {
      return this.ensureRelease(tag, "RenderKit renders", "Videos rendered by RenderKit — code to video with SuperCollider music/SFX and Kokoro voiceover. Studio + MCP: https://renderkit.neuronbeyond.workers.dev");
    },
    async ensureRelease(tag, name, body) {
      return withRetry(async () => {
        const existing = await req("GET", `/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
        if (existing && existing.id) return existing;
        return req("POST", `/repos/${repo}/releases`, {
          body: { tag_name: tag, name: name || `RenderKit ${tag}`, body: body || "Rendered videos published by RenderKit (https://github.com/fafa433224/renderkit).", draft: false, prerelease: false },
        });
      });
    },
    async listAssets(release) {
      const assets = [];
      let page = 1;
      while (page <= 40) {
        const list = await req("GET", `/repos/${repo}/releases/${release.id}/assets?per_page=100&page=${page}`);
        if (!Array.isArray(list) || !list.length) break;
        assets.push(...list);
        if (list.length < 100) break;
        page++;
      }
      return assets;
    },
    /** Upload (replacing an asset of the same name). `bytes` may be a Uint8Array, a ReadableStream, or a function returning a fresh stream (retried uploads). */
    async uploadAsset(release, name, bytes, contentType = "application/octet-stream", contentLength, { retries = 3 } = {}) {
      return withRetry(async () => {
        const existing = (await this.listAssets(release)).find((a) => a.name === name);
        if (existing) await req("DELETE", `/repos/${repo}/releases/assets/${existing.id}`);
        const uploadBase = String(release.upload_url).replace(/\{.*$/, "");
        const hdrs = { ...headers(), "Content-Type": contentType, "User-Agent": "RenderKit-v2-Worker" };
        if (contentLength) hdrs["Content-Length"] = String(contentLength);
        let res;
        try {
          // streaming bodies need duplex in Node (tests) — workerd accepts the same flag
          const body = typeof bytes === "function" ? bytes() : bytes;
          const streaming = typeof ReadableStream !== "undefined" && body instanceof ReadableStream;
          res = await fetch(`${uploadBase}?name=${encodeURIComponent(name)}`, { method: "POST", headers: hdrs, body, ...(streaming ? { duplex: "half" } : {}) });
        } catch (err) {
          throw new GitHubError(503, `GitHub asset upload failed: ${err?.message || err}`);
        }
        if (!res.ok) throw new GitHubError(res.status, `GitHub asset upload → ${res.status}: ${(await res.text()).slice(0, 200)}`);
        try {
          return await res.json();
        } catch (err) {
          throw new GitHubError(502, `GitHub asset upload: answer could not be read: ${err?.message || err}`);
        }
      }, retries);
    },
    async readTextFile(path) {
      return withRetry(async () => {
        try {
          const file = await req("GET", `/repos/${repo}/contents/${path}?ref=main`);
          if (file && typeof file.content === "string") return { text: file.content ? base64ToUtf8(file.content) : "", sha: file.sha };
          return { text: "", sha: file.sha };
        } catch (err) {
          if (err instanceof GitHubError && err.status === 404) return { text: null, sha: null };
          throw err;
        }
      });
    },
    /** Commit a text file (creates or updates). Retries on sha conflicts. */
    async commitTextFile(path, text, message, branch = "main") {
      for (let i = 0; i < 4; i++) {
        const current = await this.readTextFile(path);
        const body = { message, content: utf8ToBase64(text), branch };
        if (current.sha) body.sha = current.sha;
        try {
          return await req("PUT", `/repos/${repo}/contents/${path}`, { body });
        } catch (err) {
          if (err instanceof GitHubError && (err.status === 409 || err.status === 422) && i < 3) {
            await new Promise((r) => setTimeout(r, 500));
            continue;
          }
          throw err;
        }
      }
      throw new GitHubError(409, `Could not update ${path} (sha conflicts).`);
    },
  };
}
