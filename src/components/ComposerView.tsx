import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Eye,
  Play,
  Plus,
  Send,
  SkipBack,
  SkipForward,
  Square,
  Trash2,
  Volume2,
} from "lucide-react";
import { RenderKitAudioPreview } from "../lib/audioPreview";
import {
  buildMcpPayload,
  expandCutTimes,
  SHADER_HARMONIC_FIELD,
  SHADER_KINETIC_GRID,
  SHADER_TORUS_PULSE,
  validateComposition,
} from "../lib/renderkitRuntime";
import type { AspectRatio, AudioGraphNode, RenderComposition, SynthDefName } from "../types/renderkit";
import { ShaderCanvas } from "./ShaderCanvas";

interface ComposerViewProps {
  composition: RenderComposition;
  onChange: (next: RenderComposition) => void;
  onJobSubmitted: (jobId: string) => void;
}

type EditorTab = "visual" | "audio" | "rhythm" | "contract";

const SYNTH_OPTIONS: Array<{ value: SynthDefName; label: string; bus: 16 | 18 }> = [
  { value: "rk_impact", label: "\\rk_impact (Transient)", bus: 18 },
  { value: "rk_riser", label: "\\rk_riser (Sweep)", bus: 18 },
  { value: "rk_whoosh", label: "\\rk_whoosh (Air)", bus: 18 },
  { value: "rk_kick", label: "\\rk_kick (Drum)", bus: 18 },
  { value: "rk_snare", label: "\\rk_snare (Drum)", bus: 18 },
  { value: "rk_hat", label: "\\rk_hat (Drum)", bus: 18 },
  { value: "rk_ui_blip", label: "\\rk_ui_blip (UI)", bus: 18 },
  { value: "rk_glitch", label: "\\rk_glitch (FM Glitch)", bus: 18 },
  { value: "rk_sub_bass", label: "\\rk_sub_bass (Sub Anchor)", bus: 16 },
  { value: "rk_reese", label: "\\rk_reese (Bass)", bus: 16 },
  { value: "rk_string_pluck", label: "\\rk_string_pluck (MiRings)", bus: 16 },
  { value: "rk_fm_bell", label: "\\rk_fm_bell (Irrational FM)", bus: 16 },
  { value: "rk_pad", label: "\\rk_pad (MiPlaits)", bus: 16 },
  { value: "rk_piano", label: "\\rk_piano (MdaPiano)", bus: 16 },
  { value: "rk_granular", label: "\\rk_granular (TGrains)", bus: 16 },
  { value: "rk_elements", label: "\\rk_elements (MiElements)", bus: 16 },
  { value: "rk_spectral_pad", label: "\\rk_spectral_pad (PV_MagSmear)", bus: 16 },
];

export function ComposerView({ composition, onChange, onJobSubmitted }: ComposerViewProps) {
  const [activeTab, setActiveTab] = useState<EditorTab>("visual");
  const [frame, setFrame] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [showSafeZones, setShowSafeZones] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [submitFeedback, setSubmitFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedPayload, setCopiedPayload] = useState(false);

  const audioRef = useRef<RenderKitAudioPreview | null>(null);

  const totalFrames = Math.max(1, Math.round(composition.fps * composition.duration));
  const timelineEvents = useMemo(
    () =>
      composition.audioGraph.map((n) => ({
        time: n.time,
        type: n.type,
        intensity: n.amp,
        synth: n.type,
        freq: n.freq,
        dur: n.dur,
      })),
    [composition.audioGraph]
  );

  const cutTimes = useMemo(
    () =>
      expandCutTimes(
        composition.explicitCuts,
        composition.accelerando,
        composition.beatLock,
        timelineEvents,
        composition.duration
      ),
    [composition.explicitCuts, composition.accelerando, composition.beatLock, timelineEvents, composition.duration]
  );

  const validations = useMemo(() => validateComposition(composition, cutTimes), [composition, cutTimes]);

  useEffect(() => {
    if (!isPlaying) {
      audioRef.current?.stop();
      return;
    }
    if (!audioRef.current) {
      audioRef.current = new RenderKitAudioPreview();
    }
    audioRef.current.scheduleGraph(composition.audioGraph, frame / composition.fps);

    const intervalMs = Math.max(16, Math.round(1000 / composition.fps));
    const timer = window.setInterval(() => {
      setFrame((prev) => {
        if (prev + 1 >= totalFrames) {
          setIsPlaying(false);
          return 0;
        }
        return prev + 1;
      });
    }, intervalMs);

    return () => {
      window.clearInterval(timer);
      audioRef.current?.stop();
    };
  }, [isPlaying, composition.fps, totalFrames]);

  const setAspect = (aspect: AspectRatio) => {
    const dims =
      aspect === "9:16" ? { width: 720, height: 1280 } : aspect === "1:1" ? { width: 720, height: 720 } : { width: 1280, height: 720 };
    onChange({ ...composition, aspect, ...dims });
  };

  const addAudioNode = () => {
    const nextNode: AudioGraphNode = {
      id: `n_${Date.now()}`,
      type: "rk_string_pluck",
      time: Number((frame / composition.fps).toFixed(2)),
      dur: 1.2,
      freq: 293.66,
      amp: 0.6,
      bus: 16,
    };
    onChange({ ...composition, audioGraph: [...composition.audioGraph, nextNode] });
  };

  const updateAudioNode = (id: string, patch: Partial<AudioGraphNode>) => {
    onChange({
      ...composition,
      audioGraph: composition.audioGraph.map((n) => (n.id === id ? { ...n, ...patch } : n)),
    });
  };

  const removeAudioNode = (id: string) => {
    onChange({
      ...composition,
      audioGraph: composition.audioGraph.filter((n) => n.id !== id),
    });
  };

  const handleSubmitRender = async () => {
    setSubmitting(true);
    setSubmitFeedback(null);
    try {
      const payload = buildMcpPayload(composition, cutTimes);
      const res = await fetch("/render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setSubmitFeedback({ ok: false, text: `HTTP ${res.status}: ${data.error || "Submission rejected"}` });
      } else {
        setSubmitFeedback({ ok: true, text: `Queued ${data.jobId} (${data.mode}). Switching to Pipeline monitor...` });
        onJobSubmitted(data.jobId);
      }
    } catch (err) {
      setSubmitFeedback({ ok: false, text: err instanceof Error ? err.message : "Network error" });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyPayload = async () => {
    const payload = buildMcpPayload(composition, cutTimes);
    await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
    setCopiedPayload(true);
    setTimeout(() => setCopiedPayload(false), 1800);
  };

  return (
    <section className="max-w-[1360px] mx-auto px-6 py-8">
      {/* Workbench Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-6 border-b border-zinc-800/80">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-50">
            Code-to-Video & Sound Composer
          </h1>
          <p className="text-sm text-zinc-400 mt-1">
            Deterministic virtual clock (<code className="text-zinc-200">window.__SEEK__</code>) synchronized with SuperCollider NRT and viral framing rules.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleCopyPayload}
            className="px-3.5 py-2 text-xs font-medium bg-zinc-900 border border-zinc-700 text-zinc-200 rounded-lg hover:border-zinc-500 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" />
            {copiedPayload ? "Copied MCP JSON" : "Copy MCP JSON"}
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={handleSubmitRender}
            className="px-4 py-2 text-xs font-semibold bg-[#F2B705] text-zinc-950 rounded-lg hover:bg-[#eab308] disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            {submitting ? "Submitting..." : "Submit Render Job"}
          </button>
        </div>
      </div>

      {submitFeedback && (
        <div
          className={`mt-4 px-4 py-2.5 rounded-lg border text-xs flex items-center gap-2 ${
            submitFeedback.ok
              ? "bg-emerald-950/40 border-emerald-800 text-emerald-300"
              : "bg-red-950/40 border-red-800 text-red-300"
          }`}
        >
          {submitFeedback.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
          <span>{submitFeedback.text}</span>
        </div>
      )}

      {/* Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 mt-6 items-start">
        {/* Left: Live Deterministic Viewport */}
        <div className="lg:col-span-5 bg-[#0E0E11] border border-zinc-800 rounded-xl p-5">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div className="text-xs font-mono text-zinc-400 tabular-nums">
              {composition.width}x{composition.height} · {composition.fps} fps · Seed #{composition.id.slice(-4)}
            </div>
            <button
              type="button"
              onClick={() => setShowSafeZones((s) => !s)}
              className={`px-2.5 py-1 text-xs rounded-md border flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                showSafeZones
                  ? "border-[#F2B705]/60 text-[#F2B705] bg-[#F2B705]/10"
                  : "border-zinc-700 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Eye className="w-3 h-3" />
              Safe Zones
            </button>
          </div>

          <div className="flex justify-center bg-[#050505] rounded-xl p-4 border border-zinc-800/80">
            <div className={composition.aspect === "9:16" ? "w-full max-w-[290px]" : "w-full"}>
              <ShaderCanvas
                shaderSource={composition.shaderSource}
                aspect={composition.aspect}
                frame={frame}
                fps={composition.fps}
                seedKey={composition.id}
                events={timelineEvents}
                cutTimes={cutTimes}
                headlineText={composition.headlineText}
                sublineText={composition.sublineText}
                showSafeZones={showSafeZones}
              />
            </div>
          </div>

          {/* Virtual Clock Scrubber */}
          <div className="mt-4 space-y-3">
            <input
              type="range"
              min={0}
              max={totalFrames - 1}
              value={frame}
              onChange={(e) => {
                setIsPlaying(false);
                setFrame(Number(e.target.value));
              }}
              aria-label="Seek frame"
              className="w-full accent-[#F2B705] cursor-pointer"
            />

            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setIsPlaying(false);
                    setFrame(0);
                  }}
                  title="Jump to Frame 0 (Hook Check)"
                  className="p-2 bg-zinc-900 border border-zinc-700 rounded-lg text-zinc-200 hover:border-zinc-500 cursor-pointer"
                >
                  <SkipBack className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setIsPlaying((p) => !p)}
                  className="px-3.5 py-2 text-xs font-semibold bg-[#F2B705] text-zinc-950 rounded-lg hover:bg-[#eab308] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {isPlaying ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  {isPlaying ? "Stop" : "Play Sync"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsPlaying(false);
                    setFrame((f) => (f + 1) % totalFrames);
                  }}
                  title="Step +1 frame"
                  className="p-2 bg-zinc-900 border border-zinc-700 rounded-lg text-zinc-200 hover:border-zinc-500 cursor-pointer"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="text-xs font-mono text-zinc-300 tabular-nums">
                f={String(frame).padStart(3, "0")}/{totalFrames} · {(frame / composition.fps).toFixed(2)}s
              </div>
            </div>
          </div>

          {/* Live Validation Summary */}
          <div className="mt-5 pt-4 border-t border-zinc-800 space-y-2">
            {validations.map((v) => (
              <div key={v.id} className="flex items-start gap-2 text-xs">
                {v.passed ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle
                    className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                      v.severity === "error" ? "text-red-400" : "text-amber-400"
                    }`}
                  />
                )}
                <div>
                  <span className="font-medium text-zinc-200">{v.label}:</span>{" "}
                  <span className="text-zinc-400">{v.detail}</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Right: Tabbed Composition Controls */}
        <div className="lg:col-span-7 bg-[#0E0E11] border border-zinc-800 rounded-xl overflow-hidden">
          <div className="flex flex-wrap items-center gap-1 p-2 border-b border-zinc-800 bg-zinc-950/60" role="tablist">
            {(
              [
                { id: "visual", label: "Scene & GLSL Shader" },
                { id: "audio", label: "Audio Graph (17 SynthDefs)" },
                { id: "rhythm", label: "Rhythm & Cuts" },
                { id: "contract", label: "Voiceover & Guardrails" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === tab.id
                    ? "bg-zinc-800 text-zinc-50"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="p-6">
            {activeTab === "visual" && (
              <div className="space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Title</label>
                    <input
                      type="text"
                      value={composition.title}
                      onChange={(e) => onChange({ ...composition, title: e.target.value })}
                      className="w-full px-3 py-2 text-sm bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:border-[#F2B705]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Aspect & Canvas</label>
                    <div className="flex gap-1.5">
                      {(["9:16", "16:9", "1:1"] as const).map((a) => (
                        <button
                          key={a}
                          type="button"
                          onClick={() => setAspect(a)}
                          className={`flex-1 py-2 text-xs font-medium rounded-lg border whitespace-nowrap cursor-pointer ${
                            composition.aspect === a
                              ? "border-[#F2B705] text-[#F2B705] bg-[#F2B705]/10"
                              : "border-zinc-800 text-zinc-400 bg-zinc-950 hover:text-zinc-200"
                          }`}
                        >
                          {a}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Kinetic Headline</label>
                    <input
                      type="text"
                      value={composition.headlineText}
                      onChange={(e) => onChange({ ...composition, headlineText: e.target.value })}
                      className="w-full px-3 py-2 text-sm bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:border-[#F2B705]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Kinetic Subline</label>
                    <input
                      type="text"
                      value={composition.sublineText}
                      onChange={(e) => onChange({ ...composition, sublineText: e.target.value })}
                      className="w-full px-3 py-2 text-sm bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:border-[#F2B705]"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <label className="text-xs font-medium text-zinc-400">
                      GLSL Fragment Shader (WebGL2 · <code className="text-zinc-300">u_time, u_energy, u_cut, u_seed</code>)
                    </label>
                    <div className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => onChange({ ...composition, shaderSource: SHADER_TORUS_PULSE })}
                        className="text-zinc-400 hover:text-[#F2B705] cursor-pointer"
                      >
                        Load Raymarch SDF
                      </button>
                      <span className="text-zinc-700">/</span>
                      <button
                        type="button"
                        onClick={() => onChange({ ...composition, shaderSource: SHADER_HARMONIC_FIELD })}
                        className="text-zinc-400 hover:text-[#F2B705] cursor-pointer"
                      >
                        Load Wave Field
                      </button>
                      <span className="text-zinc-700">/</span>
                      <button
                        type="button"
                        onClick={() => onChange({ ...composition, shaderSource: SHADER_KINETIC_GRID })}
                        className="text-zinc-400 hover:text-[#F2B705] cursor-pointer"
                      >
                        Load Kinetic Grid
                      </button>
                    </div>
                  </div>
                  <textarea
                    rows={14}
                    value={composition.shaderSource}
                    onChange={(e) => onChange({ ...composition, shaderSource: e.target.value })}
                    spellCheck={false}
                    className="w-full p-3 text-xs font-mono bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-200 focus:outline-none focus:border-[#F2B705] leading-relaxed"
                  />
                </div>
              </div>
            )}

            {activeTab === "audio" && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-zinc-100">SuperCollider NRT Primitive Graph</h2>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      Bus 18 (SFX) ducks Bus 16 (BGM + JPverb) via Compander, guarded by Median, LeakDC, and Limiter(0.96).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={addAudioNode}
                    className="px-3 py-1.5 text-xs font-medium bg-[#F2B705] text-zinc-950 rounded-lg hover:bg-[#eab308] flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Node
                  </button>
                </div>

                <div className="divide-y divide-zinc-800 border border-zinc-800 rounded-lg overflow-hidden">
                  {composition.audioGraph.map((node) => (
                    <div key={node.id} className="p-3 bg-zinc-950/80 grid grid-cols-12 gap-2 items-center text-xs">
                      <div className="col-span-12 sm:col-span-4">
                        <select
                          value={node.type}
                          onChange={(e) => {
                            const val = e.target.value as SynthDefName;
                            const found = SYNTH_OPTIONS.find((o) => o.value === val);
                            updateAudioNode(node.id, { type: val, bus: found?.bus || 16 });
                          }}
                          className="w-full px-2 py-1.5 bg-zinc-900 border border-zinc-800 rounded text-zinc-200 font-mono text-xs"
                        >
                          {SYNTH_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="col-span-3 sm:col-span-2">
                        <label className="block text-[10px] text-zinc-500">Time (s)</label>
                        <input
                          type="number"
                          step="0.05"
                          min={0}
                          max={composition.duration}
                          value={node.time}
                          onChange={(e) => updateAudioNode(node.id, { time: Number(e.target.value) })}
                          className="w-full px-2 py-1 bg-zinc-900 border border-zinc-800 rounded font-mono text-zinc-100 tabular-nums"
                        />
                      </div>

                      <div className="col-span-3 sm:col-span-2">
                        <label className="block text-[10px] text-zinc-500">Freq (Hz)</label>
                        <input
                          type="number"
                          step="1"
                          min={24}
                          max={8000}
                          value={node.freq}
                          onChange={(e) => updateAudioNode(node.id, { freq: Number(e.target.value) })}
                          className="w-full px-2 py-1 bg-zinc-900 border border-zinc-800 rounded font-mono text-zinc-100 tabular-nums"
                        />
                      </div>

                      <div className="col-span-3 sm:col-span-2">
                        <label className="block text-[10px] text-zinc-500">Dur (s)</label>
                        <input
                          type="number"
                          step="0.1"
                          min={0.05}
                          max={15}
                          value={node.dur}
                          onChange={(e) => updateAudioNode(node.id, { dur: Number(e.target.value) })}
                          className="w-full px-2 py-1 bg-zinc-900 border border-zinc-800 rounded font-mono text-zinc-100 tabular-nums"
                        />
                      </div>

                      <div className="col-span-3 sm:col-span-2 flex items-end justify-end gap-1 pt-3 sm:pt-0">
                        <button
                          type="button"
                          title="Audition SynthDef"
                          onClick={() => {
                            if (!audioRef.current) audioRef.current = new RenderKitAudioPreview();
                            audioRef.current.previewSingleNode(node);
                          }}
                          className="p-1.5 text-zinc-300 bg-zinc-900 border border-zinc-800 rounded hover:border-[#F2B705] cursor-pointer"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Remove node"
                          onClick={() => removeAudioNode(node.id)}
                          className="p-1.5 text-zinc-400 bg-zinc-900 border border-zinc-800 rounded hover:text-red-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {activeTab === "rhythm" && (
              <div className="space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Duration (s)</label>
                    <input
                      type="number"
                      min={1}
                      max={60}
                      step={0.5}
                      value={composition.duration}
                      onChange={(e) => onChange({ ...composition, duration: Math.max(1, Number(e.target.value)) })}
                      className="w-full px-3 py-2 text-sm font-mono bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100 tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">FPS</label>
                    <select
                      value={composition.fps}
                      onChange={(e) => onChange({ ...composition, fps: Number(e.target.value) })}
                      className="w-full px-3 py-2 text-sm font-mono bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100"
                    >
                      <option value={24}>24 fps</option>
                      <option value={30}>30 fps (Free Tier Default)</option>
                      <option value={60}>60 fps</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">BPM</label>
                    <input
                      type="number"
                      min={60}
                      max={200}
                      value={composition.bpm}
                      onChange={(e) => onChange({ ...composition, bpm: Number(e.target.value) })}
                      className="w-full px-3 py-2 text-sm font-mono bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100 tabular-nums"
                    />
                  </div>
                </div>

                <div className="p-4 bg-zinc-950 border border-zinc-800 rounded-lg space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-sm font-medium text-zinc-100">Accelerando Rhythm Curve</div>
                      <div className="text-xs text-zinc-400">Gradually shrinks cut interval to build visual intensity</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={composition.accelerando.enabled}
                      onChange={(e) =>
                        onChange({
                          ...composition,
                          accelerando: { ...composition.accelerando, enabled: e.target.checked },
                        })
                      }
                      className="w-4 h-4 accent-[#F2B705]"
                    />
                  </div>

                  {composition.accelerando.enabled && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                      <div>
                        <label className="block text-zinc-500 mb-1">Start (s)</label>
                        <input
                          type="number"
                          step="0.1"
                          value={composition.accelerando.start}
                          onChange={(e) =>
                            onChange({
                              ...composition,
                              accelerando: { ...composition.accelerando, start: Number(e.target.value) },
                            })
                          }
                          className="w-full px-2.5 py-1.5 bg-zinc-900 border border-zinc-800 rounded font-mono text-zinc-100 tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-zinc-500 mb-1">End (s)</label>
                        <input
                          type="number"
                          step="0.1"
                          value={composition.accelerando.end}
                          onChange={(e) =>
                            onChange({
                              ...composition,
                              accelerando: { ...composition.accelerando, end: Number(e.target.value) },
                            })
                          }
                          className="w-full px-2.5 py-1.5 bg-zinc-900 border border-zinc-800 rounded font-mono text-zinc-100 tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-zinc-500 mb-1">From Interval (s)</label>
                        <input
                          type="number"
                          step="0.05"
                          value={composition.accelerando.from}
                          onChange={(e) =>
                            onChange({
                              ...composition,
                              accelerando: { ...composition.accelerando, from: Number(e.target.value) },
                            })
                          }
                          className="w-full px-2.5 py-1.5 bg-zinc-900 border border-zinc-800 rounded font-mono text-zinc-100 tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-zinc-500 mb-1">To Interval (s)</label>
                        <input
                          type="number"
                          step="0.05"
                          value={composition.accelerando.to}
                          onChange={(e) =>
                            onChange({
                              ...composition,
                              accelerando: { ...composition.accelerando, to: Number(e.target.value) },
                            })
                          }
                          className="w-full px-2.5 py-1.5 bg-zinc-900 border border-zinc-800 rounded font-mono text-zinc-100 tabular-nums"
                        />
                      </div>
                    </div>
                  )}

                  <div className="flex items-center justify-between pt-2 border-t border-zinc-800">
                    <div>
                      <div className="text-sm font-medium text-zinc-100">Beat Lock (beatLock)</div>
                      <div className="text-xs text-zinc-400">Snap visual cuts to nearest SuperCollider event within 180ms</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={composition.beatLock}
                      onChange={(e) => onChange({ ...composition, beatLock: e.target.checked })}
                      className="w-4 h-4 accent-[#F2B705]"
                    />
                  </div>
                </div>

                <div>
                  <div className="text-xs font-medium text-zinc-400 mb-2">
                    Expanded window.__CUTS__ ({cutTimes.length} cut timestamps)
                  </div>
                  <div className="p-3 bg-zinc-950 border border-zinc-800 rounded-lg font-mono text-xs text-zinc-200 tabular-nums">
                    {cutTimes.length > 0 ? cutTimes.map((t) => `${t.toFixed(2)}s`).join("  ·  ") : "No cuts configured"}
                  </div>
                </div>
              </div>
            )}

            {activeTab === "contract" && (
              <div className="space-y-5">
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                    One Idea, One Video — Concept Statement
                  </label>
                  <input
                    type="text"
                    value={composition.concept}
                    onChange={(e) => onChange({ ...composition, concept: e.target.value })}
                    className="w-full px-3 py-2 text-sm bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:border-[#F2B705]"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Hook Open Loop</label>
                    <input
                      type="text"
                      value={composition.hookOpenLoop}
                      onChange={(e) => onChange({ ...composition, hookOpenLoop: e.target.value })}
                      className="w-full px-3 py-2 text-sm bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100 focus:outline-none focus:border-[#F2B705]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Visual Beats (Recommended &lt;= 4)</label>
                    <input
                      type="number"
                      min={1}
                      max={8}
                      value={composition.beats}
                      onChange={(e) => onChange({ ...composition, beats: Number(e.target.value) })}
                      className="w-full px-3 py-2 text-sm font-mono bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100 tabular-nums"
                    />
                  </div>
                </div>

                <div className="p-4 bg-zinc-950 border border-zinc-800 rounded-lg space-y-3">
                  <div className="text-sm font-medium text-zinc-100">Kokoro-82M TTS Voiceover (Parallel CPU ONNX)</div>
                  <p className="text-xs text-zinc-400">
                    When present, Kokoro renders <code className="text-zinc-300">vo.wav</code> with 80 Hz HPF + DC cleanup and FFmpeg <code className="text-zinc-300">sidechaincompress</code> ducks BGM automatically.
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2">
                      <input
                        type="text"
                        placeholder="Optional narration script..."
                        value={composition.voiceoverText}
                        onChange={(e) => onChange({ ...composition, voiceoverText: e.target.value })}
                        className="w-full px-3 py-2 text-sm bg-zinc-900 border border-zinc-800 rounded-lg text-zinc-100 placeholder:text-zinc-500"
                      />
                    </div>
                    <div>
                      <select
                        value={composition.voiceoverVoice}
                        onChange={(e) => onChange({ ...composition, voiceoverVoice: e.target.value })}
                        className="w-full px-3 py-2 text-sm bg-zinc-900 border border-zinc-800 rounded-lg text-zinc-100"
                      >
                        <option value="af_heart">af_heart (Default)</option>
                        <option value="af_bella">af_bella</option>
                        <option value="am_adam">am_adam</option>
                        <option value="bf_emma">bf_emma</option>
                      </select>
                    </div>
                  </div>
                </div>

                <div className="p-4 bg-zinc-950 border border-zinc-800 rounded-lg flex items-center justify-between">
                  <div>
                    <div className="text-sm font-medium text-zinc-100">Request GPU Acceleration (Test 402 Guardrail)</div>
                    <div className="text-xs text-zinc-400">InstaBox Free Tier has no GPU; enabling this returns HTTP 402.</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={composition.gpu}
                    onChange={(e) => onChange({ ...composition, gpu: e.target.checked })}
                    className="w-4 h-4 accent-[#F2B705]"
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
