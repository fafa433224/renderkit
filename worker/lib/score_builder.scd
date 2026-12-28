// RenderKit v2 — NRT score builder for sclang.
//
//   sclang score_builder.scd <score.txt> <defsDir> <out.osc> [pluginDirs=a:b:c]
//
// score.txt is one event per line, whitespace separated (no JSON parser needed in sclang):
//   master <name> <value> ...        rk_master arguments (created at t=0, tail of the root group)
//   ev <t> <def> <id> <dur> <name> <value> ...   s_new into group 10 at t, n_free at t + dur + 0.75
//   cset <t> <bus> <value>            control-bus automation (pump envelope)
//   end <t>                           score length
// Every SynthDef is written by the library parts into <defsDir> and loaded with \d_loadDir.
(
var argv = thisProcess.argv;
var scorePath = argv[0];
var defsDir = argv[1];
var outPath = argv[2];
var libDir = PathName(thisProcess.nowExecutingPath).pathOnly;
var parts = ["synths_drums_bass.scd", "synths_instruments.scd", "synths_sfx.scd", "synths_master.scd"];
var nextId = 100;
var nextT = 0;
var score, file, line, tokens, count = 0;
var mkEv, mkCset, mkMaster;
try {

if (argv[3].notNil and: { argv[3].size > 0 }) {
  ~rkPluginDirs = argv[3].split($:) ++ ~rkPluginDirs;
};
(libDir +/+ "synth_library.scd").load;
parts.do { |p| (libDir +/+ p).load };

File.mkdir(defsDir);
PathName(defsDir).filesDo { |p| if (p.extension == "scsyndef", { File.delete(p.fullPath) }) };
~rkLoadSynthDefs.(defsDir);

mkMaster = { |toks|
  var args = toks[1..].clump(2).collect { |pair| [pair[0].asSymbol, pair[1].asFloat] }.flat;
  score = score.add([0.0005, [\s_new, \rk_master, 9000, 1, 0] ++ args]);
};
mkEv = { |toks|
  var t = toks[1].asFloat.max(0.001); // after the group/master bundles at 0.0005
  var def = toks[2].asSymbol;
  var id = nextId;
  var dur = toks[4].asFloat;
  var args = toks[5..].clump(2).collect { |pair| [pair[0].asSymbol, pair[1].asFloat] }.flat;
  nextId = nextId + 1;
  count = count + 1;
  score = score.add([t, [\s_new, def, id, 0, 10] ++ args]);
  score = score.add([(t + dur + 0.75).max(t + 0.05), [\n_free, id]]);
};
mkCset = { |toks|
  var t = toks[1].asFloat.max(0.001); // after the group/master bundles at 0.0005
  score = score.add([t, [\c_set, toks[2].asInteger, toks[3].asFloat]]);
  nextT = nextT.max(t);
};

score = Score([
  [0, [\d_loadDir, PathName(defsDir).absolutePath]],
  [0.0005, [\g_new, 10, 0, 0]]
]);
file = File(scorePath, "r");
line = file.getLine;
while { line.notNil } {
  tokens = line.split($ ).asArray.reject { |s| s.size == 0 };
  if (tokens.size > 0) {
    switch (tokens[0],
      "master", { mkMaster.(tokens) },
      "ev", { mkEv.(tokens) },
      "cset", { mkCset.(tokens) },
      "end", { nextT = nextT.max(tokens[1].asFloat) });
  };
  line = file.getLine;
};
file.close;
score = score.add([(nextT + 0.1).max(0.2), [\c_set, 0, 0]]);
score.sort;
score.write(outPath);
("SC_SCORE_BUILT events=" ++ count ++ " defs=" ++ PathName(defsDir).files.size).postln;
} { |err|
  ("RK_SCORE_ERROR: " ++ err.errorString + " " ++ err).postln;
  1.exit;
};
0.exit;
)
