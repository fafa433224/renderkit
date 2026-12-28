// RenderKit v2 — SuperCollider NRT SynthDef library loader.
// Parts: synths_drums_bass.scd, synths_instruments.scd, synths_sfx.scd, synths_master.scd (each defines a
// ~rkDefs* function; this file defines the plugin probe and chains them). Loaded by score_builder.scd.
// Optional-plugin versions (mi-UGens, MdaPiano, JPverb) only replace the core fallbacks when BOTH the
// sclang class and the scsynth .so exist, so NRT can never fail on a missing UGen.
(
~rkPluginDirs = ["/usr/lib/SuperCollider/plugins", "/usr/local/lib/SuperCollider/plugins", "/usr/lib/supercollider/plugins", "/usr/local/lib/supercollider/plugins"];
~rkHasPlugin = { |name|
  ~rkPluginDirs.any { |d| PathName(d +/+ (name ++ ".so")).isFile or: { PathName(d +/+ (name ++ ".scx")).isFile } }
};
~rkLoadSynthDefs = { |dir = nil |
  var n = 0;
  topEnvironment.keysValuesDo { |k, v|
    if (k.asString.beginsWith("rkDefs"), { v.value(dir); n = n + 1; });
  };
  n
};
"RK_SYNTH_LIB_LOADED".postln;
)
