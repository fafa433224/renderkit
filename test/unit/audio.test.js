import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { validateSpec } from "../../edge/lib/validate.js";
import { MUSIC_STYLE_IDS } from "../../worker/lib/music_styles.js";
import { arrangeMusic, parseChord } from "../../worker/lib/music.js";
import { compileSfx, autoSfx, sfxToEvent } from "../../worker/lib/sfx.js";
import { planAudio, writeScore, analyseEnvelope } from "../../worker/lib/audio_engine.js";
import { splitIntoChunks, wavDuration } from "../../worker/lib/tts_kokoro.js";

const libDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../worker/lib");
const defs = new Set();
for (const f of fs.readdirSync(libDir).filter((n) => n.endsWith(".scd"))) {
  for (const m of fs.readFileSync(path.join(libDir, f), "utf8").matchAll(/SynthDef\(\\(\w+)/g)) defs.add(m[1]);
}
const spec = (over) => validateSpec({ title: "t", duration: 24, scene: "bokeh", ...over }, {}).spec;

test("chord parser: roman numerals follow the mode, symbols are absolute", () => {
  assert.deepEqual(parseChord("i", 9, "minor").pcs, [9, 0, 4]);
  assert.deepEqual(parseChord("VI", 9, "minor").pcs, [5, 9, 0]);
  assert.deepEqual(parseChord("bII", 3, "phrygian").pcs, [3, 7, 10]);
  assert.deepEqual(parseChord("Imaj7", 0, "lydian").pcs, [0, 4, 7, 11]);
  assert.deepEqual(parseChord("Am", 0, "major").pcs, [9, 0, 4]);
  assert.equal(parseChord("C/G", 0, "major").bass, 7);
  assert.equal(parseChord("Fmaj7", 9, "dorian").pcs.length, 4);
});

test("arranger: deterministic, on-grid, every instrument is a real SynthDef", () => {
  for (const style of MUSIC_STYLE_IDS) {
    const s = spec({ audio: { music: style } });
    const a = arrangeMusic(s);
    const b = arrangeMusic(s);
    assert.deepEqual(a.events.map((e) => [e.t, e.def, JSON.stringify(e.args)]), b.events.map((e) => [e.t, e.def, JSON.stringify(e.args)]), `style ${style} is not deterministic`);
    assert.ok(a.events.length > 10, `style ${style} produced too few events`);
    for (const e of a.events) {
      assert.ok(defs.has(e.def), `unknown SynthDef ${e.def}`);
      assert.ok(e.t >= 0 && e.t <= s.duration + 0.01, `event outside clip (${e.t}) in ${style}`);
      assert.ok(Number.isFinite(e.dur) && e.dur > 0);
      for (const v of Object.values(e.args)) assert.ok(Number.isFinite(v), `non-numeric arg in ${style}`);
    }
    for (let i = 1; i < a.events.length; i++) assert.ok(a.events[i].t >= a.events[i - 1].t - 1e-9, `events unsorted in ${style}`);
    for (let i = 1; i < a.pump.length; i++) assert.ok(a.pump[i][0] >= a.pump[i - 1][0], "pump points unsorted");
    assert.ok(a.master.revWet >= 0 && a.master.revWet <= 0.9);
  }
});

test("arranger: no-drum styles never emit drums, user sections shape intensity", () => {
  const ambient = arrangeMusic(spec({ audio: { music: "ambient" } }));
  assert.ok(!ambient.events.some((e) => e.def === "rk_kick" || e.def === "rk_snare"));
  const quiet = arrangeMusic(spec({ audio: { music: { style: "techno", sections: [{ at: 0, intensity: 0.1 }, { at: 12, intensity: 1 }] } } }));
  const kicksFirstHalf = quiet.kicks.filter((k) => k.t < 12).length;
  const kicksSecondHalf = quiet.kicks.filter((k) => k.t >= 12).length;
  assert.ok(kicksSecondHalf > kicksFirstHalf, "intensity sections should gate the drums");
});

test("sfx compiler: per-type defaults, enum extras, multi-shot types", () => {
  assert.equal(sfxToEvent({ type: "whoosh", time: 1 }).args.to, 2400);
  assert.equal(sfxToEvent({ type: "downlifter", time: 1 }).args.to, 120);
  assert.equal(sfxToEvent({ type: "riser", time: 1, freq: 100 }).args.to, 800);
  assert.equal(sfxToEvent({ type: "whoosh", time: 1, shape: "down" }).args.shape, 1);
  const s = spec({ audio: { sfx: [{ type: "coin", time: 2 }, { type: "impact", time: 0, amp: 1.2 }] } });
  const { events, hits } = compileSfx(s, null);
  assert.equal(events.length, 3, "coin expands to two notes");
  assert.equal(hits.length, 3);
  assert.deepEqual(events.map((e) => e.t), [0, 2, 2.08]);
});

test("auto sound design: t=0 hook when silent, whooshes into cuts, switchable", () => {
  const silent = spec({});
  const a = autoSfx(silent, null, []);
  assert.ok(a.events.some((e) => e.type === "impact" && e.t === 0));
  const cuts = spec({ scene: "geo-grid", rhythm: { cutTimes: [2.5, 5, 7.5] }, audio: { music: "ambient" } });
  const b = autoSfx(cuts, arrangeMusic(cuts), []);
  assert.equal(b.events.filter((e) => e.type === "whoosh").length, 3);
  for (const e of b.events.filter((e) => e.type === "whoosh")) assert.ok(cuts.rhythm.cutTimes.some((c) => Math.abs(e.t + 0.65 - c) < 0.01), "whoosh must end on a cut");
  const off = spec({ audio: { auto: false, music: "ambient" } });
  assert.equal(autoSfx(off, arrangeMusic(off), []).events.length, 0);
});

test("score writer: one line per event, master args, pump automation", () => {
  const s = spec({ audio: { music: "synthwave", sfx: [{ type: "impact", time: 0 }] } });
  const plan = planAudio(s);
  const file = path.join(os.tmpdir(), `rk-score-${process.pid}.txt`);
  writeScore(plan, s, file);
  const lines = fs.readFileSync(file, "utf8").trim().split("\n");
  assert.ok(lines[0].startsWith("master drumsAmp "));
  assert.equal(lines.filter((l) => l.startsWith("ev ")).length, plan.events.length);
  assert.equal(lines.filter((l) => l.startsWith("cset ")).length, plan.pump.length);
  assert.ok(lines.at(-1).startsWith("end 24.6"));
  for (const l of lines.filter((x) => x.startsWith("ev "))) for (const tok of l.split(" ").slice(5)) assert.ok(/^[\w.+-]+$/.test(tok), `bad token in score line: ${l}`);
  fs.rmSync(file, { force: true });
});

test("envelope analyser: bands follow the tone, frames match the clip", { skip: !fs.existsSync("/usr/bin/ffmpeg") }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rk-env-"));
  const wav = path.join(dir, "t.wav");
  for (const [name, freq] of [["bass", 60], ["high", 6000]]) {
    const r = spawnSync("/usr/bin/ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${freq}:duration=2`, "-ar", "8000", "-ac", "1", wav]);
    assert.equal(r.status, 0);
    const env = analyseEnvelope(wav, 30, 2);
    assert.equal(env.frames.length, 60);
    const peak = env.frames.reduce((m, f) => (f[name] > m ? f[name] : m), 0);
    assert.ok(peak > 0.5, `${name} band should be strong for a ${freq} Hz tone (got ${peak})`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("tts chunker: sentence-sized chunks, never above the limit", () => {
  const text = `${"This is a fairly long sentence with several words, commas and clauses. ".repeat(4)}End.`;
  const chunks = splitIntoChunks(text, 80);
  assert.ok(chunks.length >= 3);
  for (const c of chunks) assert.ok(c.length <= 80 && c.trim().length > 0, `bad chunk: ${c}`);
  assert.deepEqual(splitIntoChunks("", 80), []);
});

test("wav duration: measured from the header", { skip: !fs.existsSync("/usr/bin/ffmpeg") }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rk-wav-"));
  const wav = path.join(dir, "a.wav");
  const r = spawnSync("/usr/bin/ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1.5", "-ar", "24000", "-ac", "1", "-c:a", "pcm_s16le", wav]);
  assert.equal(r.status, 0);
  assert.ok(Math.abs(wavDuration(wav) - 1.5) < 0.01, `duration ${wavDuration(wav)}`);
  fs.rmSync(dir, { recursive: true, force: true });
});
