/**
 * RenderKit v2 — machine preflight: prints ONE JSON object (last line of stdout)
 * describing what the render machine can do. Read by the control plane after the
 * runtime is uploaded (edge/queue.js stepProvisioning) and exposed through
 * get_capabilities / /api/capabilities as `runtime`.
 *
 *   bash run.sh preflight
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { tools, RUNTIME_DIR, findBinary } from "./tools.js";

const require = createRequire(path.join(RUNTIME_DIR, "package.json"));
const out = { version: JSON.parse(fs.readFileSync(path.join(RUNTIME_DIR, "package.json"), "utf8")).version, at: new Date().toISOString() };
const probe = (bin, args) => {
  if (!bin) return null;
  const r = spawnSync(bin, args, { encoding: "utf8", timeout: 20000 });
  return ((r.stdout || r.stderr || "").split("\n")[0] || "").trim().slice(0, 160);
};

out.node = process.version;
out.platform = `${os.platform()} ${os.arch()}`;
out.cpus = os.cpus().length;
out.memoryGB = Math.round(os.totalmem() / 1073741824);
out.freemb = Math.round(os.freemem() / 1048576);
out.gpu = false;

const bin = { ffmpeg: tools.ffmpeg(), ffprobe: tools.ffprobe(), chrome: tools.chrome(), sclang: tools.sclang(), scsynth: tools.scsynth() };
out.ffmpeg = bin.ffmpeg ? { path: bin.ffmpeg, version: probe(bin.ffmpeg, ["-version"]) } : null;
out.ffprobe = bin.ffprobe ? { path: bin.ffprobe, version: probe(bin.ffprobe, ["-version"]) } : null;
out.chrome = bin.chrome ? { path: bin.chrome, version: probe(bin.chrome, ["--version"]) } : null;
out.sclang = bin.sclang ? { path: bin.sclang, version: probe(bin.sclang, ["-version"]) } : null;
out.scsynth = bin.scsynth ? { path: bin.scsynth, version: probe(bin.scsynth, ["-version"]) } : null;
out.kokoroCli = spawnSync("which", ["kokoro-cli"]).status === 0 ? "kokoro-cli" : null;
out.kokoroModels = ["/data/models/kokoro/kokoro-v1.0.onnx", "/data/models/kokoro/voices-v1.0.bin"].every((p) => fs.existsSync(p));

try {
  out.kokoroJs = fs.existsSync(path.join(RUNTIME_DIR, "node_modules", "kokoro-js")) ? "kokoro-js" : (() => { try { return require.resolve("kokoro-js"); } catch { return null; } })();
} catch {
  out.kokoroJs = null;
}
try {
  const { chromium } = require("playwright");
  out.playwright = chromium.name();
} catch {
  out.playwright = null;
}

// SuperCollider plugins: classes the lang knows about and .so files scsynth can load
const pluginDirs = (process.env.RK_SC_PLUGIN_PATH || "").split(":").filter(Boolean).concat(["/usr/lib/SuperCollider/plugins", "/usr/local/lib/SuperCollider/plugins", "/usr/lib/supercollider/plugins", "/usr/local/lib/supercollider/plugins"]);
out.pluginDirs = [...new Set(pluginDirs.filter((d) => fs.existsSync(d)))];
const wanted = ["MiPlaits", "MiRings", "MiElements", "MiBraids", "JPverb", "Greyhole", "MdaUGens"];
const hasSo = (name) => out.pluginDirs.some((d) => fs.existsSync(path.join(d, `${name}.so`)) || fs.existsSync(path.join(d, `${name}.scx`)));
out.plugins = {};
for (const w of wanted) out.plugins[w] = hasSo(w);
if (out.sclang) {
  try {
    const scd = path.join(os.tmpdir(), `rk-preflight-${process.pid}.scd`);
    fs.writeFileSync(scd, `([\\MiPlaits, \\MiRings, \\MiElements, \\MdaPiano, \\JPverb, \\Greyhole].collect { |c| c.asClass.notNil }.postln; "RK_CLASSES_DONE".postln; 0.exit;)\n`);
    const r = spawnSync(bin.sclang, [scd], { encoding: "utf8", timeout: 45000, env: { ...process.env, QT_QPA_PLATFORM: "offscreen" } });
    fs.rmSync(scd, { force: true });
    const m = /\[\s*(true|false)(\s*,\s*(true|false))*\s*\]/.exec(r.stdout || "");
    out.classes = m ? JSON.parse(m[0]) : null;
    out.classCheck = r.status === 0 ? "ok" : `exit ${r.status}`;
  } catch (err) {
    out.classCheck = `error: ${err.message}`;
  }
}

// Headless Chrome: WebGL + a 1280x720 screenshot timing (ms per frame estimate)
if (out.chrome && out.playwright) {
  try {
    const { chromium } = require("playwright");
    const browser = await chromium.launch({ headless: true, executablePath: bin.chrome, args: ["--headless=new", "--no-sandbox", "--ignore-gpu-blocklist", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--enable-webgl", "--disable-dev-shm-usage", "--disable-background-timer-throttling"] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    await page.setContent("<canvas id=c width=1280 height=720></canvas>");
    out.webgl = await page.evaluate(() => {
      const c2 = document.createElement("canvas").getContext("webgl2");
      const c1 = c2 ? null : document.createElement("canvas").getContext("webgl");
      const gl = c2 || c1;
      if (!gl) return { webgl2: false, webgl1: false };
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      return { webgl2: !!c2, webgl1: !!c1, renderer: ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)).slice(0, 120) : "unknown" };
    });
    const cdp = await page.context().newCDPSession(page);
    await page.evaluate(() => {
      const ctx = document.getElementById("c").getContext("2d");
      window.__probe = () => {
        ctx.fillStyle = "#123";
        ctx.fillRect(0, 0, 1280, 720);
        for (let i = 0; i < 400; i++) {
          ctx.fillStyle = `hsl(${(i * 37) % 360} 80% 60%)`;
          ctx.fillRect((i * 97) % 1280, (i * 53) % 720, 40, 20);
        }
      };
    });
    const shots = [];
    for (let i = 0; i < 6; i++) {
      const t = Date.now();
      await page.evaluate(() => window.__probe());
      await cdp.send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true });
      shots.push(Date.now() - t);
    }
    shots.sort((a, b) => a - b);
    out.captureMs = Math.round(shots[Math.floor(shots.length / 2)]);
    await browser.close();
  } catch (err) {
    out.webgl = { error: String(err.message).slice(0, 200) };
  }
}

out.network = (() => {
  const curl = findBinary("RK_CURL", ["/usr/bin/curl"]);
  if (!curl) return "unknown";
  const r = spawnSync(curl, ["-s", "-o", "/dev/null", "-w", "%{http_code}", "-m", "8", "https://huggingface.co"], { encoding: "utf8", timeout: 15000 });
  return r.status === 0 ? `huggingface ${r.stdout}` : `curl exit ${r.status}`;
})();
out.fonts = fs.existsSync(path.join(RUNTIME_DIR, "fonts")) ? fs.readdirSync(path.join(RUNTIME_DIR, "fonts")).length : 0;
out.warnings = [];
if (!out.ffmpeg) out.warnings.push("ffmpeg missing");
if (!out.chrome) out.warnings.push("chrome missing");
if (!out.sclang || !out.scsynth) out.warnings.push("SuperCollider missing: audio falls back to silence");
if (!out.playwright) out.warnings.push("playwright missing");
if (out.plugins && out.classes) {
  const names = ["MiPlaits", "MiRings", "MiElements"];
  names.forEach((n, i) => {
    if (out.classes[i] && !out.plugins[n]) out.warnings.push(`${n} class without plugin: fallback used`);
  });
}
out.ok = !!(out.ffmpeg && out.chrome && out.playwright);
out.estimatedK = out.captureMs ? Number((out.captureMs / (1280 * 720)).toExponential(2)) : null;
console.log(JSON.stringify(out));
