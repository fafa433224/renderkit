/**
 * Unit tests for edge/lib/tar.js — the ustar runtime tarball builder, round-tripped against the
 * system tar (list + extract + compare with GNU tar's own archive of the same files).
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import zlib from "node:zlib";
import { buildTar, gzip, buildRuntimeTarball } from "../../edge/lib/tar.js";
import { bytesToBase64 } from "../../edge/lib/util.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const bundlePath = path.join(here, "../../edge/runtime-bundle.js");
const hasTar = spawnSync("tar", ["--version"]).status === 0;
const skipNoTar = hasTar ? false : "system tar not available";

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "rk-tar-"));
}
function tar(args, cwd) {
  const r = spawnSync("tar", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`tar ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}
const octal = (buf) => parseInt(buf.toString().replace(/\0.*/, "").trim() || "0", 8);
const bytesOf = (content) => (content.startsWith("base64:") ? Buffer.from(content.slice(7), "base64") : Buffer.from(content, "utf8"));

const FILES = {
  "run.sh": "#!/usr/bin/env bash\necho 'héllo wörld' 🎬\nexit 0\n",
  "package.json": '{\n  "name": "x",\n  "version": "1.0.0"\n}\n',
  "lib/a.js": "export const a = 1;\n".repeat(40), // > 512 bytes
  "lib/b-empty.txt": "",
  "lib/zz.txt": "z".repeat(1023), // exactly one short of two blocks
  "lib/exact.txt": "q".repeat(1024), // exactly two blocks
  "fonts/x.woff2": "base64:" + bytesToBase64(Uint8Array.from([0, 1, 2, 3, 255, 254, 0, 0, 10, 13, 9, 32, 128, 64, 255, 1, 2, 3])),
};
const NAMES = Object.keys(FILES).sort();

/** Walk the archive block by block and return each member's header fields. */
function members(tar) {
  const out = [];
  let offset = 0;
  while (offset + 512 <= tar.length && tar.subarray(offset, offset + 512).some((b) => b !== 0)) {
    const header = Buffer.from(tar.subarray(offset, offset + 512));
    const plain = Buffer.from(header);
    plain.set([32, 32, 32, 32, 32, 32, 32, 32], 148); // checksum field as spaces
    out.push({
      name: header.subarray(0, 100).toString().replace(/\0.*$/, ""),
      mode: octal(header.subarray(100, 108)),
      size: octal(header.subarray(124, 136)),
      mtime: octal(header.subarray(136, 148)),
      checksum: plain.reduce((s, b) => s + b, 0), // simple sum with the checksum field blanked
      storedChecksum: octal(header.subarray(148, 154)),
      magic: header.subarray(257, 265).toString(),
      typeflag: String.fromCharCode(header[156]),
      offset,
    });
    const m = out[out.length - 1];
    offset += 512 + Math.ceil(m.size / 512) * 512;
    m.end = offset;
  }
  return { members: out, end: offset };
}

describe("buildTar — ustar format", () => {
  test("produces 512-byte aligned ustar blocks with valid checksums, modes and sorted names", () => {
    const tar = buildTar(FILES);
    assert.ok(tar instanceof Uint8Array);
    assert.equal(tar.length % 512, 0, "padded to 512-byte blocks");
    const { members: ms, end } = members(tar);
    assert.deepEqual(ms.map((m) => m.name), NAMES, "entries are sorted by name");
    const expectedBytes = NAMES.reduce((n, name) => n + 512 + Math.ceil(bytesOf(FILES[name]).length / 512) * 512, 0) + 1024;
    assert.equal(tar.length, expectedBytes, "512 header + padded data per file + two zero blocks");
    for (const m of ms) {
      assert.equal(m.checksum, m.storedChecksum, `${m.name} header checksum matches the simple sum of the header bytes`);
      assert.equal(m.checksum.toString(8).padStart(6, "0"), Buffer.from(tar.subarray(m.offset + 148, m.offset + 154)).toString(), `${m.name} checksum stored as 6 octal digits`);
      assert.equal(m.magic, "ustar\0" + "00", `${m.name} ustar magic + version`);
      assert.equal(m.typeflag, "0", `${m.name} regular file`);
      assert.equal(m.mode, m.name.endsWith(".sh") ? 0o755 : 0o644, `${m.name} mode (${m.mode.toString(8)})`);
      assert.equal(m.mtime, 0, "mtime 0 keeps the bundle deterministic");
      assert.equal(m.size, bytesOf(FILES[m.name]).length, `${m.name} size`);
      assert.deepEqual(Buffer.from(tar.subarray(m.offset + 512, m.end)), Buffer.concat([bytesOf(FILES[m.name]), Buffer.alloc(m.end - m.offset - 512 - m.size)]), `${m.name} data + zero padding`);
    }
    assert.ok(tar.subarray(end).every((b) => b === 0), "trailing zero blocks");
  });

  test("is deterministic: identical input → identical bytes; key order does not matter", () => {
    const a = buildTar(FILES);
    const b = buildTar(Object.fromEntries(Object.entries(FILES).reverse()));
    assert.ok(Buffer.from(a).equals(Buffer.from(b)));
    assert.equal(a.length, b.length);
  });

  test("text is UTF-8 encoded, base64: entries are decoded, empty input → 1 KiB of zeros", () => {
    const bin = buildTar({ "x.bin": "base64:AAECAw==" });
    assert.equal(members(bin).members[0].size, 4);
    assert.deepEqual([...bin.subarray(512, 516)], [0, 1, 2, 3]);
    const utf8 = buildTar({ "u.txt": "é" });
    assert.deepEqual([...utf8.subarray(512, 514)], [0xc3, 0xa9], "text is UTF-8 encoded");
    assert.equal(members(utf8).members[0].size, 2);
    const empty = buildTar({});
    assert.equal(empty.length, 1024);
    assert.ok(empty.every((b) => b === 0));
  });
});

describe("round trip against GNU tar", () => {
  test("tar -tvf lists every member with its size and mode", { skip: skipNoTar }, () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "a.tar"), buildTar(FILES));
    const listing = tar(["-tvf", "a.tar"], dir).trim().split("\n").map((l) => l.trim().split(/\s+/));
    assert.equal(listing.length, NAMES.length);
    for (const parts of listing) {
      const name = parts.pop();
      assert.ok(NAMES.includes(name), `lists ${name}`);
      assert.equal(parts[0], name.endsWith(".sh") ? "-rwxr-xr-x" : "-rw-r--r--", `${name} mode`);
      assert.equal(Number(parts[2]), bytesOf(FILES[name]).length, `${name} size`);
    }
  });

  test("tar -xf and tar -xzf restore the exact bytes; gzip() is a standard gzip stream", { skip: skipNoTar }, async () => {
    const dir = tmp();
    const tarBytes = buildTar(FILES);
    fs.writeFileSync(path.join(dir, "a.tar"), tarBytes);
    tar(["-xf", "a.tar"], dir);
    for (const [name, content] of Object.entries(FILES)) assert.ok(fs.readFileSync(path.join(dir, name)).equals(bytesOf(content)), `${name} restored byte-exactly (plain tar)`);
    const gz = await gzip(tarBytes);
    assert.ok(gz instanceof Uint8Array);
    assert.deepEqual([...gz.subarray(0, 2)], [0x1f, 0x8b], "gzip magic");
    assert.deepEqual(zlib.gunzipSync(gz), Buffer.from(tarBytes), "gzip() output decompresses to the tar");
    fs.rmSync(path.join(dir, "lib"), { recursive: true, force: true });
    fs.rmSync(path.join(dir, "fonts"), { recursive: true, force: true });
    fs.writeFileSync(path.join(dir, "b.tgz"), gz);
    assert.equal(tar(["-tzf", "b.tgz"], dir).trim().split("\n").length, NAMES.length);
    tar(["-xzf", "b.tgz"], dir);
    for (const [name, content] of Object.entries(FILES)) assert.ok(fs.readFileSync(path.join(dir, name)).equals(bytesOf(content)), `${name} restored byte-exactly (tgz)`);
    assert.deepEqual(zlib.gunzipSync(await gzip(new TextEncoder().encode("payload"))), Buffer.from("payload"));
  });

  test("matches an archive GNU tar builds from the same files (names, sizes, modes)", { skip: skipNoTar }, () => {
    const dir = tmp();
    const src = path.join(dir, "src");
    for (const [name, content] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(src, name)), { recursive: true });
      fs.writeFileSync(path.join(src, name), bytesOf(content));
      fs.chmodSync(path.join(src, name), name.endsWith(".sh") ? 0o755 : 0o644);
    }
    tar(["-cf", path.join(dir, "gnu.tar"), "--owner=0", "--group=0", "--numeric-owner", "--mtime=@0", "--format=ustar", "."], src);
    fs.writeFileSync(path.join(dir, "rk.tar"), buildTar(FILES));
    const parse = (file) =>
      tar(["-tvf", file], dir).trim().split("\n").map((l) => l.trim().split(/\s+/)).map((parts) => ({ name: parts.pop().replace(/^\.\//, ""), size: Number(parts[2]), mode: parts[0] })).filter((e) => e.name && !e.name.endsWith("/")).sort((a, b) => a.name.localeCompare(b.name));
    assert.deepEqual(parse("rk.tar"), parse("gnu.tar"));
  });
});

describe("buildRuntimeTarball", () => {
  test("returns the gzip'd tarball with uncompressed size and file count", async () => {
    const { gz, bytes, count } = await buildRuntimeTarball(FILES);
    assert.equal(count, NAMES.length);
    assert.equal(bytes, buildTar(FILES).length);
    assert.equal(bytes % 512, 0);
    assert.deepEqual(zlib.gunzipSync(gz), Buffer.from(buildTar(FILES)));
    assert.ok(gz.length < bytes, "the runtime bundle is compressed");
  });

  test("the real runtime bundle (edge/runtime-bundle.js) extracts cleanly with system tar", { skip: skipNoTar || !fs.existsSync(bundlePath) ? (skipNoTar ? skipNoTar : "edge/runtime-bundle.js not built (run npm run build:runtime)") : false }, async () => {
    const { RUNTIME_FILES, RUNTIME_FILE_LIST, RUNTIME_HASH, RUNTIME_VERSION } = await import("../../edge/runtime-bundle.js");
    assert.match(RUNTIME_HASH, /^[0-9a-f]{16}$/);
    assert.deepEqual(RUNTIME_FILE_LIST, Object.keys(RUNTIME_FILES).sort());
    for (const name of RUNTIME_FILE_LIST) {
      assert.ok(name.length <= 100, `${name} fits in the ustar name field`);
      assert.ok(!name.startsWith("/"), `${name} is relative`);
    }
    assert.ok(RUNTIME_FILE_LIST.includes("run.sh") && RUNTIME_FILE_LIST.includes("package.json"), "entrypoint + package travel with the runtime");
    const { gz, bytes, count } = await buildRuntimeTarball(RUNTIME_FILES);
    assert.equal(count, RUNTIME_FILE_LIST.length);
    assert.equal(bytes % 512, 0);
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "rk.tgz"), gz);
    assert.deepEqual(tar(["-tzf", "rk.tgz"], dir).trim().split("\n"), RUNTIME_FILE_LIST);
    tar(["-xzf", "rk.tgz"], dir);
    for (const [name, content] of Object.entries(RUNTIME_FILES)) assert.ok(fs.readFileSync(path.join(dir, name)).equals(bytesOf(content)), `${name} restored byte-exactly`);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).version, RUNTIME_VERSION);
    assert.match(tar(["-tvzf", "rk.tgz"], dir), /^-rwxr-xr-x .*run\.sh$/m, "run.sh stays executable after extraction");
  });
});
