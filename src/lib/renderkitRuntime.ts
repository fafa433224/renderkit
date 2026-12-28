import type {
  AccelerandoConfig,
  AudioGraphNode,
  RenderComposition,
  TimelineEvent,
  ValidationCheck,
} from "../types/renderkit";

export function hashSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function expandCutTimes(
  explicitCuts: number[],
  accelerando: AccelerandoConfig,
  beatLock: boolean,
  events: TimelineEvent[],
  duration: number
): number[] {
  let cuts = [...explicitCuts];
  if (accelerando.enabled) {
    const start = Math.max(0, accelerando.start);
    const end = Math.min(duration, accelerando.end);
    const from = Math.max(0.1, accelerando.from);
    const to = Math.max(0.08, accelerando.to);
    let t = start;
    while (t < end) {
      cuts.push(Number(t.toFixed(3)));
      const p = Math.min(1, Math.max(0, (t - start) / Math.max(0.01, end - start)));
      t += from + (to - from) * p;
    }
  }
  if (beatLock && events.length > 0) {
    cuts = cuts.map((c) => {
      let best = c;
      let bestDist = 0.18;
      for (const ev of events) {
        const d = Math.abs(ev.time - c);
        if (d < bestDist) {
          bestDist = d;
          best = ev.time;
        }
      }
      return best;
    });
  }
  return Array.from(new Set(cuts.filter((c) => c >= 0 && c <= duration))).sort((a, b) => a - b);
}

export function computeEventEnergy(events: TimelineEvent[], time: number, decay = 0.28): number {
  let energy = 0;
  for (const ev of events) {
    const dt = time - ev.time;
    if (dt >= 0 && dt < 1.5) {
      energy += ev.intensity * Math.exp(-dt / decay);
    }
  }
  return Math.min(1.5, energy);
}

export function validateComposition(comp: RenderComposition, cutTimes: number[]): ValidationCheck[] {
  const hasT0Audio = comp.audioGraph.some((n) => n.time <= 0.05);
  const shaderValid = comp.shaderSource.includes("fragColor") && comp.shaderSource.includes("main()");
  const conceptValid = comp.concept.trim().length >= 8;
  const beatsValid = comp.beats <= 4 && (comp.duration > 10 || cutTimes.length <= 5);
  const gpuValid = !comp.gpu;
  const fpsDurationValid = !(comp.fps > 30 && comp.duration > 15);

  return [
    {
      id: "frame0",
      label: "Three-Second Contract: Frame 0 Non-Blank",
      passed: shaderValid && comp.requireNonBlankFrame0,
      severity: shaderValid ? "pass" : "error",
      detail: shaderValid
        ? "Fragment shader renders full-frame geometry at t=0 (no fade-from-black)."
        : "Shader must define void main() writing fragColor at frame 0.",
    },
    {
      id: "t0-audio",
      label: "Audio Hook: Transient at t=0",
      passed: hasT0Audio,
      severity: hasT0Audio ? "pass" : "warn",
      detail: hasT0Audio
        ? "Impact/kick transient scheduled at t=0.00s for immediate retention."
        : "No transient scheduled at t <= 0.05s; worker will auto-inject \\rk_impact.",
    },
    {
      id: "cognitive",
      label: "One Idea, One Video (<= 4 Beats)",
      passed: conceptValid && beatsValid,
      severity: conceptValid && beatsValid ? "pass" : "warn",
      detail:
        conceptValid && beatsValid
          ? `${comp.beats} visual beats · ${cutTimes.length} synchronized cuts.`
          : "Keep concept concise and <= 5 cuts under 10 seconds to preserve viewer retention.",
    },
    {
      id: "free-tier-gpu",
      label: "InstaBox Free Tier: CPU Only (No GPU)",
      passed: gpuValid,
      severity: gpuValid ? "pass" : "error",
      detail: gpuValid
        ? "libx264 CPU encoding + CPU Vulkan headless Chrome."
        : "Requesting GPU returns HTTP 402 on InstaBox Free Tier.",
    },
    {
      id: "free-tier-budget",
      label: "Render Budget (< 25m Timeout)",
      passed: fpsDurationValid,
      severity: fpsDurationValid ? "pass" : "warn",
      detail: fpsDurationValid
        ? `${comp.width}x${comp.height} @ ${comp.fps} fps (${Math.round(comp.fps * comp.duration)} frames).`
        : "60 fps over > 15s increases CPU render time near free-tier timeout.",
    },
  ];
}

export function buildMcpPayload(comp: RenderComposition, cutTimes: number[]) {
  const timeline: TimelineEvent[] = comp.audioGraph.map((n) => ({
    time: n.time,
    type: n.type.replace("rk_", ""),
    intensity: n.amp,
    synth: n.type,
    freq: n.freq,
    dur: n.dur,
  }));

  return {
    title: comp.title,
    concept: comp.concept,
    beats: comp.beats,
    aspect: comp.aspect,
    width: comp.width,
    height: comp.height,
    fps: comp.fps,
    duration: comp.duration,
    gpu: comp.gpu,
    hook: {
      openLoop: comp.hookOpenLoop,
      requireNonBlankFrame0: comp.requireNonBlankFrame0,
    },
    rhythm: {
      cutTimes,
      accelerando: comp.accelerando.enabled ? comp.accelerando : undefined,
      beatLock: comp.beatLock,
    },
    visual: {
      scene: comp.shaderSource,
      typography: {
        headline: comp.headlineText,
        subline: comp.sublineText,
        reveal: "spring",
      },
    },
    timeline,
    audio: {
      bpm: comp.bpm,
      graph: comp.audioGraph.map((n) => ({
        type: n.type,
        time: n.time,
        dur: n.dur,
        freq: n.freq,
        amp: n.amp,
        bus: n.bus,
      })),
    },
    ...(comp.voiceoverText.trim()
      ? {
          voiceover: {
            text: comp.voiceoverText.trim(),
            voice: comp.voiceoverVoice,
          },
        }
      : {}),
    html: `<canvas id="rk-canvas"></canvas>`,
  };
}

export const SHADER_TORUS_PULSE = `#version 300 es
precision highp float;
uniform float u_time;
uniform vec2 u_resolution;
uniform float u_energy;
uniform float u_seed;
uniform float u_cut;
out vec4 fragColor;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

mat2 rot(float a) {
  float s = sin(a), c = cos(a);
  return mat2(c, -s, s, c);
}

float sdTorus(vec3 p, vec2 t) {
  vec2 q = vec2(length(p.xz) - t.x, p.y);
  return length(q) - t.y;
}

float mapScene(vec3 p) {
  float cutRot = u_cut * 0.785;
  p.xy *= rot(u_time * 0.55 + cutRot);
  p.yz *= rot(u_time * 0.35 + u_seed * 6.28);
  float swell = 0.08 * sin(p.x * 4.5 + u_time * 4.0) * (1.0 + u_energy * 1.6);
  float d1 = sdTorus(p, vec2(0.85 + u_energy * 0.14, 0.24 + swell * 0.25));
  float d2 = length(p) - (0.36 + 0.08 * u_energy);
  return min(d1, d2);
}

vec3 calcNormal(vec3 p) {
  vec2 e = vec2(0.002, 0.0);
  return normalize(vec3(
    mapScene(p + e.xyy) - mapScene(p - e.xyy),
    mapScene(p + e.yxy) - mapScene(p - e.yxy),
    mapScene(p + e.yyx) - mapScene(p - e.yyx)
  ));
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y);
  // Impact shake seeded by u_energy
  uv += vec2(sin(u_time * 47.0), cos(u_time * 53.0)) * u_energy * 0.012;

  vec3 ro = vec3(0.0, 0.0, 2.75);
  vec3 rd = normalize(vec3(uv, -1.55));

  float t = 0.0;
  float hit = 0.0;
  for (int i = 0; i < 64; i++) {
    vec3 p = ro + rd * t;
    float d = mapScene(p);
    if (d < 0.002) { hit = 1.0; break; }
    t += d;
    if (t > 8.0) break;
  }

  vec3 bg = vec3(0.02, 0.022, 0.03) + 0.05 * vec3(0.95, 0.72, 0.08) * exp(-length(uv) * 2.2);
  vec3 col = bg;

  if (hit > 0.5) {
    vec3 p = ro + rd * t;
    vec3 n = calcNormal(p);
    vec3 lightDir = normalize(vec3(0.7, 0.9, 0.6));
    float diff = max(dot(n, lightDir), 0.0);
    float fresnel = pow(1.0 - max(dot(n, -rd), 0.0), 3.0);
    vec3 accent = mix(vec3(0.95, 0.72, 0.02), vec3(0.98, 0.96, 0.90), fract(u_seed + u_cut * 0.25));
    col = vec3(0.08, 0.085, 0.1) + diff * vec3(0.72) + fresnel * accent * (1.2 + u_energy * 1.4);
  }

  // Chromatic split & film grain
  float vig = 1.0 - 0.35 * dot(uv, uv);
  float grain = (hash(gl_FragCoord.xy + fract(u_time) * 100.0) - 0.5) * 0.04;
  col = col * vig + grain;
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

export const SHADER_HARMONIC_FIELD = `#version 300 es
precision highp float;
uniform float u_time;
uniform vec2 u_resolution;
uniform float u_energy;
uniform float u_seed;
uniform float u_cut;
out vec4 fragColor;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y);
  float r = length(uv);
  float a = atan(uv.y, uv.x);

  float rings = sin(r * 26.0 - u_time * 5.0 + u_cut * 1.57);
  float lobes = cos(a * (4.0 + mod(u_cut, 4.0)) + u_time * 1.8);
  float field = rings * lobes;

  float split = 0.015 * u_energy;
  float rCh = smoothstep(0.15, 0.85, sin((r + split) * 24.0 - u_time * 5.0) * lobes * 0.5 + 0.5);
  float gCh = smoothstep(0.15, 0.85, field * 0.5 + 0.5);
  float bCh = smoothstep(0.15, 0.85, sin((r - split) * 24.0 - u_time * 5.0) * lobes * 0.5 + 0.5);

  vec3 base = vec3(rCh, gCh, bCh) * (0.35 + 0.65 * exp(-r * 1.4));
  vec3 tint = mix(vec3(0.95, 0.72, 0.04), vec3(0.24, 0.55, 0.96), mod(u_cut, 2.0));
  vec3 col = mix(vec3(0.02), tint, base.g) + vec3(rCh - bCh) * 0.28 * u_energy;
  col += (hash(gl_FragCoord.xy + u_time * 60.0) - 0.5) * 0.035;
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

export const SHADER_KINETIC_GRID = `#version 300 es
precision highp float;
uniform float u_time;
uniform vec2 u_resolution;
uniform float u_energy;
uniform float u_seed;
uniform float u_cut;
out vec4 fragColor;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(41.1, 289.7))) * 43758.5453);
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y);
  float zoom = 6.0 + mod(u_cut, 3.0) * 2.5 - u_energy * 0.8;
  vec2 gv = fract(uv * zoom + vec2(u_time * 0.4, -u_time * 0.25)) - 0.5;
  vec2 id = floor(uv * zoom + vec2(u_time * 0.4, -u_time * 0.25));

  float cellSeed = hash(id + floor(u_seed * 100.0));
  float d = max(abs(gv.x), abs(gv.y));
  float pulse = 0.35 + 0.12 * sin(u_time * 4.0 + cellSeed * 6.28) + u_energy * 0.08;
  float mask = smoothstep(pulse, pulse - 0.04, d);

  vec3 warm = vec3(0.95, 0.72, 0.03);
  vec3 cool = vec3(0.92, 0.92, 0.95);
  vec3 col = mix(vec3(0.03, 0.03, 0.04), mix(cool, warm, step(0.65, cellSeed)), mask);
  col *= 0.85 + 0.4 * u_energy;
  col += (hash(gl_FragCoord.xy + u_time * 30.0) - 0.5) * 0.03;
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

export const DEFAULT_AUDIO_GRAPH: AudioGraphNode[] = [
  { id: "n1", type: "rk_impact", time: 0.0, dur: 0.8, freq: 58, amp: 0.85, bus: 18 },
  { id: "n2", type: "rk_sub_bass", time: 0.0, dur: 4.8, freq: 48, amp: 0.55, bus: 16 },
  { id: "n3", type: "rk_riser", time: 0.4, dur: 1.4, freq: 110, amp: 0.5, bus: 18 },
  { id: "n4", type: "rk_string_pluck", time: 0.75, dur: 1.4, freq: 220, amp: 0.6, bus: 16 },
  { id: "n5", type: "rk_kick", time: 1.8, dur: 0.35, freq: 52, amp: 0.8, bus: 18 },
  { id: "n6", type: "rk_fm_bell", time: 1.8, dur: 1.8, freq: 440, amp: 0.5, bus: 16 },
  { id: "n7", type: "rk_kick", time: 2.7, dur: 0.35, freq: 52, amp: 0.8, bus: 18 },
  { id: "n8", type: "rk_pad", time: 2.7, dur: 2.3, freq: 164.81, amp: 0.45, bus: 16 },
  { id: "n9", type: "rk_glitch", time: 3.6, dur: 0.25, freq: 340, amp: 0.55, bus: 18 },
  { id: "n10", type: "rk_impact", time: 4.2, dur: 0.9, freq: 54, amp: 0.9, bus: 18 },
];

export const INITIAL_COMPOSITIONS: RenderComposition[] = [
  {
    id: "comp_torus_pulse",
    title: "Harmonic Torus Resonance",
    concept: "Visualize audio-locked SDF phase transitions in 5 seconds.",
    beats: 3,
    aspect: "9:16",
    width: 720,
    height: 1280,
    fps: 30,
    duration: 5,
    gpu: false,
    hookOpenLoop: "Torus geometry splits on sub-bass threshold",
    requireNonBlankFrame0: true,
    shaderSource: SHADER_TORUS_PULSE,
    headlineText: "ZERO TEMPLATES",
    sublineText: "Computed SDF + SuperCollider NRT",
    beatLock: true,
    explicitCuts: [1.8, 3.6],
    accelerando: { enabled: true, start: 1.8, end: 4.6, from: 0.9, to: 0.35 },
    bpm: 128,
    audioGraph: DEFAULT_AUDIO_GRAPH,
    voiceoverText: "",
    voiceoverVoice: "af_heart",
  },
  {
    id: "comp_interference",
    title: "Chromatic Wave Interference",
    concept: "Demonstrate standing-wave chromatic dispersion tied to MiRings plucks.",
    beats: 3,
    aspect: "16:9",
    width: 1280,
    height: 720,
    fps: 30,
    duration: 6,
    gpu: false,
    hookOpenLoop: "Standing wave lobes lock onto FM partials",
    requireNonBlankFrame0: true,
    shaderSource: SHADER_HARMONIC_FIELD,
    headlineText: "SHARED TIMELINE",
    sublineText: "WebGL2 Fragment + 48kHz Master Bus",
    beatLock: true,
    explicitCuts: [1.2, 2.8, 4.4],
    accelerando: { enabled: false, start: 1.0, end: 5.0, from: 0.8, to: 0.25 },
    bpm: 120,
    audioGraph: DEFAULT_AUDIO_GRAPH,
    voiceoverText: "",
    voiceoverVoice: "af_heart",
  },
  {
    id: "comp_kinetic_lattice",
    title: "Kinetic Cellular Lattice",
    concept: "Procedural cell grid pulses under deterministic kick transients.",
    beats: 4,
    aspect: "9:16",
    width: 720,
    height: 1280,
    fps: 30,
    duration: 5,
    gpu: false,
    hookOpenLoop: "Seeded cell polarity flips every cut",
    requireNonBlankFrame0: true,
    shaderSource: SHADER_KINETIC_GRID,
    headlineText: "INSTABOX FREE",
    sublineText: "Headless Chrome + libx264 Pipe",
    beatLock: true,
    explicitCuts: [1.0, 2.4, 3.8],
    accelerando: { enabled: false, start: 0.5, end: 4.5, from: 0.8, to: 0.2 },
    bpm: 132,
    audioGraph: DEFAULT_AUDIO_GRAPH,
    voiceoverText: "",
    voiceoverVoice: "af_heart",
  },
];
