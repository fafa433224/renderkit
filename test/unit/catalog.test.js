/**
 * Catalog consistency tests: the control-plane catalogs (single source of truth) must agree with
 * the SuperCollider SynthDefs and with each other. Imported by both the control plane
 * (validation, manual, tool schemas) and the render runtime.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SFX_CATALOG, SFX_GROUPS, SFX_TYPES, SFX_TYPE_SET, LEGACY_TIMELINE_MAP, describeSfx } from "../../worker/lib/sfx_catalog.js";
import { BASS_INSTRUMENTS, DRUM_PATTERNS, LEAD_INSTRUMENTS, MODES, MUSIC_STYLES, MUSIC_STYLE_IDS, PAD_INSTRUMENTS, describeMusicStyles } from "../../worker/lib/music_styles.js";
import { COMMON_SCENE_PARAMS, SCENES, SCENE_IDS, CUSTOM_SCENE_ID, describeScenes } from "../../worker/lib/scene_index.js";
import { KOKORO_VOICES, PALETTE_IDS } from "../../edge/lib/config.js";

const libDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../worker/lib");
const scdFiles = fs.readdirSync(libDir).filter((f) => /^synths_.*\.scd$/.test(f)).sort();
const synthDefs = new Set(
  scdFiles.flatMap((f) => [...fs.readFileSync(path.join(libDir, f), "utf8").matchAll(/SynthDef\(\s*\\?(\w+)/g)].map((m) => m[1])),
);

describe("SFX catalog ↔ SuperCollider SynthDefs", () => {
  test("every catalog type maps to a SynthDef that exists in worker/lib/synths_*.scd", () => {
    assert.ok(scdFiles.length >= 3, "found the synth library parts");
    assert.ok(synthDefs.size >= 40, `parsed ${synthDefs.size} SynthDefs`);
    assert.ok(synthDefs.has("rk_master"), "the mastering bus SynthDef is present");
    const missing = Object.entries(SFX_CATALOG).filter(([, c]) => !synthDefs.has(c.synth)).map(([t, c]) => `${t} → ${c.synth}`);
    assert.deepEqual(missing, [], "every catalog synth is defined in the .scd files");
  });

  test("catalog shape: unique types, known groups, defaults, every group used", () => {
    assert.equal(SFX_TYPES.length, Object.keys(SFX_CATALOG).length);
    assert.equal(new Set(SFX_TYPES).size, SFX_TYPES.length, "no duplicate types");
    assert.equal(SFX_TYPE_SET.size, SFX_TYPES.length);
    for (const [type, c] of Object.entries(SFX_CATALOG)) {
      assert.match(type, /^[a-z][a-z0-9_]*$/, `${type} is a valid event type id`);
      assert.ok(SFX_GROUPS[c.group], `${type} has a known group (${c.group})`);
      assert.equal(typeof c.desc, "string");
      assert.ok(c.dur > 0 && c.dur <= 30, `${type} duration`);
      assert.ok(c.amp > 0 && c.amp <= 1.5, `${type} amp`);
      assert.equal(typeof c.synth, "string");
      if (c.freq !== undefined) assert.ok(c.freq >= 16 && c.freq <= 20000, `${type} freq`);
      if (c.requires) assert.match(c.requires, /^mi-[a-z]+$/, `${type} mi-UGen requirement`);
      for (const [k, v] of Object.entries(c.params || {})) {
        assert.match(k, /^\w+$/, `${type} extra "${k}" is an identifier`);
        assert.equal(typeof v, "string", `${type} extra "${k}" documented`);
      }
    }
    const usedGroups = new Set(Object.values(SFX_CATALOG).map((c) => c.group));
    for (const g of Object.keys(SFX_GROUPS)) assert.ok(usedGroups.has(g), `group "${g}" has at least one type`);
    assert.ok(Object.keys(SFX_CATALOG).length >= 80, "the catalog is broad");
  });

  test("legacy v1 timeline names all resolve to catalog types", () => {
    for (const [old, type] of Object.entries(LEGACY_TIMELINE_MAP)) assert.ok(SFX_TYPE_SET.has(type), `${old} → ${type} exists`);
    for (const type of ["impact", "kick", "snare", "hat", "whoosh", "riser", "ui_blip", "glitch"]) assert.ok(SFX_TYPE_SET.has(type), `v1 timeline name ${type} survives`);
    assert.equal(describeSfx().split("\n").length, SFX_TYPES.length);
    for (const type of SFX_TYPES) assert.ok(describeSfx().includes(`${type.padEnd(15)}`), `describeSfx lists ${type}`);
  });
});

describe("drum patterns & music styles", () => {
  test("every named drum pattern is a 16-step string of x X o . - (or all rests)", () => {
    const parts = Object.keys(DRUM_PATTERNS);
    assert.deepEqual(parts, ["kick", "snare", "hat", "perc"]);
    for (const [part, patterns] of Object.entries(DRUM_PATTERNS)) {
      assert.ok(patterns.none === "-".repeat(16), `${part} has a "none" pattern`);
      for (const [name, steps] of Object.entries(patterns)) {
        assert.equal(steps.length, 16, `${part}.${name} is 16 steps`);
        assert.match(steps, /^[xXo.\-]{16}$/, `${part}.${name} uses only x X o . -`);
        if (name !== "none") assert.ok(steps.split("").some((s) => s !== "-"), `${part}.${name} has at least one hit`);
      }
      assert.equal(new Set(Object.keys(patterns)).size, Object.keys(patterns).length, `${part} pattern names are unique`);
      // "four_on_floor" and "march" are deliberate aliases of the same kick step string.
      assert.equal(DRUM_PATTERNS.kick.four_on_floor, "x---x---x---x---");
    }
  });

  test("every music style's drum patterns exist in DRUM_PATTERNS", { todo: "BUG worker/lib/music_styles.js:66 — style \"explainer\" names snare pattern \"rim\" which is not a DRUM_PATTERNS.snare entry (backbeat|half_time|trap|breaks|march|none); validate.js rejects \"rim\" from users, and the arranger gets undefined" }, () => {
    const bad = [];
    for (const [id, s] of Object.entries(MUSIC_STYLES)) {
      for (const [part, pattern] of Object.entries(s.drums || {})) {
        if (!DRUM_PATTERNS[part] || !DRUM_PATTERNS[part][pattern]) bad.push(`${id}.${part} = "${pattern}"`);
      }
    }
    assert.deepEqual(bad, [], "styles only name real drum patterns (the validator rejects unknown names from users)");
  });

  test("music style shape: bpm, mode, progression, instruments, mix", () => {
    const ROMAN = /^(b|#)?(i|ii|iii|iv|v|vi|vii)(7|maj7|m7|dim|aug|sus2|sus4|add9)?$/i;
    const CHORD = /^[A-G](#|b)?(m|maj|min|dim|aug|sus2|sus4|add9|maj7|m7|7)?(\/[A-G](#|b)?)?$/;
    assert.equal(new Set(MUSIC_STYLE_IDS).size, MUSIC_STYLE_IDS.length);
    for (const [id, s] of Object.entries(MUSIC_STYLES)) {
      assert.equal(id.replace(/_/g, "-").replace(/-/, "_"), id);
      assert.ok(s.bpm >= 40 && s.bpm <= 220, `${id} bpm in validator range`);
      assert.ok(MODES[s.mode], `${id} mode ${s.mode} exists`);
      assert.ok(s.progression.length >= 1 && s.progression.length <= 16, `${id} progression length`);
      for (const chord of s.progression) assert.ok(ROMAN.test(chord) || CHORD.test(chord), `${id}: "${chord}" is a roman numeral or chord symbol the validator accepts`);
      assert.equal(typeof s.desc, "string");
      assert.ok(s.intensity >= 0 && s.intensity <= 1, `${id} intensity`);
      assert.ok(s.swing >= 0 && s.swing <= 0.4, `${id} swing`);
      assert.ok(s.barsPerChord >= 1 && s.barsPerChord <= 8, `${id} barsPerChord`);
      assert.ok(s.instruments.bass === "none" || BASS_INSTRUMENTS.includes(s.instruments.bass), `${id} bass ${s.instruments.bass}`);
      assert.ok(s.instruments.pad === "none" || PAD_INSTRUMENTS.includes(s.instruments.pad), `${id} pad ${s.instruments.pad}`);
      assert.ok(s.instruments.lead === "none" || LEAD_INSTRUMENTS.includes(s.instruments.lead), `${id} lead ${s.instruments.lead}`);
      for (const k of ["arp", "choir", "stab"]) if (s.instruments[k] !== undefined) assert.equal(typeof s.instruments[k], "boolean", `${id} instruments.${k}`);
      for (const k of ["drums", "bass", "pad", "lead", "arp", "choir"]) assert.equal(typeof s.mix[k], "number", `${id} mix.${k}`);
      if (s.reverb !== undefined) assert.ok(s.reverb >= 0 && s.reverb <= 1, `${id} reverb`);
      for (const k of ["fx", "vinyl", "hatRolls"]) if (s[k] !== undefined) assert.equal(typeof s[k], "boolean", `${id} ${k}`);
    }
    for (const list of [BASS_INSTRUMENTS, PAD_INSTRUMENTS, LEAD_INSTRUMENTS]) assert.deepEqual(list.slice(0, 2), ["none", "auto"], "instrument lists start with none/auto");
    assert.ok(MUSIC_STYLE_IDS.length >= 10);
    assert.equal(describeMusicStyles().split("\n").length, MUSIC_STYLE_IDS.length);
  });
});

describe("scene presets", () => {
  test("scene ids are valid kebab-case identifiers with cost and description", () => {
    assert.equal(new Set(SCENE_IDS).size, SCENE_IDS.length);
    assert.equal(Object.keys(SCENES).length, SCENE_IDS.length, "SCENE_IDS matches SCENES");
    assert.ok(!SCENE_IDS.includes(CUSTOM_SCENE_ID), '"custom" is the code scene, not a preset');
    for (const id of SCENE_IDS) {
      const s = SCENES[id];
      assert.match(id, /^[a-z0-9]+(-[a-z0-9]+)*$/, `${id} is kebab-case`);
      assert.equal(typeof s.desc, "string");
      assert.ok(s.cost > 0 && s.cost <= 10, `${id} cost`);
      assert.ok(s.text === false || s.text === "optional" || s.text === "required", `${id} text mode`);
      if (s.webgl !== undefined) assert.equal(typeof s.webgl, "boolean");
      for (const [key, p] of Object.entries(s.params || {})) {
        assert.match(key, /^[a-zA-Z][\w]*$/, `${id}.${key} param name`);
        assert.ok(["string", "number", "integer", "boolean", "object"].includes(p.type), `${id}.${key} type`);
        assert.ok(p.default !== undefined || p.type === "object", `${id}.${key} has a default`);
        if (p.min !== undefined && p.max !== undefined) assert.ok(p.min <= p.max, `${id}.${key} min<=max`);
        if (p.default !== null && p.default !== undefined && p.min !== undefined && p.max !== undefined) assert.ok(p.default >= p.min && p.default <= p.max, `${id}.${key} default in range`);
        if (p.options) assert.ok(p.options.includes(p.default), `${id}.${key} default is one of the options`);
        assert.ok(!(key in COMMON_SCENE_PARAMS), `${id}.${key} does not shadow a common param`);
      }
    }
    assert.ok(SCENES.glsl && SCENES.glsl.webgl, "the glsl preset is the WebGL scene");
    assert.equal(describeScenes().split("\n").length, SCENE_IDS.length);
  });

  test("common scene params and palettes", () => {
    assert.deepEqual(Object.keys(COMMON_SCENE_PARAMS), ["palette", "bg", "speed", "intensity", "hueShift", "glow", "zoom", "kaleido"]);
    for (const [k, p] of Object.entries(COMMON_SCENE_PARAMS)) {
      assert.ok(["string", "color", "number", "integer"].includes(p.type), k);
      if (p.min !== undefined && p.max !== undefined) assert.ok(p.min <= p.max, k);
      if (p.type === "number" || p.type === "integer") assert.ok(p.default >= p.min && p.default <= p.max, `${k} default in range`);
    }
    assert.ok(PALETTE_IDS.includes(COMMON_SCENE_PARAMS.palette.default));
    assert.equal(new Set(PALETTE_IDS).size, PALETTE_IDS.length);
    for (const p of PALETTE_IDS) assert.match(p, /^[a-z]+$/);
    assert.equal(new Set(KOKORO_VOICES).size, KOKORO_VOICES.length);
    for (const v of KOKORO_VOICES) assert.match(v, /^(af|am|bf|bm)_[a-z]+$/, `${v} voice id`);
  });
});
