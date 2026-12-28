#!/usr/bin/env node
/**
 * RenderKit v2 — runtime bundle builder.
 *
 * The render runtime (worker/) travels WITH the control plane: every deploy of the
 * Cloudflare Worker embeds the exact runtime files it will upload onto the render
 * machine, so runtime code can never drift from the control plane that drives it
 * (no snapshot rebuild needed for renderer/audio changes).
 *
 * Usage: node scripts/build_runtime.js            # write edge/runtime-bundle.js
 *        node scripts/build_runtime.js --check    # exit 1 when the bundle is stale
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const runtimeDir = path.join(root, "worker");
const outFile = path.join(root, "edge", "runtime-bundle.js");

const INCLUDE = [
  { test: /^run\.sh$/, enc: "text" },
  { test: /^package\.json$/, enc: "text" },
  { test: /^lib\/[\w.-]+\.(js|scd|txt)$/, enc: "text" },
  { test: /^fonts\/[\w.-]+\.woff2$/, enc: "base64" }, // from public/fonts (shared with the Studio)
];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function collect() {
  const files = {};
  const all = [...walk(runtimeDir)];
  const fontsDir = path.join(root, "public", "fonts");
  if (fs.existsSync(fontsDir)) {
    for (const f of fs.readdirSync(fontsDir)) if (f.endsWith(".woff2")) all.push(path.join(fontsDir, f));
  }
  for (const full of all) {
    if (full.startsWith(fontsDir + path.sep)) {
      files[`fonts/${path.basename(full)}`] = `base64:${fs.readFileSync(full).toString("base64")}`;
      continue;
    }
    const rel = path.relative(runtimeDir, full).split(path.sep).join("/");
    const rule = INCLUDE.find((r) => r.test.test(rel));
    if (!rule) continue;
    const buf = fs.readFileSync(full);
    files[rel] = rule.enc === "base64" ? `base64:${buf.toString("base64")}` : buf.toString("utf8");
  }
  return files;
}

function build() {
  const files = collect();
  const pkg = JSON.parse(files["package.json"] || "{}");
  const sorted = Object.keys(files).sort();
  const hasher = crypto.createHash("sha256");
  let textBytes = 0;
  for (const rel of sorted) {
    hasher.update(rel).update("\0").update(files[rel]).update("\0");
    textBytes += files[rel].length;
  }
  const hash = hasher.digest("hex").slice(0, 16);
  const version = String(pkg.version || "0.0.0");
  const body =
    "// GENERATED FILE — do not edit. Rebuild with `npm run build:runtime` (scripts/build_runtime.js).\n" +
    `// Runtime version ${version}, content hash ${hash}, ${sorted.length} files, ${textBytes} chars.\n` +
    `export const RUNTIME_VERSION = ${JSON.stringify(version)};\n` +
    `export const RUNTIME_HASH = ${JSON.stringify(hash)};\n` +
    `export const RUNTIME_FILES = ${JSON.stringify(files, null, 0)};\n` +
    "export const RUNTIME_FILE_LIST = Object.keys(RUNTIME_FILES).sort();\n";
  return { body, hash, files: sorted, textBytes };
}

function main() {
  const { body, hash, files, textBytes } = build();
  const check = process.argv.includes("--check");
  if (check) {
    const current = fs.existsSync(outFile) ? fs.readFileSync(outFile, "utf8") : "";
    if (current !== body) {
      console.error(`runtime-bundle.js is stale (hash ${hash}). Run: npm run build:runtime`);
      process.exit(1);
    }
    console.error(`runtime bundle up to date (${hash}, ${files.length} files)`);
    return;
  }
  fs.writeFileSync(outFile, body);
  console.error(`runtime bundle ${hash} written: ${files.length} files, ${(textBytes / 1024).toFixed(1)} KiB`);
}

main();
