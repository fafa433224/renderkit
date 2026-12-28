/**
 * RenderKit v2 — SFX / instrument catalog (single source of truth).
 * Imported by the control plane (validation, tool schemas, manual) and by the
 * render runtime (score compiler). Every `synth` below is a SynthDef in
 * worker/lib/synth_library.scd; `requires: "mi-*"` marks optional mi-UGens
 * (availability is detected at render time and documented in get_capabilities).
 *
 * Common event parameters (apply to every type unless noted):
 *   time  start time in seconds        amp    0..1.5 gain (default per type)
 *   dur   length in seconds (default per type)   pan  -1..1 stereo position
 *   freq  pitch in Hz or base frequency (default per type)
 */
export const SFX_GROUPS = {
  impact: "Impacts & drums",
  whoosh: "Whooshes, risers & sweeps",
  ui: "UI clicks, foley & everyday objects",
  scifi: "Sci-fi & technology",
  nature: "Nature & weather",
  texture: "Ambience & textures",
  instrument: "Musical instruments & synths",
};

/** @type {Record<string,{synth:string,group:string,desc:string,dur:number,freq?:number,amp:number,params?:Record<string,string>}>} */
export const SFX_CATALOG = {
  // ---- impacts & drums
  impact: { synth: "rk_boom", group: "impact", desc: "Cinematic sub impact: pitch-swept sine body + noise crack. Great as a t=0 transient.", dur: 0.9, freq: 55, amp: 0.9, params: { decay: "decay multiplier 0.3..3", brightness: "noise crack 0..1" } },
  boom: { synth: "rk_boom", group: "impact", desc: "Long low rumbling boom, softer crack.", dur: 1.8, freq: 42, amp: 0.9, params: { decay: "decay multiplier 0.3..3", brightness: "noise crack 0..1" } },
  sub_drop: { synth: "rk_boom", group: "impact", desc: "808-style pitch drop (short crack, long tail).", dur: 1.4, freq: 70, amp: 0.9, params: { drop: "pitch drop ratio 0.25..1", decay: "decay multiplier 0.3..3" } },
  hit: { synth: "rk_hit", group: "impact", desc: "Trailer-style braam: detuned saw cluster + sub, with noise crack.", dur: 1.6, freq: 55, amp: 0.85, params: { detune: "0..0.05", growl: "0..1" } },
  kick: { synth: "rk_kick", group: "impact", desc: "Punchy electronic kick with click.", dur: 0.38, freq: 52, amp: 0.95, params: { punch: "0..1 click/attack amount" } },
  kick_808: { synth: "rk_kick", group: "impact", desc: "Long ringing 808 kick (bass note length).", dur: 1.2, freq: 45, amp: 0.95, params: { punch: "0..1" } },
  snare: { synth: "rk_snare", group: "impact", desc: "Noise + tone snare.", dur: 0.22, freq: 185, amp: 0.7, params: { tone: "0..1 body tone" } },
  clap: { synth: "rk_clap", group: "impact", desc: "Multi-burst hand clap.", dur: 0.24, freq: 1400, amp: 0.65, params: { bursts: "1..6" } },
  rim: { synth: "rk_rim", group: "impact", desc: "Rimshot tick.", dur: 0.08, freq: 1700, amp: 0.5 },
  hat: { synth: "rk_hat", group: "impact", desc: "Closed hi-hat.", dur: 0.06, freq: 8000, amp: 0.35 },
  hat_open: { synth: "rk_hat", group: "impact", desc: "Open hi-hat.", dur: 0.28, freq: 7200, amp: 0.35 },
  shaker: { synth: "rk_shaker", group: "impact", desc: "Soft shaker stroke.", dur: 0.09, freq: 5000, amp: 0.3, params: { accent: "0..1" } },
  perc: { synth: "rk_perc", group: "impact", desc: "Tuned hand-drum (conga / bongo) tone.", dur: 0.22, freq: 220, amp: 0.55 },
  tom: { synth: "rk_perc", group: "impact", desc: "Falling-pitch tom.", dur: 0.45, freq: 120, amp: 0.7, params: { drop: "pitch drop 0.3..1" } },
  crash: { synth: "rk_crash", group: "impact", desc: "Crash / cymbal splash with long decay.", dur: 1.8, freq: 6000, amp: 0.45, params: { decay: "decay multiplier 0.3..3" } },
  stomp: { synth: "rk_boom", group: "impact", desc: "Footstep / stomp thud (low, dry).", dur: 0.3, freq: 80, amp: 0.7, params: { brightness: "0..1", decay: "0.3..3" } },
  punch: { synth: "rk_boom", group: "impact", desc: "Short thump (body hit).", dur: 0.16, freq: 95, amp: 0.6, params: { brightness: "0..1" } },
  heartbeat: { synth: "rk_heartbeat", group: "impact", desc: "Lub-dub heartbeat (one cycle).", dur: 0.9, freq: 55, amp: 0.6 },

  // ---- whooshes, risers & sweeps (noise-based)
  whoosh: { synth: "rk_noise_sweep", group: "whoosh", desc: "Band-passed noise sweeping upward.", dur: 0.7, freq: 300, amp: 0.55, params: { to: "end frequency Hz (default 2400)", q: "bandwidth 0.05..2", shape: "up|down|updown" } },
  swish: { synth: "rk_noise_sweep", group: "whoosh", desc: "Fast airy swish.", dur: 0.25, freq: 900, amp: 0.4, params: { to: "end frequency Hz" } },
  riser_noise: { synth: "rk_noise_sweep", group: "whoosh", desc: "White-noise riser with accelerating tremolo.", dur: 2.0, freq: 400, amp: 0.5, params: { to: "end frequency Hz (default 9000)", rate: "tremolo end rate 2..40" } },
  downlifter: { synth: "rk_noise_sweep", group: "whoosh", desc: "Falling sweep (after a drop).", dur: 1.0, freq: 3000, amp: 0.45, params: { to: "end frequency Hz (default 120)" } },
  reverse_cymbal: { synth: "rk_noise_sweep", group: "whoosh", desc: "Reversed cymbal swell into the hit.", dur: 1.4, freq: 5000, amp: 0.4, params: { to: "end frequency Hz" } },
  zoom_in: { synth: "rk_noise_sweep", group: "whoosh", desc: "Short rising zoom.", dur: 0.4, freq: 200, amp: 0.45, params: { to: "Hz (default 4000)" } },
  zoom_out: { synth: "rk_noise_sweep", group: "whoosh", desc: "Short falling zoom.", dur: 0.4, freq: 4000, amp: 0.45, params: { to: "Hz (default 200)" } },
  riser: { synth: "rk_tonal_riser", group: "whoosh", desc: "Tonal riser (saw + sine pitch sweep).", dur: 2.0, freq: 90, amp: 0.5, params: { to: "end frequency Hz (default 8x)", drive: "0..1" } },
  warp: { synth: "rk_tonal_riser", group: "whoosh", desc: "Sci-fi warp: rising tone with vibrato.", dur: 1.2, freq: 120, amp: 0.5, params: { to: "Hz", vibrato: "0..1" } },

  // ---- UI, clicks & foley
  ui_blip: { synth: "rk_laser", group: "ui", desc: "Soft UI blip (short sine).", dur: 0.12, freq: 1040, amp: 0.4, params: { drop: "pitch glide 0..1" } },
  ui_click: { synth: "rk_click", group: "ui", desc: "Tight UI click.", dur: 0.03, freq: 2600, amp: 0.4, params: { tone: "0..1" } },
  ui_pop: { synth: "rk_pop", group: "ui", desc: "Bubbly pop.", dur: 0.12, freq: 600, amp: 0.5, params: { rise: "pitch rise 0..1" } },
  ui_switch: { synth: "rk_click", group: "ui", desc: "Switch flick (two clicks).", dur: 0.09, freq: 1800, amp: 0.45, params: { tone: "0..1" } },
  ui_confirm: { synth: "rk_ui_chord", group: "ui", desc: "Two-note positive ding (confirmation / success).", dur: 0.4, freq: 880, amp: 0.4 },
  notification: { synth: "rk_ui_chord", group: "ui", desc: "Ding-dong notification.", dur: 0.5, freq: 1174, amp: 0.4, params: { interval: "semitones of 2nd note (default -5)" } },
  ui_error: { synth: "rk_ui_chord", group: "ui", desc: "Low error buzz (two notes).", dur: 0.35, freq: 220, amp: 0.4, params: { square: "0..1", interval: "semitones (default 1)" } },
  beep: { synth: "rk_laser", group: "ui", desc: "Flat beep.", dur: 0.15, freq: 1000, amp: 0.35 },
  typing: { synth: "rk_tick_burst", group: "ui", desc: "Keyboard typing burst over dur.", dur: 0.8, freq: 2400, amp: 0.35, params: { rate: "ticks per second (default 18)" } },
  key_tick: { synth: "rk_click", group: "ui", desc: "Single key tick.", dur: 0.03, freq: 3200, amp: 0.35, params: { tone: "0..1" } },
  camera_shutter: { synth: "rk_click", group: "ui", desc: "Camera shutter (double click).", dur: 0.08, freq: 1500, amp: 0.5, params: { tone: "0..1" } },
  coin: { synth: "rk_laser", group: "ui", desc: "Coin pickup (two quick notes).", dur: 0.3, freq: 1320, amp: 0.4, params: { rise: "semitone jump of 2nd note (default 7)" } },
  pop: { synth: "rk_pop", group: "ui", desc: "Balloon pop.", dur: 0.1, freq: 350, amp: 0.6, params: { rise: "0..1" } },
  bubble: { synth: "rk_laser", group: "ui", desc: "Sine gliss up (bubble / bloop).", dur: 0.16, freq: 300, amp: 0.45, params: { drop: "0..1 (0 = rising)" } },
  water_drop: { synth: "rk_laser", group: "ui", desc: "Water drop.", dur: 0.18, freq: 1400, amp: 0.4, params: { drop: "0..1" } },
  snap: { synth: "rk_click", group: "ui", desc: "Finger snap.", dur: 0.05, freq: 2200, amp: 0.45, params: { tone: "0..1" } },
  paper: { synth: "rk_noise_sweep", group: "ui", desc: "Paper rustle.", dur: 0.3, freq: 3200, amp: 0.3, params: { to: "Hz", q: "0.3..3" } },
  cash: { synth: "rk_ui_chord", group: "ui", desc: "Cash register cha-ching.", dur: 0.5, freq: 1568, amp: 0.4, params: { interval: "semitones (default 4)" } },
  ratchet: { synth: "rk_tick_burst", group: "ui", desc: "Mechanical ratchet clicks over dur.", dur: 0.6, freq: 900, amp: 0.4, params: { rate: "clicks per second (default 12)" } },
  servo: { synth: "rk_servo", group: "ui", desc: "Servo motor movement.", dur: 0.5, freq: 90, amp: 0.35, params: { speed: "0..1" } },
  scanner_beep: { synth: "rk_laser", group: "ui", desc: "Scanner beep.", dur: 0.18, freq: 1800, amp: 0.4 },

  // ---- sci-fi & technology
  laser: { synth: "rk_laser", group: "scifi", desc: "Laser zap (falling pitch).", dur: 0.22, freq: 1800, amp: 0.5, params: { drop: "0..1", square: "0..1" } },
  zap: { synth: "rk_laser", group: "scifi", desc: "Electric zap (noisy, FM).", dur: 0.18, freq: 700, amp: 0.5, params: { fm: "0..1", drop: "0..1" } },
  drone: { synth: "rk_drone", group: "scifi", desc: "Evolving low drone (dur seconds).", dur: 4.0, freq: 55, amp: 0.45, params: { motion: "0..1" } },
  pulse: { synth: "rk_pulse", group: "scifi", desc: "Rhythmic tonal pulses.", dur: 1.0, freq: 220, amp: 0.45, params: { rate: "pulses per second (default 6)" } },
  beacon: { synth: "rk_laser", group: "scifi", desc: "Sonar ping with long reverb tail.", dur: 0.9, freq: 880, amp: 0.5, params: { verb: "0..1" } },
  hyperspace: { synth: "rk_tonal_riser", group: "scifi", desc: "Hyperspace leap (accelerating tone).", dur: 1.6, freq: 80, amp: 0.6, params: { to: "Hz", drive: "0..1" } },
  forcefield: { synth: "rk_forcefield", group: "scifi", desc: "Shimmering force field hum.", dur: 2.0, freq: 110, amp: 0.4, params: { shimmer: "0..1" } },
  power_down: { synth: "rk_tonal_riser", group: "scifi", desc: "Power-down (falling tone).", dur: 0.9, freq: 400, amp: 0.5, params: { to: "Hz (default 40)" } },
  power_up: { synth: "rk_tonal_riser", group: "scifi", desc: "Power-up (rising tone).", dur: 0.9, freq: 60, amp: 0.5, params: {to: "Hz (default 700)" } },
  glitch: { synth: "rk_glitch", group: "scifi", desc: "Digital glitch burst.", dur: 0.2, freq: 320, amp: 0.45, params: { rate: "0..1" } },

  // ---- nature & weather
  wind: { synth: "rk_wind", group: "nature", desc: "Wind bed with slow gusts.", dur: 4.0, freq: 400, amp: 0.4, params: { gust: "0..1" } },
  rain: { synth: "rk_rain", group: "nature", desc: "Rain bed.", dur: 4.0, freq: 4000, amp: 0.35, params: { density: "0..1" } },
  waves: { synth: "rk_waves", group: "nature", desc: "Ocean waves swelling.", dur: 5.0, freq: 300, amp: 0.45, params: { rate: "0..1" } },
  thunder: { synth: "rk_thunder", group: "nature", desc: "Thunder rumble with crack.", dur: 2.5, freq: 60, amp: 0.8, params: { crack: "0..1" } },
  fire: { synth: "rk_rain", group: "nature", desc: "Fire crackle bed.", dur: 4.0, freq: 900, amp: 0.35, params: { density: "0..1" } },
  birds: { synth: "rk_birds", group: "nature", desc: "Bird chirps.", dur: 2.0, freq: 2800, amp: 0.3, params: { rate: "chirps per second (default 1.5)" } },
  stream: { synth: "rk_rain", group: "nature", desc: "Babbling stream.", dur: 4.0, freq: 1200, amp: 0.35, params: { density: "0..1" } },
  leaves: { synth: "rk_wind", group: "nature", desc: "Leaves rustle.", dur: 2.0, freq: 2500, amp: 0.25, params: { gust: "0..1" } },

  // ---- ambience & textures
  vinyl: { synth: "rk_vinyl", group: "texture", desc: "Vinyl crackle bed.", dur: 5.0, freq: 3000, amp: 0.25, params: { density: "0..1" } },
  static: { synth: "rk_noise_bed", group: "texture", desc: "Radio static bed.", dur: 3.0, freq: 2000, amp: 0.3 },
  hum: { synth: "rk_noise_bed", group: "texture", desc: "Electrical hum bed.", dur: 3.0, freq: 50, amp: 0.3 },
  room_tone: { synth: "rk_noise_bed", group: "texture", desc: "Soft pink room tone.", dur: 3.0, freq: 600, amp: 0.2 },
  crowd: { synth: "rk_noise_bed", group: "texture", desc: "Murmuring crowd bed.", dur: 4.0, freq: 500, amp: 0.3, params: { density: "0..1" } },
  traffic: { synth: "rk_noise_bed", group: "texture", desc: "Distant traffic rumble bed.", dur: 4.0, freq: 120, amp: 0.3 },

  // ---- instruments / musical one-shots
  bass_note: { synth: "rk_bass_sub", group: "instrument", desc: "Sub bass note.", dur: 0.6, freq: 48, amp: 0.6 },
  reese: { synth: "rk_bass_reese", group: "instrument", desc: "Detuned reese bass note.", dur: 0.8, freq: 55, amp: 0.45, params: { detune: "0..0.05", cutoff: "Hz (default 700)" } },
  acid: { synth: "rk_bass_acid", group: "instrument", desc: "303-style acid bass note.", dur: 0.25, freq: 55, amp: 0.5, params: { resonance: "0..1", cutoff: "Hz (default 900)", accent: "0..1" } },
  pluck: { synth: "rk_pluck", group: "instrument", desc: "Karplus-Strong string pluck.", dur: 0.9, freq: 220, amp: 0.5, params: { damp: "0..1", bright: "0..1" } },
  bell: { synth: "rk_bell", group: "instrument", desc: "FM bell with inharmonic partials.", dur: 1.8, freq: 440, amp: 0.45, params: { index: "0..8" } },
  fm_epiano: { synth: "rk_epiano", group: "instrument", desc: "FM electric piano note.", dur: 1.4, freq: 329.6, amp: 0.5, params: { bell: "0..1" } },
  piano: { synth: "rk_piano", group: "instrument", desc: "Sampled-model piano (MdaPiano).", dur: 1.8, freq: 261.6, amp: 0.5, params: { vel: "0..1" } },
  marimba: { synth: "rk_marimba", group: "instrument", desc: "Marimba / mallet tone.", dur: 0.6, freq: 392, amp: 0.5 },
  organ: { synth: "rk_organ", group: "instrument", desc: "Drawbar organ note.", dur: 1.0, freq: 261.6, amp: 0.4, params: { bright: "0..1" } },
  strings: { synth: "rk_strings", group: "instrument", desc: "String ensemble note (slow attack).", dur: 1.8, freq: 220, amp: 0.4, params: { vibrato: "0..1" } },
  choir: { synth: "rk_choir", group: "instrument", desc: "Choir-like vocal pad (MiPlaits).", dur: 2.0, freq: 220, amp: 0.4, requires: "mi-plaits" },
  glass: { synth: "rk_glass", group: "instrument", desc: "Glassy modal resonance (MiRings).", dur: 1.6, freq: 440, amp: 0.5, params: { bright: "0..1", damp: "0..1" }, requires: "mi-rings" },
  gong: { synth: "rk_gong", group: "instrument", desc: "Gong / bowl strike (MiElements).", dur: 2.4, freq: 196, amp: 0.5, requires: "mi-elements" },
  supersaw: { synth: "rk_supersaw", group: "instrument", desc: "Wide supersaw lead note.", dur: 0.8, freq: 220, amp: 0.4, params: { detune: "0..0.03", cutoff: "Hz (default 3200)" } },
  pad: { synth: "rk_pad_warm", group: "instrument", desc: "Warm analog pad note.", dur: 3.0, freq: 220, amp: 0.4, params: { cutoff: "Hz (default 1400)", attack: "seconds (default 0.3)" } },
  shimmer: { synth: "rk_pad_shimmer", group: "instrument", desc: "Shimmering granular pad (MiPlaits).", dur: 3.0, freq: 220, amp: 0.35, requires: "mi-plaits" },
  flute: { synth: "rk_flute", group: "instrument", desc: "Breathy flute tone.", dur: 1.0, freq: 587, amp: 0.4 },
};

export const SFX_TYPES = Object.keys(SFX_CATALOG);
export const SFX_TYPE_SET = new Set(SFX_TYPES);

/** Legacy v1 timeline names → v2 types. */
export const LEGACY_TIMELINE_MAP = {
  impact: "impact", kick: "kick", snare: "snare", hat: "hat", whoosh: "whoosh", riser: "riser",
  ui_blip: "ui_blip", glitch: "glitch", sub_bass: "bass_note", reese: "reese", piano: "piano",
  string_pluck: "pluck", fm_bell: "bell", pad: "pad", granular: "shimmer", elements: "gong",
  spectral_pad: "shimmer", pad: "pad",
};

export function describeSfx() {
  const out = [];
  for (const [type, c] of Object.entries(SFX_CATALOG)) {
    const p = c.params ? `, extra: ${Object.entries(c.params).map(([k, v]) => `${k} (${v})`).join("; ")}` : "";
    out.push(`${type.padEnd(15)} dur ${c.dur}s, freq ${c.freq ?? "-"}Hz${c.requires ? `, needs ${c.requires}` : ""} — ${c.desc}${p}`);
  }
  return out.join("\n");
}
