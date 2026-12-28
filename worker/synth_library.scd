// RenderKit v1 — SuperCollider NRT SynthDef Library & Clean Master Bus
// Signal discipline:
//   - Median.ar removes single-sample impulse crackle
//   - LeakDC.ar removes DC offset on every bus and post-limiter
//   - Resample upsamples nonlinear/FM voices to prevent Nyquist aliasing
//   - Level-weighted saturation (x.tanh * x.abs.min(1)) avoids hard clipping buzz
//   - Resonator banks (MiRings) receive attenuated excitation below 0 dBFS
//   - BGM (bus 16) gets JPverb spatial glue + Compander sidechain ducked under SFX (bus 18)
//   - Limiter.ar(0.96, 0.01) prevents inter-sample overshoot

(
~rkLoadSynthDefs = {
    // 1. SFX: Whoosh (bus 18)
    SynthDef(\rk_whoosh, { |out=18, dur=0.8, amp=0.5, startFreq=220, endFreq=2400, pan=0|
        var env = EnvGen.kr(Env.perc(dur * 0.45, dur * 0.55, 1, \sine), doneAction: 2);
        var fSweep = XLine.kr(startFreq, endFreq, dur);
        var noise = PinkNoise.ar(0.7) + WhiteNoise.ar(0.2);
        var sig = BPF.ar(noise, fSweep, 0.28) * env * amp;
        sig = LeakDC.ar(Median.ar(3, sig));
        Out.ar(out, Pan2.ar(sig, pan));
    }).writeDefFile;

    // 2. SFX: Riser (bus 18)
    SynthDef(\rk_riser, { |out=18, dur=1.5, amp=0.55, startFreq=90, endFreq=1800, pan=0|
        var env, freq, raw, shaped, sig;
        Resample(4);
        env = EnvGen.kr(Env([0.001, 1.0, 0.001], [dur * 0.94, dur * 0.06], \exp), doneAction: 2);
        freq = XLine.kr(startFreq, endFreq, dur);
        raw = SinOsc.ar(freq * 2) + Saw.ar(freq, 0.35);
        shaped = raw.tanh * raw.abs.min(1);
        sig = LPF.ar(shaped, (freq * 4).min(16000)) * env * amp;
        sig = LeakDC.ar(Median.ar(3, sig));
        Out.ar(out, Pan2.ar(sig, pan));
    }).writeDefFile;

    // 3. SFX: Impact (bus 18) — primary t=0 viral transient
    SynthDef(\rk_impact, { |out=18, dur=0.9, amp=0.75, freq=58, pan=0|
        var env = EnvGen.kr(Env.perc(0.002, dur, 1, -5), doneAction: 2);
        var pitchEnv = EnvGen.kr(Env([freq * 3.8, freq, freq * 0.65], [0.025, dur * 0.6], \exp));
        var body = SinOsc.ar(pitchEnv) * 0.75;
        var transient = BPF.ar(WhiteNoise.ar(0.6), 2400, 0.4) * EnvGen.kr(Env.perc(0.001, 0.06));
        var raw = (body + transient) * env * amp;
        var sat = raw.tanh * raw.abs.min(1);
        var sig = LeakDC.ar(Median.ar(3, sat));
        Out.ar(out, Pan2.ar(sig, pan));
    }).writeDefFile;

    // 4. SFX: UI Blip (bus 18)
    SynthDef(\rk_ui_blip, { |out=18, dur=0.14, amp=0.45, freq=1040, pan=0|
        var env = EnvGen.kr(Env.perc(0.002, dur, 1, -6), doneAction: 2);
        var sig = SinOsc.ar(freq * EnvGen.kr(Env([1.0, 1.35], [0.03]))) * env * amp;
        sig = LeakDC.ar(Median.ar(3, sig));
        Out.ar(out, Pan2.ar(sig, pan));
    }).writeDefFile;

    // 5. SFX: Glitch (bus 18)
    SynthDef(\rk_glitch, { |out=18, dur=0.22, amp=0.4, freq=320, rate=28, pan=0|
        var env = EnvGen.kr(Env.perc(0.003, dur, 1, -4), doneAction: 2);
        var step = LFNoise0.ar(rate).range(0.5, 2.8);
        var osc = SinOsc.ar(freq * step, SinOsc.ar(freq * 1.414) * 2.2);
        var sig = HPF.ar(osc * env * amp, 120);
        sig = LeakDC.ar(Median.ar(5, sig));
        Out.ar(out, Pan2.ar(sig, pan));
    }).writeDefFile;

    // 6. Drum: Kick (bus 18)
    SynthDef(\rk_kick, { |out=18, dur=0.35, amp=0.75, freq=52, pan=0|
        var env = EnvGen.kr(Env.perc(0.002, dur, 1, -6), doneAction: 2);
        var pEnv = EnvGen.kr(Env([freq * 3.2, freq * 1.1, freq], [0.015, 0.08], \exp));
        var click = HPF.ar(Impulse.ar(0), 1200) * 0.25;
        var raw = (SinOsc.ar(pEnv) + click) * env * amp;
        var sig = LeakDC.ar(Median.ar(3, raw.tanh * raw.abs.min(1)));
        Out.ar(out, Pan2.ar(sig, pan));
    }).writeDefFile;

    // 7. Drum: Snare (bus 18)
    SynthDef(\rk_snare, { |out=18, dur=0.24, amp=0.55, freq=185, pan=0|
        var env = EnvGen.kr(Env.perc(0.002, dur, 1, -5), doneAction: 2);
        var tone = SinOsc.ar(freq * EnvGen.kr(Env([1.7, 1.0], [0.03]))) * EnvGen.kr(Env.perc(0.001, 0.1));
        var snap = BPF.ar(WhiteNoise.ar(0.75), 3200, 0.65) * env;
        var sig = LeakDC.ar(Median.ar(3, (tone * 0.55 + snap) * amp));
        Out.ar(out, Pan2.ar(sig, pan));
    }).writeDefFile;

    // 8. Drum: Hat (bus 18)
    SynthDef(\rk_hat, { |out=18, dur=0.09, amp=0.32, freq=7800, pan=0|
        var env = EnvGen.kr(Env.perc(0.001, dur, 1, -7), doneAction: 2);
        var sig = HPF.ar(WhiteNoise.ar(0.8), freq) * env * amp;
        sig = LeakDC.ar(Median.ar(3, sig));
        Out.ar(out, Pan2.ar(sig, pan));
    }).writeDefFile;

    // 9. Bass: Sub Bass (bus 16) — phone-speaker harmonic + sub anchor
    SynthDef(\rk_sub_bass, { |out=16, dur=1.0, amp=0.6, freq=48, pan=0|
        var env = EnvGen.kr(Env.linen(0.01, dur * 0.8, dur * 0.19, 1, \sine), doneAction: 2);
        var fund = SinOsc.ar(freq);
        var harm2 = SinOsc.ar(freq * 2) * 0.22; // Ensures 60Hz+ phone speaker presence
        var raw = (fund + harm2) * env * amp;
        var sig = LeakDC.ar(Median.ar(3, raw.tanh * raw.abs.min(1)));
        Out.ar(out, Pan2.ar(sig, pan));
    }).writeDefFile;

    // 10. Bass: Reese (bus 16)
    SynthDef(\rk_reese, { |out=16, dur=1.5, amp=0.45, freq=55, detune=0.012, pan=0|
        var env = EnvGen.kr(Env.linen(0.03, dur * 0.8, dur * 0.17, 1, \sine), doneAction: 2);
        var saws = Saw.ar([freq * (1 - detune), freq * (1 + detune)], 0.35).sum;
        var filt = RLPF.ar(saws, XLine.kr(320, 900, dur).min(4000), 0.45);
        var sat = filt.tanh * filt.abs.min(1);
        var sig = LeakDC.ar(Median.ar(3, sat * env * amp));
        Out.ar(out, Pan2.ar(sig, pan));
    }).writeDefFile;

    // 11. Melodic: Piano via MdaPiano (bus 16)
    SynthDef(\rk_piano, { |out=16, dur=1.8, amp=0.5, freq=261.63, vel=85, pan=0|
        var env = EnvGen.kr(Env.linen(0.004, dur * 0.75, dur * 0.24, 1, \sine), doneAction: 2);
        var piano = MdaPiano.ar(freq, gate: 1, vel: vel, decay: 0.8, release: 0.6, stereo: 0.4, sustain: 0);
        var sig = LeakDC.ar(Median.ar(3, piano * env * amp));
        Out.ar(out, Balance2.ar(sig[0], sig[1], pan));
    }).writeDefFile;

    // 12. Melodic: String Pluck via MiRings (bus 16) — attenuated input rule
    SynthDef(\rk_string_pluck, { |out=16, dur=1.6, amp=0.55, freq=220, bright=0.65, damp=0.72, pos=0.35, pan=0|
        var env = EnvGen.kr(Env.linen(0.002, dur * 0.8, dur * 0.19, 1, \sine), doneAction: 2);
        var trig = Impulse.ar(0);
        // Attenuate excitation input so resonator bank sum remains safely below 0 dBFS
        var exc = PinkNoise.ar(0.18) * EnvGen.ar(Env.perc(0.001, 0.012));
        var rings = MiRings.ar(exc, trig: trig, pit: freq.cpsmidi, struct: 0.25, bright: bright, damp: damp, pos: pos, model: 0);
        var sat = rings.tanh * rings.abs.min(1);
        var sig = LeakDC.ar(Median.ar(3, sat * env * amp));
        Out.ar(out, Balance2.ar(sig[0], sig[1], pan));
    }).writeDefFile;

    // 13. Melodic: FM Bell with irrational modulator ratio (bus 16)
    SynthDef(\rk_fm_bell, { |out=16, dur=1.8, amp=0.45, freq=440, ratio=1.414213, index=3.2, pan=0|
        var env, modEnv, fm, sig;
        Resample(4);
        env = EnvGen.kr(Env.perc(0.003, dur, 1, -5), doneAction: 2);
        modEnv = EnvGen.kr(Env.perc(0.002, dur * 0.65, 1, -4));
        fm = SinOsc.ar(freq + (SinOsc.ar(freq * ratio) * freq * index * modEnv));
        sig = LPF.ar(fm, 15000) * env * amp;
        sig = LeakDC.ar(Median.ar(3, sig));
        Out.ar(out, Pan2.ar(sig, pan));
    }).writeDefFile;

    // 14. Melodic: Pad via MiPlaits (bus 16)
    SynthDef(\rk_pad, { |out=16, dur=3.0, amp=0.42, freq=220, engine=4, harm=0.45, timbre=0.55, morph=0.5, pan=0|
        var env = EnvGen.kr(Env.linen(0.18, dur * 0.6, dur * 0.22, 1, \sine), doneAction: 2);
        var plaits = MiPlaits.ar(
            pitch: freq.cpsmidi,
            engine: engine,
            harm: harm,
            timbre: timbre,
            morph: morph
        );
        var sig = LeakDC.ar(Median.ar(3, plaits * env * amp));
        Out.ar(out, Balance2.ar(sig[0], sig[1], pan));
    }).writeDefFile;

    // 15. Generative: Granular Cloud via GrainFM (bus 16, zero external buffer dependency)
    SynthDef(\rk_granular, { |out=16, dur=2.5, amp=0.45, freq=260, density=22, grainDur=0.075, pan=0|
        var env, trig, modRatio, index, grains, sig;
        env = EnvGen.kr(Env.linen(0.1, dur * 0.75, dur * 0.15, 1, \sine), doneAction: 2);
        trig = Dust.ar(density);
        modRatio = Line.kr(1.414, 2.236, dur);
        index = LFNoise1.kr(3).range(0.6, 3.2);
        grains = GrainFM.ar(2, trig, grainDur, freq * LFNoise0.kr(density * 0.5).range(0.75, 1.5), freq * modRatio, index, pan + TRand.kr(-0.45, 0.45, trig));
        sig = LeakDC.ar(Median.ar(3, (grains * 0.55) * env * amp));
        Out.ar(out, sig);
    }).writeDefFile;

    // 16. Generative: Physical Simulation via MiElements (bus 16)
    SynthDef(\rk_elements, { |out=16, dur=2.4, amp=0.48, freq=196, bow=0.4, blow=0.25, strike=0.5, damp=0.65|
        var env = EnvGen.kr(Env.linen(0.05, dur * 0.7, dur * 0.25, 1, \sine), doneAction: 2);
        var trig = Impulse.kr(0);
        var elem = MiElements.ar(
            gate: 1,
            pit: freq.cpsmidi,
            strength: 0.6,
            bow_level: bow,
            blow_level: blow,
            strike_level: strike,
            damp: damp,
            geom: 0.35,
            bright: 0.55
        );
        var sig = LeakDC.ar(Median.ar(3, elem * env * amp));
        Out.ar(out, sig);
    }).writeDefFile;

    // 17. Generative: Spectral Smear / Freeze Pad (bus 16)
    SynthDef(\rk_spectral_pad, { |out=16, dur=2.5, amp=0.4, freq=180, smear=0.6|
        var env, src, chain, spec, sig;
        env = EnvGen.kr(Env.linen(0.12, dur * 0.7, dur * 0.18, 1, \sine), doneAction: 2);
        src = Saw.ar([freq, freq * 1.005], 0.25).sum;
        chain = FFT(LocalBuf(2048), src);
        chain = PV_MagSmear(chain, smear * 12);
        spec = IFFT(chain);
        sig = LeakDC.ar(Median.ar(3, spec * env * amp));
        Out.ar(out, Pan2.ar(sig, 0));
    }).writeDefFile;

    // Master Bus Chain: LeakDC -> JPverb (BGM bus 16) -> Compander sidechain (16 under 18) -> Limiter(0.96, 0.01) -> LeakDC
    SynthDef(\rk_master, {
        var bgm = LeakDC.ar(In.ar(16, 2));
        var sfx = LeakDC.ar(In.ar(18, 2));
        var bgmWet = JPverb.ar(bgm, t60: 2.5, damp: 0.4, size: 1.2, earlyDiff: 0.707, modDepth: 0.1, modFreq: 2.0);
        var bgmMix = (bgm * 0.72) + (bgmWet * 0.28);
        // Duck BGM smoothly under SFX transients (fast attack 0.01s, smooth release 0.2s)
        var bgmDucked = Compander.ar(
            bgmMix, sfx,
            thresh: 0.12,
            slopeBelow: 1.0,
            slopeAbove: 0.35,
            clampTime: 0.01,
            relaxTime: 0.2
        );
        var mix = bgmDucked + sfx;
        mix = Limiter.ar(mix, 0.96, 0.01);
        mix = LeakDC.ar(mix);
        Out.ar(0, mix);
    }).writeDefFile;
};
)
