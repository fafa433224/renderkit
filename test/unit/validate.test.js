/**
 * Unit tests for edge/lib/validate.js (render spec / film validation + cost estimate) and
 * edge/lib/config.js limits. Pure functions: no I/O, no network.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { validateSpec, validateFilm, estimateRender } from "../../edge/lib/validate.js";
import { ASPECTS, KOKORO_VOICES, PALETTE_IDS, QUALITY_PRESETS, limits } from "../../edge/lib/config.js";
import { SCENE_IDS, SCENES } from "../../worker/lib/scene_index.js";
import { SFX_CATALOG, SFX_TYPES, LEGACY_TIMELINE_MAP } from "../../worker/lib/sfx_catalog.js";
import { DRUM_PATTERNS, MUSIC_STYLES, MUSIC_STYLE_IDS, MODES } from "../../worker/lib/music_styles.js";

const SHADER = "#version 300 es\nprecision highp float; out vec4 fragColor; void main(){ fragColor = vec4(1.0); }";
const TINY = { scene: "bokeh", duration: 3, width: 640, height: 360, fps: 15, quality: "draft" };

/** Assert that validateSpec(raw) throws an ApiError with the given status + code; returns it. */
function fails(raw, status, code, opts) {
  let err = null;
  try {
    validateSpec(raw, opts);
  } catch (e) {
    err = e;
  }
  assert.ok(err, `expected ${code} for ${JSON.stringify(raw) ?? String(raw)}`.slice(0, 120));
  assert.equal(err.status, status, `status for ${code}`);
  assert.equal(err.code, code);
  assert.equal(typeof err.message, "string");
  assert.ok(err.message.length > 10, "error carries a readable message");
  return err;
}

function failsFilm(raw, status, code, opts) {
  let err = null;
  try {
    validateFilm(raw, opts);
  } catch (e) {
    err = e;
  }
  assert.ok(err, `expected ${code}`);
  assert.equal(err.status, status);
  assert.equal(err.code, code);
  return err;
}

describe("validateSpec — good specs", () => {
  test("a tiny explicit spec normalizes every field", () => {
    const { spec, warnings, estimate } = validateSpec(TINY);
    assert.equal(spec.scene.id, "bokeh");
    assert.equal(spec.width, 640);
    assert.equal(spec.height, 360);
    assert.equal(spec.aspect, "16:9");
    assert.equal(spec.fps, 15);
    assert.equal(spec.duration, 3);
    assert.equal(spec.output, "mp4");
    assert.equal(spec.quality.id, "draft");
    assert.equal(spec.quality.capture, "jpeg");
    assert.equal(spec.title, "bokeh");
    assert.equal(typeof spec.concept, "string");
    assert.deepEqual(spec.tags, []);
    assert.equal(spec.text, null);
    assert.equal(spec.voiceover, null);
    assert.equal(spec.captions.enabled, false);
    assert.equal(spec.audio.music, null);
    assert.deepEqual(spec.audio.sfx, []);
    assert.equal(spec.rhythm.beatLock, true);
    assert.equal(spec.seed, null);
    assert.equal(estimate.frames, 45);
    assert.equal(estimate.withinBudget, true);
    assert.equal(estimate.costFactor, SCENES.bokeh.cost);
    assert.equal(estimate.pages, QUALITY_PRESETS.draft.pages);
    assert.ok(warnings.some((w) => /Unusual fps 15/.test(w)), "15 fps is flagged as unusual");
    assert.ok(warnings.some((w) => /No audio specified/.test(w)), "no-audio hint is given");
  });

  test("defaults: aspect 16:9 1280x720, 30 fps, 5 s, quality standard, title from scene", () => {
    const { spec, estimate } = validateSpec({ scene: "starfield" });
    assert.equal(spec.width, ASPECTS["16:9"][0]);
    assert.equal(spec.height, ASPECTS["16:9"][1]);
    assert.equal(spec.fps, 30);
    assert.equal(spec.duration, 5);
    assert.deepEqual(spec.quality, QUALITY_PRESETS.standard);
    assert.equal(spec.title, "starfield");
    assert.equal(estimate.frames, 150);
  });

  test("every preset scene id validates; text scenes need text", () => {
    for (const id of SCENE_IDS) {
      if (id === "glsl") continue;
      const needsText = SCENES[id].text === "required";
      const raw = { scene: id, duration: 2 };
      if (needsText) raw.text = { lines: ["HELLO", "world"] };
      const { spec } = validateSpec(raw);
      assert.equal(spec.scene.id, id, id);
      if (needsText) fails({ scene: id }, 400, "missing_field");
    }
  });

  test("aspect drives the default resolution; explicit sizes must be even and in range", () => {
    for (const [aspect, [w, h]] of Object.entries(ASPECTS)) {
      const { spec } = validateSpec({ scene: "bokeh", aspect });
      assert.equal(spec.aspect, aspect);
      assert.equal(spec.width, w);
      assert.equal(spec.height, h);
    }
    const { spec } = validateSpec({ scene: "bokeh", width: 641, height: 361 });
    assert.equal(spec.width % 2, 0);
    assert.equal(spec.height % 2, 0);
    assert.equal(spec.aspect, "16:9");
    const tall = validateSpec({ scene: "bokeh", width: 360, height: 640 }).spec;
    assert.equal(tall.aspect, "9:16");
    const square = validateSpec({ scene: "bokeh", width: 500, height: 500 }).spec;
    assert.equal(square.aspect, "1:1");
  });

  test("quality presets and overrides", () => {
    for (const id of Object.keys(QUALITY_PRESETS)) {
      const { spec } = validateSpec({ scene: "bokeh", quality: id });
      assert.equal(spec.quality.id, id);
      assert.equal(spec.quality.crf, QUALITY_PRESETS[id].crf);
    }
    const { spec } = validateSpec({ scene: "bokeh", quality: { id: "standard", crf: 20, preset: "slow", capture: "png", supersample: 2, pages: 2 } });
    assert.equal(spec.quality.crf, 20);
    assert.equal(spec.quality.preset, "slow");
    assert.equal(spec.quality.supersample, 2);
    assert.equal(spec.quality.pages, 2);
    fails({ scene: "bokeh", quality: "ultra" }, 400, "invalid_field");
    fails({ scene: "bokeh", quality: { crf: 99 } }, 400, "invalid_field");
    fails({ scene: "bokeh", quality: 5 }, 400, "invalid_field");
  });

  test("GLSL scene and bare shader", () => {
    const a = validateSpec({ scene: "glsl", shader: SHADER, duration: 2 }).spec;
    assert.equal(a.scene.id, "glsl");
    assert.equal(a.scene.shader, SHADER);
    assert.equal(a.scene.html, "");
    const b = validateSpec({ shader: SHADER }).spec;
    assert.equal(b.scene.id, "glsl");
    assert.equal(b.title, "GLSL shader");
    fails({ scene: "glsl" }, 400, "missing_field");
    fails({ scene: "glsl", shader: "x".repeat(48001) }, 413, "field_too_large");
  });

  test("custom HTML/JS scene, css kept, shader ignored with a warning", () => {
    const { spec, warnings } = validateSpec({ html: "<div id=rk-canvas></div>", js: "function renderFrame(){}", css: "body{margin:0}", shader: SHADER, title: "Mine" });
    assert.equal(spec.scene.id, "custom");
    assert.equal(spec.scene.html, "<div id=rk-canvas></div>");
    assert.equal(spec.scene.js, "function renderFrame(){}");
    assert.equal(spec.scene.css, "body{margin:0}");
    assert.equal(spec.scene.shader, "");
    assert.equal(spec.title, "Mine");
    assert.ok(warnings.some((w) => /ignore "shader"/.test(w)));
    fails({ scene: "custom" }, 400, "missing_field");
    fails({ html: "x".repeat(200001) }, 413, "field_too_large");
    fails({ js: "x".repeat(128001) }, 413, "field_too_large");
  });

  test("audio-only output (mp3/wav) uses the virtual 'audio' scene with zero frames", () => {
    for (const output of ["mp3", "wav"]) {
      const { spec, estimate } = validateSpec({ output, duration: 4, audio: { music: "lofi" } });
      assert.equal(spec.output, output);
      assert.equal(spec.scene.id, "audio");
      assert.equal(estimate.frames, 0);
      assert.equal(estimate.pixels, 0);
      assert.equal(spec.title, "Soundtrack (audio)");
      assert.deepEqual(spec.transition, { in: { type: "cut", duration: 0 }, out: { type: "cut", duration: 0 } });
    }
    fails({ output: "gif" }, 400, "invalid_field");
  });

  test("GLSL is more expensive than a cheap preset (cost factor feeds the estimate)", () => {
    const glsl = estimateRender(validateSpec({ scene: "glsl", shader: SHADER }).spec, limits({}));
    const bokeh = estimateRender(validateSpec({ scene: "bokeh" }).spec, limits({}));
    const custom = estimateRender(validateSpec({ html: "<b>x</b>" }).spec, limits({}));
    assert.equal(glsl.costFactor, 8, "the estimator prices GLSL at x8 (SwiftShader software WebGL)");
    assert.equal(bokeh.costFactor, SCENES.bokeh.cost);
    assert.equal(custom.costFactor, 1.4);
    assert.ok(glsl.msPerFrame > bokeh.msPerFrame && custom.msPerFrame > bokeh.msPerFrame);
    assert.ok(glsl.totalMinutes > bokeh.totalMinutes);
  });

  test("voiceover: string, object, timed segments, unknown voice falls back with a warning", () => {
    const a = validateSpec({ scene: "starfield", voiceover: "Hello there" }).spec;
    assert.equal(a.voiceover.text, "Hello there");
    assert.equal(a.voiceover.voice, "af_heart");
    assert.equal(a.voiceover.speed, 1);
    assert.equal(a.voiceover.leadIn, 0.12);
    assert.equal(a.captions.enabled, true, "captions auto-enable with a voiceover");
    const b = validateSpec({ scene: "starfield", voiceover: { segments: [{ time: 1.5, text: "Second" }, { time: 0.2, text: "First", voice: "am_michael" }] } }).spec;
    assert.deepEqual(b.voiceover.segments.map((s) => s.text), ["First", "Second"]);
    assert.equal(b.voiceover.segments[0].voice, "am_michael");
    assert.equal(b.voiceover.segments[1].voice, "af_heart");
    const c = validateSpec({ scene: "starfield", voiceover: { text: "x", voice: "terminator" } });
    assert.equal(c.spec.voiceover.voice, "af_heart");
    assert.ok(c.warnings.some((w) => /Unknown voice "terminator"/.test(w)));
    assert.equal(validateSpec({ scene: "starfield", voiceover: false }).spec.voiceover, null);
    assert.equal(validateSpec({ scene: "starfield", voiceover: "" }).spec.voiceover, null);
    assert.ok(KOKORO_VOICES.length >= 12);
  });

  test("captions: on/off/auto/string/object forms", () => {
    assert.equal(validateSpec({ scene: "bokeh", captions: false }).spec.captions.enabled, false);
    assert.equal(validateSpec({ scene: "bokeh", captions: "off" }).spec.captions.enabled, false);
    assert.equal(validateSpec({ scene: "bokeh", captions: true }).spec.captions.enabled, true);
    assert.equal(validateSpec({ scene: "bokeh", captions: "auto" }).spec.captions.enabled, false);
    const on = validateSpec({ scene: "bokeh", captions: { enabled: "on", style: "karaoke", position: "top", scale: 1.2, maxChars: 30, align: "left" } });
    assert.equal(on.spec.captions.enabled, true);
    assert.equal(on.spec.captions.style, "karaoke");
    assert.equal(on.spec.captions.position, "top");
    assert.equal(on.spec.captions.scale, 1.2);
    assert.equal(on.spec.captions.maxChars, 30);
    assert.equal(on.spec.captions.align, "left");
    assert.ok(on.warnings.some((w) => /no voiceover to caption/.test(w)));
    fails({ scene: "bokeh", captions: "sometimes" }, 400, "invalid_field");
    fails({ scene: "bokeh", captions: { style: "neon" } }, 400, "invalid_field");
    fails({ scene: "bokeh", captions: 5 }, 400, "invalid_field");
  });

  test("every SFX catalog type validates (and the rk_ prefix is tolerated)", () => {
    for (const type of SFX_TYPES) {
      const { spec } = validateSpec({ scene: "bokeh", audio: { sfx: [{ type, time: 0.5 }] } });
      assert.equal(spec.audio.sfx[0].type, type);
      const def = SFX_CATALOG[type];
      assert.equal(spec.audio.sfx[0].dur, def.dur, `${type} default duration`);
      assert.equal(spec.audio.sfx[0].amp, def.amp, `${type} default amp`);
      if (def.freq) assert.equal(spec.audio.sfx[0].freq, def.freq, `${type} default freq`);
    }
    const prefixed = validateSpec({ scene: "bokeh", audio: { sfx: [{ type: "rk_kick", time: 1 }] } }).spec;
    assert.equal(prefixed.audio.sfx[0].type, "kick");
  });

  test("sfx event fields are normalized and clamped; extras are copied", () => {
    const { spec } = validateSpec({
      scene: "bokeh",
      duration: 2,
      audio: { sfx: [
        { type: "whoosh", time: 0.5, dur: 99, freq: 10, amp: 5, pan: 7, to: 9000, q: 0.4 },
        { type: "impact", time: -5, dur: 0.01 },
        { synth: "laser", start: 1.25, pitch: 1800, gain: 0.3, intensity: 0.3 },
      ] },
    });
    const [w, i, l] = spec.audio.sfx;
    assert.equal(w.time, 0.5);
    assert.equal(w.dur, 3, "dur clamped to duration + 1");
    assert.equal(w.freq, 16);
    assert.equal(w.amp, 1.5);
    assert.equal(w.pan, 1);
    assert.equal(w.to, 9000);
    assert.equal(w.q, 0.4);
    assert.equal(i.time, 0);
    assert.equal(i.dur, 0.02);
    assert.equal(l.type, "laser");
    assert.equal(l.time, 1.25);
    assert.equal(l.freq, 1800);
    assert.equal(l.amp, 0.3);
  });

  test("every music style id validates with the style's bpm/mode/progression", () => {
    for (const id of MUSIC_STYLE_IDS) {
      const { spec } = validateSpec({ scene: "bokeh", audio: { music: id } });
      const m = spec.audio.music;
      const s = MUSIC_STYLES[id];
      assert.equal(m.style, id);
      assert.equal(m.bpm, s.bpm);
      assert.equal(m.mode, s.mode);
      assert.ok(MODES[m.mode], `${id} mode exists`);
      assert.deepEqual(m.progression, s.progression);
      assert.deepEqual(m.drums, s.drums);
      assert.equal(spec.audio.bpm, s.bpm, "audio.bpm follows the music");
    }
    fails({ scene: "bokeh", audio: { music: "polka" } }, 400, "invalid_field");
    fails({ scene: "bokeh", audio: { music: 5 } }, 400, "invalid_field");
  });

  test("music overrides: bpm, key, mode, progression, drums, instruments, mix, sections", () => {
    const { spec } = validateSpec({
      scene: "bokeh",
      duration: 10,
      audio: { music: {
        style: "cinematic", bpm: 140, key: "C#", mode: "dorian", progression: ["Am", "F", "C/G"],
        drums: { kick: "boom_bap", snare: "x---x---x---x---", hat: "none", perc: false },
        instruments: { bass: "reese", pad: "strings", lead: "bell", arp: true, choir: false, stab: true },
        mix: { drums: 1.2, bass: 0.3 }, swing: 0.2, humanize: 0.5, intensity: 0.9, reverb: 0.8, seed: 42, transpose: -2, fx: false, vinyl: true, hatRolls: true,
        sections: [{ at: 4, intensity: 1 }, { at: 1, intensity: 0.2, name: "intro" }],
      } },
    });
    const m = spec.audio.music;
    assert.equal(m.bpm, 140);
    assert.equal(m.key, 1, "C# = semitone 1");
    assert.equal(m.keyName, "C#");
    assert.equal(m.mode, "dorian");
    assert.deepEqual(m.progression, ["Am", "F", "C/G"]);
    assert.deepEqual(m.drums, { kick: "boom_bap", snare: "x---x---x---x---", hat: "none", perc: "none" });
    assert.deepEqual(m.instruments, { bass: "reese", pad: "strings", lead: "bell", arp: true, choir: false, stab: true });
    assert.equal(m.mix.drums, 1.2);
    assert.equal(m.mix.bass, 0.3);
    assert.equal(m.swing, 0.2);
    assert.equal(m.humanize, 0.5);
    assert.equal(m.intensity, 0.9);
    assert.equal(m.reverb, 0.8);
    assert.equal(m.seed, 42);
    assert.equal(m.transpose, -2);
    assert.equal(m.fx, false);
    assert.equal(m.vinyl, true);
    assert.equal(m.hatRolls, true);
    assert.deepEqual(m.sections, [{ at: 1, intensity: 0.2, name: "intro" }, { at: 4, intensity: 1, name: null }]);
    assert.equal(spec.audio.bpm, 140);
    const auto = validateSpec({ scene: "bokeh", audio: { music: { progression: 4 } } }).spec.audio.music;
    assert.equal(auto.autoChords, 4);
    assert.deepEqual(auto.progression, []);
    // Sharps and bare notes resolve to semitones.
    assert.equal(validateSpec({ scene: "bokeh", audio: { music: { key: "F#" } } }).spec.audio.music.key, 6);
    assert.equal(validateSpec({ scene: "bokeh", audio: { music: { key: "b" } } }).spec.audio.music.key, 11, "case-insensitive letter");
    assert.equal(validateSpec({ scene: "bokeh", audio: { music: { key: "G" } } }).spec.audio.music.key, 7);
  });

  test("flat keys (\"Eb\", \"Bb\") resolve like sharps", () => {
    for (const [key, semi] of [["Eb", 3], ["Bb", 10], ["Ab", 8], ["Db", 1], ["Gb", 6]]) {
      const { spec } = validateSpec({ scene: "bokeh", audio: { music: { key } } });
      assert.equal(spec.audio.music.key, semi, key);
    }
    assert.equal(validateSpec({ scene: "bokeh", audio: { music: { key: "eb" } } }).spec.audio.music.keyName, "Eb");
  });

  test("post, watermark, rhythm, transition, seed, tags, hook", () => {
    const raw = {
      scene: "bokeh",
      duration: 6,
      post: { bloom: 0.4, vignette: 0.6, grain: 0, chroma: 0.1, contrast: 1.1, saturation: 1.4, temperature: 0.2, sharpen: 0.3, letterbox: 0.1, fadeIn: 0.5, fadeOut: 1, fadeColor: "#101018" },
      watermark: { text: "@you", position: "tl", opacity: 0.8 },
      rhythm: { cutTimes: [1, 2, 3.5, 9], accelerando: { start: 1, end: 4, from: 0.8, to: 0.2 } },
      transition: { in: { type: "fade", duration: 0.3 }, out: "fade" },
      seed: 1234,
      tags: ["Tutorial", "tutorial", "demo", "", "a", "b", "c", "d", "e", "f", "g"],
      title: "T".repeat(200),
      concept: "One idea.",
      hook: { openLoop: "Loop", requireNonBlankFrame0: false },
    };
    const { spec, warnings } = validateSpec(raw);
    assert.deepEqual(spec.post, { bloom: 0.4, vignette: 0.6, grain: 0, chroma: 0.1, contrast: 1.1, saturation: 1.4, temperature: 0.2, sharpen: 0.3, letterbox: 0.1, fadeIn: 0.5, fadeOut: 1, fadeColor: "#101018" });
    assert.deepEqual(spec.watermark, { text: "@you", position: "tl", opacity: 0.8 });
    assert.ok(spec.rhythm.cutTimes.length > 4, "accelerando adds cuts");
    assert.ok(spec.rhythm.cutTimes.every((c) => c >= 0 && c <= 6), "cuts outside the clip are dropped");
    assert.deepEqual(spec.transition, { in: { type: "fade", duration: 0.3 }, out: { type: "fade", duration: 0.5 } }, "string form gets the default fade length");
    assert.equal(spec.seed, 1234);
    assert.deepEqual(spec.tags, ["tutorial", "demo", "a", "b", "c", "d", "e", "f"], "lowercased, deduped, max 8");
    assert.equal(spec.title.length, 120);
    assert.equal(spec.concept, "One idea.");
    assert.deepEqual(spec.hook, { openLoop: "Loop", requireNonBlankFrame0: false });
    assert.ok(warnings.some((w) => /Frame-0 non-blank contract disabled/.test(w)));
  });

  test("scene params: typed params, common params (clamped), unknown params warn", () => {
    const { spec, warnings } = validateSpec({ scene: "bokeh", sceneParams: { count: 10, size: 99, palette: "neon", bg: "#101018", speed: 2, intensity: 0.5, hueShift: 40, glow: 1, zoom: 2, kaleido: 4, bogus: 1, palette2: "x", ghost: true } });
    assert.equal(spec.scene.params.count, 10);
    assert.equal(spec.scene.params.size, SCENES.bokeh.params.size.max, "clamped to max");
    assert.equal(spec.scene.params.palette, "neon");
    assert.equal(spec.scene.params.bg, "#101018");
    assert.equal(spec.scene.params.speed, 2);
    assert.equal(spec.scene.params.kaleido, 4);
    assert.ok(spec.scene.params.bogus === undefined);
    assert.ok(warnings.some((w) => /Scene param "size" clamped/.test(w)));
    assert.ok(warnings.some((w) => /Unknown scene param "bogus" ignored/.test(w)));
    const bad = validateSpec({ scene: "bokeh", sceneParams: { palette: "hotdog", bg: "red" } });
    assert.equal(bad.spec.scene.params.palette, undefined);
    assert.equal(bad.spec.scene.params.bg, undefined);
    assert.ok(bad.warnings.some((w) => /Unknown palette "hotdog"; using "ember"/.test(w)));
    assert.ok(bad.warnings.some((w) => /"bg" must be a hex colour/.test(w)));
    const data = validateSpec({ scene: "data-story", sceneParams: { data: { bars: [{ label: "a", value: 1 }] }, labels: false } }).spec;
    assert.deepEqual(data.scene.params.data, { bars: [{ label: "a", value: 1 }] });
    assert.equal(data.scene.params.labels, false);
    assert.ok(PALETTE_IDS.includes("ember"));
  });

  test("validation is deterministic (same input → identical normalized spec)", () => {
    const raw = { scene: "kinetic-type", text: { lines: ["A", "B"] }, audio: { music: "synthwave", sfx: [{ type: "kick", time: 0 }] }, voiceover: { text: "hi" } };
    assert.equal(JSON.stringify(validateSpec(raw)), JSON.stringify(validateSpec(raw)));
  });
});

describe("validateSpec — 4xx error codes", () => {
  test("unknown_scene (400) with a did-you-mean hint", () => {
    const err = fails({ scene: "bokh" }, 400, "unknown_scene");
    assert.equal(err.extra.field, "scene");
    assert.equal(err.extra.hint, "bokeh");
    assert.match(err.message, /Unknown scene "bokh"/);
  });

  test("unknown_sfx (400) with a hint", () => {
    const err = fails({ scene: "bokeh", audio: { sfx: [{ type: "kik", time: 0 }] } }, 400, "unknown_sfx");
    assert.equal(err.extra.field, "audio.sfx");
    assert.equal(err.extra.hint, "kick");
    assert.match(err.message, /Unknown audio type "kik"/);
    fails({ scene: "bokeh", audio: { sfx: [{ type: "nope", time: 0 }] } }, 400, "unknown_sfx");
  });

  test("invalid_field (400) for every kind of bad value", () => {
    const cases = [
      { scene: "bokeh", fps: "abc" }, { scene: "bokeh", fps: 0 }, { scene: "bokeh", fps: 2.5 }, { scene: "bokeh", fps: 120 },
      { scene: "bokeh", duration: 0 }, { scene: "bokeh", duration: 121 }, { scene: "bokeh", duration: "x" },
      { scene: "bokeh", aspect: "3:2" }, { scene: "bokeh", width: 100, height: 100 }, { scene: "bokeh", width: 2000, height: 2000 },
      { scene: "bokeh", width: 640 }, { scene: "bokeh", height: 360 },
      { scene: "bokeh", quality: "ultra" }, { scene: "bokeh", quality: { id: "ultra" } }, { scene: "bokeh", quality: { preset: "insane" } },
      { scene: "bokeh", audio: { music: "polka" } }, { scene: "bokeh", audio: { music: { bpm: 9999 } } }, { scene: "bokeh", audio: { music: { key: "H" } } },
      { scene: "bokeh", audio: { music: { progression: [] } } }, { scene: "bokeh", audio: { music: { progression: ["Q#"] } } }, { scene: "bokeh", audio: { music: { drums: { snare: "nope" } } } },
      { scene: "bokeh", audio: { music: { drums: { hat: "x---" } } } }, { scene: "bokeh", audio: { music: { sections: [{ at: "x" }] } } },
      { scene: "bokeh", audio: { mix: { music: 5 } } }, { scene: "bokeh", audio: { lufs: 0 } },
      { scene: "bokeh", voiceover: 5 }, { scene: "bokeh", voiceover: { speed: 3 } },
      { scene: "bokeh", captions: "sometimes" }, { scene: "bokeh", captions: { position: "left" } }, { scene: "bokeh", captions: { scale: 9 } },
      { scene: "bokeh", post: { vignette: 5 } },
      { scene: "bokeh", rhythm: { accelerando: { from: 9 } } }, { scene: "bokeh", transition: { in: { type: "spin" } } },
      { scene: "bokeh", watermark: { text: "x", position: "middle" } }, { scene: "bokeh", seed: -1 }, { scene: "bokeh", seed: 1.5 },
    ];
    for (const raw of cases) fails(raw, 400, "invalid_field");
    for (const raw of cases) {
      let err;
      try {
        validateSpec(raw);
      } catch (e) {
        err = e;
      }
      assert.equal(typeof err.extra.field, "string", `${JSON.stringify(raw)} names the field`);
    }
  });

  test("malformed containers are tolerated with defaults (never a 500)", () => {
    assert.equal(validateSpec({ scene: "bokeh", sceneParams: "fast" }).spec.scene.id, "bokeh");
    assert.deepEqual(validateSpec({ scene: "bokeh", transition: 5 }).spec.transition, { in: { type: "cut", duration: 0 }, out: { type: "cut", duration: 0 } });
    assert.equal(validateSpec({ scene: "bokeh", post: { fadeColor: "red" } }).spec.post.fadeColor, "#000000");
    const w = validateSpec({ scene: "bokeh", post: { fadeColor: "red" } }).warnings;
    assert.ok(w.some((x) => /"post.fadeColor" must be a hex colour/.test(x)));
  });

  test("gpu_unavailable (402)", () => {
    const err = fails({ scene: "bokeh", gpu: true }, 402, "gpu_unavailable");
    assert.match(err.message, /CPU-only/);
    assert.equal(validateSpec({ scene: "bokeh", gpu: false }).spec.scene.id, "bokeh");
  });

  test("render_budget_exceeded (422) carries the estimate and max duration", () => {
    const heavy = { scene: "glsl", shader: SHADER, width: 1920, height: 1080, fps: 60, duration: 120, quality: "high" };
    const err = fails(heavy, 422, "render_budget_exceeded");
    assert.equal(err.extra.estimate.withinBudget, false);
    assert.ok(err.extra.estimate.totalMinutes > limits({}).maxJobMinutes);
    assert.ok(err.extra.maxDurationSeconds > 0 && err.extra.maxDurationSeconds <= 120);
    assert.match(err.message, /render_film/);
    // The same spec with a smaller budget limit is rejected too; a tiny spec passes with the default budget.
    fails(TINY, 422, "render_budget_exceeded", { limits: { ...limits({}), maxJobMinutes: 0.05 } });
    assert.equal(validateSpec(TINY).estimate.withinBudget, true);
    // Lowering the cost brings it back within budget.
    const light = { ...heavy, fps: 24, duration: 10, width: 640, height: 360, quality: "draft" };
    assert.equal(validateSpec(light).estimate.withinBudget, true);
  });

  test("missing_field (400): nothing to render, text scenes, empty voiceover segments", () => {
    fails({}, 400, "missing_field");
    fails({ scene: "custom" }, 400, "missing_field");
    fails({ scene: "kinetic-type" }, 400, "missing_field");
    fails({ scene: "typography-card", duration: 3 }, 400, "missing_field");
    fails({ scene: "bokeh", voiceover: { segments: [] } }, 400, "missing_field");
    fails({ scene: "bokeh", voiceover: { segments: [{ time: 0, text: "  " }] } }, 400, "missing_field");
    const ok = validateSpec({ scene: "typography-card", text: { headline: "Title", subline: "Sub" } }).spec;
    assert.deepEqual(ok.text, { lines: [], headline: "Title", subline: "Sub" });
  });

  test("payload_too_large (413) and field_too_large (413)", () => {
    fails({ scene: "custom", html: "<p>x</p>" + "a".repeat(400 * 1024) }, 413, "payload_too_large");
    fails({ scene: "custom", html: "a".repeat(200001) }, 413, "field_too_large");
    fails({ scene: "custom", html: "<b>x</b>", js: "a".repeat(128001) }, 413, "field_too_large");
    const css = validateSpec({ scene: "custom", html: "<b>x</b>", css: "a".repeat(70000) }).spec.scene.css;
    assert.ok(css.length <= 64000, "css over the limit is silently truncated, not rejected");
  });

  test("unsupported_field (400): raw SuperCollider is rejected", () => {
    const err = fails({ scene: "bokeh", audio: { scd: "SynthDef(\\x, { Out.ar(0, SinOsc.ar(440)) })" } }, 400, "unsupported_field");
    assert.equal(err.extra.field, "audio.scd");
  });

  test("too_many_sfx (400) and too_many_segments (400)", () => {
    const sfx = Array.from({ length: 601 }, (_, i) => ({ type: "kick", time: i / 100 }));
    fails({ scene: "bokeh", audio: { sfx } }, 400, "too_many_sfx");
    const segments = Array.from({ length: 201 }, (_, i) => ({ time: i / 10, text: "word" }));
    fails({ scene: "bokeh", voiceover: { segments } }, 400, "too_many_segments");
  });

  test("invalid_body (400) for non-object specs", () => {
    for (const raw of [null, undefined, [], "scene", 5, true]) fails(raw, 400, "invalid_body");
  });
});

describe("validateSpec — legacy (v1) tolerance and warnings", () => {
  test("visual.scene (v1 GLSL source), lines, timeline, beats are accepted and mapped", () => {
    const legacy = {
      visual: { scene: SHADER, typography: { headline: "OLD", subline: "school" } },
      lines: ["HELLO", "world", "", "again"],
      timeline: [{ synth: "impact", time: 0, intensity: 0.9 }, { type: "sub_bass", time: 1, dur: 0.5 }, { synth: "string_pluck", time: 2 }, { synth: "granular", time: 2.5 }, { synth: "unknown_thing", time: 3 }],
      beats: [0.5, 1.5],
      duration: 4,
    };
    const { spec, warnings } = validateSpec(legacy);
    assert.equal(spec.scene.id, "glsl", "v1 visual.scene was a GLSL shader string");
    assert.equal(spec.scene.shader, SHADER);
    assert.deepEqual(spec.text.lines, ["HELLO", "world", "again"]);
    assert.equal(spec.text.headline, "OLD");
    assert.equal(spec.text.subline, "school");
    assert.deepEqual(spec.audio.sfx.map((e) => e.type), ["impact", "bass_note", "pluck", "shimmer"]);
    assert.equal(spec.audio.sfx[0].amp, 0.9);
    assert.equal(spec.audio.sfx[1].dur, 0.5);
    assert.ok(warnings.some((w) => /Legacy "timeline" merged/.test(w)));
    assert.ok(warnings.some((w) => /skipped \(unknown type\)/.test(w)));
    assert.ok(warnings.some((w) => /"beats" is deprecated/.test(w)));
  });

  test("every legacy timeline name maps to an existing catalog type", () => {
    for (const [old, type] of Object.entries(LEGACY_TIMELINE_MAP)) {
      assert.ok(SFX_CATALOG[type], `${old} → ${type} exists`);
      const { spec } = validateSpec({ scene: "bokeh", timeline: [{ synth: old, time: 0 }] });
      assert.equal(spec.audio.sfx[0].type, type);
      const direct = validateSpec({ scene: "bokeh", audio: { sfx: [{ type: old, time: 0 }] } }).spec.audio.sfx[0].type;
      assert.equal(direct, type, `audio.sfx also accepts legacy name ${old}`);
    }
  });

  test("warnings are strings, unique, and the normalized spec has no undefined members", () => {
    const { spec, warnings } = validateSpec({ scene: "liquid-blobs", quality: "high", fps: 60, audio: { music: "ambient" }, voiceover: { text: "x".repeat(400) }, captions: true, beats: [1] });
    assert.ok(Array.isArray(warnings) && warnings.length > 0);
    assert.ok(new Set(warnings).size === warnings.length, "no duplicate warnings");
    assert.ok(warnings.every((w) => typeof w === "string" && w.length));
    assert.deepEqual(
      (function find(v, p = []) {
        if (v === undefined) return [p.join(".")];
        if (v && typeof v === "object") return Object.entries(v).flatMap(([k, x]) => find(x, [...p, k]));
        return [];
      })(spec),
      [],
      "no undefined values in the normalized spec"
    );
    assert.ok(warnings.some((w) => /60 fps at quality high/.test(w)));
  });
});

describe("estimateRender", () => {
  test("frames, ms/frame, pages, budget and max duration are derived from the spec", () => {
    const spec = validateSpec({ scene: "kinetic-type", text: { lines: ["x"] }, duration: 10, fps: 30 }).spec;
    const e = estimateRender(spec, limits({}));
    assert.equal(e.frames, 300);
    assert.equal(e.pages, spec.quality.pages);
    assert.equal(e.pixels, 1280 * 720);
    assert.equal(e.maxJobMinutes, 45);
    assert.equal(e.withinBudget, true);
    assert.ok(e.msPerFrame > 0 && e.renderMinutes > 0 && e.totalMinutes >= e.renderMinutes);
    assert.ok(e.maxDurationSeconds > 10 && e.maxDurationSeconds <= 120);
    assert.match(e.model, /estimated/);
  });

  test("audio-only clips estimate frames = 0 and a small fixed cost", () => {
    const spec = validateSpec({ output: "mp3", duration: 30, audio: { music: "techno" } }).spec;
    const e = estimateRender(spec, limits({}));
    assert.equal(e.frames, 0);
    assert.equal(e.maxDurationSeconds, 120);
    assert.ok(e.totalMinutes < 1);
  });

  test("a calibrated throughput k scales ms/frame and the max duration", () => {
    const heavy = validateSpec({ scene: "glsl", shader: SHADER, width: 1920, height: 1080, fps: 60, quality: "high" }).spec;
    const base = estimateRender(heavy, limits({}));
    const slow = estimateRender(heavy, limits({}), 5.4e-4);
    const fast = estimateRender(heavy, limits({}), 1e-6);
    assert.ok(slow.msPerFrame > base.msPerFrame);
    assert.ok(fast.msPerFrame < base.msPerFrame);
    assert.ok(slow.maxDurationSeconds < base.maxDurationSeconds, "slower machines allow shorter clips");
    assert.ok(fast.maxDurationSeconds > base.maxDurationSeconds);
    assert.equal(estimateRender(heavy, limits({}), -1).msPerFrame, base.msPerFrame, "invalid k falls back to the default");
    assert.equal(estimateRender(heavy, { ...limits({}), maxJobMinutes: 100 }).maxJobMinutes, 100);
    assert.equal(estimateRender(heavy, { ...limits({}), maxJobMinutes: 1 }).withinBudget, false);
    assert.equal(estimateRender(heavy, { maxJobMinutes: 60 }).withinBudget, true, "limits may also be a plain object");
    assert.equal(estimateRender(validateSpec({ scene: "bokeh" }).spec, limits({})).maxDurationSeconds, 120, "never above maxClipSeconds");
  });
});

describe("validateFilm", () => {
  const chapter = (scene, duration = 3) => ({ scene, duration, width: 640, height: 360, quality: "draft" });

  test("a two-chapter film normalizes segments, warnings, duration and estimate", () => {
    const { film, warnings, estimate } = validateFilm({ title: "Story", concept: "Two ideas", tags: ["Demo"], transition: { type: "fade", duration: 0.5 }, segments: [{ ...chapter("bokeh"), name: "Intro" }, { ...chapter("starfield", 4), audio: { music: "ambient" } }] });
    assert.equal(film.title, "Story");
    assert.equal(film.aspect, "16:9");
    assert.equal(film.quality, "draft");
    assert.equal(film.segments.length, 2);
    assert.equal(film.segments[0].kind, "render");
    assert.equal(film.segments[0].name, "Intro");
    assert.equal(film.segments[0].spec.scene.id, "bokeh");
    assert.equal(film.segments[1].name, "starfield", "unnamed segments take the scene title");
    assert.equal(film.duration, 6.5, "3 + 4 minus the 0.5 s crossfade between chapters");
    assert.equal(estimate.duration, 6.5);
    assert.equal(estimate.chapters, 2);
    assert.equal(estimate.clips, 0);
    assert.ok(estimate.renderMinutes > 0);
    assert.ok(warnings.every((w) => /^segments\[\d\]: /.test(w)), "segment warnings are prefixed");
  });

  test("transition forms and defaults; defaults are merged into every segment", () => {
    const f1 = validateFilm({ segments: [chapter("bokeh")] }).film;
    assert.deepEqual(f1.transition, { type: "fade", duration: 0.5 });
    assert.equal(f1.title, "Untitled film");
    assert.equal(f1.duration, 3);
    const cut = validateFilm({ transition: "cut", segments: [chapter("bokeh"), chapter("starfield", 4)] });
    assert.equal(cut.film.transition.type, "cut");
    assert.equal(cut.film.duration, 7, "no crossfade time is subtracted for a cut");
    assert.equal(cut.film.transition.duration, 0.5, "NOTE: the string form keeps duration 0.5 (only the object form zeroes it for cut); harmless because fades key off type");
    assert.deepEqual(validateFilm({ transition: { type: "cut", duration: 1 }, segments: [chapter("bokeh")] }).film.transition, { type: "cut", duration: 0 });
    assert.deepEqual(validateFilm({ transition: { type: "fade", duration: 1.5 }, segments: [chapter("bokeh")] }).film.transition, { type: "fade", duration: 1.5 });
    const { film } = validateFilm({ defaults: { aspect: "1:1", quality: "draft", audio: { music: "lofi" } }, segments: [{ scene: "bokeh", duration: 2 }, { scene: "starfield", duration: 2 }] });
    assert.ok(film.segments.every((s) => s.spec.aspect === "1:1" && s.spec.width === 720 && s.spec.quality.id === "draft" && s.spec.audio.music.style === "lofi"));
    failsFilm({ transition: "spin", segments: [chapter("bokeh")] }, 400, "invalid_field");
  });

  test("clip segments by jobId or videoUrl; nested render specs", () => {
    const { film } = validateFilm({ segments: [{ jobId: "job_abc", name: "Reuse" }, { videoUrl: "https://github.com/x/y/z.mp4", duration: 12.5 }, { render: chapter("bokeh", 2) }] });
    assert.deepEqual(film.segments[0], { name: "Reuse", kind: "clip", jobId: "job_abc", videoUrl: null, duration: null });
    assert.equal(film.segments[1].kind, "clip");
    assert.equal(film.segments[1].videoUrl, "https://github.com/x/y/z.mp4");
    assert.equal(film.segments[1].duration, 12.5);
    assert.equal(film.segments[2].kind, "render");
    assert.equal(film.segments[2].spec.scene.id, "bokeh");
    assert.equal(film.duration, 13.5, "0 + 12.5 + 2 minus two 0.5 s crossfades");
  });

  test("film errors: missing_field, invalid_field, too_many_segments, render_budget_exceeded", () => {
    failsFilm({}, 400, "missing_field");
    failsFilm({ segments: [] }, 400, "missing_field");
    for (const raw of [null, [], "x"]) failsFilm(raw, 400, "invalid_body");
    failsFilm({ segments: "x" }, 400, "missing_field");
    failsFilm({ segments: [5] }, 400, "invalid_field");
    failsFilm({ segments: [{ ...chapter("bokeh"), output: "mp3" }] }, 400, "invalid_field");
    failsFilm({ transition: 5, segments: [chapter("bokeh")] }, 400, "invalid_field");
    failsFilm({ segments: Array.from({ length: 25 }, () => chapter("bokeh")) }, 400, "too_many_segments");
    failsFilm({ segments: Array.from({ length: 11 }, () => ({ scene: "bokeh", duration: 120 })) }, 422, "render_budget_exceeded");
    // Segment-level spec errors propagate with their own code.
    failsFilm({ segments: [{ scene: "nope", duration: 2 }] }, 400, "unknown_scene");
    failsFilm({ segments: [{ gpu: true, scene: "bokeh", duration: 2 }] }, 402, "gpu_unavailable");
    assert.equal(validateFilm({ segments: Array.from({ length: 24 }, () => chapter("bokeh", 1)) }).film.segments.length, 24);
  });
});

describe("config.limits — env parsing (wrangler vars are strings)", () => {
  test("defaults and overrides", () => {
    const d = limits({});
    assert.deepEqual(d, { maxJobMinutes: 45, maxClipSeconds: 120, maxFilmSeconds: 1200, dailyMachineMinutes: 150, jobsPerHourPerIp: 10, jobsPerDayPerIp: 40, releaseTag: "videos-v2", snapshotFallback: "renderkit-v1", maxBodyBytes: 384 * 1024, maxSegments: 24, maxJobsKept: 400 });
    const o = limits({ MAX_JOB_MINUTES: "30", MAX_CLIP_SECONDS: "60", MAX_FILM_SECONDS: "900", DAILY_MACHINE_MINUTES: "75.5", JOBS_PER_HOUR_PER_IP: "5", JOBS_PER_DAY_PER_IP: "", RELEASE_TAG: "clips-test", SNAPSHOT_FALLBACK: "snap-x" });
    assert.equal(o.maxJobMinutes, 30);
    assert.equal(o.maxClipSeconds, 60);
    assert.equal(o.maxFilmSeconds, 900);
    assert.equal(o.dailyMachineMinutes, 75.5);
    assert.equal(o.jobsPerHourPerIp, 5);
    assert.equal(o.jobsPerDayPerIp, 40, "empty string → default");
    assert.equal(o.releaseTag, "clips-test");
    assert.equal(o.snapshotFallback, "snap-x");
    assert.equal(limits({ MAX_JOB_MINUTES: "abc" }).maxJobMinutes, 45);
    // Limits flow into validation.
    fails({ scene: "bokeh", duration: 61 }, 400, "invalid_field", { limits: o });
    assert.equal(validateSpec({ scene: "bokeh", duration: 60 }, { limits: o }).spec.duration, 60);
  });
});
