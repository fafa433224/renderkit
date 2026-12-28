/**
 * Unit tests for worker/lib/tools.js — on-machine runtime helpers (mulberry32, clamp, num,
 * findBinary env overrides, progress/stats files, run()).
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { mulberry32, clamp, num, hashSeed, which, shQuote, RUNTIME_DIR } from "../../worker/lib/tools.js";

const toolsUrl = new URL("../../worker/lib/tools.js", import.meta.url);

/** Import a fresh copy of the module (its job-dir state is module-level) with RK_JOB_DIR bound to a temp dir. */
async function freshTools(jobDir) {
  fs.mkdirSync(jobDir, { recursive: true });
  const prev = process.env.RK_JOB_DIR;
  process.env.RK_JOB_DIR = jobDir;
  try {
    return await import(`${toolsUrl.href}?jobdir=${encodeURIComponent(jobDir)}&n=${Math.random()}`);
  } finally {
    if (prev === undefined) delete process.env.RK_JOB_DIR;
    else process.env.RK_JOB_DIR = prev;
  }
}

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "rk-tools-"));
}

describe("mulberry32 — deterministic seeded PRNG", () => {
  test("same seed → identical sequence; output in [0, 1)", () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const xs = [];
    for (let i = 0; i < 5000; i++) {
      const x = a();
      assert.equal(x, b(), `draw ${i} identical for the same seed`);
      assert.ok(x >= 0 && x < 1, "in [0, 1)");
      xs.push(x);
    }
    assert.ok(new Set(xs).size > 4900, "does not repeat itself");
    const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
    assert.ok(Math.abs(mean - 0.5) < 0.02, `mean ≈ 0.5 (got ${mean.toFixed(4)})`);
  });

  test("different seeds → different sequences; seeds are folded to uint32 with 0 → 1", () => {
    const first = mulberry32(1)();
    assert.equal(mulberry32(1)(), first, "reproducible");
    assert.notEqual(mulberry32(2)(), first);
    assert.equal(mulberry32(0)(), first, "0 falls back to 1 so every seed yields a usable RNG");
    assert.equal(mulberry32(4294967297)(), first, "seeds are folded to 32 bits");
    assert.equal(mulberry32(1.9)(), first, "fractional seeds truncate");
    assert.equal(mulberry32(undefined)(), first, "undefined seed → 0 → 1");
    assert.notEqual(mulberry32(-1)(), first, "negative seeds wrap to uint32");
    // Reference implementation check for the first three draws of seed 1234.
    const ref = (() => {
      let t = 1234 >>> 0;
      return [0, 0, 0].map(() => {
        t = (t + 0x6d2b79f5) >>> 0;
        let r = t;
        r = Math.imul(r ^ (r >>> 15), r | 1);
        r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
        return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
      });
    })();
    const m = mulberry32(1234);
    assert.deepEqual([m(), m(), m()], ref);
  });
});

describe("numeric helpers", () => {
  test("clamp, num (NaN → default, clamped), hashSeed (FNV-1a 32-bit, deterministic)", () => {
    assert.equal(clamp(5, 0, 3), 3);
    assert.equal(clamp(-5, 0, 3), 0);
    assert.equal(clamp(2, 0, 3), 2);
    assert.equal(clamp(1.5, 0, 3), 1.5);
    assert.equal(num("1.5", 0, 0, 1), 1);
    assert.equal(num(-3, 0, 0, 1), 0);
    assert.equal(num("abc", 7, 0, 1), 7, "non-numeric → default");
    assert.equal(num(undefined, 7, 0, 1), 7);
    assert.equal(num(NaN, 7, 0, 1), 7);
    assert.equal(num(null, 7, 0, 1), 0, "null coerces to 0 (Number(null) === 0)");
    assert.equal(num("", 7, 0, 1), 0, "empty string coerces to 0");
    assert.equal(num(true, 7, 0, 1), 1, "booleans coerce");
    assert.equal(num(0.5, 7, 0, 1), 0.5);
    assert.equal(hashSeed("renderkit"), hashSeed("renderkit"));
    assert.notEqual(hashSeed("renderkit"), hashSeed("Renderkit"));
    for (const s of ["", "a", "seed-123", "🎬", "x".repeat(5000)]) {
      const h = hashSeed(s);
      assert.ok(Number.isInteger(h) && h >= 0 && h <= 0xffffffff, `hashSeed(${JSON.stringify(s).slice(0, 12)}) is uint32`);
    }
    assert.equal(hashSeed(""), 2166136261, "FNV offset basis for the empty string");
    assert.equal(hashSeed("a"), 0xe40c292c, "FNV-1a 32-bit test vector");
    assert.notEqual(mulberry32(hashSeed("a"))(), mulberry32(hashSeed("b"))());
  });
});

describe("findBinary / which — env overrides", () => {
  test("which() resolves a program on PATH; unknown → null", () => {
    const node = which("node");
    assert.ok(node && fs.existsSync(node), "finds node on PATH");
    assert.equal(which("definitely-not-a-binary-xyz"), null);
  });

  test("override points at an existing file: env override wins over candidates; missing override is ignored", async () => {
    const dir = tmp();
    const fake = path.join(dir, "rk-chrome-fake");
    fs.writeFileSync(fake, "#!/bin/sh\nexit 0\n");
    const t = await import(`${toolsUrl.href}?n=${Math.random()}`);
    const prev = process.env.RK_CHROME;
    delete process.env.RK_CHROME;
    try {
      assert.equal(t.findBinary("RK_TEST_PROBE", ["/nonexistent/dir/probe-binary"]), null, "missing candidate → null");
      assert.equal(t.findBinary("RK_TEST_PROBE2", ["/nonexistent/dir/node"]), which("node"), "falls back to PATH using the candidate's basename");
      process.env.RK_CHROME = fake;
      assert.equal(t.findBinary("RK_CHROME", ["/usr/bin/google-chrome"]), fake, "existing override wins");
      process.env.RK_CHROME = path.join(dir, "missing");
      assert.notEqual(t.findBinary("RK_CHROME", ["/usr/bin/google-chrome"]), path.join(dir, "missing"), "missing override is ignored");
    } finally {
      if (prev === undefined) delete process.env.RK_CHROME;
      else process.env.RK_CHROME = prev;
    }
    for (const [k, override] of [["ffmpeg", "RK_FFMPEG"], ["ffprobe", "RK_FFPROBE"], ["chrome", "RK_CHROME"], ["sclang", "RK_SCLANG"], ["scsynth", "RK_SCSYNTH"], ["curl", "RK_CURL"]]) {
      const table = (await import(`${toolsUrl.href}?n=${Math.random()}`)).tools;
      assert.equal(typeof table[k], "function", `tools.${k} exists`);
      const found = table[k]();
      assert.ok(found === null || (fs.existsSync(found) && fs.statSync(found).isFile()), `tools.${k}() resolves to a file or null (got ${found})`);
      const saved = process.env[override];
      process.env[override] = fake;
      try {
        assert.equal(table[k](), fake, `${override} override is honoured by tools.${k}()`);
      } finally {
        if (saved === undefined) delete process.env[override];
        else process.env[override] = saved;
      }
    }
  });
});

describe("RUNTIME_DIR", () => {
  test("resolves to worker/ (the directory containing run.sh and lib/)", () => {
    assert.equal(path.basename(RUNTIME_DIR), "worker");
    assert.ok(fs.existsSync(path.join(RUNTIME_DIR, "run.sh")));
    assert.ok(fs.existsSync(path.join(RUNTIME_DIR, "lib")));
  });
});

describe("job dir files: progress, stats, dirs", () => {
  test("progress() writes <JOB_DIR>/progress.json and throttles same-stage writes within 400 ms; forceProgress() bypasses the throttle", async () => {
    const dir = tmp();
    const jobDir = path.join(dir, "job");
    const t = await freshTools(jobDir);
    assert.equal(t.JOB_DIR, jobDir);
    assert.equal(t.OUT_DIR, path.join(jobDir, "out"));
    assert.equal(t.readJson(path.join(jobDir, "progress.json")), null, "nothing written yet");
    t.progress("frames", { frame: 1, totalFrames: 10, progress: 10 });
    const p = t.readJson(path.join(jobDir, "progress.json"));
    assert.equal(p.stage, "frames");
    assert.equal(p.frame, 1);
    assert.equal(p.totalFrames, 10);
    assert.equal(typeof p.at, "number");
    // Same stage within 400 ms is throttled (file keeps the previous payload).
    t.progress("frames", { frame: 2, totalFrames: 10, progress: 20, marker: "throttled" });
    assert.notEqual(t.readJson(path.join(jobDir, "progress.json")).marker, "throttled");
    assert.equal(t.readJson(path.join(jobDir, "progress.json")).frame, 1);
    t.forceProgress("frames", { frame: 3, totalFrames: 10, progress: 30, marker: "forced" });
    assert.equal(t.readJson(path.join(jobDir, "progress.json")).marker, "forced");
    await new Promise((r) => setTimeout(r, 450));
    t.progress("frames", { frame: 4, totalFrames: 10, progress: 40, marker: "after-window" });
    assert.equal(t.readJson(path.join(jobDir, "progress.json")).marker, "after-window");
  });

  test("progress(): a stage change is written immediately (not throttled)", { todo: "BUG worker/lib/tools.js:64 — `lastProgress = p` is assigned BEFORE the throttle check, so `stage === lastProgress?.stage` is always true and any write within 400 ms of the previous one is dropped, even for a new stage; the comparison should use the previous payload" }, async () => {
    const t = await freshTools(path.join(tmp(), "job"));
    t.progress("frames", { frame: 1, totalFrames: 10, progress: 10 });
    t.progress("encode", { progress: 90 });
    assert.equal(t.readJson(path.join(t.JOB_DIR, "progress.json")).stage, "encode");
  });

  test("writeStats / writeJson / readJson / file helpers / dirs", async () => {
    const dir = tmp();
    const jobDir = path.join(dir, "job");
    const t = await freshTools(jobDir);
    t.writeStats({ frames: 45, captions: [{ text: "hi", start: 0, end: 1 }] });
    assert.deepEqual(t.readJson(path.join(jobDir, "stats.json")), { frames: 45, captions: [{ text: "hi", start: 0, end: 1 }] });
    assert.match(fs.readFileSync(path.join(jobDir, "stats.json"), "utf8"), /\n  "frames": 45,/, "stats.json is pretty-printed");
    t.writeJson(path.join(dir, "x.json"), { a: 1 });
    assert.deepEqual(t.readJson(path.join(dir, "x.json")), { a: 1 });
    assert.deepEqual(t.readJson(path.join(dir, "missing.json"), { d: true }), { d: true });
    assert.equal(t.readJson(path.join(dir, "missing.json")), null);
    fs.writeFileSync(path.join(dir, "broken"), "{not json");
    assert.equal(t.readJson(path.join(dir, "broken"), "def"), "def");
    assert.equal(t.fileExists(path.join(dir, "x.json")), true);
    assert.equal(t.fileExists(path.join(dir, "nope")), false);
    assert.equal(t.fileExists(dir), false, "directories are not files");
    assert.equal(t.dirExists(dir), true);
    assert.equal(t.dirExists(path.join(dir, "nope")), false);
    assert.equal(t.fileSize(path.join(dir, "x.json")), fs.statSync(path.join(dir, "x.json")).size);
    assert.equal(t.fileSize(path.join(dir, "nope")), 0);
    assert.equal(t.exists(path.join(dir, "x.json")), true);
    t.ensureDirs();
    assert.equal(t.dirExists(t.OUT_DIR), true);
    fs.writeFileSync(path.join(t.OUT_DIR, "f.bin"), "abc");
    t.rmrf(t.OUT_DIR);
    assert.equal(t.dirExists(t.OUT_DIR), false);
    t.rmrf(t.OUT_DIR);
  });

  test("shQuote quotes for POSIX shells", async () => {
    assert.equal(shQuote("plain"), "'plain'");
    assert.equal(shQuote("it's"), "'it'\\''s'");
    assert.equal(shQuote(""), "''");
    assert.equal(shQuote(5), "'5'");
    const echo = spawnSync("bash", ["-c", `printf '%s' ${shQuote("it's $HOME `x`")}`], { encoding: "utf8" });
    assert.equal(echo.stdout, "it's $HOME `x`");
    assert.equal(shQuote("it's $HOME `x`"), "'it'\\''s $HOME `x`'");
  });
});

describe("run()", () => {
  test("captures stdout/stderr and exit code; inherits env + forces offscreen Qt", async () => {
    const t = await freshTools(path.join(tmp(), "job"));
    const ok = await t.run("bash", ["-c", "echo out; echo err 1>&2; printf '%s' \"$QT_QPA_PLATFORM\"; printf '%s' \"$RK_TEST_RUN_VAR\""], { capture: true, env: { RK_TEST_RUN_VAR: "v" } });
    assert.equal(ok.code, 0);
    assert.equal(ok.stdout, "out\noffscreenv");
    assert.equal(ok.stderr, "err\n");
    const fail = await t.run("bash", ["-c", "echo bad >&2; exit 3"], { capture: true });
    assert.equal(fail.code, 3);
    assert.equal(fail.stderr, "bad\n");
    assert.equal(fail.stdout, "");
    const quoted = await t.run("bash", ["-c", `echo ${shQuote("a b'c")}`], { capture: true });
    assert.equal(quoted.stdout.trim(), "a b'c");
    await assert.rejects(t.run("/nonexistent/binary", [], { capture: true }), /ENOENT|spawn/, "a missing program rejects");
  });

  test("rejects on timeout and spawns in JOB_DIR by default", async () => {
    const dir = tmp();
    const t = await freshTools(path.join(dir, "job"));
    const pwd = await t.run("pwd", [], { capture: true });
    assert.equal(pwd.stdout.trim(), fs.realpathSync(t.JOB_DIR));
    const started = Date.now();
    await assert.rejects(t.run("sleep", ["5"], { timeoutMs: 300, capture: true }), /Command timed out/);
    assert.ok(Date.now() - started < 4000, "the child is killed at the timeout");
    const cwded = await t.run("pwd", [], { capture: true, cwd: dir });
    assert.equal(cwded.stdout.trim(), fs.realpathSync(dir));
  });
});
