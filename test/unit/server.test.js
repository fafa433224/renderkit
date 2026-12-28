/**
 * server.ts — the thin local server for dist/: streaming reverse proxy to the control plane + SPA fallback.
 * The real file is spawned with `node server.ts` (type stripping), so this covers what `npm run serve` runs.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SERVER = path.join(ROOT, "server.ts");
const DIST = path.join(ROOT, "dist");
const canStripTypes = !!process.features.typescript; // Node >= 22.6 (23.x needs --experimental-strip-types)
const indexHtml = fs.existsSync(path.join(DIST, "index.html")) ? fs.readFileSync(path.join(DIST, "index.html")) : null;
const assetFiles = fs.existsSync(path.join(DIST, "assets")) ? fs.readdirSync(path.join(DIST, "assets")).filter((f) => /\.(js|css)$/.test(f)) : [];

const freePort = (preferred) =>
  new Promise((resolve) => {
    const attempt = (port) => {
      const s = net.createServer();
      s.once("error", () => (port ? attempt(0) : resolve(0)));
      s.listen(port, "127.0.0.1", () => {
        const p = s.address().port;
        s.close(() => resolve(p));
      });
    };
    attempt(preferred);
  });

/** Stub control plane: echoes what it received, streams a big body, answers slowly on demand. */
function stubUpstream() {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url, "http://stub");
      seen.push({ method: req.method, url: req.url, headers: req.headers });
      if (url.pathname === "/api/big") {
        const buf = Buffer.alloc(3 * 1024 * 1024 + 7, 0xab);
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(buf.length) });
        return res.end(buf);
      }
      if (url.pathname === "/api/slow") {
        setTimeout(() => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"slow":true}');
        }, 1500);
        return;
      }
      const body = Buffer.concat(chunks);
      const status = Number(url.searchParams.get("status")) || 200;
      res.writeHead(status, { "Content-Type": "application/json", "X-Upstream": "yes", "Cache-Control": "public, max-age=60" });
      res.end(
        JSON.stringify({
          method: req.method,
          url: req.url,
          host: req.headers.host,
          contentType: req.headers["content-type"] || null,
          contentLength: req.headers["content-length"] || null,
          bodyBytes: body.length,
          bodySha: crypto.createHash("sha256").update(body).digest("hex"),
          body: body.length < 2000 ? body.toString("utf8") : null,
        }),
      );
    });
  });
  return {
    server,
    seen,
    listen: () => new Promise((r) => server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${server.address().port}`))),
    close: () =>
      new Promise((r) => {
        server.closeAllConnections?.();
        server.close(() => r());
      }),
  };
}

describe("server.ts — local server for the Studio build", { skip: canStripTypes ? false : `node ${process.version} cannot run .ts files directly (needs >= 22.6)` }, () => {
  let stub;
  let child;
  let base;
  let upstreamUrl;
  let output = "";
  const proxied = async (p) => (await fetch(`${base}${p}`)).headers.get("x-upstream");

  before(async () => {
    stub = stubUpstream();
    upstreamUrl = await stub.listen();
    const port = await freePort(0);
    child = spawn(process.execPath, [SERVER], { cwd: ROOT, env: { ...process.env, PORT: String(port), RENDERKIT_API: `${upstreamUrl}/` }, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (c) => (output += c.toString()));
    child.stderr.on("data", (c) => (output += c.toString()));
    base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 80; i++) {
      if (child.exitCode !== null) throw new Error(`server.ts exited early (${child.exitCode}):\n${output}`);
      try {
        if ((await fetch(`${base}/health`)).status === 200) {
          assert.match(output, /listening on/, "startup banner");
          return;
        }
      } catch {
        /* not up yet */
      }
      await sleep(100);
    }
    throw new Error(`server.ts did not come up:\n${output}`);
  });
  after(async () => {
    if (child && child.exitCode === null) {
      const exited = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      await Promise.race([exited, sleep(5000)]);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    if (stub && stub.server.listening) await stub.close();
  });

  test("API paths are streamed to the control plane with method, path+query, body and Host intact", async () => {
    const res = await fetch(`${base}/api/capabilities?x=1&y=two`);
    assert.equal(res.status, 200, "status from upstream");
    assert.equal(res.headers.get("x-upstream"), "yes", "upstream headers forwarded");
    assert.equal(res.headers.get("cache-control"), "public, max-age=60");
    assert.equal(res.headers.get("x-powered-by"), null);
    const got = await res.json();
    assert.equal(got.method, "GET");
    assert.equal(got.url, "/api/capabilities?x=1&y=two", "path + query forwarded verbatim");
    assert.equal(got.host, new URL(upstreamUrl).host, "Host rewritten to the upstream");

    const payload = { scene: "kinetic-type", text: { lines: ["Héllo 🎬", "world"] }, duration: 6 };
    const posted = await fetch(`${base}/render?wait=1`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const echo = await posted.json();
    assert.equal(echo.method, "POST");
    assert.equal(echo.url, "/render?wait=1");
    assert.equal(echo.contentType, "application/json");
    assert.equal(Number(echo.contentLength), Buffer.byteLength(JSON.stringify(payload)));
    assert.deepEqual(JSON.parse(echo.body), payload);

    const bin = crypto.randomBytes(2 * 1024 * 1024);
    const up = await fetch(`${base}/api/upload`, { method: "PUT", headers: { "Content-Type": "video/mp4" }, body: bin });
    const echoed = await up.json();
    assert.equal(echoed.method, "PUT");
    assert.equal(echoed.bodyBytes, bin.length);
    assert.equal(echoed.bodySha, crypto.createHash("sha256").update(bin).digest("hex"), "binary body arrives unbuffered and intact");

    // A streaming (chunked, no Content-Length) request body is forwarded byte for byte.
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode("part1-"));
        c.enqueue(new TextEncoder().encode("part2"));
        c.close();
      },
    });
    const chunked = await fetch(`${base}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: stream, duplex: "half" });
    assert.equal((await chunked.json()).body, "part1-part2");
  });

  test("large and slow responses are streamed through untouched", async () => {
    const big = await fetch(`${base}/api/big`);
    assert.equal(big.headers.get("content-length"), String(3 * 1024 * 1024 + 7));
    const buf = Buffer.from(await big.arrayBuffer());
    assert.equal(buf.length, 3 * 1024 * 1024 + 7);
    assert.ok(buf.every((b) => b === 0xab));
    const slow = await fetch(`${base}/api/slow`);
    assert.deepEqual(await slow.json(), { slow: true }, "a 1.5 s upstream pause survives the proxy");
  });

  test("upstream status codes are preserved", async () => {
    const teapot = await fetch(`${base}/status/job_x?status=418`);
    assert.equal(teapot.status, 418);
    assert.equal((await teapot.json()).url, "/status/job_x?status=418");
    const nf = await fetch(`${base}/status/job_x?status=404`);
    assert.equal(nf.status, 404);
  });

  test("exactly the Worker's API paths are proxied", async () => {
    for (const p of ["/api/jobs", "/api/mcp", "/api/health", "/render", "/render?wait=50", "/render/", "/jobs/job_1/retry", "/status/job_1", "/films/film_1", "/mcp", "/mcp.json", "/health", "/healthz", "/llms.txt", "/llms-full.txt", "/openapi.json", "/.well-known/oauth-protected-resource", "/estimate"]) {
      assert.equal(await proxied(p), "yes", `${p} is proxied`);
    }
    for (const p of ["/renders", "/llms.txt.bak", "/api", "/jobs", "/.well-known", "/render.js", "/well-known/x"]) {
      assert.notEqual(await proxied(p), "yes", `${p} is not proxied`);
    }
  });

  test("unreachable control plane → 502 JSON api_unreachable; static files keep being served", async () => {
    await stub.close(); // the proxy target is gone
    const res = await fetch(`${base}/api/gallery`);
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.equal(body.error.code, "api_unreachable");
    assert.match(body.error.message, /RENDERKIT_API/);
    if (indexHtml) assert.equal((await fetch(`${base}/`)).status, 200, "static files still served");
  });

  test("dist/ is served with an SPA fallback and long-lived cache for hashed assets", { skip: indexHtml ? false : "dist/index.html missing (run npm run build)" }, async () => {
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    assert.match(home.headers.get("content-type"), /text\/html/);
    assert.equal(home.headers.get("cache-control"), "no-cache");
    assert.deepEqual(Buffer.from(await home.arrayBuffer()), indexHtml);

    const deep = await fetch(`${base}/gallery`, { headers: { Accept: "text/html" } });
    assert.equal(deep.status, 200, "SPA fallback for a client route");
    assert.equal(await deep.text(), indexHtml.toString());

    const missing = await fetch(`${base}/assets/nope-123.js`);
    assert.equal(missing.status, 404, "missing assets are 404, never index.html");
    assert.match(await missing.text(), /^Not found: \/assets\/nope-123\.js/);
    assert.equal((await fetch(`${base}/favicon.ico`)).status, 404);

    if (assetFiles.length) {
      const asset = await fetch(`${base}/assets/${assetFiles[0]}`);
      assert.equal(asset.status, 200);
      assert.equal(asset.headers.get("cache-control"), "public, max-age=31536000, immutable");
    }
  });
});
