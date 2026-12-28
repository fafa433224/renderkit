#!/usr/bin/env node
/**
 * RenderKit v2 — docs builder: writes docs/llms.txt (agent manual) and docs/llms-full.txt
 * (manual + full SFX catalog detail) from edge/lib/manual.js so the GitHub copy of the
 * manual can never drift from the live one.  Usage: node scripts/build_docs.js
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildFullManual, buildManual } from "../edge/lib/manual.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const origin = process.env.RENDERKIT_ORIGIN || "https://renderkit.neuronbeyond.workers.dev";
const manual = buildManual(origin);
const full = buildFullManual(origin);
fs.mkdirSync(path.join(root, "docs"), { recursive: true });
fs.writeFileSync(path.join(root, "docs", "llms.txt"), manual.endsWith("\n") ? manual : manual + "\n");
fs.writeFileSync(path.join(root, "docs", "llms-full.txt"), full.endsWith("\n") ? full : full + "\n");
console.error(`docs/llms.txt ${(manual.length / 1024).toFixed(1)} KiB, docs/llms-full.txt ${(full.length / 1024).toFixed(1)} KiB`);
