/**
 * RenderKit v2 — procedural music styles (single source of truth).
 * Used by the control plane (validation, manual, tool schemas) and by the
 * on-machine arranger (worker/lib/music.js).
 *
 * Drum patterns are 16-step strings: "x" hit, "X" accent, "o" ghost, "-" rest.
 * `progression` uses roman numerals in the style's mode (i/VI/III/VII) or chord
 * symbols ("Am", "F", "C/G") or bare root note names.
 */
export const DRUM_PATTERNS = {
  kick: {
    four_on_floor: "x---x---x---x---",
    house: "x---x---x---x--o",
    boom_bap: "x---x-----x-x---",
    half_time: "x-------x-------",
    trap: "x-------x--x----",
    breakbeat: "x-----x---x----x",
    dnb: "x--x----x--x----",
    sparse: "x---------------",
    march: "x---x---x---x---",
    none: "----------------",
  },
  snare: {
    backbeat: "----x-------x---",
    half_time: "--------x-------",
    trap: "----x-------x---",
    breaks: "----x--o----x---",
    rim: "----x-------x---",
    march: "----x---x---x---",
    none: "----------------",
  },
  hat: {
    eighths: "x-x-x-x-x-x-x-x-",
    sixteenths: "xxxxxxxxxxxxxxxx",
    accents: "X-x-X-x-X-x-X-x-",
    offbeat: "-x-x-x-x-x-x-x-x",
    sparse: "x-------x-------",
    none: "----------------",
  },
  perc: {
    shaker: "x-ox-x-ox-x-ox-o",
    none: "----------------",
  },
};

/** @type {Record<string,object>} */
export const MUSIC_STYLES = {
  cinematic: { desc: "Epic orchestral-hybrid: string pads, choir, braams on section changes, big taiko-ish drums, soaring supersaw lead.", bpm: 100, mode: "minor", progression: ["i", "VI", "III", "VII"], intensity: 0.8, swing: 0, barsPerChord: 2,
    drums: { kick: "half_time", snare: "march", hat: "sparse", perc: "none" }, instruments: { bass: "sub", pad: "warm", lead: "supersaw", arp: false, choir: true },
    mix: { drums: 1.0, bass: 0.9, pad: 0.75, lead: 0.7, arp: 0.5, choir: 0.6 }, reverb: 0.55, fx: true },
  trailer: { desc: "Movie-trailer action: braams, impacts and risers into big half-time drums, dissonant low strings.", bpm: 92, mode: "phrygian", progression: ["i", "bII", "i", "VII"], intensity: 0.9, swing: 0, barsPerChord: 2,
    drums: { kick: "half_time", snare: "half_time", hat: "eighths", perc: "none" }, instruments: { bass: "reese", pad: "warm", lead: "supersaw", arp: false, choir: true },
    mix: { drums: 1.1, bass: 0.9, pad: 0.7, lead: 0.6, arp: 0.4, choir: 0.7 }, reverb: 0.5, fx: true },
  ambient: { desc: "Warm evolving pads, glassy plucks and long reverb. No drums.", bpm: 68, mode: "lydian", progression: ["Imaj7", "ii7", "IV", "V"], intensity: 0.35, swing: 0, barsPerChord: 2,
    drums: { kick: "none", snare: "none", hat: "none", perc: "none" }, instruments: { bass: "sub", pad: "shimmer", lead: "glass", arp: true, choir: false },
    mix: { drums: 0, bass: 0.5, pad: 1.0, lead: 0.5, arp: 0.45, choir: 0 }, reverb: 0.8, fx: false },
  meditation: { desc: "Slow swells, bowl-like tones and glass bells. Almost weightless.", bpm: 56, mode: "major", progression: ["I", "IV", "I", "V"], intensity: 0.25, swing: 0, barsPerChord: 4,
    drums: { kick: "none", snare: "none", hat: "none", perc: "none" }, instruments: { bass: "sub", pad: "shimmer", lead: "bell", arp: false, choir: false },
    mix: { drums: 0, bass: 0.4, pad: 1.0, lead: 0.4, arp: 0.3, choir: 0 }, reverb: 0.9, fx: false },
  documentary: { desc: "Curious, hopeful: piano lead over soft pads with light percussion and bass.", bpm: 94, mode: "major", progression: ["I", "vi", "IV", "V"], intensity: 0.5, swing: 0.04, barsPerChord: 2,
    drums: { kick: "sparse", snare: "none", hat: "eighths", perc: "shaker" }, instruments: { bass: "sub", pad: "warm", lead: "piano", arp: false, choir: false },
    mix: { drums: 0.55, bass: 0.6, pad: 0.6, lead: 0.9, arp: 0.4, choir: 0 }, reverb: 0.45, fx: false },
  corporate: { desc: "Bright, optimistic and modern: plucks, claps, synth bass and a catchy lead.", bpm: 118, mode: "major", progression: ["I", "V", "vi", "IV"], intensity: 0.7, swing: 0, barsPerChord: 1,
    drums: { kick: "four_on_floor", snare: "backbeat", hat: "offbeat", perc: "shaker" }, instruments: { bass: "reese", pad: "warm", lead: "pluck", arp: true, choir: false },
    mix: { drums: 0.8, bass: 0.75, pad: 0.55, lead: 0.8, arp: 0.6, choir: 0 }, reverb: 0.35, fx: true },
  explainer: { desc: "Light and clear: marimba/pluck arps, gentle kick, soft pad. Ideal for tutorials.", bpm: 104, mode: "major", progression: ["I", "vi", "ii", "V"], intensity: 0.5, swing: 0, barsPerChord: 1,
    drums: { kick: "boom_bap", snare: "rim", hat: "eighths", perc: "none" }, instruments: { bass: "sub", pad: "warm", lead: "marimba", arp: true, choir: false },
    mix: { drums: 0.5, bass: 0.6, pad: 0.45, lead: 0.75, arp: 0.6, choir: 0 }, reverb: 0.35, fx: false },
  lofi: { desc: "Chillhop: dusty e-piano chords, boom-bap drums, vinyl crackle, mellow bass.", bpm: 82, mode: "dorian", progression: ["i7", "IV7", "i7", "VII"], intensity: 0.5, swing: 0.14, barsPerChord: 2,
    drums: { kick: "boom_bap", snare: "backbeat", hat: "eighths", perc: "none" }, instruments: { bass: "sub", pad: "epiano", lead: "pluck", arp: false, choir: false },
    mix: { drums: 0.7, bass: 0.75, pad: 0.75, lead: 0.5, arp: 0.4, choir: 0 }, reverb: 0.45, fx: false, vinyl: true },
  synthwave: { desc: "80s neon: supersaw leads, detuned pads, arpeggios and gated drums.", bpm: 104, mode: "minor", progression: ["i", "VI", "III", "VII"], intensity: 0.7, swing: 0, barsPerChord: 1,
    drums: { kick: "four_on_floor", snare: "backbeat", hat: "eighths", perc: "none" }, instruments: { bass: "reese", pad: "warm", lead: "supersaw", arp: true, choir: false },
    mix: { drums: 0.85, bass: 0.8, pad: 0.7, lead: 0.8, arp: 0.6, choir: 0 }, reverb: 0.4, fx: true },
  techno: { desc: "Four-on-the-floor: rolling acid bass, sixteenth hats, dark stab chords.", bpm: 128, mode: "phrygian", progression: ["i", "i", "bVI", "bVII"], intensity: 0.85, swing: 0, barsPerChord: 2,
    drums: { kick: "four_on_floor", snare: "backbeat", hat: "sixteenths", perc: "none" }, instruments: { bass: "acid", pad: "warm", lead: "pluck", arp: false, choir: false, stab: true },
    mix: { drums: 1.0, bass: 0.85, pad: 0.4, lead: 0.4, arp: 0.4, choir: 0 }, reverb: 0.3, fx: true },
  house: { desc: "Deep house: offbeat bass, chord plucks, shakers and soft claps.", bpm: 122, mode: "minor", progression: ["i7", "iv7", "VI", "VII"], intensity: 0.7, swing: 0.06, barsPerChord: 1,
    drums: { kick: "house", snare: "backbeat", hat: "offbeat", perc: "shaker" }, instruments: { bass: "sub", pad: "epiano", lead: "pluck", arp: false, choir: false },
    mix: { drums: 0.9, bass: 0.85, pad: 0.6, lead: 0.6, arp: 0.4, choir: 0 }, reverb: 0.35, fx: true },
  dnb: { desc: "Liquid drum & bass: rolling breakbeats, reese bass and airy pads.", bpm: 172, mode: "minor", progression: ["i", "VI", "III", "VII"], intensity: 0.8, swing: 0, barsPerChord: 2,
    drums: { kick: "dnb", snare: "breaks", hat: "sixteenths", perc: "none" }, instruments: { bass: "reese", pad: "shimmer", lead: "bell", arp: true, choir: false },
    mix: { drums: 0.95, bass: 0.8, pad: 0.6, lead: 0.5, arp: 0.5, choir: 0 }, reverb: 0.4, fx: true },
  trap: { desc: "Dark trap: 808 slides, sparse halftime snares with rolls, plucks and bells.", bpm: 140, mode: "phrygian", progression: ["i", "VI", "i", "VII"], intensity: 0.7, swing: 0, barsPerChord: 2,
    drums: { kick: "trap", snare: "half_time", hat: "sixteenths", perc: "none" }, instruments: { bass: "acid", pad: "warm", lead: "bell", arp: true, choir: false },
    mix: { drums: 1.0, bass: 0.9, pad: 0.4, lead: 0.6, arp: 0.5, choir: 0 }, reverb: 0.35, fx: true, hatRolls: true },
  dark_tension: { desc: "Thriller underscore: low drone, pulse, dissonant strings and hard hits.", bpm: 84, mode: "phrygian", progression: ["i", "bII", "VII", "i"], intensity: 0.6, swing: 0, barsPerChord: 2,
    drums: { kick: "sparse", snare: "none", hat: "none", perc: "none" }, instruments: { bass: "sub", pad: "strings", lead: "none", arp: false, choir: false },
    mix: { drums: 0.6, bass: 0.8, pad: 0.9, lead: 0.3, arp: 0.3, choir: 0 }, reverb: 0.55, fx: true },
  chiptune: { desc: "Playful 8/16-bit energy: square arps, bleepy lead and tight drums.", bpm: 138, mode: "major", progression: ["I", "vi", "IV", "V"], intensity: 0.85, swing: 0, barsPerChord: 1,
    drums: { kick: "four_on_floor", snare: "backbeat", hat: "sixteenths", perc: "none" }, instruments: { bass: "acid", pad: "organ", lead: "organ", arp: true, choir: false },
    mix: { drums: 0.8, bass: 0.7, pad: 0.4, lead: 0.7, arp: 0.6, choir: 0 }, reverb: 0.25, fx: false },
};


export const MUSIC_STYLE_IDS = Object.keys(MUSIC_STYLES);
export const MODES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  pentatonic_minor: [0, 3, 5, 7, 10],
  pentatonic_major: [0, 2, 4, 7, 9],
  blues: [0, 3, 5, 6, 7, 10],
};
export const LEAD_INSTRUMENTS = ["none", "auto", "pluck", "bell", "supersaw", "piano", "marimba", "epiano", "glass", "flute", "organ", "strings"];
export const BASS_INSTRUMENTS = ["none", "auto", "sub", "reese", "acid", "pluck"];
export const PAD_INSTRUMENTS = ["none", "auto", "warm", "shimmer", "strings", "choir", "epiano", "organ"];

export function describeMusicStyles() {
  return MUSIC_STYLE_IDS.map((id) => {
    const s = MUSIC_STYLES[id];
    return `${id.padEnd(13)} bpm ${s.bpm}, ${s.mode}, prog ${s.progression.join(" ")} — ${s.desc}`;
  }).join("\n");
}
