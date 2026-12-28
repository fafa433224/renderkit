// RenderKit v2 — SynthDefs part 2: melodic instruments ( bus 8 = music ).
// Optional-plugin versions override the core fallbacks below when the plugins exist.
(
var dc = { |sig| LeakDC.ar(Median.ar(3, sig)) };
var hold = { |dur, rel = 0.05|
  EnvGen.kr(Env([1, 1, 0], [(dur - rel).max(0.001), 0.05.max(rel)]), doneAction: 2) };
var perc = { |dur, curve = -4, atk = 0.003|
  EnvGen.kr(Env.perc(atk, (dur - atk).max(0.001), 1, curve), doneAction: 2) };
var hasMiPlaits = \MiPlaits.asClass.notNil and: ~rkHasPlugin.("MiPlaits");
var hasMiRings = \MiRings.asClass.notNil and: ~rkHasPlugin.("MiRings");
var hasMiElements = \MiElements.asClass.notNil and: ~rkHasPlugin.("MiElements");
var hasMdaPiano = \MdaPiano.asClass.notNil and: ~rkHasPlugin.("MdaUGens");

~rkDefsInstruments = { |dir = nil |
  // ---- pluck: resonator bank excited by a short filtered burst (bright = excitation brightness, damp = shorter decay)
  SynthDef(\rk_pluck, { |out = 8, dur = 0.9, amp = 0.5, freq = 220, bright = 0.6, damp = 0.5, pan = 0|
    var g = hold.(dur, 0.03);
    var exc = (LPF.ar(WhiteNoise.ar(0.5), 800 + (bright * 9000)) * EnvGen.ar(Env.perc(0.001, 0.006)))
           + (Impulse.ar(0) * 0.3);
    var ratios = [1, 2, 3, 4.2, 5.4];
    var decays = (dur * [1, 0.6, 0.45, 0.3, 0.2]) * (1.6 - damp);
    var amps = [1, 0.6 * bright, 0.4 * bright, 0.25 * bright, 0.15 * bright];
    var bank = Mix(Formlet.ar(exc, freq * ratios, 0.001, decays) * amps);
    Out.ar(out, Pan2.ar(dc.(bank * g * amp * 2.2), pan));
  }).writeDefFile(dir);
  if (hasMiRings) {
    SynthDef(\rk_pluck, { |out = 8, dur = 0.9, amp = 0.5, freq = 220, bright = 0.6, damp = 0.5, pan = 0|
      var exc = (LPF.ar(WhiteNoise.ar(0.4), 6000) * EnvGen.ar(Env.perc(0.001, 0.006))) + (Impulse.ar(0) * 0.5);
      var r = MiRings.ar(exc, trig: Impulse.ar(0), pit: freq.cpsmidi, struct: 0.25 + (bright * 0.5), bright: bright, damp: damp, pos: 0.3, model: 0);
      Out.ar(out, dc.([r[0], r[1]] * hold.(dur) * amp * 0.9));
    }).writeDefFile(dir);
  };

  // ---- FM bell
  SynthDef(\rk_bell, { |out = 8, dur = 1.8, amp = 0.45, freq = 440, index = 4, pan = 0|
    var g = hold.(dur);
    var env = perc.(dur, -5, 0.002);
    var idx = index * EnvGen.kr(Env([1, 0.2, 0], [dur * 0.3, dur * 0.3], \exp));
    var fm = SinOsc.ar(freq + (SinOsc.ar(freq * 3.5) * freq * idx));
    var partial = SinOsc.ar(freq * 2.76) * env * (0.3 / index.max(0.01));
    Out.ar(out, Pan2.ar(dc.(LPF.ar((fm * env) + partial, 15000) * g * amp), pan));
  }).writeDefFile(dir);

  // ---- FM e-piano
  SynthDef(\rk_epiano, { |out = 8, dur = 1.4, amp = 0.5, freq = 329.6, bell = 0.5, pan = 0|
    var g = hold.(dur);
    var env = EnvGen.kr(Env([0, 1, 0.55, 0], [0.004, 0.15, dur * 0.8], [2, -2, -4]));
    var mod = SinOsc.ar(freq) * freq * EnvGen.kr(Env([4 + (bell * 4), 1.2, 0.1], [0.004, 0.6], \exp));
    var tone = SinOsc.ar(freq + mod) * env;
    var tine = SinOsc.ar(freq * 2) * env * 0.2 * bell;
    Out.ar(out, Pan2.ar(dc.(LPF.ar((tone + tine) * g * amp * 0.7, 9000)), pan));
  }).writeDefFile(dir);

  // ---- piano (fallback = FM piano-like tone)
  SynthDef(\rk_piano, { |out = 8, dur = 1.8, amp = 0.5, freq = 261.6, vel = 0.8, pan = 0|
    var g = hold.(dur);
    var env = EnvGen.kr(Env([0, 1, 0.6, 0], [0.003, 0.2, dur * 0.75], [2, -1, -4]));
    var mod = SinOsc.ar(freq) * freq * EnvGen.kr(Env([2.5, 0.2], [0.4], \exp));
    var raw = ((SinOsc.ar(freq + mod) + (SinOsc.ar(freq * 2.001) * 0.25) + (SinOsc.ar(freq * 3.004) * 0.08)) * env * (0.5 + vel)) * g * amp;
    Out.ar(out, Pan2.ar(dc.(LPF.ar(raw, 9000)), pan));
  }).writeDefFile(dir);
  if (hasMdaPiano) {
    SynthDef(\rk_piano, { |out = 8, dur = 1.8, amp = 0.5, freq = 261.6, vel = 0.8, pan = 0|
      var g = hold.(dur, 0.2);
      var p = MdaPiano.ar(freq, gate: 1, vel: 10 + (vel * 100), decay: 0.6, release: 0.4, hard: 0.6, muffle: 0.8, stereo: 0.3, sustain: 0);
      Out.ar(out, dc.([p[0], p[1]] * g * amp * 0.7));
    }).writeDefFile(dir);
  };

  // ---- marimba
  SynthDef(\rk_marimba, { |out = 8, dur = 0.6, amp = 0.5, freq = 392, pan = 0|
    var g = hold.(dur, 0.02);
    var env = perc.(dur, -5, 0.002);
    var tone = SinOsc.ar(freq * EnvGen.kr(Env([1.012, 1], [0.02]))) * env;
    var partial = SinOsc.ar(freq * 3.98) * perc.(dur * 0.25, -6) * 0.3;
    var click = HPF.ar(WhiteNoise.ar(0.3), 3000) * perc.(0.006);
    Out.ar(out, Pan2.ar(dc.((tone + partial + click) * g * amp), pan));
  }).writeDefFile(dir);

  // ---- drawbar organ
  SynthDef(\rk_organ, { |out = 8, dur = 1.0, amp = 0.4, freq = 261.6, bright = 0.5, pan = 0|
    var g = hold.(dur);
    var vib = 1 + SinOsc.kr(6, 0, 0.002);
    var partials = [0.5, 1, 2, 3, 4];
    var amps = [0.5, 1, 0.6 * bright, 0.3 * bright, 0.2 * bright];
    var raw = Mix(SinOsc.ar((freq * partials) * vib) * amps) * g * amp * 0.5;
    Out.ar(out, Pan2.ar(dc.(raw), pan));
  }).writeDefFile(dir);

  // ---- string ensemble
  SynthDef(\rk_strings, { |out = 8, dur = 1.8, amp = 0.4, freq = 220, vibrato = 0.5, pan = 0|
    var g = hold.(dur, 0.3);
    var vib = 1 + SinOsc.kr(5.2, 0, vibrato * 0.004);
    var saws = Mix(Saw.ar([freq, freq * 1.003, freq * 0.997] * vib) * 0.25);
    var env = EnvGen.kr(Env([0, 1, 0.9, 0], [0.12, dur * 0.5, 0.35], [2, 0, -2]));
    Out.ar(out, Pan2.ar(dc.(LPF.ar(saws, 3500) * env * g * amp * 1.6), pan));
  }).writeDefFile(dir);

  // ---- choir: formant-filtered saw; MiPlaits vocal engine when available
  SynthDef(\rk_choir, { |out = 8, dur = 2.0, amp = 0.4, freq = 220, pan = 0|
    var g = hold.(dur, 0.4);
    var src = Mix(Saw.ar([freq, freq * 1.007, freq * 0.993]) * 0.3);
    var env = EnvGen.kr(Env([0, 1, 0.9, 0], [0.25, dur * 0.5, 0.4], \sin));
    var formants = (BPF.ar(src, 700, 4) * 3) + (BPF.ar(src, 1220, 5) * 2) + (BPF.ar(src, 2600, 6) * 0.6);
    var raw = formants * env * g * amp * 0.5;
    Out.ar(out, dc.([raw, DelayL.ar(raw, 0.01, 0.008)]));
  }).writeDefFile(dir);
  if (hasMiPlaits) {
    SynthDef(\rk_choir, { |out = 8, dur = 2.0, amp = 0.4, freq = 220, pan = 0|
      var env = EnvGen.kr(Env([0, 1, 1, 0], [0.3, dur.max(0.31), 0.4], \sin), doneAction: 2);
      var p = MiPlaits.ar(pitch: freq.cpsmidi, engine: 4, harm: 0.2, timbre: 0.6, morph: 0.7, decay: 0.9, lpg_colour: 0.5, trigger: 0);
      Out.ar(out, dc.([p[0], p[1]] * env * amp));
    }).writeDefFile(dir);
  };

  // ---- glassy modal resonance; MiRings (modal model) when available
  SynthDef(\rk_glass, { |out = 8, dur = 1.6, amp = 0.5, freq = 440, bright = 0.6, damp = 0.4, pan = 0|
    var g = hold.(dur);
    var env = perc.(dur, -4, 0.001);
    var partials = [1, 2.32, 4.25, 6.63];
    var amps = [1, 0.5 * bright, 0.3 * bright, 0.15 * bright] * (1 - (damp * 0.6));
    Out.ar(out, Pan2.ar(dc.(Mix(SinOsc.ar(freq * partials) * amps) * env * g * amp * 0.6), pan));
  }).writeDefFile(dir);
  if (hasMiRings) {
    SynthDef(\rk_glass, { |out = 8, dur = 1.6, amp = 0.5, freq = 440, bright = 0.6, damp = 0.4, pan = 0|
      var exc = (LPF.ar(PinkNoise.ar(0.4), 3000) * EnvGen.ar(Env.perc(0.001, 0.006))) + (Impulse.ar(0) * 0.5);
      var r = MiRings.ar(exc, trig: Impulse.ar(0), pit: freq.cpsmidi, struct: 0.255, bright: bright, damp: damp, pos: 0.3, model: 2);
      Out.ar(out, dc.([r[0], r[1]] * hold.(dur) * amp));
    }).writeDefFile(dir);
  };

  // ---- gong / bowl; MiElements strike when available
  SynthDef(\rk_gong, { |out = 8, dur = 2.4, amp = 0.5, freq = 196, pan = 0|
    var g = hold.(dur);
    var a = SinOsc.ar(freq) * perc.(dur, -3, 0.002);
    var b = SinOsc.ar(freq * 1.48) * perc.(dur * 0.7) * 0.5;
    var c = SinOsc.ar(freq * 2.39) * perc.(dur * 0.35) * 0.4;
    var d = SinOsc.ar(freq * 3.86) * perc.(dur * 0.2) * 0.2;
    Out.ar(out, Pan2.ar(dc.(((a + b) + c) + d) * g * amp * 1.6, pan));
  }).writeDefFile(dir);
  if (hasMiElements) {
    SynthDef(\rk_gong, { |out = 8, dur = 2.4, amp = 0.5, freq = 196, pan = 0|
      var r = MiElements.ar(gate: 1, pit: freq.cpsmidi, strength: 0.7, strike_level: 0.8, blow_level: 0, bow_level: 0, damp: 0.7, geom: 0.25, bright: 0.5);
      Out.ar(out, dc.([r[0], r[1]] * hold.(dur) * amp * 2.4));
    }).writeDefFile(dir);
  };

  // ---- supersaw lead
  SynthDef(\rk_supersaw, { |out = 8, dur = 0.8, amp = 0.4, freq = 220, detune = 0.012, cutoff = 3200, pan = 0|
    var g = hold.(dur, 0.08);
    var spread = Array.fill(7, { |i| freq * (1 + ((i - 3) * (detune / 3))) });
    var raw = Mix(LPF.ar(Saw.ar(spread) * 0.18, cutoff)) * g * amp;
    Out.ar(out, dc.([raw, DelayL.ar(raw, 0.012, 0.006)]));
  }).writeDefFile(dir);

  // ---- warm analog pad
  SynthDef(\rk_pad_warm, { |out = 8, dur = 3.0, amp = 0.3, freq = 220, cutoff = 1400, attack = 0.3, pan = 0|
    var g = hold.(dur, 0.4);
    var lfo = SinOsc.kr(0.15, 0, cutoff * 0.3, cutoff);
    var saws = Mix([Saw.ar(freq * 0.997, 0.2), Saw.ar(freq * 1.003, 0.2), LFPulse.ar(freq * 0.5, 0.5, 0.5, 0.2), LFPulse.ar(freq * 2.002, 0.5, 0.5, 0.1)]) * 0.5;
    var env = EnvGen.kr(Env([0, 1, 1, 0], [attack, (dur - attack - 0.4).max(0.01), 0.4], \sin));
    Out.ar(out, Pan2.ar(dc.(LPF.ar(saws, lfo) * env * g * amp * 2.6), pan));
  }).writeDefFile(dir);

  // ---- shimmering granular pad; MiPlaits when available
  SynthDef(\rk_pad_shimmer, { |out = 8, dur = 3.0, amp = 0.35, freq = 220, pan = 0|
    var g = hold.(dur, 0.4);
    var env = EnvGen.kr(Env([0, 1, 1, 0], [0.4, (dur - 0.8).max(0.01), 0.4], \sin));
    var src = LPF.ar(Mix(Saw.ar([freq, freq * 1.006, freq * 0.994]) * 0.25), 1800);
    var shimmer = Mix(SinOsc.ar([freq * 3, freq * 4.02, freq * 5.98]) * [0.2, 0.12, 0.06]) * SinOsc.kr(0.3, 0, 0.5, 0.5);
    var raw = (src * env * amp) + (shimmer * env * amp * 0.5);
    Out.ar(out, Pan2.ar(dc.(raw * g), pan));
  }).writeDefFile(dir);
  if (hasMiPlaits) {
    SynthDef(\rk_pad_shimmer, { |out = 8, dur = 3.0, amp = 0.35, freq = 220, pan = 0|
      var env = EnvGen.kr(Env([0, 1, 1, 0], [0.3, (dur - 0.7).max(0.01), 0.4], \sin), doneAction: 2);
      var p = MiPlaits.ar(pitch: freq.cpsmidi, engine: 4, harm: 0.4, timbre: 0.4, morph: 0.6, decay: 0.9, lpg_colour: 0.6, trigger: 0);
      Out.ar(out, dc.([p[0], p[1]] * env * amp));
    }).writeDefFile(dir);
  };

  // ---- breathy flute
  SynthDef(\rk_flute, { |out = 8, dur = 1.0, amp = 0.4, freq = 587, pan = 0|
    var g = hold.(dur, 0.1);
    var vib = 1 + SinOsc.kr(5, 0, 0.004);
    var env = EnvGen.kr(Env([0, 1, 0.85, 0], [0.06, dur * 0.5, 0.2], \sin));
    var tone = LFTri.ar(freq * vib) * 0.7;
    var breath = BPF.ar(WhiteNoise.ar(0.1), freq * 2, 1) * env;
    Out.ar(out, Pan2.ar(dc.((tone + breath) * env * g * amp), pan));
  }).writeDefFile(dir);
};
)
