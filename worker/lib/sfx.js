/**
 * RenderKit v2 — SFX compiler. Turns the normalized `spec.audio.sfx` events
 * (see edge/lib/validate.js) into SynthDef events on bus 10, and adds the automatic
 * sound design (t=0 hook, whooshes into cuts) when nothing is specified there.
 *
 *   compileSfx(spec, musicPlan) -> { events, hits }
 */
import { SFX_CATALOG } from "./sfx_catalog.js";

const BUS = 10;
/** Per-type extras that differ from the SynthDef defaults (the catalog documents them). */
const TYPE_DEFAULTS = {
  whoosh: { to: 2400, q: 0.7, shape: 0 }, swish: { to: 2600, q: 0.9, shape: 0 }, riser_noise: { to: 9000, rate: 28, q: 0.6, shape: 2 },
  downlifter: { to: 120, q: 0.8, shape: 0 }, reverse_cymbal: { to: 6000, q: 0.5, shape: 1 }, zoom_in: { to: 4000, q: 1.2, shape: 0 },
  zoom_out: { to: 200, q: 1.2, shape: 0 }, paper: { to: 4200, q: 0.8, shape: 2 },
  riser: { drive: 0.35 }, warp: { to: 900, vibrato: 0.7, drive: 0.5 }, hyperspace: { to: 1400, drive: 0.8 }, power_down: { to: 40, drive: 0.3 }, power_up: { to: 700, drive: 0.4 },
  ui_blip: { drop: 0.2, square: 0, fm: 0 }, beep: { drop: 0, square: 0, fm: 0 }, bubble: { drop: 0, square: 0, fm: 0 }, water_drop: { drop: 0.5, square: 0, fm: 0 },
  laser: { drop: 0.8, square: 0, fm: 0 }, zap: { fm: 0.7, drop: 0.3, square: 0 }, beacon: { verb: 0.8, drop: 0.1, square: 0, fm: 0 },
  ui_error: { square: 0.6, interval: 1 }, cash: { interval: 4 }, notification: { interval: -5 }, ui_confirm: { interval: 4 },
  impact: { decay: 1, brightness: 0.5, drop: 0.62 }, boom: { decay: 2, brightness: 0.25, drop: 0.7 }, sub_drop: { decay: 1.6, brightness: 0.2, drop: 0.3 }, stomp: { decay: 0.5, brightness: 0.4 }, punch: { decay: 0.4, brightness: 0.6 },
  kick_808: { punch: 0.35 }, kick: { punch: 0.6 },
  vinyl: { density: 0.5 }, rain: { density: 0.5 }, fire: { density: 0.9 }, stream: { density: 0.8 },
};
const SHAPE = { up: 0, rise: 0, down: 1, reverse: 1, swell: 1, flat: 2, updown: 2 };
const SCALAR_EXTRA = { rate: { glitch: [2, 40] } };

const num = (v, def, lo = 0, hi = 1) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : def);

/** One catalog event -> { t, def, args, dur, type, amp } */
export function sfxToEvent(e) {
  const type = SFX_CATALOG[e.type] ? e.type : "impact";
  const cat = SFX_CATALOG[type];
  const args = { out: BUS, amp: num(e.amp, cat.amp, 0.001, 1.5), pan: num(e.pan, 0, -1, 1) };
  let dur = num(e.dur, cat.dur, 0.02, 30);
  let freq = num(e.freq, cat.freq ?? 220, 16, 20000);
  const extra = { ...(TYPE_DEFAULTS[type] || {}) };
  for (const k of Object.keys(cat.params || {})) {
    if (e[k] === undefined || e[k] === null) continue;
    if (typeof e[k] === "string" && SHAPE[e[k]] !== undefined) extra.shape = SHAPE[e[k]];
    else if (typeof e[k] === "string") continue;
    else extra[k] = Number(e[k]);
  }
  if (type === "riser" && !(extra.to > 0)) extra.to = freq * 8;
  if (type === "snare") extra.tone = num(extra.tone, 0.55);
  Object.assign(args, extra);
  if (cat.synth === "rk_kick") args.dur = dur;
  return { t: Math.max(0, Math.round(num(e.time, 0, 0, 1e6) * 1000) / 1000), def: cat.synth, args, dur, freq, type, amp: args.amp, group: cat.group };
}

/** All explicit SFX. Multi-shot types (coin, ui_switch, camera_shutter) expand to several notes. */
export function compileSfx(spec, musicPlan) {
  const duration = spec.duration;
  const events = [];
  const hits = [];
  const add = (ev) => {
    if (ev.t >= duration + 0.05) return;
    events.push(ev);
    hits.push({ t: ev.t, kind: ev.type, amp: Math.min(1, ev.amp), group: ev.group });
  };
  for (const raw of spec.audio.sfx) {
    const ev = sfxToEvent(raw);
    switch (ev.type) {
      case "coin": {
        const a = sfxToEvent({ ...raw, type: "ui_blip", dur: 0.12 });
        add(a);
        add(sfxToEvent({ ...raw, type: "ui_blip", time: raw.time + 0.08, freq: (Number(raw.freq) || 1320) * 2 ** (7 / 12), amp: raw.amp ?? 0.4 }));
        break;
      }
      case "ui_switch":
        add(sfxToEvent({ ...raw, type: "ui_click", dur: 0.03 }));
        add(sfxToEvent({ ...raw, type: "ui_click", time: raw.time + 0.07, freq: (Number(raw.freq) || 1800) * 0.8 }));
        break;
      case "camera_shutter":
        add(sfxToEvent({ ...raw, type: "ui_click", dur: 0.025 }));
        add(sfxToEvent({ ...raw, type: "ui_click", time: raw.time + 0.06, freq: (Number(raw.freq) || 1500) * 0.7 }));
        break;
      default:
        add(ev);
    }
  }
  events.sort((a, b) => a.t - b.t);
  hits.sort((a, b) => a.t - b.t);
  return { events, hits };
}

/**
 * Automatic sound design: the t=0 hook when the clip has no audio at all, and whooshes
 * ending on every cut (plus a soft tick right after it) that no explicit SFX already covers.
 * Returns { events, hits } in the same shape as compileSfx.
 */
export function autoSfx(spec, musicPlan = null, explicit = []) {
  const duration = spec.duration;
  const events = [];
  const hits = [];
  const add = (t, type, over = {}, kind = type) => {
    const ev = sfxToEvent({ type, time: t, amp: SFX_CATALOG[type].amp, freq: SFX_CATALOG[type].freq, ...over });
    events.push(ev);
    hits.push({ t: ev.t, kind, amp: Math.min(1, ev.amp), group: SFX_CATALOG[type].group });
  };
  const hasAudio = !!musicPlan || explicit.length > 0 || !!spec.voiceover;
  if (!hasAudio && !spec.audio.mute) {
    add(0, "impact", { amp: 0.9 }, "hit");
    if (duration >= 4) add(Math.min(duration - 1.2, Math.max(0.8, duration - 2.2)), "riser_noise", { amp: 0.25, dur: 1.2 }, "riser");
  }
  if (!hasAudio || spec.audio.mute) return { events, hits };
  const covered = (t) => explicit.some((e) => Math.abs(e.t - t) < 0.25) || (musicPlan?.kicks || []).some((k) => Math.abs(k.t - t) < 0.12);
  const cuts = (spec.rhythm?.cutTimes || []).filter((c) => c > 0.05 && c < duration - 0.05);
  let side = 1;
  for (const c of cuts) {
    if (covered(c)) continue;
    const amp = Math.min(0.5, 0.22 + 0.28 * (spec.scene?.id === "kinetic-type" ? 1 : 0.5));
    if (c >= 0.7) add(c - 0.65, "whoosh", { amp: amp * 0.8, dur: 0.6, pan: 0.3 * side }, "whoosh");
    add(c + 0.02, "ui_click", { amp: 0.16, pan: -0.2 * side }, "tick");
    side = -side;
  }
  return { events, hits };
}
