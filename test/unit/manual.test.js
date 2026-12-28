/**
 * Unit tests for edge/lib/manual.js (agent manual = single source of truth for /llms.txt,
 * /llms-full.txt, get_manual and the MCP prompts) and the catalog describe* helpers.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildManual, buildFullManual, manualSection, MANUAL_SECTIONS } from "../../edge/lib/manual.js";
import { ASPECTS, CAPTION_STYLES, FPS_VALUES, KOKORO_VOICES, PALETTE_IDS, QUALITY_PRESETS, VERSION } from "../../edge/lib/config.js";
import { COMMON_SCENE_PARAMS, SCENES, SCENE_IDS, describeScenes } from "../../worker/lib/scene_index.js";
import { SFX_CATALOG, SFX_GROUPS, describeSfx } from "../../worker/lib/sfx_catalog.js";
import { BASS_INSTRUMENTS, DRUM_PATTERNS, LEAD_INSTRUMENTS, MODES, MUSIC_STYLES, MUSIC_STYLE_IDS, PAD_INSTRUMENTS, describeMusicStyles } from "../../worker/lib/music_styles.js";
import { TOOLS } from "../../edge/lib/tools.js";

const ORIGIN = "https://rk.test";
const LIVE = { studioUrl: "https://rk.test/", galleryUrl: "https://fafa433224.github.io/renderkit/", repoUrl: "https://github.com/fafa433224/renderkit", repo: "fafa433224/renderkit" };
const manual = buildManual(ORIGIN, LIVE);
const full = buildFullManual(ORIGIN, LIVE);

describe("manual structure", () => {
  test("header, single endpoint URL, MCP URL, quickstart and section headings", () => {
    assert.match(manual, /^# RenderKit v2\.0\.0 — Agent Manual \(llms\.txt\)/);
    assert.match(manual, new RegExp(`Single Endpoint URL: ${ORIGIN}`));
    assert.match(manual, new RegExp(`MCP URL \\(remote, no auth\\): ${ORIGIN}/mcp`));
    assert.match(manual, /Studio UI: https:\/\/rk\.test\//);
    assert.match(manual, /Gallery: https:\/\/fafa433224\.github\.io\/renderkit\//);
    assert.match(manual, /GitHub Repository: https:\/\/github\.com\/fafa433224\/renderkit/);
    assert.match(manual, /curl -X POST https:\/\/rk\.test\/render/);
    assert.match(manual, /All errors: \{ "error": \{ "code", "message", "field\?", "hint\?" \} \}/);
    for (const head of ["Endpoints (REST)", "MCP (", "RENDER SPEC", "SCENES (", "AUDIO", "VOICEOVER + CAPTIONS", "POST / LOOK", "FILMS (", "RENDER FARM & BUDGET", "RULES (production contract)"]) {
      assert.match(manual, new RegExp(`^## ${head.replace(/[()+&/]/g, "\\$&")}`, "m"), `has ## ${head}`);
    }
    assert.ok(full.startsWith(manual), "llms-full.txt is the manual plus detail appendices");
    assert.match(full, /^## SFX CATALOG DETAIL/m);
    assert.match(full, /^## QUALITY PRESETS/m);
    assert.match(full, /^## ASPECT DEFAULTS/m);
  });

  test("every documented section is extractable and non-empty; unknown sections → null", () => {
    assert.deepEqual(MANUAL_SECTIONS, ["start", "spec", "scenes", "audio", "voice", "captions", "post", "films", "api", "rules", "sfx", "all"]);
    for (const s of MANUAL_SECTIONS) {
      const slice = manualSection(full, s);
      assert.ok(typeof slice === "string" && slice.length > 80, `section "${s}" is present in the full manual`);
      if (s !== "all" && s !== "start") assert.ok(slice.length < full.length, `section "${s}" is a slice`);
    }
    const expectStart = { spec: "## RENDER SPEC", scenes: "## SCENES", audio: "## AUDIO", voice: "## VOICEOVER", captions: "## VOICEOVER", post: "## POST", films: "## FILMS", api: "## Endpoints", rules: "## RENDER FARM", sfx: "## SFX CATALOG DETAIL" };
    for (const [s, head] of Object.entries(expectStart)) assert.ok(manualSection(full, s).startsWith(head), `section "${s}" starts with ${head}`);
    assert.equal(manualSection(full, "all"), full);
    const start = manualSection(full, "start");
    assert.match(start, /curl -X POST https:\/\/rk\.test\/render/, "start section = quickstart");
    assert.doesNotMatch(start, /\n## /, "start section stops before the first ## heading");
    assert.equal(manualSection(full, "nope"), null);
    assert.equal(manualSection(full, "intro"), null);
    assert.equal(manualSection(full, ""), full, "empty name = whole manual");
  });

  test("the SFX detail section exists only in the full manual", () => {
    assert.equal(manualSection(manual, "sfx"), null);
    assert.ok(manualSection(full, "sfx").length > 1000);
  });
});

describe("manual catalogs are complete (generated from the same constants the validator enforces)", () => {
  test("every scene preset with its params, plus common params and palettes", () => {
    for (const id of SCENE_IDS) {
      assert.ok(manual.includes(`- ${id} (cost x${SCENES[id].cost}`), `lists scene ${id}`);
      assert.ok(manual.includes(SCENES[id].desc), `describes ${id}`);
      for (const key of Object.keys(SCENES[id].params)) assert.ok(manual.includes(`${key}=`), `${id} documents param ${key}`);
    }
    for (const key of Object.keys(COMMON_SCENE_PARAMS)) assert.ok(manual.includes(`${key}=`), `common param ${key}`);
    for (const p of PALETTE_IDS) assert.ok(manual.includes(p), `palette ${p}`);
    assert.match(manual, /Bricolage Grotesque/);
    assert.match(manual, /Plus Jakarta Sans/);
    assert.match(manual, /JetBrains Mono/);
    const lines = describeScenes().split("\n");
    assert.equal(lines.length, SCENE_IDS.length);
    for (const id of SCENE_IDS) assert.ok(lines.some((l) => l.startsWith(id.padEnd(16))), `describeScenes lists ${id}`);
  });

  test("every SFX type (short + detail), grouped, every music style, drum pattern, instrument, voice", () => {
    for (const [type, c] of Object.entries(SFX_CATALOG)) {
      assert.ok(manual.includes(type), `lists sfx ${type}`);
      assert.ok(full.includes(`- ${type.padEnd(15)} dur ${c.dur}s`), `detail row for ${type}`);
      assert.ok(full.includes(c.desc), `describes ${type}`);
      assert.ok(Object.keys(SFX_GROUPS).includes(c.group), `${type} has a known group`);
      for (const g of Object.keys(c.params || {})) assert.ok(full.includes(g), `${type} documents extra ${g}`);
    }
    for (const [g, name] of Object.entries(SFX_GROUPS)) assert.ok(manual.includes(`- ${name}: `), `group ${g}`);
    assert.match(manual, /SFX catalog \(\d+ types\)/);
    assert.ok(manual.includes(`SFX catalog (${Object.keys(SFX_CATALOG).length} types)`));
    for (const id of MUSIC_STYLE_IDS) {
      const s = MUSIC_STYLES[id];
      assert.ok(manual.includes(`- ${id} (bpm ${s.bpm}, ${s.mode},`), `lists music style ${id}`);
      assert.ok(manual.includes(s.desc), `describes ${id}`);
      for (const [part, pat] of Object.entries(s.drums)) if (part !== "perc") assert.ok(manual.includes(`${part}:${pat}`), `${id} lists ${part}:${pat}`);
    }
    for (const [part, pats] of Object.entries(DRUM_PATTERNS)) {
      assert.ok(manual.includes(`${part}: `), `drum part ${part}`);
      for (const name of Object.keys(pats)) assert.ok(manual.includes(name), `drum pattern ${part}.${name}`);
    }
    for (const m of Object.keys(MODES)) assert.ok(manual.includes(m), `mode ${m}`);
    for (const i of [...BASS_INSTRUMENTS, ...PAD_INSTRUMENTS, ...LEAD_INSTRUMENTS]) assert.ok(manual.includes(i), `instrument ${i}`);
    for (const list of [BASS_INSTRUMENTS, PAD_INSTRUMENTS, LEAD_INSTRUMENTS]) {
      assert.equal(new Set(list).size, list.length, "instrument lists have no duplicates");
      assert.ok(list.includes("none") && list.includes("auto"), "each instrument slot can be off or auto");
    }
    for (const v of KOKORO_VOICES) assert.ok(manual.includes(v), `voice ${v}`);
    for (const c of CAPTION_STYLES) assert.ok(manual.includes(c), `caption style ${c}`);
    for (const f of FPS_VALUES) assert.ok(full.includes(String(f)), `fps ${f}`);
    assert.equal(describeSfx().split("\n").length, Object.keys(SFX_CATALOG).length);
    assert.equal(describeMusicStyles().split("\n").length, MUSIC_STYLE_IDS.length);
  });

  test("spec reference documents every field the validator understands", () => {
    const spec = manualSection(manual, "spec");
    for (const field of ["scene", "sceneParams", "shader", "html", "css", "js", "text", "aspect", "width", "height", "fps", "duration", "quality", "output", "audio", "bpm", "music", "sfx", "mix", "master", "mute", "voiceover", "segments", "captions", "post", "rhythm", "transition", "watermark", "seed", "title", "concept", "tags"]) {
      assert.ok(spec.includes(`"${field}"`), `spec section documents "${field}"`);
    }
    for (const a of Object.keys(ASPECTS)) assert.ok(spec.includes(a), `aspect ${a}`);
    for (const q of Object.keys(QUALITY_PRESETS)) assert.ok(spec.includes(q), `quality ${q}`);
    assert.match(spec, /0\.5\.\.120 s/);
    assert.match(spec, /body ≤ 384 KB/);
  });

  test("API + MCP sections list every endpoint and tool with correct paths", () => {
    const api = manualSection(manual, "api");
    for (const p of ["/health", "/llms.txt", "/llms-full.txt", "/openapi.json", "/estimate", "/render", "/api/films", "/status/", "/jobs/", "/films/", "/api/jobs", "/api/gallery", "/api/capabilities", "/mcp"]) assert.ok(api.includes(p), `documents ${p}`);
    assert.match(api, /^## Endpoints \(REST\)/);
    for (const t of TOOLS) assert.ok(manual.includes(`- ${t.name} `), `documents tool ${t.name}`);
    assert.match(manual, /claude mcp add --transport http renderkit/);
    assert.match(manual, /"mcpServers":\{"renderkit":\{"type":"http","url":"https:\/\/rk\.test\/mcp"\}\}/);
  });

  test("manual takes the live URLs from `live` and falls back to the origin / known gallery", () => {
    const bare = buildManual(ORIGIN, {});
    assert.match(bare, /Studio UI: https:\/\/rk\.test\//);
    assert.match(bare, /Gallery: https:\/\/fafa433224\.github\.io\/renderkit\//);
    const custom = buildManual("https://unit.example", { studioUrl: "https://studio.example/", galleryUrl: "https://gallery.example/" });
    assert.match(custom, /Studio UI: https:\/\/studio\.example\//);
    assert.match(custom, /Gallery: https:\/\/gallery\.example\//);
    assert.match(custom, /https:\/\/unit\.example\/mcp/);
    assert.ok(buildManual(ORIGIN).includes(`v${VERSION}`));
  });
});
