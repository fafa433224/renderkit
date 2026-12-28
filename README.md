# RenderKit v2 — code to video

RenderKit turns code into finished video: **deterministic headless-Chrome capture** (preset scenes, your own HTML/CSS/JS, or GLSL), a **procedural SuperCollider music + SFX engine**, **Kokoro voiceover with burned-in captions**, post FX, and **multi-chapter films with transitions** — rendered on CPU-only machines that are provisioned per job and thrown away. One HTTPS URL serves the Studio, the REST API and an MCP server, so the same service works for people, scripts and AI agents.

- **Studio:** https://renderkit.neuronbeyond.workers.dev
- **MCP (Streamable HTTP, no auth):** https://renderkit.neuronbeyond.workers.dev/mcp
- **Agent manual:** https://renderkit.neuronbeyond.workers.dev/llms.txt · full: `/llms-full.txt` · OpenAPI 3.1: `/openapi.json`
- **Gallery:** https://fafa433224.github.io/renderkit/ (published videos and films)
- **Repository:** https://github.com/fafa433224/renderkit

## What it is

| Layer | Where | What it does |
| --- | --- | --- |
| Control plane | `edge/` — Cloudflare Worker + Durable Object (`RenderKitQueue`, SQLite, alarm-driven) | Validates specs, queues jobs (one machine at a time), provisions a render machine on InstaBox, uploads the runtime, polls progress, publishes the result to a GitHub release + `docs/videos.json`, meters machine minutes, serves REST and MCP. |
| Render runtime | `worker/` — plain Node, bundled into `edge/runtime-bundle.js` | `run.sh render|stitch|preflight`: builds the SuperCollider score and renders audio (`scsynth` NRT), captures frames with Playwright/Chrome at a virtual clock, muxes with ffmpeg, writes a poster and `stats.json`. |
| Studio | `src/` — React + Vite SPA | Browser UI over the same API; served as static assets from the Worker origin. |
| Emulator | `scripts/instabox-mock.js` | Dependency-free InstaBox + GitHub subset so the whole pipeline runs on one machine (tests, local dev). |

Everything procedural — scenes, music styles, SFX, drum patterns — is defined **once** in `worker/lib/*_catalog*` files that both the validator and the runtime import, so the API cannot drift from what the renderer can do.

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    Agent[AI agents / MCP clients]
    Studio[Studio SPA]
    Script[curl / scripts]
  end
  subgraph CF[Cloudflare]
    Worker["Worker (edge/worker.js)<br/>REST + MCP + static assets"]
    DO["Durable Object RenderKitQueue<br/>SQLite jobs, films, specs · alarms"]
  end
  subgraph External[External APIs]
    IB[InstaBox API<br/>machines · exec · files · leases]
    GH[GitHub API<br/>release assets · docs/*.json]
  end
  subgraph Machine[Render machine (InstaBox, CPU only)]
    RT["worker/ runtime<br/>run.sh → pipeline.js<br/>scsynth audio · Chrome frames · ffmpeg"]
  end
  Pages[GitHub Pages<br/>gallery]
  Script --> Worker
  Studio --> Worker
  Agent -->|JSON-RPC over HTTP| Worker
  Worker --> DO
  DO -->|create machine, upload bundle, poll| IB
  IB -->|exec / files| RT
  DO -->|upload mp4 + poster, commit manifests| GH
  GH --> Pages
```

A job is driven entirely by Durable Object alarms: every step (`creating → provisioning → rendering → publishing → cleanup`) does a little work and schedules the next one, so jobs progress whether or not anyone polls. `GET /status/{id}?wait=55` long-polls but never drives the queue.

## Quick start

### From an agent (MCP)

```bash
claude mcp add --transport http renderkit https://renderkit.neuronbeyond.workers.dev/mcp
# or in any MCP client config:
# { "mcpServers": { "renderkit": { "type": "http", "url": "https://renderkit.neuronbeyond.workers.dev/mcp" } } }
```

Protocol: `initialize` → `tools/list` → `tools/call` with `Accept: application/json, text/event-stream`. Tools: `render_video`, `render_film`, `render_audio`, `get_job`, `wait_for_job`, `cancel_job`, `retry_job`, `list_jobs`, `list_gallery`, `get_capabilities`, `get_manual`, `estimate_render`. Tool results carry the same object in `content[0].text` (JSON) and `structuredContent`.

### From the shell (REST)

```bash
API=https://renderkit.neuronbeyond.workers.dev

# validate + estimate without submitting
curl -s -X POST $API/estimate -H 'Content-Type: application/json' \
  -d '{"scene":"kinetic-type","text":{"lines":["HELLO WORLD","rendered from code"]},"duration":6,"audio":{"music":"corporate"}}'

# submit, then long-poll up to 55 s per call
curl -s -X POST "$API/render" -H 'Content-Type: application/json' \
  -d '{"scene":"kinetic-type","text":{"lines":["HELLO WORLD","rendered from code"]},"duration":6,"audio":{"music":"corporate"},"captions":true,"aspect":"16:9"}'
# → 202 {"id":"job_…","state":"queued","statusUrl":"https://…/status/job_…", …}
curl -s "$API/status/job_…?wait=55"      # until "state":"done" → result.videoUrl, result.posterUrl
```

Errors are always `{"error":{"code","message","field"?,"hint"?}}` with a matching 4xx/5xx status (e.g. `unknown_scene` 400 with the closest scene name, `gpu_unavailable` 402, `render_budget_exceeded` 422 with the max duration at those settings, `rate_limited` 429).

## Spec examples

A **render spec** is validated server-side; unknown fields are ignored. Full field reference: `/llms.txt` (section `spec`) and `get_manual { section: "spec" }`.

Preset scene with music and timed SFX:

```json
{
  "scene": "neon-wireframe",
  "sceneParams": { "palette": "synth", "speed": 1.2, "intensity": 0.8 },
  "aspect": "16:9", "fps": 30, "duration": 10, "quality": "standard",
  "audio": {
    "music": { "style": "synthwave", "bpm": 118, "intensity": 0.7 },
    "sfx": [ { "type": "impact", "time": 0, "amp": 0.9 }, { "type": "whoosh", "time": 4.2, "amp": 0.5 } ]
  },
  "post": { "vignette": 0.3, "grain": 0.05, "fadeOut": 0.8 },
  "title": "Launch teaser", "tags": ["product"]
}
```

Text scene with voiceover and burned-in captions:

```json
{
  "scene": "kinetic-type",
  "text": { "lines": ["SHIP IT", "before the coffee gets cold"] },
  "aspect": "9:16", "duration": 8,
  "voiceover": { "text": "Eight seconds of narration, mixed with a duck under the voice.", "voice": "af_heart", "speed": 1.05 },
  "captions": { "enabled": true, "style": "boxed", "position": "bottom" },
  "audio": { "music": "lofi" },
  "quality": "high"
}
```

Your own scene (custom HTML/CSS/JS or GLSL):

```json
{ "scene": "custom", "js": "function renderFrame(t, frame, rk){ const c = rk.ctx; c.fillStyle = rk.palette.bg; c.fillRect(0,0,rk.width,rk.height); }", "duration": 5 }
```

```json
{ "scene": "glsl", "shader": "#version 300 es\nprecision highp float;\nuniform float u_time; uniform vec2 u_resolution; out vec4 fragColor;\nvoid main(){ vec2 uv = gl_FragCoord.xy/u_resolution; fragColor = vec4(uv, 0.5+0.5*sin(u_time), 1.0); }", "duration": 5, "quality": "draft" }
```

GLSL shaders get `u_time`, `u_resolution`, `u_seed` and the audio-reactive uniforms (`u_energy`, `u_beat`, `u_cut`, `u_bass`, `u_mid`, …) plus Shadertoy aliases (`iTime`, `iResolution`, …); write to `fragColor`. (WebGL runs on CPU/SwiftShader — keep shaders modest.)

Custom code runs on a **deterministic virtual clock**: it receives `(time, frame)` (and `window.__SEEK__(frame)` seeks Web Animations); it must never read wall-clock time, so the same spec and seed render the same video.

A **film** stitches chapters (render specs and/or existing clips) with a video + audio transition:

```json
{
  "title": "Product story", "transition": { "type": "fade", "duration": 0.6 },
  "segments": [
    { "scene": "typography-card", "text": { "headline": "The problem" }, "duration": 4, "name": "Intro" },
    { "scene": "data-story", "duration": 12, "name": "Numbers" },
    { "jobId": "job_…from an earlier render…", "name": "Closing clip" }
  ]
}
```

`POST /api/films` → film record (`/films/{id}`); chapters render one by one (each a regular job), then a `stitch` job concatenates them.

## What you can use

Live lists come from `GET /api/capabilities` (and `get_capabilities`). Current catalogs:

- **21 preset scenes** (cost factor ×): neon-wireframe 1.6 · topography 1.3 · particle-field 1.2 · liquid-blobs 1.1 · geo-grid 1 · sunset-drive 1 · spectrum-ring 0.9 · ink-smoke 0.9 · bokeh 0.9 · circuit-flow 0.9 · waveform 0.8 · matrix-rain 0.8 · ascii-field 0.7 · starfield 0.7 · orbitals 0.7 · radial-tunnel 0.7 · kinetic-type 0.6 (needs `text`) · paper-cutout 0.6 · typography-card 0.5 (needs `text`) · data-story 0.5 — plus `glsl` (WebGL, cost 5, slow on SwiftShader) and `custom` (your code).
- **Common scene params** for every preset: `palette`, `bg`, `speed`, `intensity`, `hueShift`, `glow`, `zoom`, `kaleido`; 17 palettes (ember, neon, ocean, aurora, sunset, mono, candy, forest, ice, gold, blood, synth, pastel, cyber, earth, noir, royal).
- **15 music styles:** cinematic · trailer · ambient · meditation · documentary · corporate · explainer · lofi · synthwave · techno · house · dnb · trap · dark-tension · chiptune — each a recipe of tempo, mode, roman-numeral progression, drum patterns and instruments; override any of it (`bpm`, `key`, `mode`, `progression`, `drums` as named patterns or 16-step strings, `bass`/`pad`/`lead` instruments, `swing`, `intensity`, `seed`). 9 modes (major, minor, dorian, phrygian, lydian, mixolydian, pentatonic minor/major, blues).
- **89 SFX types** in 7 groups (impact, whoosh, ui, scifi, nature, texture, instrument), each mapped to a SuperCollider SynthDef with per-type extras (`amp`, `freq`, `dur`, `pan`, …); placed with `time` or generated automatically at cuts (`audio.auto`).
- **12 Kokoro voices** (`af_heart`, `af_bella`, `af_nicole`, `af_sarah`, `af_sky`, `am_adam`, `am_michael`, `am_patrick`, `bf_emma`, `bf_isabella`, `bm_george`, `bm_lewis`), optional timed segments, captions in 6 styles (`auto`, `boxed`, `karaoke`, `minimal`, `caption`, `lower-third`).
- **Aspects:** 16:9 · 9:16 · 1:1 · 4:5 · 21:9 · **fps:** 24/25/30/50/60 · **quality:** `draft` (JPEG capture, CRF 24) · `standard` (PNG, CRF 17) · `high` (2× supersampled, CRF 16) · **output:** mp4, mp3, wav.
- **Post FX:** bloom, vignette, grain, chroma aberration, contrast, saturation, temperature, sharpen, letterbox, fade in/out. **Rhythm** helpers for audio-reactive scenes (`cutTimes`, accelerando, beatLock), **watermark**, **seed**.

## Pipeline: what happens to a job

| State | What the control plane does |
| --- | --- |
| `queued` | Budget + rate-limit checked, spec stored, waiting for the single machine slot (queue max 12, films 24). |
| `creating` | `POST /v1/machines` on InstaBox (idempotency key per job); transient capacity errors retry up to 20 times. |
| `provisioning` | Waits for `runtime.ready`, takes an activity lease, writes `/data/job/payload.json`, uploads the runtime tarball, extracts it, links `node_modules`, runs `run.sh preflight` once per 6 h (capabilities, Chrome WebGL probe), then launches `run.sh render` detached. |
| `rendering` | Polls `/data/job/progress.json` + `/data/job/exit` (stages: audio, voice, frames, encode); on exit ≠ 0 the `run.log` tail is attached to the error. |
| `publishing` | `stat`s the output, uploads `out.mp4` (or mp3/wav) and `poster.jpg` to the GitHub release (`RELEASE_TAG`, default `videos-v2`) — files above 16 MiB stream as retried ranged chunks — then prepends the entry to `docs/videos.json`. Outputs above ~95 MiB (Cloudflare moves at most 100 MiB per request) publish as an HLS stream (`/v/{id}/index.m3u8`, segments proxied with CORS) plus exact byte parts (`cat id.part_*.bin > id.mp4`). |
| `cleanup` | Deletes the machine, charges the daily machine-minute budget, records throughput, continues the film (next chapter / stitch). |
| `done` · `failed` · `timeout` · `cancelled` | Terminal. `failed`/`timeout` jobs can be `POST /jobs/{id}/retry` (submits a new job with the same spec). |

InstaBox outages and GitHub 5xx/409/429 are retried with backoff (6 transient retries for machine steps, up to 6 for publish) before a job fails. A job's result: `result.videoUrl`, `result.posterUrl`, `result.bytes`, `result.durationSec`, `result.releaseUrl`, `stats` (frames, fps, ms/frame, encode ms…), `runtime.hash`, `elapsedSec`.

## Local development

### Prerequisites

- Node **≥ 22.6** (24 recommended: `node server.ts` and the tests rely on built-in type stripping and glob test patterns) and npm.
- `npm ci` — installs express, wrangler, vite, tsx and the types (the Studio deps live in the root package; the runtime's own deps in `worker/package.json`).
- For actual renders on your machine: **Chrome** and **ffmpeg/ffprobe** on `PATH` (or `RK_CHROME`); **SuperCollider** (`sclang` + `scsynth`, optionally `RK_SCLANG`/`RK_SCSYNTH`) is optional — audio falls back to silence without it.
- Studio build for the Worker's assets binding: `npm run build` (writes `dist/`).

### The runtime bundle

`edge/runtime-bundle.js` is **generated and gitignored**: it embeds `worker/` (run.sh, package.json, `lib/*`, the Studio fonts) as a deterministic, content-hashed tarball so the control plane can upload it to each machine.

```bash
npm run build:runtime          # node scripts/build_runtime.js  → "runtime bundle <hash> written: 28 files"
node scripts/build_runtime.js --check   # exit 1 when stale (run before tests / after editing worker/lib)
```

### Run the control plane against the emulator

`scripts/instabox-mock.js` is a dependency-free emulator of the InstaBox and GitHub API subsets the control plane uses. Its "machines" exec commands **on your machine** under a virtual `/data` directory, so the real bootstrap, preflight and render pipeline run end to end.

```bash
# 1) emulator on 127.0.0.1:8790 (data under test/out/mock; node_modules auto-linked from worker/node_modules)
npm run mock -- --boot-ms 1000 --keep-data
#    flags: --port 8790  --data DIR  --key KEY  --gh-token TOKEN  --latency-ms N  --fail-rate 0..1
#           --idle-seconds N  --quiet  --node-modules DIR  --snapshot NAME  --env K=V  --public-url URL
#    knobs:  POST /__mock/config {"latencyMs":0,"failRate":0.3,"bootMs":1000,"idleSeconds":0,"env":{"RK_CHROME":"/nonexistent"}}
#            GET /__mock/state   POST /__mock/reset        (InstaBox API key required)

# 2) control plane (cwd edge/) with the emulator bound through --var — no .dev.vars needed
cd edge && WRANGLER_SEND_METRICS=false npx wrangler dev --local --port 8787 \
  --var INSTABOX_API_BASE:http://127.0.0.1:8790/v1 --var GITHUB_API_BASE:http://127.0.0.1:8790/gh \
  --var INSTABOX_API_KEY:mock --var GH_PAT:mock --var GITHUB_REPO:fafa433224/renderkit \
  --var SNAPSHOT_ID:renderkit-v1 --var GALLERY_BASE_URL:https://fafa433224.github.io/renderkit/
```

Local binaries for the emulated machine come from the emulator's `RK_MOCK_ENV` (JSON) or `--env` flags — the same overrides the runtime reads:

| Variable | Purpose |
| --- | --- |
| `RK_CHROME` | Chrome/Chromium executable (default: `google-chrome` / `chromium` on `PATH`) |
| `RK_SCLANG`, `RK_SCSYNTH` | SuperCollider binaries (default: `/usr/local/bin` or `/usr/bin`) |
| `RK_SC_PLUGIN_PATH` | `:`-separated plugin dirs (MiBraids/MiPlaits/MiRings/MiElements, Greyhole, JPverb…) |
| `RK_FFMPEG`, `RK_FFPROBE` | ffmpeg binaries |
| `LD_LIBRARY_PATH`, `QT_QPA_PLATFORM=offscreen`, `QT_PLUGIN_PATH`, `QT_CONF_PATH` | only for a rootless SuperCollider install that is not on the default library path |

Example with a rootless SC install:

```bash
RK_MOCK_ENV='{"RK_CHROME":"/usr/bin/chromium","RK_SCLANG":"/opt/sc/usr/bin/sclang","RK_SCSYNTH":"/opt/sc/usr/bin/scsynth","LD_LIBRARY_PATH":"/opt/sc/usr/lib/x86_64-linux-gnu","QT_QPA_PLATFORM":"offscreen"}' \
  node scripts/instabox-mock.js
```

### Tests

```bash
npm run lint                              # tsc --noEmit (whole project incl. edge/ and server.ts)
node scripts/build_runtime.js && node --test "test/unit/*.test.js"   # unit + contract tests (validate, MCP, mock ↔ real clients, catalogs, tar, server.ts)
node scripts/build_runtime.js && node --test "test/e2e/*.e2e.js"     # end to end: wrangler dev --local + emulator + a real render
```

The E2E harness (`test/e2e/render.e2e.js`) is self-contained: it checks prerequisites (fails fast with the command to run), rebuilds a stale bundle, starts the emulator and `wrangler dev --local` on free ports, then renders a tiny clip, a two-chapter film, exercises failure paths (runtime crash → `render_failed` with the log, InstaBox outage → transient retries), retry, cancel and the MCP tools. Knobs: `RK_E2E_SKIP_RENDER=1` (control plane + MCP only), `RK_E2E_SKIP_FAULTS=1`, `RK_E2E_JOB_TIMEOUT_MS`, `RK_E2E_FILM_TIMEOUT_MS`, `RK_E2E_WORKER_PORT`/`RK_E2E_MOCK_PORT`, `RK_E2E_EDGE_DIR` (run a copy of `edge/`). Logs and artifacts land in `test/out/e2e/` (gitignored).

### Serve the Studio build locally

```bash
npm run dev        # node server.ts (also: npm start) — or: npx tsx server.ts
```

`server.ts` serves `dist/` with `index.html` as the SPA fallback (hashed `/assets/` immutable, everything else `no-cache`) and streams the Worker's API paths — `/api/*`, `/render`, `/render/*`, `/jobs/*`, `/status/*`, `/films/*`, `/mcp*`, `/health*`, `/llms*.txt`, `/openapi.json`, `/.well-known/*`, `/estimate` — to `RENDERKIT_API` (default: the public deployment) with the `Host` header rewritten. Bodies are never buffered, so `?wait=` long-polls, binary downloads and the MCP SSE stream pass through. `PORT` defaults to 9000.

```bash
PORT=9000 RENDERKIT_API=http://127.0.0.1:8787 npm run dev      # Studio + your local control plane
```

For UI work without any backend, `npm run dev:studio` runs Vite against `scripts/studio-mock-api.mjs` (fixture API built from the real catalogs and validator).

### Other scripts

| Script | Purpose |
| --- | --- |
| `npm run build` | Vite build of the Studio into `dist/` |
| `npm run deploy` | `build` + `build:runtime` + `wrangler deploy` (secrets must already be set with `wrangler secret put`) |
| `npm run build:docs` | Regenerates `docs/llms.txt` and `docs/llms-full.txt` from `edge/lib/manual.js` |
| `scripts/install_snapshot.sh` | One-time installer for the `renderkit-v1` machine image: Chrome (headless, CPU Vulkan), ffmpeg, SuperCollider + sc3-plugins, Kokoro ONNX models under `/data/`, Node/Playwright deps |
| `scripts/create_snapshot.sh` | Turns an installed machine into the `renderkit-v1` InstaBox snapshot the control plane boots |

## API summary

| Method & path | Purpose |
| --- | --- |
| `GET /health` (`/healthz`, `/api/health`) | service status, runtime info, queue, budget, links |
| `GET /api/capabilities` | live catalogs (scenes, params, SFX, music styles, voices, fonts, palettes, quality, limits, queue) |
| `POST /estimate` (`/api/estimate`) | validate a spec without submitting → `{ valid, warnings, estimate, normalizedSpec }` |
| `POST /render[?wait=0..55]` (`/api/render`) | submit a render → 202 job, `Location: /status/{id}` |
| `GET /status/{id}[?wait=0..55]` (`/api/status/{id}`, `/jobs/{id}`) | job state + progress + result (long-poll) |
| `DELETE /status/{id}` · `POST /jobs/{id}/retry` | cancel · retry a failed/timed-out job |
| `GET /api/jobs?limit=20[&state=done]` | recent jobs |
| `POST /api/films[?wait]` (`/films`) · `GET /films/{id}` · `GET /api/films` | films: submit · status + chapters · list |
| `GET /api/gallery` (`/api/gallery/videos`) | published videos + films (reads the manifests) |
| `POST /mcp` (`/api/mcp`), `GET /mcp` (SSE progress for a session), `DELETE /mcp`, `GET /mcp.json` | MCP server + discovery |
| `GET /llms.txt` · `/llms-full.txt` · `/openapi.json` · `/.well-known/oauth-protected-resource` | manual, OpenAPI, discovery |

Idempotency: send `Idempotency-Key` on `POST /render` / `POST /mcp` to get the same job back on a retry (`replay: true`). Jobs submitted over MCP with a session get progress events on `GET /mcp` (SSE) for that `Mcp-Session-Id`.

## Limits

| Limit | Default (`wrangler.toml [vars]`) |
| --- | --- |
| Machine time per job | `MAX_JOB_MINUTES` 45 (the estimator caps duration per resolution/fps/scene before submit) |
| Clip length · film length | `MAX_CLIP_SECONDS` 120 · `MAX_FILM_SECONDS` 1200 |
| Daily machine budget · queue | `DAILY_MACHINE_MINUTES` 150 · 12 clips / 24 film segments |
| Per client | `JOBS_PER_HOUR_PER_IP` 10 · `JOBS_PER_DAY_PER_IP` 40 |
| Resolution · fps · segments | 320–1920 (even) per side · 24/25/30/50/60 · ≤ 24 film segments |
| Text sizes | title 120 · concept 300 · html 200 KB · js 128 KB · css 64 KB · shader 48 KB · body 384 KB |
| Publication | release tag `RELEASE_TAG` `videos-v2`; manifests `docs/videos.json` (600 entries) and `docs/films.json` (200 entries) |

Secrets (`wrangler secret put`): `INSTABOX_API_KEY`, `GH_PAT`, `GITHUB_REPO`, `SNAPSHOT_ID`, `GALLERY_BASE_URL` (optional `RK_ADMIN_KEY`). Locally, `wrangler dev` also accepts them as `--var NAME:value` or in `edge/.dev.vars` (gitignored).

## Project layout

```
edge/                 Cloudflare Worker control plane
  worker.js           HTTP routing: REST, MCP, static assets, health
  queue.js            RenderKitQueue Durable Object: jobs, films, budget, alarms, provisioning
  lib/
    validate.js       spec + film validation, estimation (single source of truth for 4xx codes)
    tools.js          MCP tool implementations (what REST/MCP clients call)
    mcp.js            JSON-RPC 2.0 / Streamable HTTP transport
    instabox.js       InstaBox client (machines, exec, files, leases, snapshots)
    github.js         GitHub client (release assets, Contents API manifests)
    manual.js         /llms.txt generator   openapi.js  config.js  tar.js  util.js
  wrangler.toml       bindings, DO migration, vars, cron trigger
  runtime-bundle.js   GENERATED (gitignored) by scripts/build_runtime.js
worker/               Render runtime (uploaded to each machine)
  run.sh              entrypoint: preflight | render | stitch
  lib/                pipeline.js renderer.js audio_engine.js stitch.js post.js preflight.js
                      scenes.js kit.js music.js sfx.js tts_kokoro.js captions.js tools.js
                      scene_index.js sfx_catalog.js music_styles.js palettes.js  (+ .scd SynthDefs)
  fonts/              fonts embedded in the runtime bundle
src/                  Studio SPA (React + Vite)      public/  fonts shared by Studio and runtime
scripts/              build_runtime.js  instabox-mock.js  build_docs.js  studio-mock-api.mjs
                      install_snapshot.sh  create_snapshot.sh  screenshot-studio.py
test/unit/            node --test suites (pure modules + mock ↔ client contracts)
test/e2e/             end-to-end suite (wrangler dev --local + emulator + real render)
docs/                 GitHub Pages gallery + the published manual and manifests
server.ts             local server: dist/ + streaming proxy to a control plane
```

## License

[MIT](LICENSE) © RenderKit contributors
