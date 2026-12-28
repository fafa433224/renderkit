/**
 * RenderKit v2 — audio engine (runs on the render machine).
 *
 *   planAudio(spec)                 -> { events, pump, master, hits, kicks, chords, sections, hasMusic, hasSfx }
 *   renderAudio({ spec, jobDir, vo, progress })  -> { mixFile, audioEnv, hits, kicks, chords, sections, audioMs, voiceMs, silent }
 *
 * Music + SFX are compiled into a SuperCollider NRT score (sclang score_builder.scd ->
 * scsynth -N), then mixed with the Kokoro voiceover (sidechain duck), trimmed to the clip
 * length, faded and loudness-normalised (2-pass loudnorm). Finally the mix is analysed
 * per frame (rms/bass/mid/high) so the visuals can react to the real audio.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import os from "node:os";
import { run, rmrf, fileExists, log, tools, RUNTIME_DIR } from "./tools.js";
import { arrangeMusic } from "./music.js";
import { compileSfx, autoSfx } from "./sfx.js";

const SR = 48000;
const DEFAULT_PLUGIN_DIRS = ["/usr/lib/SuperCollider/plugins", "/usr/local/lib/SuperCollider/plugins", "/usr/lib/supercollider/plugins", "/usr/local/lib/supercollider/plugins"];

/** Merge music + SFX plans into one score plan. */
export function planAudio(spec) {
  const duration = spec.duration;
  const music = spec.audio.music ? arrangeMusic(spec) : null;
  const explicit = compileSfx(spec, music);
  const auto = spec.audio.auto === false ? { events: [], hits: [] } : autoSfx(spec, music, explicit.events);
  const events = [...(music ? music.events : []), ...explicit.events, ...auto.events].sort((a, b) => a.t - b.t);
  const mix = spec.audio.mix || { music: 1, sfx: 1, voice: 1, duck: 0.55 };
  const master = music ? { ...music.master } : { pumpAmt: 0, revWet: 0.3, revT60: 2.4, drumsAmp: 1, bassAmp: 1, musicAmp: 1 };
  master.drumsAmp *= mix.music;
  master.bassAmp *= mix.music;
  master.musicAmp *= mix.music;
  master.sfxAmp = mix.sfx;
  return {
    events,
    pump: music ? music.pump : [],
    master,
    hits: [...(music ? music.events.filter((e) => e.kind === "hit" || e.kind === "crash").map((e) => ({ t: e.t, kind: e.kind, amp: Math.min(1, (e.args.amp || 0.5) * 1.2) })) : []), ...explicit.hits, ...auto.hits].sort((a, b) => a.t - b.t),
    kicks: music ? music.kicks : [],
    beats: music ? { bpm: music.bpm, beat: music.beat, bar: music.barDur } : { bpm: spec.audio.bpm || 120, beat: 60 / (spec.audio.bpm || 120), bar: 240 / (spec.audio.bpm || 120) },
    chords: music ? music.chords : [],
    sections: music ? music.sections : [],
    hasMusic: !!music && events.length > 0,
    hasSfx: explicit.events.length > 0,
  };
}

/** Serialise a plan to the line format read by score_builder.scd. */
export function writeScore(plan, spec, file) {
  const lines = [];
  const m = plan.master;
  const mv = (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : 0);
  lines.push(`master drumsAmp ${mv(m.drumsAmp)} bassAmp ${mv(m.bassAmp)} musicAmp ${mv(m.musicAmp)} sfxAmp ${mv(m.sfxAmp)} revWet ${mv(m.revWet)} revT60 ${mv(m.revT60)} pumpAmt ${mv(m.pumpAmt)}`);
  let id = 100;
  for (const e of plan.events) {
    const args = Object.entries(e.args)
      .filter(([, v]) => Number.isFinite(Number(v)))
      .map(([k, v]) => `${k} ${Math.round(Number(v) * 10000) / 10000}`)
      .join(" ");
    lines.push(`ev ${mv(e.t)} ${e.def} ${id++} ${mv(e.dur || 0.5)} ${args}`);
  }
  for (const [t, bus, v] of plan.pump) lines.push(`cset ${mv(t)} ${bus} ${v}`);
  lines.push(`end ${mv(spec.duration + 0.6)}`);
  fs.writeFileSync(file, lines.join("\n") + "\n", "utf8");
  return { events: plan.events.length, id };
}

function fmtNum(n, digits = 2) {
  return Number(n).toFixed(digits);
}

/** Quick sanity scan of a 32-bit float WAV: NaN / peak. */
export function scanFloatWav(file) {
  const buf = fs.readFileSync(file);
  const idx = buf.indexOf(Buffer.from("data"));
  if (idx < 0) return { ok: false, reason: "no data chunk" };
  const channels = buf.readUInt16LE(22);
  const dv = new DataView(buf.buffer, buf.byteOffset + idx + 8);
  const n = Math.floor((buf.length - idx - 8) / 4);
  let nan = 0;
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = dv.getFloat32(i * 4, true);
    if (v !== v) nan++;
    else {
      const a = Math.abs(v);
      if (a > peak) peak = a;
      sum += v * v;
    }
  }
  return { ok: nan === 0, nan, peak, rms: Math.sqrt(sum / Math.max(1, n)), channels, seconds: n / Math.max(1, channels) / SR };
}

/** Render music + SFX through sclang/scsynth. Returns the raw wav path. */
export async function renderScore(plan, spec, jobDir, progress = () => {}) {
  const work = path.join(jobDir, "audio");
  rmrf(work);
  fs.mkdirSync(work, { recursive: true });
  const libDir = path.join(RUNTIME_DIR, "lib");
  const defsDir = path.join(work, "defs");
  const scoreTxt = path.join(work, "score.txt");
  const osc = path.join(work, "score.osc");
  const raw = path.join(work, "raw.wav");
  const extra = (process.env.RK_SC_PLUGIN_PATH || "").split(":").filter(Boolean);
  const pluginDirs = [...extra, ...DEFAULT_PLUGIN_DIRS].filter((d) => fs.existsSync(d));
  writeScore(plan, spec, scoreTxt);
  progress("audio", 8, { msg: `Compiling SuperCollider score (${plan.events.length} events)` });
  const sclang = tools.sclang();
  if (!sclang) throw new Error("sclang not found (RK_SCLANG). Is SuperCollider installed?");
  const started = Date.now();
  const lang = await run(sclang, [path.join(libDir, "score_builder.scd"), scoreTxt, defsDir, osc, pluginDirs.join(":")], { cwd: work, timeoutMs: 120000, capture: true });
  if (!fileExists(osc) || !String(lang.stdout || "").includes("SC_SCORE_BUILT")) {
    const out = `${lang.stdout || ""}\n${lang.stderr || ""}`.slice(-2500);
    throw new Error(`SuperCollider score build failed (exit ${lang.code}).\n${out.split("\n").filter((l) => !/Qt|WebEngine|resource_bundle|features may|locale_file|Path override|ERROR:resource|directory/.test(l)).join("\n")}`);
  }
  if (!fileExists(raw)) rmrf(raw);
  progress("audio", 9, { msg: "Rendering audio with scsynth (NRT)" });
  const scsynth = tools.scsynth();
  if (!scsynth) throw new Error("scsynth not found (RK_SCSYNTH). Is SuperCollider installed?");
  const args = ["-N", osc, "_", raw, String(SR), "WAV", "float", "-o", "2", "-b", "128", "-n", "4096"];
  if (pluginDirs.length) args.push("-U", pluginDirs.join(":"));
  const synth = await run(scsynth, args, { cwd: work, timeoutMs: Math.max(120000, spec.duration * 5000), capture: true });
  if (synth.code !== 0 || !fileExists(raw)) {
    throw new Error(`scsynth NRT failed (exit ${synth.code}).\n${(synth.stderr || synth.stdout || "").slice(-2500)}`);
  }
  const scan = scanFloatWav(raw);
  if (!scan.ok) throw new Error(`SuperCollider produced ${scan.nan} NaN samples — refusing to ship a broken mix.`);
  log(`audio: scsynth ${Math.round(scan.seconds)}s peak ${scan.peak.toFixed(3)} rms ${scan.rms.toFixed(3)} in ${Date.now() - started} ms`);
  return { raw, scan, ms: Date.now() - started, work };
}

/** Pass `file` through ffmpeg with a filter graph; returns measured loudness if requested. */
async function ff(file, args, { timeoutMs, capture = false, cwd, loglevel = "error" } = {}) {
  // cwd defaults to the output folder so ffmpeg never runs in a missing directory
  const dir = cwd || path.dirname(file || "");
  if (!dir || !fs.existsSync(dir)) fs.mkdirSync(dir || os.tmpdir(), { recursive: true });
  const r = await run(tools.ffmpeg(), ["-hide_banner", "-nostats", "-loglevel", loglevel, "-y", ...args], { timeoutMs, capture, cwd: dir || os.tmpdir() });
  if (r.code !== 0) throw new Error(`ffmpeg failed (exit ${r.code}): ${(r.stderr || "").split("\n").slice(-6).join(" ")}`);
  return r;
}

function parseLoudnorm(stderr) {
  const m = /\{[\s\S]*\}/.exec(stderr || "");
  if (!m) return null;
  try {
    return JSON.parse(m[0]);
  } catch {
    return null;
  }
}

/** Build the final mix: music/SFX + voiceover (sidechain duck), fades, exact length. */
export async function mixAudio({ spec, raw, voFile, outFile, progress = () => {} }) {
  const duration = spec.duration;
  const mix = spec.audio.mix || {};
  const duck = Math.min(1, Math.max(0, mix.duck ?? 0.55));
  const fadeOut = Math.max(spec.post.fadeOut || 0, spec.transition?.out && spec.transition.out.type !== "cut" ? spec.transition.out.duration : 0);
  const fadeIn = Math.max(spec.post.fadeIn || 0, spec.transition?.in && spec.transition.in.type !== "cut" ? spec.transition.in.duration : 0);
  const hasRaw = !!(raw && fileExists(raw));
  const hasVo = !!(voFile && fileExists(voFile));
  const inputs = [];
  const filters = [];
  const resample = (i, gain) => `[${i}:a]aresample=${SR},aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${fmtNum(gain, 3)}`;
  if (hasRaw) {
    inputs.push("-i", raw);
    filters.push(`${resample(0, 1)}[m]`);
  }
  if (hasVo) {
    inputs.push("-i", voFile);
    filters.push(`${resample(hasRaw ? 1 : 0, mix.voice ?? 1)}[vo]`);
  }
  if (!hasRaw && !hasVo) {
    inputs.push("-f", "lavfi", "-i", `anullsrc=r=${SR}:cl=stereo`);
    filters.push(`[0:a]anull[x]`);
  } else if (hasRaw && hasVo) {
    // sidechaincompress takes [signal][sidechain]: the music is compressed by the voice envelope
    if (duck > 0) filters.push("[vo]asplit=2[vo_sc][vo_mix]", `[m][vo_sc]sidechaincompress=threshold=0.03:ratio=${fmtNum(1 + duck * 14, 2)}:attack=15:release=280:makeup=1[ducked]`, "[ducked][vo_mix]amix=inputs=2:duration=first:normalize=0[x]");
    else filters.push("[m][vo]amix=inputs=2:duration=first:normalize=0[x]");
  } else {
    filters.push(`${hasRaw ? "[m]" : "[vo]"}anull[x]`);
  }
  const fi = Math.min(fadeIn, duration / 2);
  const fo = Math.min(fadeOut, duration / 2);
  filters.push(`[x]atrim=0:${fmtNum(duration, 3)},asetpts=N/SR/TB${fi ? `,afade=t=in:st=0:d=${fmtNum(fi, 3)}` : ""}${fo ? `,afade=t=out:st=${fmtNum(duration - fo, 3)}:d=${fmtNum(fo, 3)}` : ""},apad=whole_dur=${fmtNum(duration, 3)}[out]`);
  progress("mix", 40, { msg: "Mixing and normalising loudness" });
  const t0 = Date.now();
  await ff(outFile, [...inputs, "-filter_complex", filters.join(";"), "-map", "[out]", "-t", fmtNum(duration, 3), "-ar", String(SR), "-ac", "2", "-c:a", "pcm_s24le", outFile], { timeoutMs: 180000, cwd: path.dirname(outFile) });
  return { ms: Date.now() - t0, duck };
}

/** Two-pass loudnorm to spec.audio.lufs / truePeak. */
export async function normaliseLoudness({ inFile, outFile, lufs, truePeak, duration, progress = () => {} }) {
  const t0 = Date.now();
  const probe = await ff(inFile, ["-i", inFile, "-af", "loudnorm=I=" + fmtNum(lufs, 1) + ":TP=" + fmtNum(truePeak, 1) + ":LRA=11:print_format=json", "-f", "null", "-"], { timeoutMs: 60000, capture: true, loglevel: "info" });
  const m = parseLoudnorm(probe.stderr);
  if (!m || Number(m.input_i) < -70) return { ms: Date.now() - t0, skipped: true, measured: m || null };
  const ln = `loudnorm=I=${fmtNum(lufs, 1)}:TP=${fmtNum(truePeak, 1)}:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
  await ff(outFile, ["-i", inFile, "-af", `${ln},aresample=${SR},atrim=0:${fmtNum(duration, 3)}`, "-ar", String(SR), "-ac", "2", "-c:a", "pcm_s24le", outFile], { timeoutMs: 120000 });
  return { ms: Date.now() - t0, skipped: false, measured: m };
}

/** Per-frame audio envelope (rms + 3 bands, 0..1) for reactive visuals. */
export function analyseEnvelope(mixFile, fps, duration) {
  const ffmpeg = tools.ffmpeg();
  const rate = 8000;
  let raw;
  try {
    const r = spawnSync(ffmpeg, ["-v", "error", "-i", mixFile, "-ac", "1", "-ar", String(rate), "-f", "f32le", "-"], { maxBuffer: 256 * 1024 * 1024 });
    if (r.status !== 0 || !r.stdout || r.stdout.length < 8) return { fps, frames: [] };
    raw = r.stdout;
  } catch {
    return { fps, frames: [] };
  }
  const n = raw.length / 4;
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) samples[i] = raw.readFloatLE(i * 4);
  const frames = Math.max(1, Math.round(fps * duration));
  const spf = rate / fps;
  const a150 = 1 - Math.exp((-2 * Math.PI * 150) / rate);
  const a2500 = 1 - Math.exp((-2 * Math.PI * 2500) / rate);
  let lp1 = 0;
  let lp2 = 0;
  let lp3 = 0;
  const per = [];
  for (let f = 0; f < frames; f++) {
    const start = Math.floor(f * spf);
    const end = Math.min(n, Math.floor((f + 1) * spf));
    let s = 0;
    let sb = 0;
    let sm = 0;
    let sh = 0;
    let c = 0;
    for (let i = start; i < end; i++) {
      const x = samples[i];
      lp1 += a150 * (x - lp1);
      lp2 += a2500 * (x - lp2);
      const bass = lp1;
      const high = x - lp2;
      const mid = x - bass - high;
      s += x * x;
      sb += bass * bass;
      sm += mid * mid;
      sh += high * high;
      c++;
    }
    const k = c || 1;
    per.push([Math.sqrt(s / k), Math.sqrt(sb / k), Math.sqrt(sm / k), Math.sqrt(sh / k)]);
  }
  const scale = [];
  for (let b = 0; b < 4; b++) {
    const v = per.map((p) => p[b]).sort((a, b2) => a - b2);
    scale.push(1 / Math.max(1e-4, v[Math.floor(v.length * 0.95)]));
  }
  const out = per.map((p, i) => {
    const prev = per[Math.max(0, i - 1)];
    const next = per[Math.min(per.length - 1, i + 1)];
    const blend = (b) => (p[b] * 2 + prev[b] + next[b]) / 4 * scale[b];
    return { rms: +Math.min(1, blend(0)).toFixed(3), bass: +Math.min(1, blend(1)).toFixed(3), mid: +Math.min(1, blend(2)).toFixed(3), high: +Math.min(1, blend(3)).toFixed(3) };
  });
  return { fps, frames: out };
}

/** Encode the final mix for audio-only outputs. */
export async function encodeAudioOutput({ mixFile, outPath, output, duration }) {
  if (output === "mp3") await ff(outPath, ["-i", mixFile, "-t", fmtNum(duration, 3), "-codec:a", "libmp3lame", "-b:a", "192k", "-ar", String(SR), outPath], { timeoutMs: 180000 });
  else await ff(outPath, ["-i", mixFile, "-t", fmtNum(duration, 3), "-ar", String(SR), "-ac", "2", "-c:a", "pcm_s24le", outPath], { timeoutMs: 60000 });
}

/** Full pipeline entry. */
export async function renderAudio({ spec, jobDir, vo = null, progress = () => {} }) {
  const voValue = await Promise.resolve(vo); // accepts the TTS promise so score rendering runs in parallel
  const t0 = Date.now();
  const outDir = path.join(jobDir, "audio");
  const plan = planAudio(spec);
  let raw = null;
  let scan = null;
  let scMs = 0;
  if (!spec.audio.mute && plan.events.length) {
    const r = await renderScore(plan, spec, jobDir, progress);
    raw = r.raw;
    scan = r.scan;
    scMs = r.ms;
    progress("audio", 10, { msg: "Score rendered" });
  }
  const silent = !raw && !(voValue && fileExists(voValue.file));
  const pre = path.join(outDir, "premix.wav");
  const mixFile = path.join(outDir, "mix.wav");
  await mixAudio({ spec, raw, voFile: voValue ? voValue.file : null, outFile: pre, progress });
  if (!silent) await normaliseLoudness({ inFile: pre, outFile: mixFile, lufs: spec.audio.lufs, truePeak: spec.audio.truePeak, duration: spec.duration, progress });
  else await ff(mixFile, ["-i", pre, "-t", fmtNum(spec.duration, 3), "-ar", String(SR), "-ac", "2", "-c:a", "pcm_s24le", mixFile], { timeoutMs: 60000 });
  const audioEnv = analyseEnvelope(mixFile, spec.fps, spec.duration);
  const envFile = path.join(jobDir, "audio_env.json");
  fs.writeFileSync(envFile, JSON.stringify(audioEnv));
  return { mixFile, audioEnv, envFile, hits: plan.hits, kicks: plan.kicks, beats: plan.beats, chords: plan.chords, sections: plan.sections, audioMs: Date.now() - t0, scMs, scan, silent };
}
