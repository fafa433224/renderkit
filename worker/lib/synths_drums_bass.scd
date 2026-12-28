// RenderKit v2 — SynthDefs part 1: drums & bass ( buses: drums 4, bass 6 ).
// Every voice ends with LeakDC(Median(3, sig)); envelopes complete and free the node.
(
var dc = { |sig| LeakDC.ar(Median.ar(3, sig)) };
var perc = { |dur, curve = -4, atk = 0.003|
  EnvGen.kr(Env.perc(atk, (dur - atk).max(0.001), 1, curve), doneAction: 2) };
var hold = { |dur, rel = 0.05|
  EnvGen.kr(Env([1, 1, 0], [(dur - rel).max(0.001), 0.05.max(rel)].max(0.01)), doneAction: 2) };

~rkDefsDrums = { |dir = nil |
  SynthDef(\rk_kick, { |out = 4, dur = 0.38, amp = 0.95, freq = 52, punch = 0.6, pan = 0|
    var env = EnvGen.kr(Env.perc(0.002, dur.max(0.05), 1, -6), doneAction: 2);
    var pEnv = EnvGen.kr(Env([freq * 5.2, freq * 1.9, freq], [0.004, 0.075], \exp));
    var body = SinOsc.ar(pEnv) * env;
    var click = HPF.ar(WhiteNoise.ar(0.5), 1800) * EnvGen.kr(Env.perc(0.0005, 0.012, 1, -3)) * punch;
    var tick = SinOsc.ar(freq * 8) * EnvGen.kr(Env.perc(0.0005, 0.02, 1, -4)) * (punch * 0.5);
    var raw = (body + click + tick) * amp;
    var sat = (raw * 1.4).tanh * (1 / 1.4);
    Out.ar(out, Pan2.ar(dc.(sat), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_snare, { |out = 4, dur = 0.22, amp = 0.7, freq = 185, tone = 0.55, pan = 0|
    var env = perc.(dur, -5);
    var body = SinOsc.ar(freq * EnvGen.kr(Env([1.7, 1.0], [0.03], \exp))) * env * tone;
    var body2 = SinOsc.ar(freq * 1.6) * perc.(dur * 0.6, -6) * (tone * 0.5);
    var noise = WhiteNoise.ar(0.8) * env;
    var snap = BPF.ar(noise, 3200, 0.6) + (HPF.ar(noise, 5500) * 0.6);
    Out.ar(out, Pan2.ar(dc.((body + body2 + (snap * 1.2)) * amp), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_clap, { |out = 4, dur = 0.24, amp = 0.65, freq = 1400, bursts = 3, pan = 0|
    var env = EnvGen.kr(Env.perc(0.001, dur, 1, -3), doneAction: 2);
    var trig = Mix.fill(6, { |i| Impulse.ar(0, i * 0.011) * ((i + 1) <= bursts) });
    var tail = EnvGen.kr(Env([0, 0, 1, 0], [0, 0.03, dur.max(0.05)], [0, 2, -4]));
    var raw = BPF.ar(WhiteNoise.ar(0.9), freq, 0.9) * ((trig * 0.5) + tail) * env * amp * 1.6;
    Out.ar(out, Pan2.ar(dc.(raw), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_hat, { |out = 4, dur = 0.06, amp = 0.35, freq = 8000, pan = 0|
    var env = perc.(dur, -7, 0.0008);
    var metal = Mix(SinOsc.ar([freq, freq * 2.57, freq * 3.5, freq * 4.19, freq * 5.43]) * 0.06);
    var raw = HPF.ar(WhiteNoise.ar(0.6) + metal, 6500) * env * amp;
    Out.ar(out, Pan2.ar(dc.(raw), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_shaker, { |out = 4, dur = 0.09, amp = 0.3, freq = 5000, accent = 0.5, pan = 0|
    var env = EnvGen.kr(Env([0, 1, 0.4, 0], [0.012, 0.01, dur.max(0.01)], [-3, 0, -5]), doneAction: 2);
    var raw = BPF.ar(WhiteNoise.ar(0.7), freq, 1.1) * env * amp * (0.6 + (accent * 0.4));
    Out.ar(out, Pan2.ar(dc.(raw), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_perc, { |out = 4, dur = 0.22, amp = 0.55, freq = 220, drop = 0.35, pan = 0|
    var env = perc.(dur, -5);
    var tone = SinOsc.ar(freq * EnvGen.kr(Env([1 + drop, 1], [0.03], \exp))) * env;
    var skin = BPF.ar(WhiteNoise.ar(0.15), freq * 3, 1) * perc.(0.03);
    Out.ar(out, Pan2.ar(dc.((tone + skin) * amp), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_rim, { |out = 4, dur = 0.08, amp = 0.5, freq = 1700, pan = 0|
    var env = perc.(dur, -6);
    var raw = ((Impulse.ar(0) * 0.4) + BPF.ar(WhiteNoise.ar(0.8), freq, 6)) * env * amp;
    Out.ar(out, Pan2.ar(dc.(raw), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_crash, { |out = 4, dur = 1.8, amp = 0.45, freq = 6000, decay = 1, pan = 0|
    var env = perc.((dur * decay).max(0.05), -3, 0.001);
    var metal = Mix(SinOsc.ar([freq, freq * 1.34, freq * 1.72, freq * 2.15, freq * 2.61]) * 0.05);
    var raw = HPF.ar(WhiteNoise.ar(0.7) + metal, 3000) * env * amp;
    Out.ar(out, Pan2.ar(dc.(raw), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_bass_sub, { |out = 6, dur = 0.6, amp = 0.6, freq = 48, pan = 0|
    var g = hold.(dur);
    var fund = SinOsc.ar(freq);
    var h2 = SinOsc.ar(freq * 2) * 0.22;
    var raw = (fund + h2) * g * amp;
    var sat = (raw * 1.3).tanh * (1 / 1.3);
    Out.ar(out, Pan2.ar(dc.(sat), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_bass_reese, { |out = 6, dur = 0.8, amp = 0.45, freq = 55, detune = 0.015, cutoff = 700, pan = 0|
    var g = hold.(dur);
    var saws = Mix(Saw.ar([freq * (1 - detune), freq * (1 + detune), freq * (1 - (detune * 2)), freq * (1 + (detune * 2))]) * 0.25);
    var cut = cutoff * EnvGen.kr(Env([0.6, 1, 0.9], [0.03, dur.max(0.01)], \exp));
    var filt = LPF.ar(saws, cut);
    var raw = (filt * g * amp * 2.2).tanh * (1 / 2.2);
    Out.ar(out, Pan2.ar(dc.(raw), pan));
  }).writeDefFile(dir);

  SynthDef(\rk_bass_acid, { |out = 6, dur = 0.25, amp = 0.5, freq = 55, resonance = 0.5, cutoff = 900, accent = 0, pan = 0|
    var g = hold.(dur);
    // numeric curves: an \exp segment starting at level 0 evaluates to NaN (0 * inf)
    var env = EnvGen.kr(Env([0, 1, 0.35, 0], [0.002, 0.05, dur.max(0.01)], [2, -2, -5]), doneAction: 2);
    var fEnv = EnvGen.kr(Env([cutoff * (3 + (accent * 3)), cutoff * (1.4 + accent), cutoff * 0.8], [0.01, dur * 0.5], \exp));
    var q = (1 - (0.85 * resonance)) + accent;
    var filt = RLPF.ar((Saw.ar(freq) * 0.8) + LFPulse.ar(freq, 0.5, 0.5, 0.3), fEnv, q);
    var raw = ((filt * env * amp * 1.8).tanh * (1 / 1.8)) * g;
    Out.ar(out, Pan2.ar(dc.(raw), pan));
  }).writeDefFile(dir);
};
)
