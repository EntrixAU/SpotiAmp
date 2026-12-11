// Shared Web Audio processing chain: preamp -> 10-band EQ -> limiter ->
// analyser -> balance -> output gain. Used by the demo synth and by live
// processing of captured Spotify audio.
export const EQ_FREQS = [60, 170, 310, 600, 1000, 3000, 6000, 12000, 14000, 16000];

export class EqChain {
  /** @param {BaseAudioContext} ctx  @param {{preampScale?: number}} opts */
  constructor(ctx, { preampScale = 1 } = {}) {
    this.ctx = ctx;
    this.preampScale = preampScale;
    this.input = ctx.createGain();
    this.filters = EQ_FREQS.map((f, i) => {
      const b = ctx.createBiquadFilter();
      b.type = i === 0 ? 'lowshelf' : i === EQ_FREQS.length - 1 ? 'highshelf' : 'peaking';
      b.frequency.value = f;
      b.Q.value = 1.1;
      return b;
    });
    // gentle limiter so boosted bands don't clip
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -3;
    this.limiter.knee.value = 3;
    this.limiter.ratio.value = 12;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.15;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.6;
    this.panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    this.output = ctx.createGain();
    let node = this.input;
    for (const f of this.filters) { node.connect(f); node = f; }
    node.connect(this.limiter);
    this.limiter.connect(this.analyser);
    if (this.panner) { this.analyser.connect(this.panner); this.panner.connect(this.output); } else this.analyser.connect(this.output);
    this.eq = { on: true, preamp: 0, bands: new Array(10).fill(0) };
  }

  connect(dest) { this.output.connect(dest); return this; }

  applyEq(eq = this.eq) {
    this.eq = eq;
    const t = this.ctx.currentTime;
    const on = eq.on;
    this.input.gain.setTargetAtTime(Math.pow(10, (on ? eq.preamp : 0) / 20) * this.preampScale, t, 0.02);
    this.filters.forEach((f, i) => f.gain.setTargetAtTime(on ? eq.bands[i] : 0, t, 0.02));
  }

  setBalance(b) {
    if (this.panner) this.panner.pan.setTargetAtTime(Math.max(-1, Math.min(1, b)), this.ctx.currentTime, 0.02);
  }

  setGain(g) { this.output.gain.setTargetAtTime(g, this.ctx.currentTime, 0.02); }

  disconnect() {
    try { this.output.disconnect(); } catch { /* ignore */ }
  }
}
