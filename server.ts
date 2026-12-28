/// <reference types="node" />
/**
 * RenderKit v2 — thin local server for the Studio build.
 *
 * Serves `dist/` (static assets, `index.html` as the SPA fallback) and reverse-proxies the control plane
 * (a Cloudflare Worker: the public deployment by default, or your own `wrangler dev` / the local emulator stack
 * through `RENDERKIT_API`). Request and response bodies are streamed, never buffered: the MCP endpoint, the
 * `?wait=` long-polls, the SSE progress stream and binary downloads all pass through unchanged.
 *
 *   npm run serve                                   # node server.ts — Node >= 22.6 strips the types itself (tsx works too)
 *   PORT=9000 RENDERKIT_API=http://127.0.0.1:8787 node server.ts
 *
 * Proxied paths (exactly what the Worker serves besides the Studio — see edge/worker.js): /api/*, /render,
 * /render/*, /jobs/*, /status/*, /films/*, /mcp*, /health*, /llms*.txt, /openapi.json, /.well-known/*, /estimate.
 * Everything else is looked up in dist/; extension-less paths that accept HTML fall back to the SPA.
 */
import express from "express";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { setTimeout as exitTimer } from "node:timers";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(ROOT, "dist");
const PORT = Number(process.env.PORT) || 9000;
const API = (process.env.RENDERKIT_API ?? "https://renderkit.neuronbeyond.workers.dev").replace(/\/+$/, "");
const API_URL = new URL(API);

/** Headers that belong to a single transport connection and must never be forwarded. */
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "host"]);

const isProxied = (p: string): boolean =>
  p.startsWith("/api/") ||
  p === "/render" ||
  p.startsWith("/render/") ||
  p.startsWith("/jobs/") ||
  p.startsWith("/status/") ||
  p.startsWith("/films/") ||
  p.startsWith("/mcp") ||
  p.startsWith("/health") ||
  /^\/llms[^/]*\.txt$/.test(p) ||
  p === "/openapi.json" ||
  p.startsWith("/.well-known/") ||
  p === "/estimate";

function forwardHeaders(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || HOP_BY_HOP.has(name.toLowerCase())) continue;
    out[name] = value;
  }
  return out;
}

const app = express();
app.disable("x-powered-by");

// ---- control plane proxy (registered before static so /api, /mcp, … never fall into dist/)
app.use((req, res, next) => {
  if (!isProxied(req.path)) return next();
  const client = API_URL.protocol === "https:" ? https : http;
  const headers = forwardHeaders(req.headers);
  headers.host = API_URL.host;
  const upstream = client.request(
    { protocol: API_URL.protocol, hostname: API_URL.hostname, port: API_URL.port || undefined, method: req.method, path: req.originalUrl, headers, timeout: 0 },
    (up) => {
      if (res.headersSent) return up.resume();
      res.writeHead(up.statusCode ?? 502, forwardHeaders(up.headers));
      up.pipe(res);
      // When the browser goes away mid-stream (closed EventSource, cancelled download) stop reading too.
      res.on("close", () => up.destroy());
    },
  );
  upstream.on("timeout", () => upstream.destroy());
  upstream.on("error", (err: NodeJS.ErrnoException) => {
    if (res.headersSent) return res.destroy();
    if (!req.complete) req.resume();
    res.status(502).type("json").send({ error: { code: "api_unreachable", message: `Control plane unreachable at ${API}: ${err.message}. Set RENDERKIT_API to a running Worker (e.g. http://127.0.0.1:8787 for wrangler dev).` } });
  });
  req.on("error", () => upstream.destroy());
  req.pipe(upstream);
});

// ---- Studio build
if (fs.existsSync(path.join(DIST, "index.html"))) {
  app.use(
    express.static(DIST, {
      index: "index.html",
      setHeaders: (res, filePath) => {
        // Hashed bundles under /assets/ never change; everything else (index.html, fonts, copied assets) revalidates.
        res.setHeader("Cache-Control", /[\\/]assets[\\/]/.test(filePath) ? "public, max-age=31536000, immutable" : "no-cache");
      },
    }),
  );
  app.use((req, res) => {
    const accepts = req.headers.accept || "";
    const wantsHtml = req.method === "GET" && (accepts.includes("text/html") || !path.extname(req.path));
    // A missing asset (/assets/*.js, /src/assets/…) must be a 404, never index.html.
    if (!wantsHtml || path.extname(req.path)) return res.status(404).type("text/plain").send(`Not found: ${req.path}\n`);
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(DIST, "index.html"));
  });
} else {
  console.error(`server: ${DIST} has no index.html — run "npm run build" first (serving a placeholder and the proxy only)`);
  app.use((req, res) => {
    if (path.extname(req.path)) return res.status(404).type("text/plain").send(`Not found: ${req.path}\n`);
    res.type("html").send("<!doctype html><meta charset=utf-8><title>RenderKit</title><p>Studio build missing — run <code>npm run build</code>.</p>");
  });
}

const server = app.listen(PORT, () => {
  console.log(`RenderKit server listening on http://127.0.0.1:${PORT}`);
  console.log(`  Studio: ${DIST}${fs.existsSync(path.join(DIST, "index.html")) ? "" : " (missing — run npm run build)"}`);
  console.log(`  API proxy → ${API}  (change with RENDERKIT_API)`);
});
server.requestTimeout = 0; // long-polls (?wait=55) and the SSE progress stream may be quiet for minutes
server.keepAliveTimeout = 75_000;
server.headersTimeout = Math.max(60_000, server.keepAliveTimeout);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
    exitTimer(() => process.exit(0), 5000).unref();
  });
}
export { app, server, isProxied, API };
