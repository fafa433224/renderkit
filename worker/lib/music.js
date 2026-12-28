/**
 * RenderKit v2 — procedural music arranger (deterministic).
 * Turns the normalized `spec.audio.music` (see edge/lib/validate.js) into a list of
 * SynthDef events on the music buses (drums 4, bass 6, music 8, sfx 10) plus the
 * control-bus pump automation consumed by worker/lib/audio_engine.js.
 *
 *   arrangeMusic(spec) -> { events, kicks, chords, sections, master, endTime, notes }
 *
 * Everything is derived from seed + time, so the same spec always renders the same take.
 */
import { DRUM_PATTERNS, MODES } from "./music_styles.js";
import { hashSeed, mulberry32 } from "./tools.js";

const BUS = { drums: 4, bass: 6, music: 8, sfx: 10 };
const midiHz = (m) => 440 * 2 ** ((m - 69) / 12);
const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Voice pitch classes around `low..high` ascending (close voicing). */
function voice(pcs, low, high) {
  const out = [];
  let last = low - 1;
  for (let oct = 0; oct < 12 && out.length < pcs.length; oct++) {
    for (const pc of pcs) {
      const m = low + ((pc - low) % 12 + 12) % 12 + oct * 12;
      if (m > last && m <= high) {
        out.push(m);
        last = m;
        if (out.length >= pcs.length) break;
      }
    }
  }
  return out;
}

/** Roman numeral or chord symbol -> { pcs: number[] (absolute, key applied), bass: pc, degree } */
export function parseChord(sym, key, mode) {
  const scale = MODES[mode] || MODES.minor;
  const s = String(sym).trim();
  const isRoman = /^[ivx]/i.test(s) || /^[b#][ivx]/i.test(s);
  const roman = /^(b|#)?([ivx]+)(.*)$/i.exec(s);
  if (isRoman) {
    const numeral = roman[2].toLowerCase();
    const deg = numeral.replace("viii", "8").replace("vii", "7").replace("vi", "6").replace("iv", "4").replace("v", "5").replace("iii", "3").replace("ii", "2").replace("i", "1");
    const d = Number(deg) || 1;
    const accidental = roman[1] === "b" ? -1 : roman[1] === "#" ? 1 : 0;
    const suffix = roman[3].toLowerCase();
    const at = (i) => scale[((d - 1 + i) % 7 + 7) % 7] + Math.floor((d - 1 + i) / 7) * 12;
    const root = at(0) + accidental;
    const forceMinor = numeral !== numeral.toUpperCase() && roman[2][0] === roman[2][0].toLowerCase(); // lowercase numeral = minor triad
    let iv;
    if (suffix.startsWith("dim")) iv = [0, 3, 6];
    else if (suffix.startsWith("sus2")) iv = [0, 2, 7];
    else if (suffix.startsWith("sus4")) iv = [0, 5, 7];
    else if (suffix.startsWith("maj7")) iv = [0, 4, 7, 11];
    else if (suffix.startsWith("add9")) iv = [0, 4, 7, 14];
    else if (suffix.startsWith("m7")) iv = [0, 3, 7, 10];
    else if (suffix.startsWith("7")) iv = [0, (at(2) - at(0) + 12) % 12, (at(4) - at(0) + 12) % 12, (at(6) - at(0) + 12) % 12];
    else if (suffix.startsWith("m")) iv = [0, 3, 7];
    else if (suffix) iv = [0, (at(2) - at(0) + 12) % 12, (at(4) - at(0) + 12) % 12];
    else {
      iv = [0, (at(2) - at(0) + 12) % 12, (at(4) - at(0) + 12) % 12];
      if (forceMinor && iv[1] === 4) iv = [0, 3, 7];
    }
    const pc = (n) => ((key + n) % 12 + 12) % 12;
    return { pcs: iv.map((i) => pc(root + i)), bass: pc(root), root: pc(root), degree: d, roman: true };
  }
  const m = /^([A-G])(#|b)?(maj7|m7|add9|maj|min|dim|aug|sus2|sus4|m|7)?(\/([A-G])(#|b)?)?$/.exec(s);
  if (!m) return null;
  const rootPc = ((PC[m[1]] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0)) % 12 + 12) % 12;
  const q = m[3] || "";
  const iv = q.startsWith("maj7") ? [0, 4, 7, 11] : q.startsWith("m7") ? [0, 3, 7, 10] : q.startsWith("add9") ? [0, 4, 7, 14] : q === "maj" ? [0, 4, 7] : q.startsWith("dim") ? [0, 3, 6] : q === "aug" ? [0, 4, 8] : q.startsWith("sus2") ? [0, 2, 7] : q.startsWith("sus4") ? [0, 5, 7] : q === "7" ? [0, 4, 7, 10] : q === "m" || q === "min" ? [0, 3, 7] : [0, 4, 7];
  const bassPc = m[5] ? ((PC[m[5]] + (m[6] === "#" ? 1 : m[6] === "b" ? -1 : 0)) % 12 + 12) % 12 : rootPc;
  return { pcs: iv.map((i) => (rootPc + i) % 12), bass: bassPc, root: rootPc, degree: null, roman: false };
}

const LEAD_DEF = {
  pluck: ["rk_pluck", 0.5, 0.9], bell: ["rk_bell", 0.9, 0.8], supersaw: ["rk_supersaw", 0.55, 1.4], piano: ["rk_piano", 1.2, 1.0],
  marimba: ["rk_marimba", 0.4, 1.1], epiano: ["rk_epiano", 0.9, 1.0], glass: ["rk_glass", 1.0, 1.0], flute: ["rk_flute", 0.8, 1.0],
  organ: ["rk_organ", 0.5, 0.8], strings: ["rk_strings", 1.6, 0.9],
};
const PAD_OCT = { warm: -12, shimmer: -12, strings: -5, choir: 0, organ: -12, epiano: 12 };
const AUTO_LEAD = { cinematic: "supersaw", trailer: "supersaw", documentary: "piano", lofi: "pluck", ambient: "glass", corporate: "pluck", explainer: "marimba", meditation: "bell", dark_tension: "strings" };
const PAD_DEF = {
  warm: ["rk_pad_warm", 0.3, 2.4], shimmer: ["rk_pad_shimmer", 0.35, 1.9], strings: ["rk_strings", 0.4, 2.2],
  choir: ["rk_choir", 0.4, 1.4], epiano: ["rk_epiano", 0.5, 0.55], organ: ["rk_organ", 0.4, 0.6],
};
const BASS_DEF = { sub: ["rk_bass_sub", 0.6, 1.1], reese: ["rk_bass_reese", 0.45, 1.0], acid: ["rk_bass_acid", 0.5, 0.9], pluck: ["rk_pluck", 0.5, 1.4] };
const ARP_DEF = { pluck: ["rk_pluck", 0.5, 0.7], bell: ["rk_bell", 0.45, 0.8], glass: ["rk_glass", 0.45, 1.0], marimba: ["rk_marimba", 0.5, 0.8] };

const MOTIFS = ["x--x--x-x--x-x--", "x-x---x---x----", "x--x-x----x-x---", "x---------x--x--", "x--x----x--x----", "x-xxx--x----x---", "x------x------x-", "x--x---x-x--x---"];
const PUMP_BY_STYLE = { techno: 0.55, house: 0.5, synthwave: 0.45, trap: 0.6, dnb: 0.5, chiptune: 0.45, lofi: 0.2, cinematic: 0.3, trailer: 0.3, corporate: 0.25, explainer: 0.2, documentary: 0.15, dark_tension: 0.2, ambient: 0, meditation: 0 };

function autoIntensity(t, bars, barDur, style) {
  const bar = Math.floor(t / barDur);
  const introBars = bars >= 6 ? 2 : 1;
  const p = bar / Math.max(1, bars - 1);
  if (style === "ambient" || style === "meditation") return 0.6 + 0.25 * Math.sin(Math.PI * Math.min(1, p * 1.2));
  if (bar < introBars) return 0.3 + 0.1 * bar;
  if (bar === introBars && bars >= 4) return 0.65; // first groove bar builds
  if (bars >= 12) {
    const breakBar = Math.floor(bars * 0.56);
    if (bar === breakBar) return 0.45;
    if (bar === breakBar + 1) return 0.8;
  }
  if (bar >= bars - 2 && bars >= 8) return 1.1; // final push
  return 0.85 + 0.15 * Math.min(1, (bar - introBars) / 2);
}

/** Main entry: arrange the music for a normalized spec. */
export function arrangeMusic(spec) {
  const music = spec.audio.music;
  const duration = spec.duration;
  if (!music) return null;
  const bpm = spec.audio.bpm || music.bpm;
  const style = music.style;
  const beat = 60 / bpm;
  const barDur = beat * 4;
  const stepDur = beat / 4;
  const bars = Math.max(1, Math.ceil(duration / barDur - 1e-6));
  const rnd = mulberry32(music.seed ?? hashSeed(`${style}:${bpm}:${music.key}:${duration}`));
  const key = (music.key || 0) + (music.transpose || 0);
  const scale = MODES[music.mode] || MODES.minor;
  const inst = { ...music.instruments };
  if (inst.lead === "auto") inst.lead = AUTO_LEAD[style] || "pluck";
  if (inst.bass === "auto") inst.bass = ["techno", "trap", "chiptune"].includes(style) ? "acid" : ["trailer", "dnb", "synthwave", "corporate"].includes(style) ? "reese" : "sub";
  if (inst.pad === "auto") inst.pad = ["ambient", "dnb", "meditation"].includes(style) ? "shimmer" : "warm";
  const mix = music.mix;
  const noDrums = music.drums.kick === "none" && music.drums.snare === "none" && music.drums.hat === "none";
  const events = [];
  const kicks = [];
  const push = (t, def, args, dur, kind) => events.push({ t: Math.round(t * 1000) / 1000, def, args: { ...args }, dur, kind });

  // ---- chords
  const chordsRaw = music.progression.length ? music.progression : ["i", "VI", "III", "VII"];
  const chordList = chordsRaw.map((c) => parseChord(c, key, music.mode)).filter(Boolean);
  if (!chordList.length) chordList.push({ pcs: [key, (key + 3) % 12, (key + 7) % 12], bass: key, root: key });
  const barsPerChord = Math.max(1, music.barsPerChord || 1);
  const chords = [];
  for (let b = 0; b < bars; b++) {
    const ch = chordList[Math.floor(b / barsPerChord) % chordList.length];
    chords.push({ bar: b, at: b * barDur, dur: Math.min(barDur * barsPerChord, duration - b * barDur), ...ch, index: Math.floor(b / barsPerChord) });
  }

  // ---- sections (user overrides + auto curve)
  const userSections = Array.isArray(music.sections) ? music.sections : [];
  const sections = [];
  const intensityAt = (t) => {
    let m = 1;
    let name = null;
    for (const s of userSections) if (t >= s.at - 1e-6) m = (s.intensity ?? music.intensity) / Math.max(0.05, music.intensity);
    return { value: Math.max(0, Math.min(1.3, autoIntensity(t, bars, barDur, style) * music.intensity * m)), name };
  };
  for (let b = 0; b < bars; b++) {
    const at = b * barDur;
    if (at >= duration) break;
    const i = intensityAt(at + 1e-4);
    sections.push({ at: Math.round(at * 1000) / 1000, bar: b, intensity: Math.round(i.value * 100) / 100 });
  }

  // ---- drums
  const drumPattern = (part) => {
    const v = music.drums[part];
    if (v === "auto" || v === true || !v) return DRUM_PATTERNS[part][Object.keys(DRUM_PATTERNS[part])[0]];
    return DRUM_PATTERNS[part][v] || (typeof v === "string" && /^[xXo.\-]{16}$/.test(v) ? v : DRUM_PATTERNS[part][Object.keys(DRUM_PATTERNS[part])[0]]);
  };
  const pKick = drumPattern("kick");
  const pSnare = music.drums.snare === "rim" ? null : drumPattern("snare");
  const pHat = drumPattern("hat");
  const pPerc = drumPattern("perc");
  const swing = music.swing || 0;
  const human = music.humanize || 0;
  const swingOffset = (step) => {
    if (!swing) return 0;
    if (bpm < 100) return step % 4 === 2 ? swing * stepDur * 1.1 : 0; // MPC 8th-note swing
    return step % 2 === 1 ? swing * stepDur : 0; // 16th shuffle
  };
  const hatRolls = !!music.hatRolls;
  const layDrum = (t, def, amp, extra = {}, kind = "drum", dur = 0.3) => {
    const j = human ? (rnd() - 0.5) * human * 0.02 : 0;
    push(Math.max(0, t + j), def, { out: BUS.drums, amp: Math.min(1.2, amp * (1 + (rnd() - 0.5) * human * 0.16)), ...extra }, dur, kind);
  };
  const padSynth = PAD_DEF[inst.pad] || PAD_DEF.warm;

  let firstGrooveBar = -1;
  for (let b = 0; b < bars; b++) {
    const at = b * barDur;
    if (at >= duration) break;
    const inten = intensityAt(at + 1e-4).value;
    const chord = chords[b];
    const chordNotes = voice(chord.pcs, 55, 76);
    const rel = inten / Math.max(0.05, music.intensity); // relative position in the arrangement (1 = full groove)
    const drumsOn = !noDrums && rel >= 0.5;
    const fullDrums = drumsOn && rel >= 0.6;
    const isFillBar = b % 4 === 3 && b < bars - 1 && rel >= 0.75 && !noDrums;
    if (fullDrums && firstGrooveBar < 0) firstGrooveBar = b;

    // pads
    if (inst.pad !== "none" && rel >= 0.25) {
      const padDur = Math.min(chord.dur * 0.96, duration - at + 0.5);
      if (inst.pad === "epiano") {
        const hits = [0, 1, 2, 3].filter((i) => (b % 2 === 1 ? i === 1 || i === 3 : i === 0 || i === 2));
        for (const h of hits) {
          const tt = at + h * beat;
          if (tt >= duration) break;
          const notes = h % 2 === 0 ? chordNotes : chordNotes.slice(-2);
          notes.forEach((m, i) => push(tt + i * 0.025, "rk_epiano", { out: BUS.music, freq: midiHz(m), amp: padSynth[1] * mix.pad * (0.85 + 0.15 * inten), dur: beat * 1.8 }, beat * 1.8, "pad"));
        }
      } else {
        chordNotes.forEach((m, i) => {
          const amp = padSynth[1] * mix.pad * (0.55 + 0.6 * Math.min(1, inten)) * (i === 0 ? 1.1 : 1);
          push(at + i * 0.012, padSynth[0], { out: BUS.music, freq: midiHz(m + (PAD_OCT[inst.pad] ?? -12)), amp, dur: padDur, ...(padSynth[0] === "rk_pad_warm" ? { attack: Math.min(0.8, beat * 0.6), cutoff: 1400 + 900 * inten } : {}) }, padDur, "pad");
        });
        if (inst.choir && mix.choir > 0 && inst.pad !== "choir" && rel >= 0.6) {
          chordNotes.slice(0, 2).forEach((m, i) => push(at + 0.05 + i * 0.02, "rk_choir", { out: BUS.music, freq: midiHz(m), amp: 0.26 * mix.choir, dur: padDur }, padDur, "pad"));
        }
      }
    }

    // stabs (techno/house offbeat chords)
    if (inst.stab && mix.lead > 0 && rel >= 0.65) {
      for (const s of [2, 6, 10, 14]) {
        const tt = at + s * stepDur;
        if (tt >= duration) break;
        chordNotes.slice(0, 3).forEach((m) => push(tt, "rk_supersaw", { out: BUS.music, freq: midiHz(m - 12), amp: 0.22 * mix.lead, dur: 0.14, detune: 0.02, cutoff: 2600 }, 0.2, "stab"));
      }
    }

    // drums
    if (drumsOn) {
      for (let s = 0; s < 16; s++) {
        let step = s;
        let kk = pKick[s];
        let ss = pSnare ? pSnare[s] : music.drums.snare === "rim" ? DRUM_PATTERNS.snare.backbeat[s] : "-";
        let hh = pHat[s];
        let pp = pPerc[s];
        if (isFillBar && s >= 12) { kk = "-"; ss = "-"; hh = "-"; pp = "-"; } // fill replaces the tail
        const t = at + s * stepDur + swingOffset(s);
        if (t >= duration) break;
        const amp = (c) => (c === "X" ? 1.25 : c === "o" ? 0.5 : 1);
        if (kk !== "-" && rel >= 0.6) {
          layDrum(t, "rk_kick", 0.95 * amp(kk) * mix.drums, { freq: 52, punch: 0.6, dur: style === "trap" ? 0.7 : 0.38 }, "kick", 0.5);
          kicks.push({ t: Math.round(t * 1000) / 1000, amp: Math.min(1, 0.95 * amp(kk) * mix.drums) });
        }
        if (ss !== "-" && fullDrums) {
          if (music.drums.snare === "rim") layDrum(t, "rk_rim", 0.5 * amp(ss) * mix.drums, { freq: 1700 }, "snare", 0.1);
          else {
            layDrum(t, "rk_snare", 0.7 * amp(ss) * mix.drums, { freq: 185, tone: 0.55 }, "snare", 0.25);
            if (["house", "techno", "corporate"].includes(style)) layDrum(t, "rk_clap", 0.5 * amp(ss) * mix.drums, { freq: 1500, bursts: 3 }, "snare", 0.25);
          }
        }
        if (hh !== "-" && rel >= 0.45) {
          const open = music.drums.hat === "offbeat" && s % 4 === 2 && fullDrums;
          layDrum(t, "rk_hat", (open ? 0.32 : 0.36) * amp(hh) * mix.drums, { freq: 8200, dur: open ? 0.26 : 0.06 }, "hat", 0.06);
        }
        if (pp !== "-" && fullDrums) layDrum(t, "rk_shaker", 0.3 * amp(pp) * mix.drums, { freq: 5000, accent: 0.6 }, "hat", 0.09);
      }
      if (isFillBar) {
        const toms = [0, 1, 2, 3];
        toms.forEach((i) => {
          const t = at + (12 + i) * stepDur;
          if (t >= duration) return;
          layDrum(t, "rk_perc", 0.6 * mix.drums, { freq: 220 - i * 36, drop: 0.5, dur: 0.22 }, "snare", 0.22);
          if (i >= 2) layDrum(t, "rk_snare", 0.45 * mix.drums, { freq: 185 }, "snare", 0.2);
        });
        push(Math.min(duration - 0.01, at + 16 * stepDur), "rk_crash", { out: BUS.drums, amp: 0.42 * mix.drums, freq: 6000, decay: 0.8 }, 1.2, "crash");
      }
      if (hatRolls && b % 2 === 1 && fullDrums) {
        for (let i = 0; i < 6; i++) {
          const t = at + 14 * stepDur + i * stepDur / 3;
          if (t < duration) layDrum(t, "rk_hat", 0.3 * mix.drums * (1 + i * 0.06), { freq: 8800, dur: 0.04 }, "hat", 0.04);
        }
      }
    }

    // bass
    if (inst.bass !== "none" && mix.bass > 0 && rel >= 0.5) {
      const bassDef = BASS_DEF[inst.bass] || BASS_DEF.sub;
      const rootMidi = 24 + chord.bass;
      const bassMidi = rootMidi + (rootMidi < 28 ? 12 : 0);
      const fifth = bassMidi + 7;
      const oct = bassMidi + 12;
      const bassLine = [];
      if (noDrums || !drumsOn) {
        bassLine.push([at, bassMidi, chord.dur * 0.9], [at + chord.dur * 0.5, fifth, chord.dur * 0.4]);
      } else if (inst.bass === "acid") {
        for (let s = 0; s < 16; s++) {
          const t = at + s * stepDur + swingOffset(s);
          if (t >= duration) break;
          const up = [2, 5, 7, 10, 13].includes(s);
          const acc = s % 8 === 4 || s === 14 ? 1 : 0;
          bassLine.push([t, up ? oct : bassMidi, stepDur * 0.9, acc]);
        }
      } else if (["four_on_floor", "house", "march", "none"].includes(music.drums.kick)) {
        for (const s of [2, 6, 10, 14]) {
          const t = at + s * stepDur + swingOffset(s);
          if (t >= duration) break;
          bassLine.push([t, bassMidi, stepDur * 1.6, s === 10 ? 1 : 0]);
        }
      } else {
        for (let s = 0; s < 16; s++) {
          if (pKick[s] === "-") continue;
          const t = at + s * stepDur;
          if (t >= duration) break;
          const last = s === 14 || s === 13;
          bassLine.push([t, last && b % 2 === 1 ? oct : bassMidi, stepDur * (pKick[s] === "o" ? 0.8 : 1.8), pKick[s] === "X" ? 1 : 0]);
        }
        if (b % 4 === 3 && fullDrums) {
          const t = at + 12 * stepDur;
          if (t < duration) bassLine.push([t, fifth, stepDur * 1.2, 0]);
        }
      }
      const baseAmp = bassDef[1] * mix.bass * (0.65 + 0.5 * Math.min(1, inten));
      for (const [t, m, d, acc] of bassLine) {
        const amp = baseAmp * (acc ? 1.15 : 1);
        const extra = inst.bass === "acid" ? { resonance: 0.55, cutoff: 700 + 700 * inten, accent: acc } : inst.bass === "reese" ? { cutoff: 500 + 500 * inten } : {};
        push(Math.max(0, t + (human ? (rnd() - 0.5) * human * 0.012 : 0)), bassDef[0], { out: BUS.bass, freq: midiHz(m), amp, dur: Math.max(0.08, d), ...extra }, Math.max(0.08, d), "bass");
      }
    }

    // arp
    if (inst.arp && mix.arp > 0 && rel >= 0.55) {
      const arpDef = style === "dnb" || style === "trap" ? ARP_DEF.bell : style === "ambient" || style === "meditation" ? ARP_DEF.glass : ARP_DEF.pluck;
      const notes = voice(chord.pcs, 67, 91);
      const div = bpm < 125 ? 16 : 8;
      const stride = 16 / div;
      for (let s = 0; s < 16; s += stride) {
        const t = at + s * stepDur + swingOffset(s);
        if (t >= duration) break;
        const idx = Math.floor(s / stride);
        const seq = idx % 4;
        const m = notes[[0, 1, 2, 1, 0, 2, 1, 2][seq % 8] % notes.length] + (s % 8 === 6 && b % 2 ? 12 : 0);
        const acc = s % 4 === 0 ? 1.1 : 0.8;
        push(t, arpDef[0], { out: BUS.music, freq: midiHz(m), amp: arpDef[1] * mix.arp * acc * (0.55 + 0.6 * Math.min(1, inten)), ...(arpDef[0] === "rk_pluck" ? { bright: 0.6 + 0.3 * inten } : {}) }, 0.4, "arp");
      }
    }
  }

  // ---- lead melody (4-bar phrases in groove sections)
  if (inst.lead !== "none" && LEAD_DEF[inst.lead]) {
    const lead = LEAD_DEF[inst.lead];
    for (let p = 0; p * 4 * barDur < duration; p++) {
      const phraseAt = p * 4 * barDur;
      if (firstGrooveBar < 0 || phraseAt + 4 * barDur <= firstGrooveBar * barDur) continue;
      if (p % 3 === 1 && inst.arp) continue; // breathing phrase
      const inten = intensityAt(phraseAt + 1e-3).value;
      if (inten / Math.max(0.05, music.intensity) < 0.7) continue;
      const motif = MOTIFS[Math.floor(rnd() * MOTIFS.length)];
      let mIdx = 2 + Math.floor(rnd() * 2);
      let direction = rnd() < 0.5 ? 1 : -1;
      for (let bar = 0; bar < 4; bar++) {
        const b = p * 4 + bar;
        if (b >= bars) break;
        const chord = chords[b];
        const chordNotes = voice(chord.pcs, 62, 83);
        const degs = voice(chord.pcs, 62, 74);
        for (let s = 0; s < 16; s++) {
          if (motif[s] !== "x") continue;
          const t = b * barDur + s * stepDur + swingOffset(s);
          if (t >= duration - 0.05) break;
          if (rnd() < 0.12) direction = -direction;
          mIdx = Math.max(0, Math.min(chordNotes.length - 1, mIdx + direction));
          const onChord = rnd() < 0.7;
          const m = onChord ? chordNotes[mIdx] : degs[(Math.floor(rnd() * degs.length) + 1) % degs.length] + 12;
          const long = s === 0 || s === 8;
          const amp = lead[1] * mix.lead * (0.55 + 0.6 * Math.min(1, inten)) * (long ? 1 : 0.8);
          push(t, lead[0], { out: BUS.music, freq: midiHz(m), amp, dur: long ? lead[2] * beat * 1.5 : lead[2] * beat * 0.8 }, long ? lead[2] * beat * 1.5 : lead[2] * beat * 0.8, "lead");
        }
      }
    }
  }

  // ---- FX: risers into section changes, crash + hit on the drop, button ending
  const fxOn = !!music.fx;
  const dropAt = firstGrooveBar * barDur;
  const gentle = ["lofi", "documentary", "ambient", "meditation", "explainer", "corporate"].includes(style);
  if (firstGrooveBar > 0) {
    if (!gentle) push(Math.max(0, dropAt - barDur * 0.5), "rk_noise_sweep", { out: BUS.sfx, amp: 0.11, freq: 400, to: 9000, rate: 30, shape: 2, dur: barDur * 0.5 }, barDur * 0.5, "riser");
    if (fxOn && style !== "ambient" && style !== "meditation") {
      push(dropAt, "rk_crash", { out: BUS.drums, amp: 0.45 * mix.drums, freq: 6000, decay: 1 }, 1.4, "crash");
      push(dropAt, "rk_boom", { out: BUS.sfx, amp: 0.6, freq: 55, decay: 1.2, brightness: 0.4, dur: 1.2 }, 1.2, "hit");
    }
  }
  if (bars >= 8 && !noDrums && fxOn) {
    const breakBar = Math.floor(bars * 0.56);
    const t = (breakBar + 1) * barDur;
    if (t < duration - 1) {
      if (!gentle) push(t - barDur * 0.5, "rk_tonal_riser", { out: BUS.sfx, amp: 0.12, freq: 110, to: 900, drive: 0.4, dur: barDur * 0.5 }, barDur * 0.5, "riser");
      push(t, "rk_crash", { out: BUS.drums, amp: 0.42 * mix.drums, freq: 6000, decay: 1 }, 1.4, "crash");
    }
  }
  // button ending: final chord + low hit on the last bar when the track ends exactly on a bar
  const lastBarAt = (bars - 1) * barDur;
  if (bars >= 2 && duration - lastBarAt >= barDur * 0.95) {
    const ch = chords[bars - 1];
    const notes = voice(ch.pcs, 48, 72);
    notes.forEach((m, i) => push(lastBarAt + i * 0.01, "rk_pad_warm", { out: BUS.music, freq: midiHz(m), amp: 0.42 * mix.pad, dur: barDur * 0.9, attack: 0.05 }, barDur * 0.9, "pad"));
    push(lastBarAt, "rk_boom", { out: BUS.sfx, amp: 0.6, freq: 48, decay: 1.5, brightness: 0.3, dur: 1.5 }, 1.5, "hit");
    if (!noDrums) push(lastBarAt, "rk_crash", { out: BUS.drums, amp: 0.4 * mix.drums, freq: 6000, decay: 1.2 }, 1.8, "crash");
  }

  // ---- vinyl bed
  if (music.vinyl) {
    for (let t = 0; t < duration; t += 20) push(t, "rk_vinyl", { out: BUS.sfx, amp: 0.25, freq: 3000, density: 0.5, dur: Math.min(20.5, duration - t) }, Math.min(20.5, duration - t), "bed");
  }

  // ---- pump automation (control bus 20): 1 = flat, 0 = fully ducked, recovers over ~0.3 s
  const pumpAmt = PUMP_BY_STYLE[style] ?? 0.25;
  const pump = [];
  for (const k of kicks) {
    if (k.t + 0.3 > duration + 0.2) continue;
    for (const [dt, v] of [[0, 0.0], [0.04, 0.3], [0.09, 0.6], [0.15, 0.82], [0.22, 0.94], [0.32, 1]]) pump.push([Math.round((k.t + dt) * 1000) / 1000, 20, v]);
  }
  pump.sort((a, b) => a[0] - b[0]);
  events.sort((a, b) => a.t - b.t || (a.def < b.def ? -1 : 1));

  return {
    events,
    kicks,
    pump,
    chords: chords.filter((c, i) => i % barsPerChord === 0).map((c) => ({ at: Math.round(c.at * 1000) / 1000, dur: Math.round(c.dur * 1000) / 1000, notes: c.pcs, roman: c.roman, degree: c.degree })),
    sections,
    bpm,
    barDur,
    beat,
    master: { pumpAmt, revWet: Math.max(0.1, Math.min(0.9, music.reverb ?? 0.35)), revT60: style === "ambient" || style === "meditation" ? 4.2 : style === "dnb" ? 2.8 : 2.2, drumsAmp: Math.min(1.5, 0.9 + 0.4 * (mix.drums - 0.5)), bassAmp: Math.min(1.5, 0.8 + 0.6 * (mix.bass - 0.5)), musicAmp: Math.min(1.5, 0.8 + 0.6 * (mix.pad - 0.5) + 0.1 * (mix.lead - 0.5)) },
    endTime: duration + 0.5,
  };
}
