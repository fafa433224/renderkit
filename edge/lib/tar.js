/**
 * RenderKit v2 — render runtime tarball builder (Workers runtime, zero deps).
 * Produces a ustar archive of the bundled runtime files (see scripts/build_runtime.js).
 */
import { base64ToBytes } from "./util.js";

function pad(n, len) {
  return String(n).padStart(len, "0");
}

function header(name, size, mode) {
  const buf = new Uint8Array(512);
  const enc = new TextEncoder();
  const write = (str, off, len) => buf.set(enc.encode(str).slice(0, len), off);
  write(name, 0, 100);
  write(mode.toString(8).padStart(7, "0") + "\0", 100, 8);
  write("0000000\0", 108, 8); // uid
  write("0000000\0", 116, 8); // gid
  write(size.toString(8).padStart(11, "0") + "\0", 124, 12);
  write(pad(0, 11) + "\0", 136, 12); // mtime = 0 (deterministic)
  write("        ", 148, 8); // checksum placeholder
  write("0", 156, 1); // typeflag: regular file
  write("ustar\0", 257, 6);
  write("00", 263, 2);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : buf[i];
  write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8);
  return buf;
}

/** @param {Record<string,string>} files map of path → text | "base64:..." @returns {Uint8Array} tar */
export function buildTar(files) {
  const enc = new TextEncoder();
  const parts = [];
  const sorted = Object.keys(files).sort();
  let total = 0;
  for (const name of sorted) {
    const raw = files[name];
    const data = raw.startsWith("base64:") ? base64ToBytes(raw.slice(7)) : enc.encode(raw);
    const isScript = /\.sh$/.test(name);
    const head = header(name, data.length, isScript ? 0o755 : 0o644);
    const padding = new Uint8Array((512 - (data.length % 512)) % 512);
    parts.push(head, data, padding);
    total += head.length + data.length + padding.length;
  }
  const end = new Uint8Array(1024);
  const out = new Uint8Array(total + end.length);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  out.set(end, off);
  return out;
}

export async function gzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function buildRuntimeTarball(files) {
  const tar = buildTar(files);
  return { gz: await gzip(tar), bytes: tar.length, count: Object.keys(files).length };
}
