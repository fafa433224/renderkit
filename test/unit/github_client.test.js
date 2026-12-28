/**
 * Contract tests: edge/lib/github.js (the real client) against the GitHub subset of
 * scripts/instabox-mock.js, plus the emulator's GitHub routes at the HTTP level.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { createGitHub, GitHubError } from "../../edge/lib/github.js";
import { createMockServer } from "../../scripts/instabox-mock.js";

const TOKEN = "gh-token";
const REPO = "fafa433224/renderkit";
const servers = [];
async function mock(opts = {}) {
  const srv = await createMockServer({ port: 0, quiet: true, noNodeModules: true, ghToken: TOKEN, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "rk-ghc-")), ...opts });
  servers.push(srv);
  return srv;
}
const client = (srv, over = {}) => createGitHub({ GITHUB_API_BASE: srv.githubBase, GITHUB_REPO: REPO, GH_PAT: TOKEN, ...over });
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const failed = (p) =>
  p.then(
    () => assert.fail("expected the call to reject"),
    (err) => err
  );
after(async () => {
  for (const s of servers.splice(0)) await s.close();
});

/** Raw GitHub-API request against the emulator, sent the way the client sends them (binary bodies stay binary). */
async function api(srv, method, p, { body, headers } = {}) {
  const h = { Authorization: `Bearer ${TOKEN}`, ...(headers || {}) };
  if (body !== undefined && !(body instanceof Uint8Array)) {
    h["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  const res = await fetch(srv.githubBase + p, { method, headers: h, body });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, headers: res.headers, text, json };
}
const contents = (p) => `/repos/${REPO}/contents/${p}`;
const makeRelease = (srv, tag = "videos-v2") => api(srv, "POST", `/repos/${REPO}/releases`, { body: { tag_name: tag, name: `RenderKit ${tag}` } }).then((r) => r.json);

describe("github client — configuration and errors", () => {
  test("missing repo/token → GitHubError(500) without a request; wrong token → 401; unreachable → 503", async () => {
    const srv = await mock();
    const none = await failed(createGitHub({ GITHUB_API_BASE: srv.githubBase }).readTextFile("docs/videos.json"));
    assert.ok(none instanceof GitHubError);
    assert.equal(none.status, 500);
    assert.match(none.message, /GITHUB_REPO \/ GH_PAT secrets are not configured/);
    const wrong = await failed(client(srv, { GH_PAT: "nope" }).readTextFile("docs/videos.json"));
    assert.equal(wrong.status, 401);
    assert.match(wrong.message, /→ 401/);
    assert.match(wrong.message, /Bad credentials/);
    assert.equal(typeof wrong.body, "string");
    const down = await failed(createGitHub({ GITHUB_API_BASE: "http://127.0.0.1:9/gh", GITHUB_REPO: REPO, GH_PAT: "t" }).listAssets({ id: 1 }));
    assert.equal(down.status, 503);
    assert.match(down.message, /unreachable/);
    assert.equal(client(srv).repo, REPO);
    assert.deepEqual(client(srv).repoParts(), { owner: "fafa433224", name: "renderkit" });
  });

  test("withRetry retries 5xx with backoff (0.7 s, 1.4 s) and does not retry 4xx", async () => {
    let hits = 0;
    const flaky = http.createServer((req, res) => {
      hits++;
      if (req.url.includes("/tags/other")) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "Not Found" }));
      } else if (hits <= 2) {
        res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "1" });
        res.end(JSON.stringify({ message: "upstream" }));
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: 7, tag_name: "videos-v2" }));
      }
    });
    await new Promise((r) => flaky.listen(0, "127.0.0.1", r));
    servers.push({ close: () => new Promise((r) => flaky.close(r)) });
    const gh = createGitHub({ GITHUB_API_BASE: `http://127.0.0.1:${flaky.address().port}/gh`, GITHUB_REPO: REPO, GH_PAT: "t" });
    const started = Date.now();
    const rel = await gh.ensureRelease("videos-v2");
    assert.equal(rel.id, 7, "succeeds on the third attempt");
    assert.equal(hits, 3);
    assert.ok(Date.now() - started >= 700 + 1400 - 50, "backed off 0.7 s then 1.4 s");
    const t0 = Date.now();
    const created = await gh.ensureRelease("other");
    assert.equal(created.id, 7, "a missing tag is not an error: the release is created (GET 404 -> POST)");
    assert.equal(hits, 5, "no retry on 404: one GET, then one POST");
    assert.ok(Date.now() - t0 < 500);
  });
});

describe("github client — contents API", () => {
  test("readTextFile: missing → {text:null}; commitTextFile creates then updates; UTF-8 survives", async () => {
    const srv = await mock();
    const gh = client(srv);
    assert.deepEqual(await gh.readTextFile("docs/videos.json"), { text: null, sha: null }, "404 → null, not an exception");
    const listText = JSON.stringify([{ id: "job_1", title: "Héllo 🎬 — Render" }], null, 2) + "\n";
    const created = await gh.commitTextFile("docs/videos.json", listText, "feat(gallery): publish job_1");
    assert.equal(created.content.type, "file");
    assert.equal(created.content.path, "docs/videos.json");
    assert.equal(Buffer.from(created.content.content, "base64").toString("utf8"), listText, "the commit echo round-trips");
    assert.equal(created.commit.message, "feat(gallery): publish job_1");
    assert.match(created.commit.sha, /^[0-9a-f]{40}$/);
    const read = await gh.readTextFile("docs/videos.json");
    assert.equal(read.text, listText, "UTF-8 intact (v1 corrupted titles through Latin-1)");
    assert.match(read.sha, /^[0-9a-f]{40}$/);
    await gh.commitTextFile("docs/videos.json", "[{}]\n", "feat(gallery): update");
    const after = await gh.readTextFile("docs/videos.json");
    assert.equal(after.text, "[{}]\n");
    assert.equal(fs.readFileSync(path.join(srv.dataDir, "gh", "fafa433224", "renderkit", "contents", "docs", "videos.json"), "utf8"), "[{}]\n", "stored under <dataDir>/gh/<owner>/<repo>/contents/");
    assert.equal((await gh.readTextFile("docs/ghost.json")).text, null, "nested missing paths → null");
  });

  test("commitTextFile retries on a stale sha (409) by re-reading the file", async () => {
    const srv = await mock();
    const gh = client(srv);
    await gh.commitTextFile("docs/films.json", "[]\n", "seed");
    const current = (await gh.readTextFile("docs/films.json")).sha;
    assert.match(current, /^[0-9a-f]{40}$/);
    const original = gh.readTextFile.bind(gh);
    let calls = 0;
    gh.readTextFile = async (p) => {
      calls++;
      // First read returns a sha that is already stale (as if another writer committed in between).
      return calls === 1 ? { text: "[]\n", sha: "0".repeat(40) } : original(p);
    };
    const out = await gh.commitTextFile("docs/films.json", "[{}]\n", "with retry");
    assert.equal(calls, 2, "one stale attempt, then a fresh read");
    assert.notEqual(out.content.sha, current);
    assert.equal((await original("docs/films.json")).text, "[{}]\n");
  });
});

describe("github client — releases & assets", () => {
  test("ensureRelease returns an existing release (with upload_url on the emulator) and never creates a duplicate", async () => {
    const srv = await mock();
    const gh = client(srv);
    const made = await makeRelease(srv);
    const rel = await gh.ensureRelease("videos-v2", "RenderKit renders", "body");
    assert.equal(rel.id, made.id);
    assert.equal(rel.tag_name, "videos-v2");
    assert.equal(rel.html_url, `https://github.example/${REPO}/releases/tag/videos-v2`);
    assert.equal(rel.upload_url, `${srv.url}/gh/repos/${REPO}/releases/${rel.id}/assets{?name,label}`);
    assert.equal(rel.draft, false);
    assert.deepEqual(rel.assets, []);
    const again = await api(srv, "POST", `/repos/${REPO}/releases`, { body: { tag_name: "videos-v2" } });
    assert.equal(again.status, 200, "POST is get-or-create by tag_name");
    assert.equal(again.json.id, rel.id);
    assert.equal((await api(srv, "GET", `/repos/${REPO}/releases`)).json.length, 1);
    assert.equal((await api(srv, "GET", `/repos/${REPO}/releases/tags/ghost`)).status, 404);
    assert.equal((await api(srv, "GET", `/repos/${REPO}/releases/${rel.id}`)).status, 200);
    assert.equal((await api(srv, "POST", `/repos/${REPO}/releases`, { body: { tag_name: "bad tag!" } })).status, 422);
  });

  test("BUG: ensureRelease must create a missing release (first publish to a new tag)", { todo: "edge/lib/github.js:76-78 — req() throws GitHubError(404) for GET /releases/tags/{tag} before the POST can run, so a tag that does not exist yet is never created: the first v2 publish fails with publish_failed unless the release was created by hand" }, async () => {
    const gh = client(await mock());
    const rel = await gh.ensureRelease("brand-new-tag", "n", "b");
    assert.equal(rel.tag_name, "brand-new-tag");
    assert.ok(rel.id > 0);
  });

  test("listAssets: empty, then populated by a raw upload; per_page/page honoured", async () => {
    const srv = await mock();
    const gh = client(srv);
    const rel = await makeRelease(srv);
    assert.deepEqual(await gh.listAssets(rel), []);
    const up = await api(srv, "POST", `/repos/${REPO}/releases/${rel.id}/assets?name=job_a.mp4`, { body: new TextEncoder().encode("MP4BYTES"), headers: { "Content-Type": "video/mp4" } });
    assert.equal(up.status, 201);
    const list = await gh.listAssets(rel);
    assert.equal(list.length, 1);
    assert.equal(list[0].name, "job_a.mp4");
    assert.equal(list[0].size, 8);
    assert.equal(list[0].browser_download_url, `${srv.url}/ghasset/job_a.mp4`);
    assert.equal(await (await fetch(list[0].browser_download_url)).text(), "MP4BYTES");
  });

  test("uploadAsset uploads bytes / ReadableStream bodies and replaces same-name assets", async () => {
    const srv = await mock();
    const gh = client(srv);
    const rel = await makeRelease(srv);
    const video = new TextEncoder().encode("MP4BYTES-0123456789");
    const a1 = await gh.uploadAsset(rel, "job_a.mp4", video, "video/mp4", video.length);
    assert.equal(a1.name, "job_a.mp4");
    assert.equal(a1.size, video.length);
    assert.equal(a1.content_type, "video/mp4");
    assert.equal(a1.state, "uploaded");
    assert.equal(a1.browser_download_url, `${srv.url}/ghasset/job_a.mp4`);
    assert.equal(await (await fetch(a1.browser_download_url)).text(), "MP4BYTES-0123456789");
    assert.equal((await fetch(a1.browser_download_url, { method: "HEAD" })).status, 200);
    const bytes = new Uint8Array([0, 255, 1, 2, 3, 0, 0, 7]);
    const a2 = await gh.uploadAsset(rel, "job_a.jpg", new Response(bytes).body, "image/jpeg");
    assert.equal(a2.size, bytes.length);
    assert.deepEqual([...new Uint8Array(await (await fetch(a2.browser_download_url)).arrayBuffer())], [...bytes]);
    assert.deepEqual((await gh.listAssets(rel)).map((a) => a.name).sort(), ["job_a.jpg", "job_a.mp4"]);
    const a3 = await gh.uploadAsset(rel, "job_a.mp4", new TextEncoder().encode("NEW"), "video/mp4", 3);
    assert.notEqual(a3.id, a1.id, "a new asset id");
    assert.equal((await gh.listAssets(rel)).length, 2, "replaced, not duplicated");
    assert.equal(await (await fetch(a3.browser_download_url)).text(), "NEW");
    assert.equal((await api(srv, "GET", `/repos/${REPO}/releases/assets/${a1.id}`)).status, 404, "the replaced asset is gone");
  });

  test("releases/assets/contents persist across an emulator restart", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rk-ghp-"));
    const a = await mock({ dataDir });
    const gh = client(a);
    const rel = await makeRelease(a);
    const up = await api(a, "POST", `/repos/${REPO}/releases/${rel.id}/assets?name=job_p.mp4`, { body: new TextEncoder().encode("PERSISTED"), headers: { "Content-Type": "video/mp4" } });
    assert.equal(up.status, 201);
    await gh.commitTextFile("docs/videos.json", "[{}]\n", "m");
    await a.close();
    servers.pop();
    const b = await mock({ dataDir });
    const gh2 = client(b);
    const rel2 = await gh2.ensureRelease("videos-v2");
    assert.equal(rel2.id, rel.id, "release ids are stable");
    assert.deepEqual((await gh2.listAssets(rel2)).map((x) => x.name), ["job_p.mp4"]);
    assert.equal(await (await fetch(`${b.url}/ghasset/job_p.mp4`)).text(), "PERSISTED");
    assert.equal((await gh2.readTextFile("docs/videos.json")).text, "[{}]\n");
    assert.equal((await api(b, "GET", `/repos/${REPO}/releases`)).json[0].assets[0].name, "job_p.mp4", "releaseView embeds assets");
  });
});

describe("emulator — GitHub routes", () => {
  test("auth is required; unknown routes are GitHub-shaped 404s", async () => {
    const srv = await mock();
    for (const [p, m] of [["/repos/fafa433224/renderkit/contents/x", "GET"], ["/repos/fafa433224/renderkit/releases", "GET"]]) {
      const none = await api(srv, m, p, { headers: { Authorization: "" } });
      assert.equal(none.status, 401);
      assert.equal(none.json.message, "Bad credentials");
    }
    const nf = await api(srv, "GET", "/repos/fafa433224/renderkit/nope");
    assert.equal(nf.status, 404);
    assert.equal(nf.json.message, "Not Found");
    assert.equal(nf.json.documentation_url, "https://docs.github.com/rest");
    const repo = await api(srv, "GET", `/repos/${REPO}`);
    assert.equal(repo.status, 200);
    assert.equal(repo.json.default_branch, "main");
    assert.equal((await api(srv, "POST", `/repos/${REPO}/releases/not-a-number/assets`)).status, 404);
  });

  test("contents: GET file/dir/404; PUT create/update, sha checks, base64 + message validation, branch", async () => {
    const srv = await mock();
    const missing = await api(srv, "GET", contents("docs/videos.json") + "?ref=main");
    assert.equal(missing.status, 404);
    assert.equal((await api(srv, "PUT", contents("docs/videos.json"), { body: { content: b64("x") } })).status, 422, "message required");
    assert.equal((await api(srv, "PUT", contents("docs/videos.json"), { body: { message: "m", content: "!!!notbase64" } })).status, 422, "content must be base64");
    assert.equal((await api(srv, "PUT", contents("docs/videos.json"), { body: { message: "m", content: b64("x"), branch: "dev" } })).status, 422, "only main exists");
    const created = await api(srv, "PUT", contents("docs/videos.json"), { body: { message: "first", content: b64("[1]\n"), branch: "main" } });
    assert.equal(created.status, 201);
    assert.equal(created.json.content.type, "file");
    assert.equal(created.json.content.encoding, "base64");
    assert.equal(created.json.content.size, 4);
    assert.equal(created.json.content.sha, crypto.createHash("sha1").update("blob 4\0").update("[1]\n").digest("hex"), "git blob sha");
    assert.equal(created.json.commit.message, "first");
    const got = await api(srv, "GET", contents("docs/videos.json"));
    assert.equal(Buffer.from(got.json.content, "base64").toString(), "[1]\n");
    assert.equal(got.json.sha, created.json.content.sha);
    assert.equal((await api(srv, "PUT", contents("docs/videos.json"), { body: { message: "upd", content: b64("[2]\n") } })).status, 422, "updating an existing file requires its sha");
    assert.equal((await api(srv, "PUT", contents("docs/videos.json"), { body: { message: "upd", content: b64("[2]\n"), sha: "0".repeat(40) } })).status, 409, "stale sha → conflict");
    const ok = await api(srv, "PUT", contents("docs/videos.json"), { body: { message: "upd", content: b64("[2]\n"), sha: got.json.sha } });
    assert.equal(ok.status, 200);
    const dir = await api(srv, "GET", "/repos/fafa433224/renderkit/contents/docs");
    assert.ok(Array.isArray(dir.json));
    assert.equal(dir.json[0].type, "file");
    assert.equal(dir.json[0].path, "docs/videos.json");
    assert.equal((await api(srv, "GET", "/repos/fafa433224/renderkit/contents/../etc/passwd")).status, 404, "no traversal");
    assert.equal((await api(srv, "DELETE", contents("docs/videos.json"), { body: { message: "rm", sha: ok.json.content.sha } })).status, 200);
    assert.equal((await api(srv, "GET", contents("docs/videos.json"))).status, 404);
  });

  test("assets upload: binary body, name validation, serving, replacement and removal", async () => {
    const srv = await mock();
    const rel = await makeRelease(srv);
    const body = new Uint8Array(2048).fill(7);
    assert.equal((await api(srv, "POST", `/repos/${REPO}/releases/${rel.id}/assets?name=${encodeURIComponent("clips/job.mp4")}`, { body, headers: { "Content-Type": "video/mp4" } })).status, 422, "slashes are not allowed in asset names");
    const ok = await api(srv, "POST", `/repos/${REPO}/releases/${rel.id}/assets?name=job_1.mp4`, { body, headers: { "Content-Type": "video/mp4" } });
    assert.equal(ok.status, 201);
    assert.equal(ok.json.size, 2048);
    assert.equal(ok.json.digest, `sha256:${crypto.createHash("sha256").update(body).digest("hex")}`);
    const served = await fetch(ok.json.browser_download_url);
    assert.equal(served.headers.get("content-type"), "video/mp4");
    assert.equal((await served.arrayBuffer()).byteLength, 2048);
    const again = await api(srv, "POST", `/repos/${REPO}/releases/${rel.id}/assets?name=job_1.mp4`, { body: new Uint8Array(3), headers: { "Content-Type": "video/mp4" } });
    assert.equal(again.status, 201);
    assert.notEqual(again.json.id, ok.json.id);
    assert.equal((await api(srv, "GET", `/repos/${REPO}/releases/${rel.id}/assets`)).json.length, 1, "same name → replaced");
    assert.equal((await fetch(again.json.browser_download_url)).headers.get("content-length"), "3");
    assert.equal((await api(srv, "DELETE", `/repos/${REPO}/releases/assets/${ok.json.id}`)).status, 404, "the replaced one is already gone");
    assert.equal((await fetch(`${srv.url}/ghasset/missing.bin`)).status, 404);
  });
});
