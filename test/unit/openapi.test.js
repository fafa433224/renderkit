/**
 * Unit tests for edge/lib/openapi.js — /openapi.json is valid OpenAPI 3.1 and every $ref resolves.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildOpenApi } from "../../edge/lib/openapi.js";
import { ASPECTS, JOB_STATES, KOKORO_VOICES, OUTPUTS, PALETTE_IDS, QUALITY_PRESETS, VERSION, limits } from "../../edge/lib/config.js";
import { SCENE_IDS } from "../../worker/lib/scene_index.js";
import { SFX_TYPES } from "../../worker/lib/sfx_catalog.js";
import { MUSIC_STYLE_IDS } from "../../worker/lib/music_styles.js";
import { buildManual } from "../../edge/lib/manual.js";

const ORIGIN = "https://rk.test";
const doc = buildOpenApi(ORIGIN);

function refs(node, out = [], p = ["$"]) {
  if (Array.isArray(node)) node.forEach((v, i) => refs(v, out, [...p, String(i)]));
  else if (node && typeof node === "object") for (const [k, v] of Object.entries(node)) {
    if (k === "$ref") out.push({ ref: v, at: p.join(".") });
    else refs(v, out, [...p, k]);
  }
  return out;
}

function resolve(ref) {
  assert.match(ref, /^#\/components\/schemas\/[A-Za-z]+$/);
  return ref.slice("#/components/schemas/".length);
}

/** Union of every `enum` array found inside a schema node (handles enum, anyOf, oneOf forms). */
function enumsIn(node, out = new Set()) {
  if (Array.isArray(node)) node.forEach((n) => enumsIn(n, out));
  else if (node && typeof node === "object") {
    if (Array.isArray(node.enum)) node.enum.forEach((v) => out.add(v));
    for (const v of Object.values(node)) enumsIn(v, out);
  }
  return [...out];
}

describe("openapi document", () => {
  test("serializes to valid JSON with OpenAPI 3.1 metadata", () => {
    const text = JSON.stringify(doc);
    assert.deepEqual(JSON.parse(text), doc, "round-trips through JSON");
    assert.equal(doc.openapi, "3.1.0");
    assert.equal(doc.info.title, "RenderKit API");
    assert.equal(doc.info.version, VERSION);
    assert.deepEqual(doc.servers, [{ url: ORIGIN }]);
    assert.equal(doc.info.contact.url, "https://github.com/fafa433224/renderkit");
    assert.equal(doc.info.license.name, "MIT");
    assert.match(doc.info.description, /\/llms\.txt/);
    assert.deepEqual(doc.components.securitySchemes, {}, "the public API needs no auth");
    assert.equal(buildOpenApi("https://other.example").servers[0].url, "https://other.example");
  });

  test("every $ref points at a declared component schema", () => {
    const all = refs(doc);
    assert.ok(all.length >= 15, "document uses component refs");
    for (const { ref, at } of all) assert.ok(doc.components.schemas[resolve(ref)], `${at} → ${ref} resolves`);
    assert.ok(!JSON.stringify(doc).includes('"$ref": "#/components/responses/'), "no dangling response refs");
  });

  test("documents every REST path with methods, parameters and responses", () => {
    const expected = {
      "/health": ["get"], "/llms.txt": ["get"], "/estimate": ["post"], "/render": ["post"], "/api/films": ["post"], "/films/{filmId}": ["get"],
      "/status/{jobId}": ["get"], "/jobs/{jobId}": ["get", "delete"], "/jobs/{jobId}/retry": ["post"], "/api/jobs": ["get"], "/api/gallery": ["get"], "/api/capabilities": ["get"], "/mcp": ["post", "get", "delete"],
    };
    const withBody = new Set(["/estimate", "/render", "/api/films", "/mcp"]);
    assert.deepEqual(Object.keys(doc.paths).sort(), Object.keys(expected).sort());
    for (const [p, methods] of Object.entries(expected)) {
      for (const m of methods) {
        const op = doc.paths[p][m];
        assert.ok(op && typeof op.summary === "string", `${m.toUpperCase()} ${p} has a summary`);
        assert.ok(op.responses && Object.keys(op.responses).length > 0, `${m.toUpperCase()} ${p} has responses`);
        if (m === "post" && withBody.has(p)) assert.ok(op.requestBody?.content?.["application/json"]?.schema, `${m.toUpperCase()} ${p} documents its body`);
        else assert.equal(op.requestBody, undefined, `${m.toUpperCase()} ${p} takes no body`);
        for (const param of op.parameters || []) if (param.in === "path") assert.equal(param.required, true);
      }
    }
    assert.ok(doc.paths["/render"].post.parameters.some((p) => p.name === "wait" && p.schema.maximum === 55));
    assert.ok(doc.paths["/status/{jobId}"].get.responses[404]);
    assert.ok(doc.paths["/mcp"].post.responses[202], "notifications → 202");
    assert.ok(doc.paths["/mcp"].get.responses[405], "GET without a session → 405");
  });

  test("schemas mirror the catalogs the validator enforces", () => {
    const S = doc.components.schemas;
    for (const name of ["RenderSpecInput", "RenderSpec", "JobRecord", "Estimate", "Transition", "FilmInput", "FilmRecord", "Error", "Palettes"]) assert.ok(S[name], `schema ${name}`);
    const spec = S.RenderSpecInput.properties;
    assert.deepEqual(enumsIn(spec.scene).sort(), [...SCENE_IDS, "custom"].sort());
    assert.deepEqual(spec.aspect.enum, Object.keys(ASPECTS));
    assert.deepEqual(spec.quality.enum, Object.keys(QUALITY_PRESETS));
    assert.deepEqual(spec.output.enum, [...OUTPUTS]);
    assert.deepEqual(spec.voiceover.properties.voice.enum, [...KOKORO_VOICES]);
    assert.deepEqual(spec.audio.properties.music.oneOf[0].enum, [...MUSIC_STYLE_IDS]);
    assert.deepEqual(spec.audio.properties.sfx.items.properties.type.enum, [...SFX_TYPES]);
    assert.deepEqual(S.Palettes.enum, [...PALETTE_IDS]);
    assert.deepEqual(S.JobRecord.properties.state.enum, [...JOB_STATES]);
    assert.deepEqual(S.FilmInput.properties.segments.maxItems, limits({}).maxSegments);
    assert.equal(S.Error.properties.error.required.join(), "code,message");
    assert.deepEqual(S.FilmRecord.properties.state.enum, ["rendering", "stitching", "done", "failed"]);
    assert.equal(S.FilmInput.properties.transition.oneOf[1].$ref, "#/components/schemas/Transition");
  });

  test("manual and OpenAPI describe the same endpoints", () => {
    const api = buildManual(ORIGIN, {});
    for (const p of Object.keys(doc.paths)) {
      const bare = p.replace(/\{\w+\}/g, "{");
      assert.ok(api.includes(`/${bare.split("/")[1]}`), `manual documents ${p}`);
    }
  });
});
