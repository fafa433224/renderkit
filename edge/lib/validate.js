/**
 * RenderKit v2 — render spec validation, normalization and cost estimation.
 * Pure module (no I/O): used by REST, MCP tools and unit tests.
 *
 *   validateSpec(raw, { limits })  -> { spec, warnings, estimate }   (throws ApiError)
 *   validateFilm(raw, { limits })  -> { film, warnings, estimate }   (throws ApiError)
 *   estimateRender(spec, limits)   -> { ...minutes, frames, withinBudget }
 */
import { ASPECTS, CAPTION_POSITIONS, CAPTION_STYLES, FPS_VALUES, KOKORO_VOICES, OUTPUTS, PALETTE_IDS, POST_DEFAULTS, QUALITY_PRESETS, SIZE_LIMITS } from "./config.js";
import { SCENES, SCENE_IDS } from "../../worker/lib/scene_index.js";
import { LEGACY_TIMELINE_MAP, SFX_CATALOG, SFX_TYPE_SET } from "../../worker/lib/sfx_catalog.js";
import { BASS_INSTRUMENTS, DRUM_PATTERNS, LEAD_INSTRUMENTS, MODES, MUSIC_STYLES, MUSIC_STYLE_IDS, PAD_INSTRUMENTS } from "../../worker/lib/music_styles.js";
import { ApiError, cleanText, clamp, closest, isPlainObject, toNum, truncate } from "./util.js";

const X264_PRESETS = ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow"];
const NOTE_RE = /^[A-G](#|b)?$/;
const ROMAN_RE = /^(b|#)?(i|ii|iii|iv|v|vi|vii)(7|maj7|m7|dim|aug|sus2|sus4|add9)?$/i;
const CHORD_RE = /^[A-G](#|b)?(m|maj|min|dim|aug|sus2|sus4|add9|maj7|m7|7)?(\/[A-G](#|b)?)?$/;
const COMMON_SCENE_PARAMS = {
  palette: { type: "string", values: PALETTE_IDS, default: "ember" },
  bg: { type: "color" },
  speed: { type: "number", min: 0.1, max: 6, int: false },
  intensity: { type: "number", min: 0, max: 2, int: false },
  hueShift: { type: "number", min: -180, max: 180, int: false },
  glow: { type: "number", min: 0, max: 3, int: false },
  zoom: { type: "number", min: 0.3, max: 4, int: false },
  kaleido: { type: "number", min: 1, max: 12, int: true },
};

function bad(status, code, message, extra = {}) {
  throw new ApiError(status, code, message, extra);
}

function numField(v, min, max, path) {
  const n = Number(v);
  if (!Number.isFinite(n)) bad(400, "invalid_field", `Field "${path}" must be a number (got ${JSON.stringify(v)}).`, { field: path });
  if (n < min || n > max) bad(400, "invalid_field", `Field "${path}" must be between ${min} and ${max} (got ${n}).`, { field: path });
  return n;
}

function intField(v, min, max, path) {
  const n = numField(v, min, max, path);
  if (!Number.isInteger(n)) bad(400, "invalid_field", `Field "${path}" must be an integer (got ${n}).`, { field: path });
  return n;
}

function optNum(v, min, max, path, def) {
  if (v === undefined || v === null || v === "") return def;
  return numField(v, min, max, path);
}

function optInt(v, min, max, path, def) {
  if (v === undefined || v === null || v === "") return def;
  return intField(v, min, max, path);
}

function enumField(v, values, path, def) {
  if (v === undefined || v === null || v === "") return def;
  if (!values.includes(v)) {
    const hint = closest(String(v), values);
    bad(400, "invalid_field", `Field "${path}" must be one of: ${values.join(", ")} (got ${JSON.stringify(v)}).${hint ? ` Did you mean "${hint}"?` : ""}`, { field: path, hint });
  }
  return v;
}

function evenDim(v, min, max, path, def) {
  if (v === undefined || v === null || v === "") return def;
  const n = numField(v, min, max, path);
  return clamp(Math.round(n / 2) * 2, min, max);
}

function resolveQuality(raw, warnings) {
  const q = raw.quality;
  let id = "standard";
  const over = {};
  if (typeof q === "string") id = enumField(q, Object.keys(QUALITY_PRESETS), "quality", "standard");
  else if (isPlainObject(q)) {
    id = enumField(q.id ?? q.preset, Object.keys(QUALITY_PRESETS), "quality.id", "standard");
    if (q.crf !== undefined) over.crf = optInt(q.crf, 14, 28, "quality.crf");
    if (q.preset !== undefined) over.preset = enumField(q.preset, X264_PRESETS, "quality.preset");
    if (q.capture !== undefined) over.capture = enumField(q.capture, ["png", "jpeg"], "quality.capture");
    if (q.supersample !== undefined) over.supersample = enumField(q.supersample, [1, 2], "quality.supersample");
    if (q.pages !== undefined) over.pages = optInt(q.pages, 1, 6, "quality.pages");
  } else if (q !== undefined && q !== null) {
    bad(400, "invalid_field", 'Field "quality" must be "draft" | "standard" | "high" or an object.', { field: "quality" });
  }
  const base = QUALITY_PRESETS[id];
  const out = { ...base, ...over };
  if (raw.fps === 60 && id === "high") warnings.push("60 fps at quality high (2x supersampled) is very slow on CPU; consider quality standard.");
  if (out.capture === "jpeg") warnings.push("JPEG capture is lossy (draft quality); use standard/high for delivery.");
  return out;
}

function validateSceneParams(id, raw, warnings) {
  if (!isPlainObject(raw)) return {};
  const sceneDef = SCENES[id]?.params || {};
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const def = sceneDef[key];
    if (def) {
      if (def.options && !def.options.includes(value)) {
        warnings.push(`Scene param "${key}": "${truncate(String(value), 30)}" is not one of ${def.options.join("|")}; using "${def.default}".`);
        continue;
      }
      if (def.type === "object") {
        if (isPlainObject(value) && JSON.stringify(value).length < 20000) out[key] = value;
        else warnings.push(`Scene param "${key}" must be an object; ignored.`);
        continue;
      }
      if (def.type === "boolean") {
        if (typeof value === "boolean") out[key] = value;
        continue;
      }
      if ((def.type === "number" || def.type === "integer") && typeof value === "number" && Number.isFinite(value)) {
        let v = value;
        if (def.min !== undefined && def.max !== undefined) {
          const c = clamp(v, def.min, def.max);
          if (c !== v) warnings.push(`Scene param "${key}" clamped to [${def.min}, ${def.max}].`);
          v = c;
        }
        out[key] = def.type === "integer" ? Math.round(v) : v;
        continue;
      }
      if (def.type === "string" && typeof value === "string") {
        out[key] = cleanText(value, 400);
        continue;
      }
      if (def.type === "number" && def.default === null) {
        // e.g. "number" param on typography-card with no bounds
        if (typeof value === "number") out[key] = value;
        continue;
      }
      continue;
    }
    if (key in COMMON_SCENE_PARAMS) {
      const c = COMMON_SCENE_PARAMS[key];
      if (c.type === "string") {
        if (c.values.includes(value)) out[key] = value;
        else warnings.push(`Unknown palette "${truncate(String(value), 20)}"; using "${c.default}".`);
        continue;
      }
      if (c.type === "color") {
        if (typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value)) out[key] = value;
        else warnings.push('Scene param "bg" must be a hex colour like "#101018"; ignored.');
        continue;
      }
      if (typeof value === "number" && Number.isFinite(value)) {
        const v = clamp(value, c.min, c.max);
        if (v !== value) warnings.push(`Scene param "${key}" clamped to [${c.min}, ${c.max}].`);
        out[key] = c.int ? Math.round(v) : v;
      }
      continue;
    }
    warnings.push(`Unknown scene param "${truncate(key, 40)}" ignored.`);
  }
  return out;
}

function resolveScene(raw, warnings) {
  const legacyShader = typeof raw.visual?.scene === "string" ? raw.visual.scene.trim() : "";
  // scene: "preset-id" (flat form with sceneParams) OR { id: "preset-id", params: { … } } (nested form) — both accepted
  const sceneObj = isPlainObject(raw.scene) ? raw.scene : null;
  const shader = typeof raw.shader === "string" ? raw.shader.trim() : typeof sceneObj?.shader === "string" ? sceneObj.shader.trim() : legacyShader;
  const sceneId = sceneObj ? String(sceneObj.id ?? sceneObj.name ?? sceneObj.type ?? "").trim() : typeof raw.scene === "string" ? raw.scene.trim() : "";
  const html = typeof raw.html === "string" ? raw.html : sceneObj && typeof sceneObj.html === "string" ? sceneObj.html : "";
  const js = typeof raw.js === "string" ? raw.js : sceneObj && typeof sceneObj.js === "string" ? sceneObj.js : "";
  const css = typeof raw.css === "string" ? raw.css : sceneObj && typeof sceneObj.css === "string" ? sceneObj.css : "";
  const paramsRaw = Object.assign({}, isPlainObject(raw.sceneParams) ? raw.sceneParams : {}, isPlainObject(sceneObj?.params) ? sceneObj.params : {});

  if (sceneId && sceneId !== "custom" && !SCENE_IDS.includes(sceneId)) {
    const hint = closest(sceneId, [...SCENE_IDS, "custom"]);
    bad(400, "unknown_scene", `Unknown scene "${sceneId}". Scenes: ${SCENE_IDS.join(", ")}, custom, glsl.`, { field: "scene", hint });
  }
  if (sceneId === "glsl" || (!sceneId && shader && !html && !js)) {
    if (!shader) bad(400, "missing_field", 'Scene "glsl" needs a GLSL ES 3.00 fragment shader in "shader".', { field: "shader" });
    if (shader.length > SIZE_LIMITS.shader) bad(413, "field_too_large", `Field "shader" exceeds ${SIZE_LIMITS.shader} chars.`);
    return { id: "glsl", params: validateSceneParams("glsl", paramsRaw, warnings), shader, html: "", css, js: "" };
  }
  if (sceneId && sceneId !== "custom") {
    const def = SCENES[sceneId];
    if (shader) warnings.push(`Scene "${sceneId}" ignores "shader" (presets are procedural).`);
    if (html || js) warnings.push(`Scene "${sceneId}" ignores html/js (presets are procedural); use scene "custom" for code.`);
    return { id: sceneId, params: validateSceneParams(sceneId, paramsRaw, warnings), shader: "", html: "", css: css.slice(0, SIZE_LIMITS.css), js: "" };
  }
  if (!html && !js) {
    bad(400, "missing_field", 'Nothing to render: pass "scene" (preset id), a GLSL "shader", or custom "html" (+ optional "js").', {
      field: "scene", hint: `Scenes: ${SCENE_IDS.join(", ")}`,
    });
  }
  if (html.length > SIZE_LIMITS.html) bad(413, "field_too_large", `Field "html" exceeds ${SIZE_LIMITS.html} chars.`);
  if (js.length > SIZE_LIMITS.js) bad(413, "field_too_large", `Field "js" exceeds ${SIZE_LIMITS.js} chars.`);
  if (shader) warnings.push('Custom scenes ignore "shader"; use scene "glsl".');
  return { id: "custom", params: validateSceneParams("custom", paramsRaw, warnings), shader: "", html, css: css.slice(0, SIZE_LIMITS.css), js };
}

function resolveText(raw, sceneId) {
  const t = isPlainObject(raw.text) ? raw.text : {};
  const linesRaw = Array.isArray(t.lines) ? t.lines : Array.isArray(raw.lines) ? raw.lines : [];
  const headline = cleanText(typeof t.headline === "string" ? t.headline : raw.visual?.typography?.headline, SIZE_LIMITS.line);
  const subline = cleanText(typeof t.subline === "string" ? t.subline : raw.visual?.typography?.subline, SIZE_LIMITS.line);
  const lines = [];
  for (const l of linesRaw.slice(0, SIZE_LIMITS.lines)) {
    const s = cleanText(l, SIZE_LIMITS.line);
    if (s) lines.push(s);
  }
  const required = SCENES[sceneId]?.text === "required";
  if (required && !lines.length && !headline) {
    bad(400, "missing_field", `Scene "${sceneId}" needs text: { "text": { "lines": ["FIRST LINE", "second line"] } } (or text.headline + text.subline).`, { field: "text.lines" });
  }
  if (!lines.length && !headline && !subline) return null;
  return { lines, headline, subline };
}

function resolveCaptions(raw, hasVoiceover) {
  const c = raw.captions;
  let requested = "auto";
  let style = "auto";
  let position = "bottom";
  let scale = 1;
  let maxChars = 42;
  let align = "center";
  if (typeof c === "boolean") requested = c ? "on" : "off";
  else if (typeof c === "string") requested = enumField(c, ["on", "off", "auto"], "captions", "auto");
  else if (isPlainObject(c)) {
    if (c.enabled !== undefined) {
      if (typeof c.enabled === "boolean") requested = c.enabled ? "on" : "off";
      else requested = enumField(c.enabled, ["on", "off", "auto"], "captions.enabled", "auto");
    }
    style = enumField(c.style, CAPTION_STYLES, "captions.style", "auto");
    position = enumField(c.position, CAPTION_POSITIONS, "captions.position", "bottom");
    scale = optNum(c.scale, 0.5, 2.5, "captions.scale", 1);
    maxChars = optInt(c.maxChars, 16, 80, "captions.maxChars", 42);
    align = enumField(c.align, ["left", "center", "right"], "captions.align", "center");
  } else if (c !== undefined && c !== null) {
    bad(400, "invalid_field", 'Field "captions" must be a boolean, "on"|"off"|"auto", or an object.', { field: "captions" });
  }
  const enabled = requested === "on" || (requested === "auto" && hasVoiceover);
  return { enabled, requested, style, position, scale, maxChars, align };
}

function resolvePost(raw, warnings) {
  const p = isPlainObject(raw.post) ? raw.post : {};
  const hex = (v, path, def) => (typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v : v === undefined ? def : (warnings.push(`Field "${path}" must be a hex colour like "#0a0a12"; using default.`), def));
  return {
    bloom: optNum(p.bloom, 0, 1.5, "post.bloom", POST_DEFAULTS.bloom),
    vignette: optNum(p.vignette, 0, 1, "post.vignette", POST_DEFAULTS.vignette),
    grain: optNum(p.grain, 0, 1, "post.grain", POST_DEFAULTS.grain),
    chroma: optNum(p.chroma, 0, 1, "post.chroma", POST_DEFAULTS.chroma),
    contrast: optNum(p.contrast, 0.6, 1.8, "post.contrast", POST_DEFAULTS.contrast),
    saturation: optNum(p.saturation, 0, 2.5, "post.saturation", POST_DEFAULTS.saturation),
    temperature: optNum(p.temperature, -1, 1, "post.temperature", POST_DEFAULTS.temperature),
    sharpen: optNum(p.sharpen, 0, 1, "post.sharpen", 0),
    letterbox: optNum(p.letterbox, 0, 0.2, "post.letterbox", 0),
    fadeIn: optNum(p.fadeIn, 0, 20, "post.fadeIn", 0),
    fadeOut: optNum(p.fadeOut, 0, 20, "post.fadeOut", 0),
    fadeColor: hex(p.fadeColor, "post.fadeColor", "#000000"),
  };
}

function resolveTransition(raw, duration) {
  const t = isPlainObject(raw.transition) ? raw.transition : {};
  const one = (v, path, defType) => {
    const maxDur = Math.max(0.05, Number((duration / 2).toFixed(3)));
    if (v === undefined || v === null) return { type: defType, duration: 0 };
    if (typeof v === "string") return { type: enumField(v, ["cut", "fade", "dip"], path, defType), duration: v === "cut" ? 0 : 0.5 };
    if (isPlainObject(v)) {
      const type = enumField(v.type, ["cut", "fade", "dip"], `${path}.type`, defType);
      let d = optNum(v.duration, 0.05, maxDur, `${path}.duration`, 0.5);
      if (type === "cut") d = 0;
      return { type, duration: d };
    }
    bad(400, "invalid_field", `Field "${path}" must be "cut"|"fade"|"dip" or an object { type, duration }.`, { field: path });
  };
  return { in: one(t.in, "transition.in", "cut"), out: one(t.out, "transition.out", "cut") };
}

function resolveSfx(raw, duration, warnings) {
  const audio = isPlainObject(raw.audio) ? raw.audio : {};
  const list = Array.isArray(audio.sfx) ? audio.sfx : Array.isArray(audio.graph) ? audio.graph : [];
  const legacy = Array.isArray(raw.timeline) ? raw.timeline : [];
  if (list.length > 600) bad(400, "too_many_sfx", "audio.sfx is limited to 600 events; use audio.music for dense material.", { field: "audio.sfx" });
  const out = [];
  for (const e of list) {
    if (!isPlainObject(e)) continue;
    const rawType = String(e.type ?? e.synth ?? "impact").replace(/^rk_/, "");
    const type = SFX_TYPE_SET.has(rawType) ? rawType : LEGACY_TIMELINE_MAP[rawType];
    if (!type) {
      const hint = closest(rawType, [...SFX_TYPE_SET]);
      bad(400, "unknown_sfx", `Unknown audio type "${rawType}" at t=${e.time ?? 0}.${hint ? ` Did you mean "${hint}"?` : ""} See the audio catalog (get_capabilities).`, { field: "audio.sfx", hint });
    }
    const def = SFX_CATALOG[type];
    const ev = {
      type,
      time: Math.round(toNum(e.time ?? e.start, 0, 0, duration + 1) * 1000) / 1000,
      dur: toNum(e.dur ?? e.duration, def.dur, 0.02, Math.min(30, duration + 1)),
      freq: toNum(e.freq ?? e.pitch, def.freq ?? 220, 16, 20000),
      amp: toNum(e.amp ?? e.gain ?? e.intensity, def.amp, 0.001, 1.5),
      pan: toNum(e.pan, 0, -1, 1),
    };
    if (def.params) {
      for (const k of Object.keys(def.params)) {
        if (e[k] === undefined || e[k] === null) continue;
        // numeric extras, or documented enum words (e.g. whoosh shape: "updown")
        if (Number.isFinite(Number(e[k])) && typeof e[k] !== "string" && typeof e[k] !== "object") ev[k] = Number(e[k]);
        else if (typeof e[k] === "string" && /^[a-z0-9_-]{1,24}$/i.test(e[k].trim())) ev[k] = e[k].trim().toLowerCase();
      }
    }
    out.push(ev);
  }
  for (const e of legacy) {
    if (!isPlainObject(e)) continue;
    const rawType = String(e.synth || e.type || "impact").replace(/^rk_/, "");
    const type = SFX_TYPE_SET.has(rawType) ? rawType : LEGACY_TIMELINE_MAP[rawType];
    if (!type) {
      warnings.push(`Legacy timeline event "${rawType}" skipped (unknown type).`);
      continue;
    }
    const def = SFX_CATALOG[type];
    out.push({
      type,
      time: Math.round(toNum(e.time, 0, 0, duration + 1) * 1000) / 1000,
      dur: toNum(e.dur, def.dur, 0.02, Math.min(30, duration + 1)),
      freq: toNum(e.freq, def.freq ?? 220, 16, 20000),
      amp: toNum(e.intensity ?? e.amp, def.amp, 0.001, 1.5),
      pan: toNum(e.pan, 0, -1, 1),
    });
  }
  if (legacy.length) warnings.push('Legacy "timeline" merged into audio.sfx.');
  if (out.length > 1000) warnings.push("More than 1000 audio events: NRT rendering may be slow on 4 vCPU.");
  return out;
}

function noteToSemitone(note) {
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const n = String(note).trim();
  const m = /^([A-G])(#|b|B)?$/.exec(n[0].toUpperCase() + n.slice(1)); // "Eb"/"eb" keep the flat sign
  if (!m) return null;
  const flat = m[2] === "b" || m[2] === "B";
  return (base[m[1]] + (m[2] === "#" ? 1 : flat ? -1 : 0) + 12) % 12;
}

function resolveMusic(audio, duration) {
  const m = audio.music;
  if (m === undefined || m === null || m === false || m === "none") return null;
  let styleId;
  let over = {};
  if (typeof m === "string") styleId = enumField(m, MUSIC_STYLE_IDS, "audio.music", "ambient");
  else if (isPlainObject(m)) {
    styleId = enumField(m.style, MUSIC_STYLE_IDS, "audio.music.style", "ambient");
    over = m;
  } else {
    bad(400, "invalid_field", 'Field "audio.music" must be a style id (string) or an object; see music styles in get_capabilities.', { field: "audio.music" });
  }
  const s = MUSIC_STYLES[styleId];
  const out = {
    style: styleId,
    bpm: s.bpm,
    key: 9, // A
    mode: s.mode,
    progression: [...s.progression],
    autoChords: 0,
    barsPerChord: s.barsPerChord,
    swing: s.swing,
    humanize: 0.3,
    intensity: s.intensity,
    seed: null,
    transpose: 0,
    drums: { ...s.drums },
    instruments: { ...s.instruments },
    mix: { ...s.mix },
    reverb: s.reverb,
    fx: !!s.fx,
    vinyl: !!s.vinyl,
    hatRolls: !!s.hatRolls,
    sections: [],
  };
  if (over.bpm !== undefined) out.bpm = numField(over.bpm, 40, 220, "audio.music.bpm");
  if (over.key !== undefined) {
    const k = String(over.key).trim();
    const semi = noteToSemitone(k);
    if (semi === null) bad(400, "invalid_field", `Field "audio.music.key" must be a note like "A", "C#", "Eb" (got ${JSON.stringify(over.key)}).`, { field: "audio.music.key" });
    out.key = semi;
    out.keyName = k[0].toUpperCase() + (k[1] === "#" ? "#" : k[1] ? "b" : "");
  }
  if (over.mode !== undefined) out.mode = enumField(over.mode, Object.keys(MODES), "audio.music.mode", s.mode);
  if (over.barsPerChord !== undefined) out.barsPerChord = intField(over.barsPerChord, 1, 8, "audio.music.barsPerChord");
  if (over.swing !== undefined) out.swing = numField(over.swing, 0, 0.4, "audio.music.swing");
  if (over.humanize !== undefined) out.humanize = numField(over.humanize, 0, 1, "audio.music.humanize");
  if (over.intensity !== undefined) out.intensity = numField(over.intensity, 0, 1, "audio.music.intensity");
  if (over.reverb !== undefined) out.reverb = numField(over.reverb, 0, 1, "audio.music.reverb");
  if (over.seed !== undefined) out.seed = intField(over.seed, 0, 4294967295, "audio.music.seed");
  if (over.transpose !== undefined) out.transpose = intField(over.transpose, -11, 11, "audio.music.transpose");
  for (const key of ["fx", "vinyl", "hatRolls"]) if (over[key] !== undefined) out[key] = !!over[key];
  if (over.progression !== undefined) {
    if (typeof over.progression === "number") {
      out.autoChords = intField(over.progression, 2, 8, "audio.music.progression");
      out.progression = [];
    } else if (Array.isArray(over.progression)) {
      if (!over.progression.length || over.progression.length > 16) bad(400, "invalid_field", "audio.music.progression needs 1..16 chords.", { field: "audio.music.progression" });
      out.progression = over.progression.map((c, i) => {
        const t = cleanText(c, 8);
        if (!ROMAN_RE.test(t) && !CHORD_RE.test(t)) bad(400, "invalid_field", `audio.music.progression[${i}]: expected a roman numeral (i, VI, iv7) or chord symbol (Am, F, C/G), got ${JSON.stringify(c)}.`, { field: "audio.music.progression" });
        return t;
      });
    }
  }
  if (isPlainObject(over.drums)) {
    for (const part of ["kick", "snare", "hat", "perc"]) {
      const v = over.drums[part];
      if (v === undefined) continue;
      if (v === false || v === "none") { out.drums[part] = "none"; continue; }
      if (v === true || v === "auto") continue;
      if (typeof v === "string" && DRUM_PATTERNS[part] && DRUM_PATTERNS[part][v]) { out.drums[part] = v; continue; }
      if (typeof v === "string" && /^[xXo.\-]{16}$/.test(v)) { out.drums[part] = v; continue; }
      bad(400, "invalid_field", `audio.music.drums.${part}: a named pattern (${Object.keys(DRUM_PATTERNS[part]).join(", ")}) or a 16-step string like "x---x---x---x---".`, { field: `audio.music.drums.${part}` });
    }
  }
  const inst = isPlainObject(over.instruments) ? over.instruments : {};
  if (inst.bass !== undefined) out.instruments.bass = enumField(inst.bass, BASS_INSTRUMENTS, "audio.music.instruments.bass", "auto");
  if (inst.pad !== undefined) out.instruments.pad = enumField(inst.pad, PAD_INSTRUMENTS, "audio.music.instruments.pad", "auto");
  if (inst.lead !== undefined) out.instruments.lead = enumField(inst.lead, LEAD_INSTRUMENTS, "audio.music.instruments.lead", "auto");
  for (const k of ["arp", "choir", "stab"]) if (inst[k] !== undefined) out.instruments[k] = !!inst[k];
  if (isPlainObject(over.mix)) {
    for (const k of ["drums", "bass", "pad", "lead", "arp", "choir"]) {
      if (over.mix[k] !== undefined) out.mix[k] = numField(over.mix[k], 0, 1.5, `audio.music.mix.${k}`);
    }
  }
  if (Array.isArray(over.sections)) {
    if (over.sections.length > 32) bad(400, "invalid_field", "audio.music.sections is limited to 32 entries.", { field: "audio.music.sections" });
    out.sections = over.sections
      .map((sec, i) => ({ at: numField(sec.at ?? sec.time, 0, duration, `audio.music.sections[${i}].at`), intensity: optNum(sec.intensity, 0, 1, `audio.music.sections[${i}].intensity`, s.intensity), name: cleanText(sec.name, 24) || null }))
      .sort((a, b) => a.at - b.at);
  }
  return out;
}

function resolveVoiceover(raw, duration, warnings) {
  const v = raw.voiceover;
  if (v === undefined || v === null || v === false || v === "") return null;
  if (typeof v === "string") {
    if (!v.trim()) return null;
    return resolveVoiceover({ voiceover: { text: v } }, duration, warnings);
  }
  if (!isPlainObject(v)) bad(400, "invalid_field", 'Field "voiceover" must be an object { text | segments, voice, speed }.', { field: "voiceover" });
  const voiceRaw = typeof v.voice === "string" ? v.voice.trim() : "af_heart";
  const voice = KOKORO_VOICES.includes(voiceRaw) ? voiceRaw : (warnings.push(`Unknown voice "${truncate(voiceRaw, 30)}"; using af_heart. Voices: ${KOKORO_VOICES.join(", ")}.`), "af_heart");
  const speed = optNum(v.speed ?? v.rate, 0.6, 1.5, "voiceover.speed", 1);
  const segmentsRaw = Array.isArray(v.segments) ? v.segments : null;
  if (segmentsRaw) {
    if (segmentsRaw.length > SIZE_LIMITS.voSegments) bad(400, "too_many_segments", `voiceover.segments limited to ${SIZE_LIMITS.voSegments}.`, { field: "voiceover.segments" });
    const segments = [];
    for (let i = 0; i < segmentsRaw.length; i++) {
      const s = segmentsRaw[i];
      if (!isPlainObject(s) || typeof s.text !== "string" || !s.text.trim()) continue;
      const t = cleanText(s.text, SIZE_LIMITS.voSegment);
      const sv = typeof s.voice === "string" && KOKORO_VOICES.includes(s.voice.trim()) ? s.voice.trim() : voice;
      segments.push({ time: Math.round(toNum(s.time, 0, 0, duration) * 1000) / 1000, text: t, voice: sv, gap: optNum(s.gap, 0, 2, `voiceover.segments[${i}].gap`, 0.25) });
    }
    if (!segments.length) bad(400, "missing_field", "voiceover.segments has no usable entries (need { time, text }).", { field: "voiceover.segments" });
    segments.sort((a, b) => a.time - b.time);
    const totalChars = segments.reduce((n, s) => n + s.text.length, 0);
    if (totalChars > duration * 18) warnings.push(`Voiceover has ${totalChars} chars for ${duration}s of video (~${Math.round(totalChars / 14)}s of speech): it may be cut off. Shorten text or raise duration.`);
    return { segments, voice, speed, leadIn: 0, gap: 0.25 };
  }
  const text = cleanText(v.text, SIZE_LIMITS.voText);
  if (!text) return null;
  if (text.length > duration * 18) warnings.push(`Voiceover has ${text.length} chars for ${duration}s of video (~${Math.round(text.length / 14)}s of speech): it may be cut off. Shorten text or raise duration.`);
  return { text, segments: null, voice, speed, leadIn: optNum(v.leadIn, 0, duration / 2, "voiceover.leadIn", 0.12), gap: optNum(v.gap, 0, 2, "voiceover.gap", 0.25) };
}

function resolveRhythm(raw, duration, sfx) {
  const r = isPlainObject(raw.rhythm) ? raw.rhythm : {};
  let cuts = Array.isArray(r.cutTimes) ? r.cutTimes.map((c) => Math.round(toNum(c, 0, 0, duration) * 1000) / 1000) : [];
  if (cuts.length > 40) cuts = cuts.slice(0, 40);
  const acc = isPlainObject(r.accelerando) ? r.accelerando : null;
  if (acc) {
    const start = optNum(acc.start, 0, duration, "rhythm.accelerando.start", Math.min(0.5, duration / 2));
    const end = optNum(acc.end, start, duration, "rhythm.accelerando.end", duration);
    const from = optNum(acc.from, 0.08, 5, "rhythm.accelerando.from", 0.8);
    const to = optNum(acc.to, 0.05, from, "rhythm.accelerando.to", 0.15);
    let t = start;
    let guard = 0;
    while (t < end && guard++ < 200) {
      cuts.push(Math.round(t * 1000) / 1000);
      const p = clamp((t - start) / Math.max(0.01, end - start), 0, 1);
      t += from + (to - from) * p;
    }
  }
  const beatLock = r.beatLock !== false;
  const eventTimes = sfx.map((e) => e.time);
  if (beatLock && eventTimes.length) {
    cuts = cuts.map((c) => {
      let best = c;
      let bestDist = 0.18;
      for (const et of eventTimes) {
        const d = Math.abs(et - c);
        if (d < bestDist) { bestDist = d; best = et; }
      }
      return best;
    });
  }
  cuts = [...new Set(cuts.filter((c) => c >= 0 && c <= duration))].sort((a, b) => a - b);
  return { cutTimes: cuts, beatLock, accelerando: acc ? { start: acc.start, end: acc.end, from: acc.from, to: acc.to } : null };
}

function resolveWatermark(raw) {
  const w = raw.watermark;
  if (!w || typeof w !== "object") return null;
  const text = cleanText(w.text, SIZE_LIMITS.watermark);
  if (!text) return null;
  return { text, position: enumField(w.position, ["br", "bl", "tr", "tl"], "watermark.position", "br"), opacity: optNum(w.opacity, 0.05, 1, "watermark.opacity", 0.6) };
}

/** Cost model (calibrated on InstaBox 4 vCPU, SwiftShader / Skia CPU). */
export function estimateRender(spec, lim = {}, calibratedK = null) {
  const L = lim.limits ? lim.limits() : lim;
  const K = Number.isFinite(calibratedK) && calibratedK > 0 ? calibratedK : 2.7e-5;
  const audioOnly = spec.scene.id === "audio";
  const pixels = audioOnly ? 0 : spec.width * spec.height * spec.quality.supersample * spec.quality.supersample;
  const cost = spec.scene.id === "glsl" ? SCENES.glsl.cost : spec.scene.id === "custom" ? 1.4 : SCENES[spec.scene.id]?.cost || 1;
  const frames = audioOnly ? 0 : Math.max(1, Math.round(spec.fps * spec.duration));
  const captureOverhead = spec.quality.capture === "jpeg" ? 8 : 11;
  const msPerFrame = captureOverhead + pixels * K * cost; // K ≈ 2.7e-5 ms per pixel (≈ 25 ms per 720p frame, cost 1)
  const pages = spec.quality.pages;
  const parallel = 1 + (pages - 1) * 0.72;
  const frameMinutes = (frames * msPerFrame) / parallel / 60000;
  const encodeMinutes = frames / (spec.quality.crf <= 17 ? 150 : 260) / 60; // x264 on 4 vCPU
  const voChars = spec.voiceover ? (spec.voiceover.text ? spec.voiceover.text.length : spec.voiceover.segments.reduce((n, s) => n + s.text.length, 0)) : 0;
  const audioMinutes = 0.2 + voChars / 1100 / 1; // sclang + scsynth + TTS
  const overheadMinutes = 0.7; // machine create + runtime upload + publish
  const renderMinutes = Math.max(frameMinutes, encodeMinutes) + audioMinutes;
  const totalMinutes = renderMinutes + overheadMinutes;
  const maxJob = L.maxJobMinutes || 45;
  const perSecondMs = frames / spec.duration * msPerFrame;
  const maxSeconds = audioOnly || perSecondMs <= 0 ? L.maxClipSeconds || 120 : Math.max(0.5, ((maxJob - overheadMinutes - audioMinutes) * parallel * 60000) / perSecondMs);
  return {
    frames, pixels, costFactor: cost, msPerFrame: Math.round(msPerFrame * 10) / 10, pages,
    renderMinutes: Math.round(renderMinutes * 100) / 100, totalMinutes: Math.round(totalMinutes * 100) / 100,
    withinBudget: totalMinutes <= maxJob, maxJobMinutes: maxJob,
    maxDurationSeconds: Math.round(Math.min(maxSeconds, L.maxClipSeconds || 120) * 10) / 10,
    model: "estimated; actual timings are reported in job.stats",
  };
}

/** Validate + normalize a render spec. Throws ApiError(4xx) on hard errors. */
export function validateSpec(raw, opts = {}) {
  if (!isPlainObject(raw)) bad(400, "invalid_body", "Render spec must be a JSON object.");
  const L = opts.limits || {};
  const maxClip = L.maxClipSeconds || 120;
  const maxBody = L.maxBodyBytes || 393216;
  const warnings = [];
  if (JSON.stringify(raw).length > maxBody) bad(413, "payload_too_large", `Spec is too large (${(JSON.stringify(raw).length / 1024).toFixed(0)} KiB); limit ${Math.round(maxBody / 1024)} KiB.`);
  if (raw.gpu === true) bad(402, "gpu_unavailable", 'InstaBox free tier is CPU-only: set "gpu": false or omit it.');
  if (isPlainObject(raw.audio) && typeof raw.audio.scd === "string" && raw.audio.scd.trim()) {
    bad(400, "unsupported_field", "Raw SuperCollider (audio.scd) is not accepted. Use audio.music (procedural) and audio.sfx (catalog).", { field: "audio.scd" });
  }
  if (raw.beats !== undefined) warnings.push('Field "beats" is deprecated (use rhythm.cutTimes / accelerando).');

  const aspect = raw.aspect ? enumField(raw.aspect, Object.keys(ASPECTS), "aspect") : raw.width && raw.height ? (Number(raw.height) > Number(raw.width) ? "9:16" : Number(raw.width) === Number(raw.height) ? "1:1" : "16:9") : "16:9";
  const [dw, dh] = ASPECTS[aspect];
  const width = evenDim(raw.width, 320, 1920, "width", dw);
  const height = evenDim(raw.height, 320, 1920, "height", dh);
  if (raw.width === undefined && raw.height !== undefined) bad(400, "invalid_field", "Pass both width and height (or just aspect).", { field: "width" });
  if (raw.height === undefined && raw.width !== undefined) bad(400, "invalid_field", "Pass both width and height (or just aspect).", { field: "height" });
  if (Math.abs(width / height - dw / dh) > 0.06 && raw.width === undefined) warnings.push(`Resolution ${width}x${height} does not match aspect ${aspect}; framing may differ.`);
  const fps = raw.fps === undefined ? 30 : intField(raw.fps, 1, 60, "fps");
  if (!FPS_VALUES.includes(fps)) warnings.push(`Unusual fps ${fps}; preferred: ${FPS_VALUES.join(", ")}.`);
  const duration = raw.duration === undefined ? 5 : numField(raw.duration, 0.5, maxClip, "duration");

  const quality = resolveQuality(raw, warnings);
  const output = enumField(raw.output, OUTPUTS, "output", "mp4");
  const audioOnly = output !== "mp4";
  const scene = audioOnly && !raw.scene && !raw.shader && !raw.html && !raw.js && !raw.visual?.scene ? { id: "audio", params: {}, shader: "", html: "", css: "", js: "" } : resolveScene(raw, warnings);
  const text = resolveText(raw, scene.id);
  const voiceover = resolveVoiceover(raw, duration, warnings);
  const captions = resolveCaptions(raw, !!voiceover);
  if (captions.enabled && !voiceover) warnings.push("Captions enabled but there is no voiceover to caption.");
  const post = resolvePost(raw, warnings);
  const sfx = resolveSfx(raw, duration, warnings);
  const audio = isPlainObject(raw.audio) ? raw.audio : {};
  const music = resolveMusic(audio, duration);
  const rhythm = resolveRhythm(raw, duration, sfx);
  if (duration <= 10 && rhythm.cutTimes.length > 6 && !raw.rhythm?.cutTimes) warnings.push(`${rhythm.cutTimes.length} cuts in ${duration}s is busy for short clips (<= 6 recommended).`);
  const bpm = audio.bpm !== undefined ? numField(audio.bpm, 40, 220, "audio.bpm") : music ? music.bpm : 120;
  const mix = {
    music: optNum(audio.mix?.music, 0, 2, "audio.mix.music", 1),
    sfx: optNum(audio.mix?.sfx, 0, 2, "audio.mix.sfx", 1),
    voice: optNum(audio.mix?.voice, 0, 2, "audio.mix.voice", 1),
    duck: optNum(audio.mix?.duck, 0, 1, "audio.mix.duck", 0.55),
  };
  const lufs = optNum(audio.master?.lufs ?? audio.lufs, -30, -8, "audio.master.lufs", -14);
  const truePeak = optNum(audio.master?.truePeak ?? audio.truePeak, -6, 0, "audio.master.truePeak", -1);
  const mute = audio.mute === true;
  if (mute && (sfx.length || music || voiceover)) warnings.push('audio.mute=true silences music/SFX but keeps voiceover; set "voiceover" off to mute speech too.');
  const transition = audioOnly ? { in: { type: "cut", duration: 0 }, out: { type: "cut", duration: 0 } } : resolveTransition(raw, duration);
  if (audioOnly) {
    if (post.fadeIn || post.fadeOut || post.letterbox) warnings.push("post fades/letterbox have no effect on audio-only output.");
  }
  const watermark = resolveWatermark(raw);
  const hook = {
    openLoop: cleanText(raw.hook?.openLoop, 160) || "Procedural render",
    requireNonBlankFrame0: raw.hook?.requireNonBlankFrame0 !== false,
  };
  if (!hook.requireNonBlankFrame0) warnings.push("Frame-0 non-blank contract disabled.");
  const seed = raw.seed !== undefined ? intField(raw.seed, 0, 4294967295, "seed") : null;
  const titleDefault = scene.id === "custom" ? "Custom scene" : scene.id === "glsl" ? "GLSL shader" : scene.id === "audio" ? "Soundtrack" : scene.id.replace(/-/g, " ");
  const title = cleanText(raw.title, SIZE_LIMITS.title) || (output !== "mp4" ? `${titleDefault} (audio)` : titleDefault);
  const concept = cleanText(raw.concept, SIZE_LIMITS.concept) || "Procedural audiovisual render";
  const tagsRaw = Array.isArray(raw.tags) ? raw.tags : typeof raw.tags === "string" ? raw.tags.split(",") : [];
  const tags = [...new Set(tagsRaw.map((t) => cleanText(t, SIZE_LIMITS.tag).toLowerCase()).filter(Boolean))].slice(0, SIZE_LIMITS.tags);

  if (!sfx.length && !music && !voiceover && !mute) {
    warnings.push("No audio specified: the t=0 impact hook is added automatically (add audio.music / audio.sfx / voiceover for a soundtrack).");
  }

  const spec = {
    title, concept, tags, aspect, width, height, fps, duration, quality,
    scene: { id: scene.id, params: scene.params, shader: scene.shader, html: scene.html, css: scene.css, js: scene.js },
    text, captions, post, watermark,
    audio: { bpm, music, sfx, mix, lufs, truePeak, mute, auto: audio.auto !== false },
    voiceover, rhythm, transition, output, hook, seed,
  };
  const estimate = estimateRender(spec, L);
  if (!estimate.withinBudget) {
    const max = estimate.maxDurationSeconds;
    bad(422, "render_budget_exceeded",
      `This render is estimated at ${estimate.totalMinutes} machine-minutes (limit ${estimate.maxJobMinutes}). At ${width}x${height} @ ${fps} fps (${estimate.msPerFrame} ms/frame, scene cost x${estimate.costFactor}) the max duration is about ${max}s. Lower fps/resolution, pick quality "draft", choose a cheaper scene, or split a long video with render_film (chapters are rendered one by one).`,
      { estimate, maxDurationSeconds: max });
  }
  return { spec, warnings, estimate };
}

/** Validate a multi-segment film. */
export function validateFilm(raw, opts = {}) {
  if (!isPlainObject(raw)) bad(400, "invalid_body", "Film spec must be a JSON object.");
  const L = opts.limits || {};
  const maxFilm = L.maxFilmSeconds || 1200;
  const maxSegments = L.maxSegments || 24;
  const warnings = [];
  const defaults = isPlainObject(raw.defaults) ? raw.defaults : {};
  const transition = (() => {
    const t = raw.transition;
    if (t === undefined || t === null) return { type: "fade", duration: 0.5 };
    if (typeof t === "string") return { type: enumField(t, ["cut", "fade", "dip"], "transition", "fade"), duration: 0.5 };
    if (isPlainObject(t)) {
      const type = enumField(t.type, ["cut", "fade", "dip"], "transition.type", "fade");
      return { type, duration: type === "cut" ? 0 : optNum(t.duration, 0.05, 3, "transition.duration", 0.5) };
    }
    bad(400, "invalid_field", 'Field "transition" must be "cut"|"fade"|"dip" or { type, duration }.', { field: "transition" });
  })();
  const segsRaw = Array.isArray(raw.segments) ? raw.segments : [];
  if (!segsRaw.length) bad(400, "missing_field", 'A film needs "segments": an array of render specs and/or existing clips ({ "videoUrl" } or { "jobId" }).', { field: "segments" });
  if (segsRaw.length > maxSegments) bad(400, "too_many_segments", `Films are limited to ${maxSegments} segments.`, { field: "segments" });
  let aspect = null;
  let quality = null;
  const segments = [];
  for (let i = 0; i < segsRaw.length; i++) {
    const s = segsRaw[i];
    if (!isPlainObject(s)) bad(400, "invalid_field", `segments[${i}] must be an object.`, { field: `segments[${i}]` });
    const name = cleanText(s.name, 60) || null;
    const jobId = typeof s.jobId === "string" ? s.jobId.trim() : typeof s.render?.jobId === "string" ? s.render.jobId.trim() : null;
    const videoUrl = typeof s.videoUrl === "string" ? s.videoUrl.trim() : typeof s.clip?.videoUrl === "string" ? s.clip.videoUrl.trim() : null;
    if (jobId || videoUrl) {
      segments.push({ name, kind: "clip", jobId, videoUrl, duration: s.duration ? numField(s.duration, 0.5, maxFilm, `segments[${i}].duration`) : null });
      continue;
    }
    const renderSpec = isPlainObject(s.render) ? { ...defaults, ...s.render } : { ...defaults, ...s, name: undefined, jobId: undefined, videoUrl: undefined };
    if (renderSpec.output && renderSpec.output !== "mp4") bad(400, "invalid_field", `segments[${i}]: films need video output (output "mp4").`, { field: `segments[${i}].output` });
    const v = validateSpec(renderSpec, { ...opts, limits: L });
    warnings.push(...v.warnings.map((w) => `segments[${i}]: ${w}`));
    if (aspect && v.spec.aspect !== aspect) warnings.push(`segments[${i}] aspect ${v.spec.aspect} differs from ${aspect}; the stitch pads/scales it.`);
    aspect = aspect || v.spec.aspect;
    quality = quality || v.spec.quality;
    if (v.spec.transition.in.duration && i === 0) warnings.push("segments[0] transition.in is ignored.");
    segments.push({ name: name || v.spec.title, kind: "render", spec: v.spec, duration: v.spec.duration, warnings: v.warnings, estimate: v.estimate });
  }
  const fadeTotal = transition.type === "cut" ? 0 : transition.duration * (segments.length - 1);
  const rawTotal = segments.reduce((n, s) => n + (s.duration || 0), 0);
  const duration = Math.max(1, rawTotal - fadeTotal);
  if (rawTotal > maxFilm) bad(422, "render_budget_exceeded", `Film runs ${Math.round(rawTotal)}s before transitions; the limit is ${maxFilm}s.`, { maxFilmSeconds: maxFilm });
  const title = cleanText(raw.title, SIZE_LIMITS.title) || "Untitled film";
  const concept = cleanText(raw.concept, SIZE_LIMITS.concept) || "Multi-chapter RenderKit film";
  const tagsRaw = Array.isArray(raw.tags) ? raw.tags : [];
  const tags = [...new Set(tagsRaw.map((t) => cleanText(t, SIZE_LIMITS.tag).toLowerCase()).filter(Boolean))].slice(0, SIZE_LIMITS.tags);
  const stitchMinutes = Math.max(0.6, duration / 60 * 0.35 + 0.4);
  const renderMinutes = segments.filter((s) => s.kind === "render").reduce((n, s) => n + (s.estimate?.renderMinutes || 0) + 0.7, 0);
  const film = { title, concept, tags, transition, segments, duration, aspect: aspect || "16:9", quality: quality ? quality.id : "standard" };
  return {
    film, warnings,
    estimate: { renderMinutes: Math.round((renderMinutes + stitchMinutes) * 100) / 100, chapters: segments.filter((s) => s.kind === "render").length, clips: segments.filter((s) => s.kind === "clip").length, duration, model: "estimated" },
  };
}
