// RenderKit v2 — SynthDefs part 3: SFX ( bus 10 ). The SFX catalog (worker/lib/sfx_catalog.js)
// maps its 89 types onto these SynthDefs with per-type defaults and extras.
(
var dc = { |sig| LeakDC.ar(Median.ar(3, sig)) };
var hold = { |dur, rel = 0.05|
  EnvGen.kr(Env([1, 1, 0], [(dur - rel).max(0.001), 0.05.max(rel)]), doneAction: 2) };
var perc = { |dur, curve = -4, atk = 0.003|
  EnvGen.kr(Env.perc(atk, (dur - atk).max(0.001), 1, curve), doneAction: 2) };
var hasJPverb = \JPverb.asClass.notNil and: ~rkHasPlugin.("JPverb");

~rkDefsSfx = { |dir = nil |
  // ---------- impacts ----------
  // decay: T60 multiplier; brightness: noise crack; drop: end pitch ratio
  SynthDef(\rk_boom, { |out = 10, dur = 0.9, amp = 0.9, freq = 55, decay = 1, brightness = 0.5, drop = 0.62, pan = 0|
    var d = (dur * decay).max(0.05);
    var env = perc.(d, -4, 0.002);
    var pEnv = EnvGen.kr(Env([freq * (2.6 - drop), freq, freq * drop], [0.03, d * 0.6], \exp));
    var body = SinOsc.ar(pEnv) * env;
    var crack = HPF.ar(WhiteNoise.ar(0.7), 900) * perc.(0.05, -4) * brightness;
    var sat = ((body * 1.1) + crack).tanh;
    Out.ar(out, Pan2.ar(dc.(sat * amp), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_hit, { |out = 10, dur = 1.6, amp = 0.85, freq = 55, detune = 0.012, growl = 0.4, pan = 0|
    var g = hold.(dur);
    var env = EnvGen.kr(Env([0, 1, 0.7, 0], [0.02, 0.2, (dur - 0.2).max(0.01)], [2, 0, -2]));
    var cluster = Mix(Saw.ar(freq * [1, 1 + detune, 1 - detune, 1.5, 0.5]) * 0.18);
    var filt = LPF.ar(cluster, 400 + (growl * 300) + EnvGen.kr(Env([0, 1], [0.3])));
    var sub = SinOsc.ar(freq * 0.5) * perc.(dur, -3);
    var crack = HPF.ar(WhiteNoise.ar(0.4), 2000) * perc.(0.03);
    var sat = ((filt * env) + (sub * 0.8) + crack).tanh;
    Out.ar(out, Pan2.ar(dc.(sat * g * amp), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_heartbeat, { |out = 10, dur = 0.9, amp = 0.6, freq = 55, pan = 0|
    var g = hold.(dur, 0.02);
    var a = SinOsc.ar(freq) * perc.(0.18, -3);
    var b = DelayL.ar(SinOsc.ar(freq * 0.94) * perc.(0.2, -3), 0.3, 0.18);
    Out.ar(out, Pan2.ar(dc.(LPF.ar((a + b) * g * amp * 1.6, 400)), pan));
  }).writeDefFile(dir);

  // ---------- noise sweeps (whoosh, riser_noise, downlifter, reverse cymbal, zoom) ----------
  // shape: 0 = rise then tail off, 1 = swell in and cut (reverse), 2 = flat
  SynthDef(\rk_noise_sweep, { |out = 10, dur = 0.7, amp = 0.5, freq = 300, to = 2400, q = 0.7, rate = 12, shape = 0, pan = 0|
    var fEnv = XLine.kr(freq, to, dur);
    var envs = [
      EnvGen.kr(Env([0.4, 1, 0.05], [dur * 0.7, dur * 0.3], \sin), doneAction: 2),
      EnvGen.kr(Env([0.001, 1, 1, 0], [dur * 0.85, 0.005, (dur * 0.15).max(0.001)], \exp), doneAction: 2),
      EnvGen.kr(Env([0.8, 1, 0.8], [dur * 0.5, dur * 0.5], \sin), doneAction: 2)
    ];
    var env = Select.kr(shape.clip(0, 2), envs);
    var trem = 1 - (0.5 * SinOsc.kr(XLine.kr(2, rate.max(2.5), dur), 0, 0.5, 0.5));
    var raw = BPF.ar(WhiteNoise.ar(0.9) + PinkNoise.ar(0.3), fEnv, q) * env * amp * trem * 2.2;
    Out.ar(out, Pan2.ar(dc.(raw), pan));
  }).writeDefFile(dir);

  // ---------- tonal riser (riser, warp, hyperspace, power up/down) ----------
  SynthDef(\rk_tonal_riser, { |out = 10, dur = 2.0, amp = 0.5, freq = 90, to = 720, drive = 0.3, vibrato = 0, pan = 0|
    var g = hold.(dur, 0.02);
    var fEnv = XLine.kr(freq, to, dur);
    // numeric curves only: an \exp segment that starts at 0 evaluates to 0 * inf = NaN
    var env = EnvGen.kr(Env([0, 0.8, 1, 0], [dur * 0.3, dur * 0.65, 0.05], [2.5, 0.5, -3]));
    var vib = SinOsc.kr(6 + (vibrato * 6), 0, fEnv * 0.02 * vibrato);
    var raw = (SinOsc.ar(fEnv + vib) * 0.6) + (Saw.ar(fEnv + vib, 0.3));
    var sat = ((raw * env * g * amp * (1 + (drive * 3))).tanh * 1.1) * (1 / (1 + (drive * 3)));
    Out.ar(out, Pan2.ar(dc.(LPF.ar(sat, 12000)), pan));
  }).writeDefFile(dir);

  // ---------- pitched blips (ui_blip, beep, laser, zap, bubble, water_drop, coin, beacon) ----------
  SynthDef(\rk_laser, { |out = 10, dur = 0.22, amp = 0.5, freq = 1800, drop = 0.8, square = 0, fm = 0, verb = 0, pan = 0|
    var env = perc.(dur, -4, 0.001);
    var endF = freq * (1 - (drop * 0.9));
    var fEnv = XLine.kr(freq, endF, dur);
    var osc = SinOsc.ar(fEnv) * env;
    var sq = LFPulse.ar(fEnv, 0.5, 0.5, square * 0.5) * env;
    var mod = SinOsc.ar(freq * 3.3) * freq * fm * env;
    var zap = SinOsc.ar(fEnv + mod) * env * fm;
    var raw = (osc + sq + zap) * amp;
    var withVerb = raw + (FreeVerb.ar(raw, verb.clip(0, 1) * 0.6, 0.7) * verb.clip(0, 1));
    Out.ar(out, Pan2.ar(dc.(LPF.ar(withVerb, 12000)), pan));
  }).writeDefFile(dir);

  // ---------- clicks (ui_click, key_tick, camera, snap) ----------
  SynthDef(\rk_click, { |out = 10, dur = 0.03, amp = 0.4, freq = 2600, tone = 0.4, pan = 0|
    var env = perc.(dur, -6, 0.0002);
    var raw = ((Impulse.ar(0) * 0.5) + BPF.ar(WhiteNoise.ar(0.6), freq, 8)) * env * amp * (0.6 + (tone * 0.8));
    var toneS = SinOsc.ar(freq * 0.5) * env * amp * tone * 0.5;
    Out.ar(out, Pan2.ar(dc.((raw + toneS) * 1.6), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_pop, { |out = 10, dur = 0.12, amp = 0.5, freq = 600, rise = 0.5, pan = 0|
    var env = perc.(dur, -4, 0.001);
    var osc = SinOsc.ar(XLine.kr(freq, freq * (1 + rise), dur)) * env * amp;
    var click = Impulse.ar(0) * 0.3 * env * amp;
    Out.ar(out, Pan2.ar(dc.(osc + click), pan));
  }).writeDefFile(dir);

  // ---------- two-note jingles (ui_confirm, notification, ui_error, cash) ----------
  SynthDef(\rk_ui_chord, { |out = 10, dur = 0.4, amp = 0.4, freq = 880, interval = -5, square = 0, pan = 0|
    var n2 = freq * (2 ** (interval / 12));
    var a = SinOsc.ar(freq) * perc.(dur * 0.8, -4, 0.004) * amp;
    var b = DelayL.ar(SinOsc.ar(n2) * perc.(dur, -4, 0.004) * amp * 0.8, 0.5, 0.085);
    var sq = LFPulse.ar(freq, 0.5, 0.5, square * 0.2) * perc.(dur * 0.6) * amp;
    Out.ar(out, Pan2.ar(dc.(LPF.ar(a + b + sq, 8000)), pan));
  }).writeDefFile(dir);

  // ---------- tick bursts (typing, ratchet) ----------
  SynthDef(\rk_tick_burst, { |out = 10, dur = 0.8, amp = 0.35, freq = 2400, rate = 18, pan = 0|
    var g = hold.(dur, 0.02);
    var trig = Dust.ar(rate);
    var raw = BPF.ar(WhiteNoise.ar(0.7), freq, 3) * Decay2.ar(trig, 0.0005, 0.012) * g * amp * 2;
    Out.ar(out, Pan2.ar(dc.(raw), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_servo, { |out = 10, dur = 0.5, amp = 0.35, freq = 90, speed = 0.6, pan = 0|
    var g = hold.(dur, 0.03);
    var f = XLine.kr(freq * (0.5 + speed), freq * (1 + speed), dur);
    var tone = (LFSaw.ar(f, 0, 0.4) + WhiteNoise.ar(0.04)) * SinOsc.kr(f * 2, 0, 0.3, 0.7);
    Out.ar(out, Pan2.ar(dc.(LPF.ar(tone * g * amp * 2.2, 5000)), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_glitch, { |out = 10, dur = 0.22, amp = 0.45, freq = 320, rate = 28, pan = 0|
    var env = perc.(dur, -4, 0.002);
    var step = LFNoise0.ar(rate.max(2)).range(0.5, 2.8);
    var osc = SinOsc.ar(freq * step, SinOsc.ar(freq * 1.414) * 2.2);
    Out.ar(out, Pan2.ar(dc.(HPF.ar(osc * env * amp, 120)), pan));
  }).writeDefFile(dir);

  // ---------- sci-fi beds ----------
  SynthDef(\rk_drone, { |out = 10, dur = 4.0, amp = 0.45, freq = 55, motion = 0.5, pan = 0|
    var g = hold.(dur, 0.6);
    var env = EnvGen.kr(Env([0, 1, 1, 0], [0.6, (dur - 1.2).max(0.01), 0.6], \sin));
    var saws = Mix(Saw.ar([freq, freq * 1.007, freq * 0.993, freq * 0.5]) * 0.2);
    var lfo = SinOsc.kr(0.11, 0, motion * 300, 500 + (motion * 300));
    var raw = (LPF.ar(saws, lfo) * env * amp) + (WhiteNoise.ar(0.02) * env * amp);
    Out.ar(out, dc.([DelayL.ar(raw, 0.01, 0.008), raw] * g));
  }).writeDefFile(dir);

  SynthDef(\rk_pulse, { |out = 10, dur = 1.0, amp = 0.45, freq = 220, rate = 6, pan = 0|
    var g = hold.(dur, 0.05);
    var trig = Impulse.ar(rate);
    var env = EnvGen.kr(Env([0, 1, 1, 0], [0.05, (dur - 0.3).max(0.01), 0.25], \sin));
    var osc = SinOsc.ar(freq) * Decay2.ar(trig, 0.002, 0.08);
    var osc2 = SinOsc.ar(freq * 2.01) * Decay2.ar(trig, 0.002, 0.04) * 0.4;
    Out.ar(out, Pan2.ar(dc.((osc + osc2) * env * g * amp), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_forcefield, { |out = 10, dur = 2.0, amp = 0.4, freq = 110, shimmer = 0.5, pan = 0|
    var g = hold.(dur, 0.4);
    var env = EnvGen.kr(Env([0, 1, 1, 0], [0.2, (dur - 0.6).max(0.01), 0.4], \sin));
    var tones = Mix(SinOsc.ar([freq * 4, freq * 4.03, freq * 6.02, freq * 8.1]) * [0.3, 0.2, 0.15, 0.1]);
    var trem = SinOsc.kr(4.5, 0, 0.3 * shimmer, 0.7);
    var raw = (tones * trem * env * amp) + (BPF.ar(WhiteNoise.ar(0.05), freq * 8, 1) * env * amp);
    Out.ar(out, dc.([DelayL.ar(raw, 0.01, 0.006), raw] * g));
  }).writeDefFile(dir);

  // ---------- nature ----------
  SynthDef(\rk_wind, { |out = 10, dur = 4.0, amp = 0.4, gust = 0.5, freq = 400, pan = 0|
    var g = hold.(dur, 0.6);
    var env = EnvGen.kr(Env([0, 1, 1, 0], [0.4, (dur - 0.8).max(0.01), 0.4], \sin));
    var lfo = SinOsc.kr(0.13, 0, 0.5, 0.5) * (0.5 + gust);
    var lfo2 = LFNoise1.kr(0.4).range(0.4, 1.0) * (0.5 + gust);
    var raw = BPF.ar(WhiteNoise.ar(0.9), freq * (0.6 + (lfo2 * 1.5)), 0.5) * lfo * env * g * amp * 2.2;
    Out.ar(out, Pan2.ar(dc.(raw), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_rain, { |out = 10, dur = 4.0, amp = 0.35, freq = 4000, density = 0.5, pan = 0|
    var g = hold.(dur, 0.3);
    var env = EnvGen.kr(Env([0, 1, 1, 0], [0.3, (dur - 0.6).max(0.01), 0.3], \sin));
    var hiss = HPF.ar(WhiteNoise.ar(0.5), freq * 0.5) * 0.5;
    var drops = Decay2.ar(Dust.ar(1 + (density * 30)), 0.0005, 0.006) * BPF.ar(WhiteNoise.ar(0.3), freq, 2);
    Out.ar(out, Pan2.ar(dc.((hiss + (drops * 0.5)) * env * g * amp * 5.5), pan, 0.3));
  }).writeDefFile(dir);

  SynthDef(\rk_waves, { |out = 10, dur = 5.0, amp = 0.45, freq = 300, rate = 0.5, pan = 0|
    var g = hold.(dur, 0.5);
    var env = SinOsc.kr(0.12 * (0.5 + rate), 0, 0.5, 0.5) * (0.6 + (0.4 * rate));
    var envIn = EnvGen.kr(Env([0, 1, 1, 0], [0.5, (dur - 1.0).max(0.01), 0.5], \sin));
    var raw = (LPF.ar(WhiteNoise.ar(0.8), 400 + (env * 1200)) * env) + (HPF.ar(WhiteNoise.ar(0.15), 2000) * env);
    Out.ar(out, Pan2.ar(dc.(raw * envIn * g * amp * 1.4), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_thunder, { |out = 10, dur = 2.5, amp = 0.8, freq = 60, crack = 0.5, pan = 0|
    var g = hold.(dur, 0.1);
    var rumble = LPF.ar(WhiteNoise.ar(0.9), 120 + (freq * 0.3)) * EnvGen.kr(Env([0, 1, 0.6, 0], [0.05, dur * 0.5, dur * 0.5], [2, -1, -3]));
    var crackSig = HPF.ar(WhiteNoise.ar(0.9), 800) * perc.(0.08) * crack;
    var sat = (rumble + crackSig).tanh;
    Out.ar(out, Pan2.ar(dc.(sat * g * amp), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_birds, { |out = 10, dur = 2.0, amp = 0.3, freq = 2800, rate = 1.5, pan = 0|
    var g = hold.(dur, 0.1);
    var env = EnvGen.kr(Env([0, 1, 1, 0], [0.2, (dur - 0.4).max(0.01), 0.2], \sin));
    var trig = Dust.ar(rate);
    var chirp = SinOsc.ar(XLine.kr(freq * 1.3, freq * 0.8, 0.12)) * Decay2.ar(trig, 0.003, 0.09);
    var chirp2 = SinOsc.ar(XLine.kr(freq * 0.9, freq * 1.2, 0.1)) * Decay2.ar(trig, 0.003, 0.14) * 0.5;
    Out.ar(out, Pan2.ar(dc.((chirp + chirp2) * env * g * amp * 1.6), SinOsc.kr(0.3, 0, 0.6)));
  }).writeDefFile(dir);

  // ---------- textures ----------
  SynthDef(\rk_vinyl, { |out = 10, dur = 5.0, amp = 0.25, freq = 3000, density = 0.5, pan = 0|
    var g = hold.(dur, 0.3);
    var env = EnvGen.kr(Env([0, 1, 1, 0], [0.3, (dur - 0.6).max(0.01), 0.3], \sin));
    var crackle = HPF.ar(WhiteNoise.ar(0.3), 1800) * Decay2.ar(Dust.ar(4 + (density * 40)), 0.0003, 0.004);
    var hiss = HPF.ar(WhiteNoise.ar(0.08), freq);
    Out.ar(out, Pan2.ar(dc.((crackle + (hiss * 0.4)) * env * g * amp * 4.2), pan));
  }).writeDefFile(dir);

  // color: 0 = white-ish, 1 = pink/rumbly; freq = centre colour
  SynthDef(\rk_noise_bed, { |out = 10, dur = 3.0, amp = 0.3, freq = 2000, color = 0.5, pan = 0|
    var g = hold.(dur, 0.3);
    var env = EnvGen.kr(Env([0, 1, 1, 0], [0.3, (dur - 0.6).max(0.1), 0.3], \sin));
    var noise = Mix([WhiteNoise.ar(0.7 * (1 - color)), PinkNoise.ar(0.7 * color)]) + (SinOsc.ar(50, 0, 0.3 * color) ! 2);
    var filt = LPF.ar(noise, freq * 2) + (BPF.ar(noise, freq, 0.8) * 0.4);
    Out.ar(out, Pan2.ar(dc.(filt * env * g * amp * 1.5), pan));
  }).writeDefFile(dir);
};
)
