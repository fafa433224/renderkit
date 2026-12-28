import type { AudioGraphNode } from "../types/renderkit";

/**
 * Web Audio API live preview engine modeling the RenderKit SuperCollider SynthDefs
 * with DC-blocking HPF and DynamicsCompressor master peak limiting.
 */
export class RenderKitAudioPreview {
  private ctx: AudioContext | null = null;
  private masterLimiter: DynamicsCompressorNode | null = null;
  private activeTimers: number[] = [];

  private ensureContext(): { ctx: AudioContext; out: AudioNode } {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      const hpf = this.ctx.createBiquadFilter();
      hpf.type = "highpass";
      hpf.frequency.value = 28; // LeakDC equivalent

      const limiter = this.ctx.createDynamicsCompressor();
      limiter.threshold.value = -2;
      limiter.knee.value = 3;
      limiter.ratio.value = 16;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.12;

      hpf.connect(limiter);
      limiter.connect(this.ctx.destination);
      this.masterLimiter = limiter;
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
    return { ctx: this.ctx, out: this.masterLimiter! };
  }

  public stop() {
    for (const id of this.activeTimers) {
      window.clearTimeout(id);
    }
    this.activeTimers = [];
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
      this.masterLimiter = null;
    }
  }

  public scheduleGraph(nodes: AudioGraphNode[], startOffsetSec = 0) {
    this.stop();
    const { ctx, out } = this.ensureContext();
    const baseTime = ctx.currentTime + 0.04;

    for (const node of nodes) {
      const relStart = node.time - startOffsetSec;
      if (relStart + node.dur < 0) continue;
      const when = baseTime + Math.max(0, relStart);
      this.triggerNode(ctx, out, node, when);
    }
  }

  public previewSingleNode(node: AudioGraphNode) {
    const { ctx, out } = this.ensureContext();
    this.triggerNode(ctx, out, node, ctx.currentTime + 0.02);
  }

  private triggerNode(ctx: AudioContext, dest: AudioNode, node: AudioGraphNode, when: number) {
    const dur = Math.max(0.06, Math.min(6, node.dur));
    const amp = Math.max(0.05, Math.min(0.85, node.amp * 0.45));
    const freq = Math.max(28, Math.min(8000, node.freq || 220));

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, when);
    gain.connect(dest);

    if (node.type === "rk_impact" || node.type === "rk_kick") {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq * 3.2, when);
      osc.frequency.exponentialRampToValueAtTime(Math.max(28, freq), when + 0.045);
      gain.gain.linearRampToValueAtTime(amp, when + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);
      osc.connect(gain);
      osc.start(when);
      osc.stop(when + dur + 0.02);
      return;
    }

    if (node.type === "rk_riser" || node.type === "rk_whoosh") {
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(freq, when);
      osc.frequency.exponentialRampToValueAtTime(Math.min(2400, freq * 6), when + dur * 0.92);
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(400, when);
      filter.frequency.exponentialRampToValueAtTime(4800, when + dur);
      gain.gain.linearRampToValueAtTime(amp * 0.6, when + dur * 0.85);
      gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);
      osc.connect(filter);
      filter.connect(gain);
      osc.start(when);
      osc.stop(when + dur + 0.02);
      return;
    }

    if (node.type === "rk_fm_bell" || node.type === "rk_glitch" || node.type === "rk_ui_blip") {
      const carrier = ctx.createOscillator();
      const mod = ctx.createOscillator();
      const modGain = ctx.createGain();
      carrier.type = "sine";
      carrier.frequency.setValueAtTime(freq, when);
      mod.type = "sine";
      mod.frequency.setValueAtTime(freq * 1.414213, when);
      modGain.gain.setValueAtTime(freq * 1.8, when);
      modGain.gain.exponentialRampToValueAtTime(1, when + dur);

      gain.gain.linearRampToValueAtTime(amp * 0.7, when + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);
      mod.connect(modGain);
      modGain.connect(carrier.frequency);
      carrier.connect(gain);
      carrier.start(when);
      mod.start(when);
      carrier.stop(when + dur + 0.02);
      mod.stop(when + dur + 0.02);
      return;
    }

    // Melodic / Bass / Pad / String Pluck / Spectral
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const lpf = ctx.createBiquadFilter();
    osc1.type = node.type === "rk_sub_bass" ? "sine" : "triangle";
    osc2.type = "sawtooth";
    osc1.frequency.setValueAtTime(freq, when);
    osc2.frequency.setValueAtTime(freq * 1.006, when);
    lpf.type = "lowpass";
    lpf.frequency.setValueAtTime(node.type === "rk_sub_bass" ? 180 : 1800, when);

    gain.gain.linearRampToValueAtTime(amp * 0.65, when + Math.min(0.08, dur * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);

    osc1.connect(lpf);
    osc2.connect(lpf);
    lpf.connect(gain);
    osc1.start(when);
    osc2.start(when);
    osc1.stop(when + dur + 0.02);
    osc2.stop(when + dur + 0.02);
  }
}
