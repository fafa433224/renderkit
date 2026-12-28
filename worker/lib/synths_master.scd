// RenderKit v2 — SynthDefs part 4: mastering bus.
// drums(4) + bass(6) + music(8) + sfx(10) -> pump sidechain (control bus 20, set by the arranger on each kick)
// -> reverb send (drums, music, sfx) -> 24 Hz low cut + air shelf -> glue Compander -> Limiter -> master out.
// Final loudness (-14 LUFS / -1 dBTP) is normalised by ffmpeg afterwards (worker/lib/audio_engine.js).
(
var dc = { |sig| LeakDC.ar(Median.ar(3, sig)) };
var hasJPverb = \JPverb.asClass.notNil and: ~rkHasPlugin.("JPverb");

~rkDefsMaster = { |dir = nil |
  SynthDef(\rk_master, { |drumsAmp = 1, bassAmp = 1, musicAmp = 1, sfxAmp = 1, revWet = 0.35, revT60 = 2.4, pumpAmt = 0, pumpBus = 20|
    var pump = Lag.kr(In.kr(pumpBus, 1), 0.08);
    var pumpGain = (1 - pumpAmt) + (pumpAmt * pump);
    var pumpMusic = (1 - (pumpAmt * 0.5)) + ((pumpAmt * 0.5) * pump);
    var drums = dc.(In.ar(4, 2) * drumsAmp);
    var bass = dc.(In.ar(6, 2) * bassAmp * pumpGain);
    var music = dc.(In.ar(8, 2) * musicAmp * pumpMusic);
    var sfx = dc.(In.ar(10, 2) * sfxAmp);
    var dry = drums + bass + music + sfx;
    var send = (drums * 0.25) + (music * 0.8) + (sfx * 0.9);
    var wet = FreeVerb.ar(send, 0.55, (revT60 / 4).clip(0.15, 0.95));
    var mix = (dry + (wet * revWet * 0.6)) * 0.45; // headroom: the limiter only catches peaks (loudness is normalised later)
    mix = HPF.ar(mix, 24);
    mix = HighShelf.ar(mix, 9000, 1.5, 1.5);
    mix = Compander.ar(mix, mix, 0.18, 1, 0.5, 0.008, 0.25);
    mix = Limiter.ar(mix, 0.95, 0.005);
    Out.ar(0, LeakDC.ar(mix));
  }).writeDefFile(dir);
  if (hasJPverb) {
    SynthDef(\rk_master, { |drumsAmp = 1, bassAmp = 1, musicAmp = 1, sfxAmp = 1, revWet = 0.35, revT60 = 2.4, pumpAmt = 0, pumpBus = 20|
      var pump = Lag.kr(In.kr(pumpBus, 1), 0.08);
      var pumpGain = (1 - pumpAmt) + (pumpAmt * pump);
      var pumpMusic = (1 - (pumpAmt * 0.5)) + ((pumpAmt * 0.5) * pump);
      var drums = dc.(In.ar(4, 2) * drumsAmp);
      var bass = dc.(In.ar(6, 2) * bassAmp * pumpGain);
      var music = dc.(In.ar(8, 2) * musicAmp * pumpMusic);
      var sfx = dc.(In.ar(10, 2) * sfxAmp);
      var dry = drums + bass + music + sfx;
      var send = (drums * 0.25) + (music * 0.8) + (sfx * 0.9);
      var wet = JPverb.ar(send, t60: revT60.clip(0.3, 8), damp: 0.45, size: 1.3, earlyDiff: 0.707, modDepth: 0.12, modFreq: 2.0);
      var mix = (dry + (wet * revWet * 0.5)) * 0.45; // headroom: the limiter only catches peaks (loudness is normalised later)
      mix = HPF.ar(mix, 24);
      mix = HighShelf.ar(mix, 9000, 1.5, 1.5);
      mix = Compander.ar(mix, mix, 0.18, 1, 0.5, 0.008, 0.25);
      mix = Limiter.ar(mix, 0.95, 0.005);
      Out.ar(0, LeakDC.ar(mix));
    }).writeDefFile(dir);
  };
};
)
