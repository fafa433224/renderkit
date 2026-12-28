/**
 * Unit tests for scripts/instabox-mock.js — the local InstaBox + GitHub emulator: auth, machine
 * lifecycle, exec (with the /data rewrite), files, leases, usage, fault knobs, persistence.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createMockServer, parseArgs, defaultOptions } from "../../scripts/instabox-mock.js";

const KEY = "test-key";
const servers = [];
async function mock(opts = {}) {
  const srv = await createMockServer({ port: 0, quiet: true, noNodeModules: true, bootMs: 80, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "rk-mock-")), ...opts });
  servers.push(srv);
  return srv;
}
after(async () => {
  for (const s of servers.splice(0)) await s.close();
});

async function api(srv, method, p, { key = KEY, body, headers, raw } = {}) {
  const h = { ...(key === null ? {} : { "X-API-Key": key }), ...(headers || {}) };
  if (body !== undefined && !(body instanceof Uint8Array) && typeof body !== "string") {
    h["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  const res = await fetch(srv.url + p, { method, headers: h, body });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, headers: res.headers, text, json, raw: text };
}
const create = (srv, extra = {}, headers = {}) => api(srv, "POST", "/v1/machines", { body: { snapshotId: srv.snapshots[0].id, vcpus: 4, memMiB: 8192, deleteAfterSeconds: 4200, metadata: { jobId: "job_test1" }, ...extra }, headers: { "Idempotency-Key": `ik-${Math.random()}`, ...headers } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe("CLI parsing", () => {
  test("parseArgs covers every documented flag and rejects unknown ones", () => {
    const o = parseArgs(["--port", "8799", "--host", "0.0.0.0", "--data", "/tmp/rk-mock", "--boot-ms", "250", "--key", "k", "--gh-token", "t", "--idle-seconds", "5", "--quiet", "--latency-ms", "3", "--fail-rate", "0.5", "--node-modules", "/x", "--snapshot", "snap-b", "--env", "A=1", "--env", "B=2", "--keep-data", "--public-url", "http://p/"]);
    assert.equal(o.port, 8799);
    assert.equal(o.host, "0.0.0.0");
    assert.equal(o.dataDir, "/tmp/rk-mock");
    assert.equal(o.bootMs, 250);
    assert.equal(o.key, "k");
    assert.equal(o.ghToken, "t");
    assert.equal(o.idleSeconds, 5);
    assert.equal(o.quiet, true);
    assert.equal(o.latencyMs, 3);
    assert.equal(o.failRate, 0.5);
    assert.equal(o.nodeModules, "/x");
    assert.equal(o.keepData, true);
    assert.equal(o.publicUrl, "http://p");
    assert.deepEqual(o.snapshots, ["renderkit-v1", "snap-b"]);
    assert.deepEqual(o.mockEnv, { A: "1", B: "2" });
    assert.equal(parseArgs(["--port", "0"]).port, 0);
    assert.equal(parseArgs(["/some/dir"]).dataDir, "/some/dir");
    assert.equal(parseArgs(["--fail-rate", "7"]).failRate, 1, "clamped to 1");
    assert.equal(parseArgs(["--no-node-modules"]).noNodeModules, true);
    assert.throws(() => parseArgs(["--nope"]), /Unknown option --nope/, /Usage/);
    assert.throws(() => parseArgs(["--port"]), /--port needs a value/);
    assert.throws(() => parseArgs(["--port", "x"]), /--port needs a number/);
    assert.throws(() => parseArgs(["--env", "NOVALUE"]), /KEY=VALUE/);
    assert.equal(parseArgs(["--help"]).help, true);
    assert.equal(defaultOptions().port, 8790);
  });
});

describe("InstaBox emulator — auth", () => {
  test("401 without a key, with the wrong key (when pinned) or a bad bearer; any non-empty key otherwise", async () => {
    const srv = await mock({ key: KEY });
    const none = await api(srv, "GET", "/v1/machines", { key: null });
    assert.equal(none.status, 401);
    assert.equal(none.json.error.code, "missing_key");
    assert.equal(none.json.error.retryable, false);
    assert.match(none.json.error.requestId, /^req_/);
    assert.match(none.json.error.docs_url, /#missing-key$/);
    const wrong = await api(srv, "GET", "/v1/machines", { key: "nope" });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.json.error.code, "invalid_key");
    assert.equal((await api(srv, "GET", "/v1/machines", { key: null, headers: { Authorization: "Bearer " + KEY } })).status, 200, "bearer accepted");
    assert.equal((await api(srv, "GET", "/v1/machines", { key: null, headers: { Authorization: "Bearer wrong" } })).status, 401);
    assert.equal((await api(srv, "GET", "/v1/machines")).status, 200);
    const open = await mock();
    assert.equal((await api(open, "GET", "/v1/machines", { key: "anything" })).status, 200, "unpinned mock accepts any non-empty key");
    assert.equal((await api(open, "GET", "/v1/machines", { key: null })).status, 401, "…but never an empty one");
    const admin = await api(srv, "GET", "/__mock/state", { key: null });
    assert.equal(admin.status, 401, "__mock endpoints need the key too");
  });
});

describe("InstaBox emulator — machines", () => {
  test("snapshots: a ready 'renderkit-v1' snapshot with a valid id", async () => {
    const srv = await mock();
    const r = await api(srv, "GET", "/v1/snapshots");
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.json.snapshots));
    const s = r.json.snapshots.find((x) => x.name === "renderkit-v1");
    assert.ok(s, "default snapshot exists");
    assert.match(s.id, /^sn_[a-z2-7]{26}$/);
    assert.equal(s.status, "ready");
    assert.equal(s.orgId, "org_renderkit");
    assert.equal((await api(srv, "GET", `/v1/snapshots/${s.id}`)).status, 200);
    assert.equal((await api(srv, "GET", "/v1/snapshots/sn_zzzzzzzzzzzzzzzzzzzzzzzzzz")).status, 404);
    assert.equal((await mock({ snapshots: ["a", "b"] })).snapshots.length, 2);
  });

  test("create → creating → starting → running (runtime.ready) while the operation succeeds", async () => {
    const srv = await mock({ bootMs: 240 });
    const t0 = Date.now();
    const r = await create(srv, {}, { "Idempotency-Key": "ik-boot" });
    assert.equal(r.status, 202);
    const op = r.json;
    assert.match(op.id, /^op_[a-z2-7]{26}$/);
    assert.match(op.machineId, /^m_[a-z2-7]{26}$/);
    assert.equal(op.type, "create");
    assert.equal(op.state, "running");
    assert.equal(op.error, null);
    assert.equal(op.machine, undefined, "machine omitted until the create succeeded");
    const early = (await api(srv, "GET", `/v1/machines/${op.machineId}`)).json;
    assert.equal(early.state, "creating");
    assert.equal(early.runtime.ready, false);
    assert.equal(early.readyAt, undefined);
    assert.equal(early.desiredState, "running");
    assert.equal(early.spec.vcpus, 4);
    assert.equal(early.storage.mountPath, "/data");
    assert.equal(early.free, true);
    assert.equal(early.guestUser, "dev");
    assert.equal(early.operationId, op.id);
    assert.equal(Date.parse(early.deleteAt) - Date.parse(early.createdAt), 4200_000, "deleteAt = createdAt + deleteAfterSeconds");
    assert.deepEqual(early.metadata, { jobId: "job_test1" });
    assert.ok(Date.parse(early.createdAt) >= t0 - 5);
    await sleep(150);
    const mid = (await api(srv, "GET", `/v1/machines/${op.machineId}`)).json;
    assert.equal(mid.state, "starting");
    assert.equal(mid.runtime.ready, false);
    await sleep(200);
    const ready = (await api(srv, "GET", `/v1/machines/${op.machineId}`)).json;
    assert.equal(ready.state, "running");
    assert.equal(ready.runtime.ready, true);
    assert.ok(ready.readyAt);
    assert.ok(ready.runStartedAt);
    const done = (await api(srv, "GET", `/v1/operations/${op.id}`)).json;
    assert.equal(done.state, "succeeded");
    assert.equal(done.machine.id, op.machineId, "the finished create op embeds the machine");
    assert.equal((await api(srv, "GET", "/v1/operations/op_nope")).status, 404);
    assert.equal((await api(srv, "GET", `/v1/machines/${op.machineId}`)).status, 200, "also addressable by id");
    assert.equal((await api(srv, "GET", `/v1/machines/${ready.name}`)).status, 200, "…or by name");
    assert.equal((await api(srv, "GET", "/v1/machines/m_nope")).status, 404);
  });

  test("create validation: idempotency header, unknown fields, fixed free-tier size, deleteAfterSeconds range", async () => {
    const srv = await mock();
    const noKey = await api(srv, "POST", "/v1/machines", { body: { snapshotId: srv.snapshots[0].id } });
    assert.equal(noKey.status, 400);
    assert.equal(noKey.json.error.code, "bad_request");
    const legacy = await create(srv, { timeoutSeconds: 60 });
    assert.equal(legacy.status, 400);
    assert.equal(legacy.json.error.code, "unknown_field");
    assert.match(legacy.json.error.message, /deleteAfterSeconds/);
    assert.equal((await create(srv, { bogus: 1 })).json.error.code, "unknown_field");
    assert.equal((await create(srv, { vcpus: 8 })).json.error.code, "spec_not_allowed");
    assert.equal((await create(srv, { memMiB: 2048 })).json.error.code, "spec_not_allowed");
    assert.equal((await create(srv, { deleteAfterSeconds: 30 })).json.error.code, "bad_request");
    assert.equal((await create(srv, { deleteAfterSeconds: 100000 })).json.error.code, "bad_request");
    assert.equal((await create(srv, { snapshotId: "sn_nope" })).status, 400, "unknown snapshot");
    const bad = await api(srv, "POST", "/v1/machines", { body: "{not json", headers: { "Idempotency-Key": "x" } });
    assert.equal(bad.status, 400);
    assert.equal((await api(srv, "GET", "/v1/machines")).json.machines.length, 0, "nothing was created");
  });

  test("Idempotency-Key replays the original operation; a different body under the same key → 409", async () => {
    const srv = await mock();
    const body = { snapshotId: srv.snapshots[0].id, metadata: { jobId: "job_1" } };
    const first = await api(srv, "POST", "/v1/machines", { body, headers: { "Idempotency-Key": "ik-replay" } });
    const second = await api(srv, "POST", "/v1/machines", { body, headers: { "Idempotency-Key": "ik-replay" } });
    assert.equal(second.status, 202);
    assert.deepEqual(second.json, first.json, "same key + same body → the same operation");
    assert.equal((await api(srv, "GET", "/v1/machines")).json.machines.length, 1);
    const conflict = await api(srv, "POST", "/v1/machines", { body: { ...body, metadata: {} }, headers: { "Idempotency-Key": "ik-replay" } });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.error.code, "idempotency_conflict");
  });

  test("list: newest first, metadata filter, cursor paging", async () => {
    const srv = await mock();
    for (const i of [1, 2, 3]) {
      await create(srv, { metadata: { jobId: `job_${i}` } });
      await sleep(5);
    }
    const all = (await api(srv, "GET", "/v1/machines")).json;
    assert.equal(all.machines.length, 3);
    assert.equal(all.nextCursor, null);
    assert.equal(all.machines[0].metadata.jobId, "job_3", "newest first");
    const one = (await api(srv, "GET", "/v1/machines?limit=1")).json;
    assert.equal(one.machines.length, 1);
    assert.ok(one.nextCursor);
    const two = (await api(srv, "GET", `/v1/machines?limit=1&cursor=${encodeURIComponent(one.nextCursor)}`)).json;
    assert.equal(two.machines[0].metadata.jobId, "job_2");
    const filtered = (await api(srv, "GET", "/v1/machines?metadata=jobId%3Ajob_1")).json;
    assert.equal(filtered.machines.length, 1);
    assert.equal(filtered.machines[0].metadata.jobId, "job_1");
    assert.equal((await api(srv, "GET", "/v1/machines?metadata=jobId%3Anope")).json.machines.length, 0);
    await sleep(100);
    assert.ok((await api(srv, "GET", "/v1/machines")).json.machines.every((m) => m.state === "running" && m.runtime.ready));
  });

  test("delete needs Idempotency-Key + X-Confirm-Delete; removes the machine and its disk; 404 afterwards", async () => {
    const srv = await mock({ bootMs: 50 });
    const { machineId } = (await create(srv)).json;
    await sleep(70);
    await api(srv, "POST", `/v1/machines/${machineId}/exec`, { body: { cmd: "mkdir -p /data/job && echo x > /data/job/a.txt" } });
    assert.ok(fs.existsSync(path.join(srv.dataRoot, "job", "a.txt")), "the exec wrote onto the virtual disk");
    const noKey = await api(srv, "DELETE", `/v1/machines/${machineId}`, { headers: { "X-Confirm-Delete": machineId } });
    assert.equal(noKey.status, 400);
    const noConfirm = await api(srv, "DELETE", `/v1/machines/${machineId}`, { headers: { "Idempotency-Key": "d1" } });
    assert.equal(noConfirm.status, 409);
    assert.equal(noConfirm.json.error.code, "delete_confirmation_required");
    assert.ok(noConfirm.json.error.message.includes(machineId), "names the id to send");
    assert.ok(fs.existsSync(path.join(srv.dataRoot, "job", "a.txt")), "nothing deleted on a refused delete");
    const ok = await api(srv, "DELETE", `/v1/machines/${machineId}`, { headers: { "Idempotency-Key": "d1", "X-Confirm-Delete": machineId } });
    assert.equal(ok.status, 202);
    assert.equal(ok.json.type, "delete");
    assert.equal(ok.json.state, "succeeded");
    assert.equal(ok.json.machineId, machineId);
    assert.equal((await api(srv, "GET", `/v1/machines/${machineId}`)).status, 404);
    assert.equal((await api(srv, "DELETE", `/v1/machines/${machineId}`, { headers: { "Idempotency-Key": "d2", "X-Confirm-Delete": machineId } })).status, 404, "already gone");
    assert.equal(fs.existsSync(path.join(srv.dataRoot, "job")), false, "the sandbox disk is deleted with it");
    const replay = await api(srv, "DELETE", `/v1/machines/${machineId}`, { headers: { "Idempotency-Key": "d1", "X-Confirm-Delete": machineId } });
    assert.equal(replay.status, 202, "same idempotency key replays the delete");
    assert.equal((await api(srv, "GET", "/v1/machines")).json.machines.length, 0);
    const kept = await mock({ bootMs: 30, keepData: true });
    const k = (await create(kept)).json.machineId;
    await sleep(40);
    await api(kept, "POST", `/v1/machines/${k}/exec`, { body: { cmd: "echo keep > /data/keep.txt" } });
    await api(kept, "DELETE", `/v1/machines/${k}`, { headers: { "Idempotency-Key": "dk", "X-Confirm-Delete": k } });
    assert.ok(fs.existsSync(path.join(kept.dataRoot, "keep.txt")), "--keep-data preserves the disk for debugging");
  });

  test("delete by name; idle auto-delete after --idle-seconds", async () => {
    const srv = await mock({ bootMs: 30, idleSeconds: 0.4 });
    const m = (await create(srv, { name: "MyBox" })).json;
    assert.equal((await api(srv, "GET", "/v1/machines/mybox")).json.id, m.machineId, "names are stored lowercase");
    await sleep(1500);
    assert.equal((await api(srv, "GET", `/v1/machines/${m.machineId}`)).status, 404, "idle machine reaped");
    const again = (await create(srv)).json;
    await sleep(40);
    const t0 = Date.now();
    while (Date.now() - t0 < 2500) {
      await api(srv, "POST", `/v1/machines/${again.machineId}/exec`, { body: { cmd: "true" } });
      await sleep(150);
    }
    assert.equal((await api(srv, "GET", `/v1/machines/${again.machineId}`)).status, 200, "activity keeps the machine alive");
    await sleep(900);
    assert.equal((await api(srv, "GET", `/v1/machines/${again.machineId}`)).status, 404);
    const ops = (await api(srv, "GET", "/__mock/state")).json.operations;
    assert.ok(ops.some((o) => o.trigger === "idle" && o.type === "delete"), "reaper deletes carry trigger: idle");
  });

  test("usage mirrors the free tier", async () => {
    const srv = await mock();
    const u = (await api(srv, "GET", "/v1/usage")).json;
    assert.equal(u.limits.maxMachines, 1);
    assert.equal(u.limits.maxSnapshots, 5);
    assert.equal(u.limits.maxStoredGiB, 200);
    assert.equal(u.freeMaxRunMinutes, 480);
    assert.equal(u.machines, 0);
    assert.equal(u.org.tier, "free");
    assert.equal((await api(srv, "GET", "/v1/usage", { key: null })).status, 401);
    await create(srv);
    assert.equal((await api(srv, "GET", "/v1/usage")).json.machines, 1);
  });
});

describe("InstaBox emulator — exec", () => {
  async function readyMock(opts) {
    const srv = await mock({ bootMs: 40, ...opts });
    const { machineId } = (await create(srv)).json;
    await sleep(120);
    return { srv, id: machineId };
  }
  const exec = (srv, id, body) => api(srv, "POST", `/v1/machines/${id}/exec`, { body });

  test("409 machine_not_running before boot / 404 for unknown machines", async () => {
    const srv = await mock({ bootMs: 200 });
    const { machineId } = (await create(srv)).json;
    const r = await exec(srv, machineId, { cmd: "echo hi" });
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, "machine_not_running");
    assert.equal((await exec(srv, "m_nope", { cmd: "echo" })).status, 404);
  });

  test("runs locally in bash: stdout/stderr/exitCode, cwd defaults to /data, RK_JOB_DIR defaults to /data/job", async () => {
    const { srv, id } = await readyMock();
    const r = await exec(srv, id, { cmd: "echo out; echo err >&2; printf '%s' \"$RK_JOB_DIR\"; pwd; printf '%s' \"$RK_MOCK\"", timeoutSeconds: 20 });
    assert.equal(r.status, 200);
    assert.equal(r.json.exitCode, 0);
    assert.equal(r.json.stdout, `out\n${srv.dataRoot}/job${srv.dataRoot}\n1`);
    assert.equal(r.json.stderr, "err\n");
    assert.equal(r.json.timedOut, false);
    assert.equal(r.json.truncated, false);
    assert.ok(fs.existsSync(path.join(srv.dataRoot, "home")), "HOME skeleton created with the disk");
    const fail = await exec(srv, id, { cmd: "exit 3" });
    assert.equal(fail.status, 200, "a non-zero exit is still a 200 result");
    assert.equal(fail.json.exitCode, 3);
    assert.equal((await exec(srv, id, { cmd: "echo $((6*7)); whoami >/dev/null" })).json.stdout, "42\n");
  });

  test("every literal /data in the command is rewritten to the host path (not /database, ./data, $VARS)", async () => {
    const { srv, id } = await readyMock();
    // (readyMock already waited for boot)
    const cmd = [
      "P=/data/job/progress.json",
      "echo \"$P\"",
      "echo /data",
      "echo /data/job/run.log",
      "mkdir -p /data/job && cd /data && pwd",
      "echo /database ./data ../data /data-x",
      "X=/data/x; echo $X",
      "echo /data/$",
    ].join("; ");
    const r = await exec(srv, id, { cmd });
    const lines = r.json.stdout.split("\n").filter(Boolean);
    assert.equal(lines[0], `${srv.dataRoot}/job/progress.json`, "P=/data/… form");
    assert.equal(lines[1], srv.dataRoot, "bare /data");
    assert.equal(lines[2], `${srv.dataRoot}/job/run.log`);
    assert.equal(lines[3], srv.dataRoot, "cwd = mapped /data");
    assert.equal(lines[4], `/database ./data ../data /data-x`, "look-alikes untouched");
    assert.equal(lines[5], `${srv.dataRoot}/x`);
    assert.ok(!lines[6].includes("undefined"));
    assert.ok(lines[6].startsWith(srv.dataRoot + "/"), `pid suffix appended after the rewrite (${lines[6]})`);
    assert.equal(r.json.exitCode, 0);
  });

  test("cwd, envs, RK_MOCK_ENV / --env passthrough, argv", async () => {
    const prev = process.env.RK_MOCK_ENV;
    process.env.RK_MOCK_ENV = JSON.stringify({ RK_FROM_MOCK_ENV: "yes", LD_LIBRARY_PATH: "/tmp/rk-sc/sysroot/usr/lib" });
    let srv;
    try {
      srv = await mock({ env: { RK_FROM_FLAG: "flag" } });
    } finally {
      if (prev === undefined) delete process.env.RK_MOCK_ENV;
      else process.env.RK_MOCK_ENV = prev;
    }
    const { machineId } = (await create(srv)).json;
    await sleep(120);
    const r = await exec(srv, machineId, { cmd: "printf '%s %s %s %s' \"$RK_FROM_MOCK_ENV\" \"$RK_FROM_FLAG\" \"$LD_LIBRARY_PATH\" \"$RK_CUSTOM\"", envs: { RK_CUSTOM: "envs" } });
    assert.equal(r.json.stdout, "yes flag /tmp/rk-sc/sysroot/usr/lib envs");
    assert.equal(r.json.invalidUtf8, undefined);
    assert.equal(r.json.oomKilled, undefined);
    const cwd = await exec(srv, machineId, { cmd: "pwd", cwd: "/data/home" });
    assert.equal(cwd.json.stdout.trim(), path.join(srv.dataRoot, "home"));
    const missing = await exec(srv, machineId, { cmd: "pwd", cwd: "/data/nope" });
    assert.equal(missing.json.exitCode, 1, "a cwd that does not exist fails with exit 1");
    const argv = await exec(srv, machineId, { argv: ["printf", "%s|", "a b", "$X"] });
    assert.equal(argv.json.stdout, "a b|$X|", "argv runs without shell expansion");
    const notFound = await exec(srv, machineId, { argv: ["/nonexistent/bin"] });
    assert.equal(notFound.json.exitCode, 127);
    for (const [body, code] of [[{ cmd: "x", argv: ["x"] }, "bad_request"], [{}, "bad_request"], [{ cmd: "" }, "bad_request"], [{ cmd: "x", timeoutSeconds: 601 }, "bad_request"], [{ cmd: "x", timeoutSeconds: 0 }, "bad_request"], [{ cmd: "x", timeoutSeconds: 2.5 }, "bad_request"], [{ cmd: "x", envs: { "bad-name": "1" } }, "bad_request"], [{ argv: [] }, "bad_request"]]) {
      const bad = await exec(srv, machineId, body);
      assert.equal(bad.status, 400, JSON.stringify(body));
      assert.equal(bad.json.error.code, code);
    }
  });

  test("timeouts kill the command (exitCode 124), output capped at 1 MiB, background processes survive", async () => {
    const { srv, id } = await readyMock();
    // (readyMock already waited for boot)
    const slow = await exec(srv, id, { cmd: "sleep 3; echo late", timeoutSeconds: 1 });
    assert.equal(slow.json.timedOut, true);
    assert.equal(slow.json.exitCode, 124);
    assert.equal(slow.json.signal, "SIGKILL");
    assert.equal(slow.json.stdout, "");
    const big = await exec(srv, id, { cmd: "head -c 1500000 /dev/zero | tr '\\0' 'a'", timeoutSeconds: 20 });
    assert.equal(big.json.stdout.length, 1024 * 1024, "first 1 MiB kept");
    assert.equal(big.json.truncated, true);
    const binary = await exec(srv, id, { cmd: "printf '\\xff\\xfe'", timeoutSeconds: 5 });
    assert.equal(binary.json.invalidUtf8, true);
    assert.ok(binary.json.stdout.includes("\uFFFD"), "invalid UTF-8 replaced with U+FFFD");
    const bg = await exec(srv, id, { cmd: "mkdir -p /data/job; (sleep 0.3; echo done > /data/job/bg.txt) & setsid nohup bash -c 'sleep 0.5; echo detached > /data/job/detached.txt' > /dev/null 2>&1 < /dev/null & echo started", timeoutSeconds: 5 });
    assert.equal(bg.json.stdout.trim(), "started", "exec returns as soon as the shell exits");
    await sleep(900);
    assert.equal(fs.readFileSync(path.join(srv.dataRoot, "job", "bg.txt"), "utf8").trim(), "done", "a plain background child finished too");
    assert.equal(fs.readFileSync(path.join(srv.dataRoot, "job", "detached.txt"), "utf8").trim(), "detached", "setsid nohup process survives (the run.sh launch pattern)");
  });

  test("--fail-rate injects retryable 503 host_unavailable; --latency-ms delays every request", async () => {
    const { srv, id } = await readyMock({ failRate: 1 });
    // (readyMock already waited for boot)
    const r = await exec(srv, id, { cmd: "echo hi" });
    assert.equal(r.status, 503);
    assert.equal(r.json.error.code, "host_unavailable");
    assert.equal(r.json.error.retryable, true);
    assert.equal(r.headers.get("retry-after"), "1");
    assert.equal((await api(srv, "GET", `/v1/machines/${id}`)).status, 200, "other routes are not affected");
    const cfg = await api(srv, "POST", "/__mock/config", { body: { failRate: 0, latencyMs: 120 } });
    assert.equal(cfg.json.knobs.failRate, 0);
    assert.equal(cfg.json.knobs.latencyMs, 120);
    const t0 = Date.now();
    assert.equal((await exec(srv, id, { cmd: "echo hi" })).json.stdout, "hi\n");
    assert.ok(Date.now() - t0 >= 100, "latency applied");
    await api(srv, "POST", "/__mock/config", { body: { latencyMs: 0, bootMs: 30 } });
    assert.equal((await api(srv, "GET", "/__mock/state")).json.knobs.bootMs, 30);
    await api(srv, "POST", "/__mock/config", { body: { failRate: 5 } });
    assert.equal((await api(srv, "GET", "/__mock/state")).json.knobs.failRate, 1, "failRate clamped to 1");
  });

  test("/__mock/config env knob overrides the env of every exec (fault injection); per-request envs win; null clears", async () => {
    const { srv, id } = await readyMock({});
    assert.equal((await api(srv, "POST", "/__mock/config", { body: { env: { "9bad": "x" } } })).status, 400, "names must be identifiers");
    assert.equal((await api(srv, "POST", "/__mock/config", { body: { env: "nope" } })).status, 400);
    await api(srv, "POST", "/__mock/config", { body: { env: { RK_CHROME: "/nonexistent/chrome", RK_X: "a" } } });
    await api(srv, "POST", "/__mock/config", { body: { env: { RK_X: "b" } } });
    assert.equal((await exec(srv, id, { cmd: 'echo "$RK_CHROME $RK_X $RK_MOCK"' })).json.stdout, "/nonexistent/chrome b 1\n", "knobs merge and apply to exec");
    assert.equal((await exec(srv, id, { cmd: 'echo "$RK_X"', envs: { RK_X: "req" } })).json.stdout, "req\n", "per-request envs beat the knob");
    assert.deepEqual((await api(srv, "GET", "/__mock/state")).json.knobs.env, { RK_CHROME: "/nonexistent/chrome", RK_X: "b" });
    await api(srv, "POST", "/__mock/config", { body: { env: null } });
    assert.equal((await exec(srv, id, { cmd: 'echo "[$RK_CHROME] [$RK_X]"' })).json.stdout, "[] []\n", "null clears the knob");
  });
});

describe("InstaBox emulator — files", () => {
  async function ready() {
    const srv = await mock({ bootMs: 40 });
    const { machineId } = (await create(srv)).json;
    await sleep(120);
    // The control plane creates the job dir with `mkdir -p` before its first PUT (edge/queue.js stepProvisioning).
    await api(srv, "POST", `/v1/machines/${machineId}/exec`, { body: { cmd: "mkdir -p /data/job/out" } });
    return { srv, id: machineId };
  }
  const put = (srv, id, p, body, q = "") => api(srv, "PUT", `/v1/machines/${id}/files?path=${encodeURIComponent(p)}${q}`, { body, headers: { "Content-Type": "application/octet-stream" } });
  const content = (srv, id, p, headers) => api(srv, "GET", `/v1/machines/${id}/files/content?path=${encodeURIComponent(p)}`, { headers });

  test("not running → 409; unknown machine → 404", async () => {
    const srv = await mock({ bootMs: 150 });
    const { machineId } = (await create(srv)).json;
    assert.equal((await put(srv, machineId, "/data/x.txt", "x")).status, 409);
    assert.equal((await put(srv, "m_nope", "/data/x.txt", "x")).status, 404);
  });

  test("PUT: 201 create / 200 replace, sha256 + mode, parents, missing_parent, path rules", async () => {
    const { srv, id } = await ready();
    const created = await put(srv, id, "/data/job/payload.json", "hello /data world");
    assert.equal(created.status, 201);
    assert.deepEqual(created.json, { path: "/data/job/payload.json", size: 17, sha256: "35ceeb6ba092f1c4082cbc09f43b9c50bebc396f4ee88ce3cee447fad98dc0a6", mode: "0644", created: true });
    assert.equal(fs.readFileSync(path.join(srv.dataRoot, "job", "payload.json"), "utf8"), "hello /data world");
    const replaced = await put(srv, id, "/data/job/payload.json", "bye", "&mode=0755");
    assert.equal(replaced.status, 200);
    assert.equal(replaced.json.created, false);
    assert.equal(replaced.json.mode, "0755");
    assert.equal(fs.statSync(path.join(srv.dataRoot, "job", "payload.json")).mode & 0o777, 0o755);
    assert.equal(replaced.json.sha256, crypto.createHash("sha256").update("bye").digest("hex"), "sha256 of the bytes actually written");
    assert.equal(replaced.json.size, 3);
    const missing = await put(srv, id, "/data/nope/x.txt", "x");
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error.code, "missing_parent");
    assert.equal((await put(srv, id, "/data/nope/x.txt", "x", "&parents=true")).status, 201);
    assert.equal((await put(srv, id, "/data/job", "x")).json.error.code, "not_a_file", "a directory is not a file");
    assert.equal((await put(srv, id, "/data/job/", "x")).status, 400, "trailing slash rejected");
    assert.equal((await put(srv, id, "relative.txt", "x")).status, 400);
    assert.equal((await put(srv, id, "/etc/passwd", "x")).status, 404, "outside the sandbox disk");
    assert.equal((await put(srv, id, "/data/../etc/passwd", "x")).status, 404, "no traversal");
    assert.equal((await put(srv, id, "/data/x", "x", "&mode=999")).status, 400);
    const bytes = new Uint8Array([0, 255, 1, 2, 3, 0, 0, 10]);
    const bin = await put(srv, id, "/data/bin.dat", bytes);
    assert.equal(bin.status, 201);
    assert.equal(bin.json.size, bytes.length, "binary bodies are byte-exact");
    assert.deepEqual([...fs.readFileSync(path.join(srv.dataRoot, "bin.dat"))], [...bytes]);
  });

  test("GET content: octet-stream + InstaBox headers, ranges, 404, not_a_file; HEAD", async () => {
    const { srv, id } = await ready();
    await put(srv, id, "/data/job/out/out.mp4", "0123456789", "&mode=0755");
    const r = await content(srv, id, "/data/job/out/out.mp4");
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "application/octet-stream");
    assert.equal(r.headers.get("content-length"), "10");
    assert.equal(r.headers.get("accept-ranges"), "bytes");
    assert.equal(r.headers.get("x-instabox-file-path"), encodeURIComponent("/data/job/out/out.mp4"));
    assert.equal(r.headers.get("x-instabox-file-mode"), "0755");
    assert.match(r.headers.get("etag"), /^"\d+-\d+-\d+"$/);
    assert.equal(r.raw, "0123456789");
    const range = await content(srv, id, "/data/job/out/out.mp4", { Range: "bytes=2-5" });
    assert.equal(range.status, 206);
    assert.equal(range.raw, "2345");
    assert.equal(range.headers.get("content-range"), "bytes 2-5/10");
    assert.equal((await content(srv, id, "/data/job/out/out.mp4", { Range: "bytes=7-" })).raw, "789");
    assert.equal((await content(srv, id, "/data/job/out/out.mp4", { Range: "bytes=-3" })).raw, "789", "suffix range");
    const past = await content(srv, id, "/data/job/out/out.mp4", { Range: "bytes=100-" });
    assert.equal(past.status, 416);
    assert.equal(past.headers.get("content-range"), "bytes */10");
    assert.equal((await content(srv, id, "/data/job/missing.bin")).status, 404);
    const dir = await content(srv, id, "/data/job");
    assert.equal(dir.status, 409);
    assert.equal(dir.json.error.code, "not_a_file");
    const head = await api(srv, "HEAD", `/v1/machines/${id}/files/content?path=${encodeURIComponent("/data/job/out/out.mp4")}`);
    assert.equal(head.status, 200);
    assert.equal(head.raw, "");
    assert.equal((await api(srv, "GET", `/v1/machines/${id}/files/content`)).status, 404, "path required");
  });

  test("GET files: directory listing (dirs first, sorted), text content, binary flag", async () => {
    const { srv, id } = await ready();
    await put(srv, id, "/data/job/zz.txt", "last");
    await put(srv, id, "/data/job/aa.txt", "first");
    await put(srv, id, "/data/job/out/x.mp4", "v");
    const dir = (await api(srv, "GET", `/v1/machines/${id}/files?path=${encodeURIComponent("/data/job")}`)).json;
    assert.equal(dir.type, "dir");
    assert.equal(dir.path, "/data/job");
    assert.match(dir.mode, /^d[rwx-]{9}$/);
    assert.deepEqual(dir.entries.map((e) => `${e.type}:${e.name}`), ["dir:out", "file:aa.txt", "file:zz.txt"], "directories first, then by name");
    for (const e of dir.entries) {
      assert.equal(typeof e.mode, "string");
      assert.ok(Number.isFinite(Date.parse(e.modTime)));
    }
    const text = (await api(srv, "GET", `/v1/machines/${id}/files?path=${encodeURIComponent("/data/job/aa.txt")}`)).json;
    assert.equal(text.type, "file");
    assert.equal(text.content, "first");
    assert.equal(text.size, 5);
    assert.equal(text.binary, undefined);
    await put(srv, id, "/data/job/bin.dat", new Uint8Array([0, 255, 1, 2]), "&parents=true");
    const bin = (await api(srv, "GET", `/v1/machines/${id}/files?path=${encodeURIComponent("/data/job/bin.dat")}`)).json;
    assert.equal(bin.binary, true);
    assert.equal(bin.content, "");
    assert.equal((await api(srv, "GET", `/v1/machines/${id}/files?path=${encodeURIComponent("/nope")}`)).status, 404);
  });

  test("activity leases: create/renew (ttl ≤ 3600), release → 204, unknown → 404", async () => {
    const { srv, id } = await ready();
    const putLease = (body) => api(srv, "PUT", `/v1/machines/${id}/activity-leases/job_abc123`, { body });
    const r = await putLease({ ttlSeconds: 3600 });
    assert.equal(r.status, 200);
    assert.equal(r.json.id, "job_abc123");
    assert.equal(r.json.machineId, id);
    assert.ok(Date.parse(r.json.expiresAt) - Date.now() > 3500_000);
    assert.equal((await putLease({ ttlSeconds: 3601 })).json.error.code, "bad_request");
    assert.equal((await putLease({ ttlSeconds: 0 })).json.expiresAt !== r.json.expiresAt, true, "renews with the 300 s default");
    assert.equal((await api(srv, "PUT", `/v1/machines/${id}/activity-leases/bad%20id`, { body: {} })).status, 400);
    assert.equal((await api(srv, "DELETE", `/v1/machines/${id}/activity-leases/job_abc123`)).status, 204);
    assert.equal((await api(srv, "DELETE", `/v1/machines/${id}/activity-leases/job_abc123`)).status, 404);
    assert.equal((await api(srv, "PUT", `/v1/machines/${id}/activity-leases/ghost`)).status, 200, "an empty body uses the 300 s default ttl");
    assert.equal(Date.parse((await api(srv, "PUT", `/v1/machines/${id}/activity-leases/ghost`)).json.expiresAt) - Date.now() > 290_000, true);
  });
});

describe("emulator — misc", () => {
  test("node_modules link into the sandbox when a dir is given (or disabled)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rk-nm-"));
    const link = await mock({ noNodeModules: false, nodeModules: dir });
    const { machineId } = (await create(link)).json;
    assert.equal(fs.readlinkSync(path.join(link.dataRoot, "renderkit", "worker", "node_modules")), dir);
    await sleep(120);
    const r = await api(link, "POST", `/v1/machines/${machineId}/exec`, { body: { cmd: "ls /data/renderkit/worker/node_modules" } });
    assert.equal(r.status, 200);
    assert.equal(link.nodeModules, dir);
    const off = await mock({ noNodeModules: true });
    await create(off);
    assert.equal(fs.existsSync(path.join(off.dataRoot, "renderkit", "worker")), false, "--no-node-modules skips the link");
  });

  test("the virtual disk starts clean on restart; /__mock/reset wipes GitHub state", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rk-restart-"));
    const a = await mock({ bootMs: 30, dataDir });
    const { machineId } = (await create(a)).json;
    await sleep(40);
    await api(a, "POST", `/v1/machines/${machineId}/exec`, { body: { cmd: "echo stale > /data/stale.txt" } });
    await api(a, "PUT", "/gh/repos/fafa433224/renderkit/contents/docs/videos.json", { body: { message: "m", content: Buffer.from("[]").toString("base64") }, headers: { Authorization: "Bearer t" } });
    await a.close();
    servers.pop();
    const b = await mock({ bootMs: 30, dataDir });
    assert.equal(fs.existsSync(path.join(b.dataRoot, "stale.txt")), false, "stale files from a crashed emulator are removed");
    assert.equal((await api(b, "GET", "/v1/machines")).json.machines.length, 0, "machines do not survive a restart");
    const kept = (await api(b, "GET", "/gh/repos/fafa433224/renderkit/contents/docs/videos.json", { headers: { Authorization: "Bearer t" } })).json;
    assert.equal(Buffer.from(kept.content, "base64").toString(), "[]", "GitHub contents persist across restarts");
    await create(b);
    const state = (await api(b, "GET", "/__mock/state")).json;
    assert.equal(state.machines.length, 1);
    assert.deepEqual(state.contents, ["fafa433224/renderkit:docs/videos.json"]);
    assert.equal((await api(b, "POST", "/__mock/reset")).status, 200);
    assert.equal((await api(b, "GET", "/v1/machines")).json.machines.length, 0);
    assert.equal((await api(b, "GET", "/gh/repos/fafa433224/renderkit/contents/docs/videos.json", { headers: { Authorization: "Bearer t" } })).status, 404);
  });

  test("root info endpoint + 404 for unknown routes", async () => {
    const srv = await mock();
    const r = await api(srv, "GET", "/");
    assert.equal(r.status, 200);
    assert.equal(r.json.instabox, srv.instaboxBase);
    assert.equal(r.json.github, srv.githubBase);
    const nf = await api(srv, "GET", "/nope/nothing");
    assert.equal(nf.status, 404);
    assert.equal(nf.json.error.code, "not_found");
    assert.equal((await api(srv, "PATCH", "/v1/machines/m_x")).status, 405, "unsupported method");
  });

  test("RK_MOCK_ENV from the process environment is applied to exec", async () => {
    const prev = process.env.RK_MOCK_ENV;
    process.env.RK_MOCK_ENV = '{"RK_FROM_PROC":"proc"}';
    let srv;
    try {
      srv = await mock({ bootMs: 30 });
    } finally {
      if (prev === undefined) delete process.env.RK_MOCK_ENV;
      else process.env.RK_MOCK_ENV = prev;
    }
    const { machineId } = (await create(srv)).json;
    await sleep(40);
    assert.equal((await api(srv, "POST", `/v1/machines/${machineId}/exec`, { body: { cmd: 'echo "$RK_FROM_PROC"' } })).json.stdout, "proc\n");
  });
});

