/**
 * Unit tests for edge/lib/util.js (shared pure helpers, Workers-runtime safe) and edge/lib/config.js.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  jsonResponse, textResponse, errorBody, ApiError, newId, nowIso, safeEqual, sha256Hex,
  bytesToBase64, base64ToBytes, utf8ToBase64, base64ToUtf8, truncate, clamp, isPlainObject, toSafeInt, toNum, cleanText,
  isValidHexColor, closest, levenshtein, parsePositiveInt, timeToSeconds, userDigest, agentName, sse, readJsonBody, publicUrl,
} from "../../edge/lib/util.js";
import { apiBases, ASPECTS, CAPTION_POSITIONS, CAPTION_STYLES, FPS_VALUES, GITHUB_API_BASE, INSTABOX_API_BASE, JOB_STATES, JOB_TYPE, KOKORO_VOICES, OUTPUTS, PALETTE_IDS, POST_DEFAULTS, PRODUCT, QUALITY_PRESETS, SIZE_LIMITS, TERMINAL_STATES, VERSION, limits } from "../../edge/lib/config.js";

describe("HTTP helpers", () => {
  test("jsonResponse / textResponse / errorBody / ApiError", async () => {
    const r = jsonResponse({ a: 1 }, 201, { "X-Extra": "y" });
    assert.equal(r.status, 201);
    assert.equal(r.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(r.headers.get("x-extra"), "y");
    assert.equal(await r.text(), JSON.stringify({ a: 1 }, null, 2) + "\n");
    const t = textResponse("hello");
    assert.equal(t.status, 200);
    assert.equal(t.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(await t.text(), "hello");
    assert.deepEqual(errorBody("code", "msg", { field: "f" }), { error: { code: "code", message: "msg", field: "f" } });
    const e = new ApiError(404, "not_found", "Nope", { hint: "x" });
    assert.equal(e.status, 404);
    assert.equal(e.code, "not_found");
    assert.equal(e.message, "Nope");
    assert.deepEqual(e.extra, { hint: "x" });
    assert.deepEqual(e.toBody(), { error: { code: "not_found", message: "Nope", hint: "x" } });
    assert.ok(e instanceof Error);
    const plain = new ApiError(400, "x", "m");
    assert.deepEqual(plain.extra, {});
  });

  test("readJsonBody: parses, rejects invalid JSON (400) and oversized bodies (413)", async () => {
    const req = (body, headers) => new Request("https://rk.test/render", { method: "POST", body, headers });
    assert.deepEqual(await readJsonBody(req('{"a":1}'), 1000), { a: 1 });
    await assert.rejects(readJsonBody(req("nope"), 1000), (err) => err instanceof ApiError && err.status === 400 && err.code === "invalid_json");
    await assert.rejects(readJsonBody(req("", {}), 1000), (err) => err.code === "invalid_json", "empty body is invalid JSON");
    await assert.rejects(readJsonBody(req('{"a":"aaaaaaaaaaaaaaaaaaaaaaaaaaaa"}'), 20), (err) => err.status === 413 && err.code === "payload_too_large", "text length over the limit");
    await assert.rejects(readJsonBody(req("{}", { "content-length": "999999" }), 1000), (err) => err.status === 413 && /KiB/.test(err.message), "declared content-length over the limit");
    assert.deepEqual(await readJsonBody(req('{"a":"aaaaaaaaaaaaaaaaaaaaaaaaaaaa"}', { "content-length": "30" }), 40), { a: "a".repeat(28) });
    assert.equal(publicUrl("https://rk.test", "/mcp"), "https://rk.test/mcp");
  });

  test("sse frames", () => {
    assert.equal(sse("message", { a: 1 }, 7), "event: message\nid: 7\ndata: {\"a\":1}\n\n");
    assert.equal(sse("ping", "text"), "event: ping\ndata: text\n\n");
  });
});

describe("identity, comparison and hashing", () => {
  test("newId / nowIso / safeEqual / sha256Hex", async () => {
    for (const prefix of ["job", "film", "op"]) {
      const id = newId(prefix);
      assert.match(id, new RegExp(`^${prefix}_[0-9a-f]{12}$`));
      assert.notEqual(newId(prefix), id);
    }
    assert.match(nowIso(), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    assert.ok(Math.abs(Date.parse(nowIso()) - Date.now()) < 1000);
    for (let i = 0; i < 50; i++) assert.equal(new Set(Array.from({ length: 40 }, () => newId("job"))).size, 40, "ids do not collide in a batch");
    assert.equal(safeEqual("abc", "abc"), true);
    assert.equal(safeEqual("abc", "abd"), false);
    assert.equal(safeEqual("abc", "ab"), false);
    assert.equal(safeEqual("", ""), true);
    assert.equal(safeEqual(null, null), true);
    assert.equal(safeEqual("a", "a "), false);
    assert.equal(safeEqual("é", "é"), true);
    assert.equal(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    assert.equal(await sha256Hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    assert.equal(await sha256Hex("héllo"), await sha256Hex("héllo"));
    assert.notEqual(await sha256Hex("héllo"), await sha256Hex("hello"));
  });

  test("userDigest is a salted, stable 24-hex digest of the client IP (+ agent), agentName from UA", async () => {
    const req = (ip, ua) => new Request("https://rk.test/", { headers: { ...(ip ? { "cf-connecting-ip": ip } : {}), ...(ua ? { "user-agent": ua } : {}) } });
    const a = await userDigest(req("203.0.113.9"));
    assert.match(a, /^[0-9a-f]{24}$/);
    assert.equal(await userDigest(req("203.0.113.9")), a, "stable for the same IP");
    assert.notEqual(await userDigest(req("203.0.113.10")), a, "different IP → different digest");
    assert.equal(await userDigest(req("203.0.113.9", "curl/8")), a, "the digest is keyed on the IP only (the user agent is not hashed in)");
    assert.doesNotMatch(a, /203/, "the raw IP is not recoverable");
    const fwd = await userDigest(new Request("https://rk.test/", { headers: { "x-forwarded-for": "198.51.100.7, 10.0.0.1" } }));
    assert.equal(fwd, await userDigest(req("198.51.100.7")), "first x-forwarded-for entry is used");
    assert.match(await userDigest(req(null)), /^[0-9a-f]{24}$/, "unknown IP still yields a digest");
    assert.equal(agentName(req(null, "Mozilla/5.0 (X11; Linux x86_64)")), "Mozilla/5.0 (X11; Linux x86_64)");
    assert.equal(agentName(req(null, null)), "unknown-agent");
    assert.equal(agentName(req(null, "x".repeat(300))).length, 120, "UA truncated to 120 chars");
    assert.equal(agentName(null), "unknown-agent");
  });
});

describe("base64 (UTF-8 safe, chunked)", () => {
  test("bytes ↔ base64 round trip incl. binary", () => {
    for (const arr of [[], [0], [255], [0, 1, 2, 3, 254, 255], Uint8Array.from({ length: 70_000 }, (_, i) => (i * 7) % 256)]) {
      const b64 = bytesToBase64(Uint8Array.from(arr));
      assert.equal(b64, Buffer.from(arr).toString("base64"), "matches standard base64");
      assert.deepEqual([...base64ToBytes(b64)], [...arr]);
    }
    assert.equal(bytesToBase64(new Uint8Array([104, 105])), "aGk=");
    assert.equal(new TextDecoder().decode(base64ToBytes("aGVsbG8=")), "hello");
  });

  test("utf8ToBase64 / base64ToUtf8 keep multi-byte characters (v1 corrupted titles via Latin-1)", () => {
    for (const s of ["", "plain", "héllo wörld", "日本語のタイトル", "🎬 RenderKit — émoji 🎵", "x".repeat(10_000) + "€"]) {
      assert.equal(base64ToUtf8(utf8ToBase64(s)), s);
    }
    const text = 'タイトル "Render" — Ünïcödé ✓';
    assert.equal(base64ToUtf8(utf8ToBase64(text)), text);
    assert.equal(base64ToUtf8(Buffer.from("héllo", "utf8").toString("base64")), "héllo");
    assert.equal(base64ToUtf8("aGVs\nbG8="), "hello", "whitespace inside base64 is stripped");
    assert.equal(utf8ToBase64("hi"), "aGk=");
    const big = bytesToBase64(new Uint8Array(200_000).fill(65));
    assert.equal(big.length, Buffer.alloc(200_000, 65).toString("base64").length, "large inputs do not overflow the stack");
    assert.equal(big, Buffer.alloc(200_000, 65).toString("base64"));
  });
});

describe("text and number normalisation", () => {
  test("cleanText strips control chars, zero-width spaces, trims and bounds", () => {
    assert.equal(cleanText("  a\u0000b\u0007c\u007f\u200Bd \t\n ", 100), "abcd");
    assert.equal(cleanText("a\u0000b", 10), "ab");
    assert.equal(cleanText("a\u200Bb", 10), "ab");
    assert.equal(cleanText("a\u0008b", 10), "ab");
    assert.equal(cleanText("a\nb\tc", 10), "a\nb\tc", "newline and tab are kept");
    assert.equal(cleanText("abcdef", 3), "abc");
    assert.equal(cleanText(null, 5), "");
    assert.equal(cleanText(undefined, 5), "");
    assert.equal(cleanText(123, 5), "123");
    assert.equal(cleanText("  padded  ", 100), "padded");
  });

  test("truncate adds an ellipsis; clamp; toNum; toSafeInt; parsePositiveInt; isPlainObject; hex colours", () => {
    assert.equal(truncate("hello", 10), "hello");
    assert.equal(truncate("hello", 5), "hello");
    assert.equal(truncate("hello", 4), "hel…");
    assert.equal(truncate(null, 4), "");
    assert.equal(truncate(12345, 4), "123…");
    assert.equal(clamp(5, 1, 3), 3);
    assert.equal(clamp(-5, 1, 3), 1);
    assert.equal(clamp(2, 1, 3), 2);
    assert.equal(toNum("2.5", 1, 0, 3), 2.5);
    assert.equal(toNum("x", 1, 0, 3), 1);
    assert.equal(toNum(9, 1, 0, 3), 3);
    assert.equal(toSafeInt("2.6", 5, 0, 10), 3);
    assert.equal(toSafeInt("x", 5, 0, 10), 5);
    assert.equal(toSafeInt(99, 5, 0, 10), 10);
    assert.equal(parsePositiveInt("3.9", 7), 3);
    assert.equal(parsePositiveInt(-1, 7), 7);
    assert.equal(parsePositiveInt("x", 7), 7);
    assert.equal(parsePositiveInt(0, 7), 0);
    assert.equal(isPlainObject({}), true);
    for (const v of [[], null, undefined, "x", 5]) assert.equal(isPlainObject(v), false);
    assert.equal(isPlainObject(new Date()), true, "only arrays are excluded — any other object counts as plain");
    for (const c of ["#abc", "#AABBCC", "#12345678", "#a1B2c3"]) assert.equal(isValidHexColor(c), true, c);
    for (const c of ["abc", "#12", "#1234", "#12345", "#1234567", "#gggggg", 5, null, ""]) assert.equal(isValidHexColor(c), false, String(c));
  });

  test("closest / levenshtein give did-you-mean hints", () => {
    assert.equal(levenshtein("", ""), 0);
    assert.equal(levenshtein("abc", ""), 3);
    assert.equal(levenshtein("", "abc"), 3);
    assert.equal(levenshtein("kitten", "sitting"), 3);
    assert.equal(levenshtein("abc", "abc"), 0);
    assert.equal(closest("bokh", ["bokeh", "starfield"]), "bokeh");
    assert.equal(closest("kinetic-typ", ["kinetic-type", "geo-grid"]), "kinetic-type");
    assert.equal(closest("zzzzzzzzzzzz", ["bokeh"]), null, "too far → null");
    assert.equal(closest("BOKEH", ["bokeh"]), "bokeh", "case-insensitive");
    assert.equal(closest("x", []), null);
    assert.equal(closest("kik", ["kick", "hat", "clap"]), "kick");
  });

  test("timeToSeconds parses RFC 3339 / rejects garbage", () => {
    assert.equal(timeToSeconds("1970-01-01T00:00:02Z"), 2);
    assert.equal(timeToSeconds("2026-12-28T10:00:00.000Z"), Date.parse("2026-12-28T10:00:00.000Z") / 1000);
    assert.equal(timeToSeconds("not a date"), null);
    assert.equal(timeToSeconds(undefined), null);
  });
});

describe("config", () => {
  test("apiBases defaults and env overrides", () => {
    assert.equal(INSTABOX_API_BASE, "https://api.instabox.sh/v1");
    assert.equal(GITHUB_API_BASE, "https://api.github.com");
    assert.deepEqual(apiBases({}), { instabox: INSTABOX_API_BASE, github: GITHUB_API_BASE });
    assert.deepEqual(apiBases({ INSTABOX_API_BASE: "http://127.0.0.1:8790/v1", GITHUB_API_BASE: "http://127.0.0.1:8790/gh" }), { instabox: "http://127.0.0.1:8790/v1", github: "http://127.0.0.1:8790/gh" });
    assert.deepEqual(apiBases({ INSTABOX_API_BASE: "", GITHUB_API_BASE: null }), { instabox: INSTABOX_API_BASE, github: GITHUB_API_BASE }, "empty values fall back");
  });

  test("limits: defaults, env overrides (strings from wrangler vars), invalid values ignored", () => {
    const d = limits({});
    assert.equal(d.maxJobMinutes, 45);
    assert.equal(d.maxClipSeconds, 120);
    assert.equal(d.maxFilmSeconds, 1200);
    assert.equal(d.dailyMachineMinutes, 150);
    assert.equal(d.jobsPerHourPerIp, 10);
    assert.equal(d.jobsPerDayPerIp, 40);
    assert.equal(d.releaseTag, "videos-v2");
    assert.equal(d.snapshotFallback, "renderkit-v1");
    assert.equal(d.maxBodyBytes, 384 * 1024);
    assert.equal(d.maxSegments, 24);
    assert.equal(d.maxJobsKept, 400);
    const o = limits({ MAX_JOB_MINUTES: "30", MAX_CLIP_SECONDS: "60.5", MAX_FILM_SECONDS: "0", DAILY_MACHINE_MINUTES: "abc", JOBS_PER_HOUR_PER_IP: "", JOBS_PER_DAY_PER_IP: "5", RELEASE_TAG: "clips-test", SNAPSHOT_FALLBACK: "snap" });
    assert.equal(o.maxJobMinutes, 30);
    assert.equal(o.maxClipSeconds, 60.5);
    assert.equal(o.maxFilmSeconds, 0, "0 is honoured");
    assert.equal(o.dailyMachineMinutes, 150, "non-numeric → default");
    assert.equal(o.jobsPerHourPerIp, 10, "empty → default");
    assert.equal(o.jobsPerDayPerIp, 5);
    assert.equal(o.releaseTag, "clips-test");
    assert.equal(o.snapshotFallback, "snap");
    assert.equal(limits().maxJobMinutes, 45, "no env object");
  });

  test("constants", () => {
    assert.equal(VERSION, "2.0.0");
    assert.equal(PRODUCT, "RenderKit");
    assert.deepEqual(Object.keys(ASPECTS), ["16:9", "9:16", "1:1", "4:5", "21:9"]);
    for (const [a, [w, h]] of Object.entries(ASPECTS)) {
      assert.ok(w % 2 === 0 && h % 2 === 0, `${a} even dimensions`);
      const [aw, ah] = a.split(":").map(Number);
      assert.ok(Math.abs(w / h - aw / ah) < 0.05, `${a} matches its ratio`);
    }
    assert.deepEqual(FPS_VALUES, [24, 25, 30, 50, 60]);
    assert.deepEqual(OUTPUTS, ["mp4", "mp3", "wav"]);
    for (const [id, q] of Object.entries(QUALITY_PRESETS)) {
      assert.equal(q.id, id);
      assert.ok([1, 2].includes(q.supersample));
      assert.ok(["png", "jpeg"].includes(q.capture));
      assert.ok(q.crf >= 14 && q.crf <= 28, `${id} crf`);
      assert.ok(q.pages >= 1 && q.pages <= 6);
    }
    assert.ok(QUALITY_PRESETS.draft.crf > QUALITY_PRESETS.standard.crf);
    assert.deepEqual(CAPTION_STYLES, ["auto", "boxed", "karaoke", "minimal", "caption", "lower-third"]);
    assert.deepEqual(CAPTION_POSITIONS, ["bottom", "top", "center"]);
    assert.ok(KOKORO_VOICES.includes("af_heart") && KOKORO_VOICES.includes("am_michael"));
    assert.deepEqual(PALETTE_IDS, ["ember", "neon", "ocean", "aurora", "sunset", "mono", "candy", "forest", "ice", "gold", "blood", "synth", "pastel", "cyber", "earth", "noir", "royal"]);
    assert.deepEqual(POST_DEFAULTS, { bloom: 0, vignette: 0.25, grain: 0.08, chroma: 0, contrast: 1.03, saturation: 1.02, temperature: 0, sharpen: 0, letterbox: 0 });
    assert.deepEqual(JOB_STATES, ["queued", "creating", "provisioning", "rendering", "publishing", "done", "failed", "timeout", "cancelled"]);
    assert.deepEqual([...TERMINAL_STATES].sort(), ["cancelled", "done", "failed", "timeout"]);
    for (const s of [...TERMINAL_STATES]) assert.ok(JOB_STATES.includes(s));
    assert.deepEqual(JOB_TYPE, { RENDER: "render", STITCH: "stitch" });
    for (const [k, v] of Object.entries(SIZE_LIMITS)) assert.ok(Number.isInteger(v) && v > 0, `SIZE_LIMITS.${k}`);
    const L = limits({});
    assert.ok(SIZE_LIMITS.html < L.maxBodyBytes && SIZE_LIMITS.js < L.maxBodyBytes && SIZE_LIMITS.html + SIZE_LIMITS.js + SIZE_LIMITS.css < L.maxBodyBytes, "html + js + css fit in one body");
  });
});
