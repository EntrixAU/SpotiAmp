// Spectrum analyser / oscilloscope in the main window LCD (76 x 16 logical px).
// Uses real FFT data whenever audio passes through Web Audio (demo mode, or
// Spotify with Live EQ). Plain Spotify playback is DRM-protected and can't be
// analysed, so then we synthesize a plausible, beat-pulsing spectrum shaped by
// the EQ and volume.
import { setupCanvas, S, COLORS } from './lcd.js';

const W = 76, H = 16;
const MODES = ['spectrum', 'scope', 'off'];
const KEY = 'spotiamp.vis.v2';
export const FALLOFF = [0.6, 1.2, 2.2, 3.5, 5.5]; // levels per second (slowest..fastest)
export const PEAK_FALLOFF = [0.15, 0.35, 0.8, 1.5, 2.6];
export const VIS_DEFAULTS = { mode: 'spectrum', style: 'normal', bands: 'thick', peaks: true, falloff: 2, peakFalloff: 2, scope: 'lines' };

const bandFreqs = (n) => Array.from({ length: n }, (_, i) => 40 * Math.pow(16000 / 40, i / (n - 1)));

export class Visualizer {
  constructor(canvas, { getAnalyser, getState, getEqGain }) {
    this.ctx = setupCanvas(canvas, W, H);
    this.getAnalyser = getAnalyser;
    this.getState = getState;
    this.getEqGain = getEqGain || (() => 1);
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* ignore */ }
    this.opts = { ...VIS_DEFAULTS, ...saved };
    if (!MODES.includes(this.opts.mode)) this.opts.mode = 'spectrum';
    this._alloc();
    this.freq = null;
    this.wave = null;
    this.phase = 0;
    this.last = performance.now();
    canvas.addEventListener('click', () => this.cycle());
  }

  get mode() { return this.opts.mode; }
  get bars() { return this.opts.bands === 'thin' ? 38 : 19; }

  _alloc() {
    const n = this.bars;
    this.levels = new Float32Array(n);
    this.peaks = new Float32Array(n);
    this.peakHold = new Float32Array(n);
    this.noise = new Float32Array(n);
    this.freqs = bandFreqs(n);
  }

  set(patch) {
    const prevBars = this.bars;
    Object.assign(this.opts, patch);
    if (this.bars !== prevBars) this._alloc();
    try { localStorage.setItem(KEY, JSON.stringify(this.opts)); } catch { /* ignore */ }
  }
  cycle() {
    this.set({ mode: MODES[(MODES.indexOf(this.opts.mode) + 1) % MODES.length] });
    return this.opts.mode;
  }
  setMode(m) { if (MODES.includes(m)) this.set({ mode: m }); }

  /** Target levels 0..1 for each bar. */
  _targets(dt) {
    const n = this.bars;
    const st = this.getState();
    const out = new Float32Array(n);
    const playing = st.status === 'playing';
    const an = this.getAnalyser();
    if (an && playing) {
      if (!this.freq || this.freq.length !== an.frequencyBinCount) this.freq = new Uint8Array(an.frequencyBinCount);
      an.getByteFrequencyData(this.freq);
      const nyq = an.context.sampleRate / 2;
      const f = this.freqs;
      for (let i = 0; i < n; i++) {
        const lo = i === 0 ? 20 : Math.sqrt(f[i - 1] * f[i]);
        const hi = i === n - 1 ? 18000 : Math.sqrt(f[i] * f[i + 1]);
        const a = Math.max(0, Math.floor(lo / nyq * this.freq.length));
        const b = Math.max(a + 1, Math.ceil(hi / nyq * this.freq.length));
        let m = 0;
        for (let k = a; k < b && k < this.freq.length; k++) m = Math.max(m, this.freq[k]);
        out[i] = Math.pow(m / 255, 1.4) * 1.08;
      }
      return out;
    }
    if (!playing || st.mode === 'demo') return out;
    // Simulated spectrum (DRM audio that isn't being captured).
    const bpm = 118;
    const pos = (st.positionNow ?? 0) / 1000;
    const beat = (pos * bpm / 60) % 1;
    const kick = Math.exp(-beat * 7);
    const snare = Math.exp(-(((pos * bpm / 60) + 0.5) % 2) * 5);
    const vol = Math.max(0.15, st.volume ?? 0.8);
    for (let i = 0; i < n; i++) {
      this.noise[i] += ((Math.random() - 0.5) * 0.9 - this.noise[i] * 0.6) * Math.min(1, dt / 60);
      const x = i / (n - 1);
      let v = 0.72 - x * 0.45 + this.noise[i];
      v += (1 - x) * (1 - x) * kick * 0.35 + (x > 0.35 && x < 0.8 ? snare * 0.25 : 0) + (x > 0.7 ? Math.random() * 0.12 : 0);
      v *= this.getEqGain(this.freqs[i]);
      out[i] = Math.max(0, Math.min(1, v * (0.55 + vol * 0.5)));
    }
    return out;
  }

  _heightColor(t) { return t > 0.8 ? COLORS.hot : t > 0.55 ? COLORS.mid : COLORS.lit; }

  draw(now) {
    const dt = Math.min(100, now - this.last);
    this.last = now;
    const c = this.ctx;
    c.fillStyle = COLORS.bg;
    c.fillRect(0, 0, W * S, H * S);
    if (this.opts.mode === 'off') return;
    if (this.opts.mode === 'scope') return this._scope();
    const n = this.bars;
    const bw = n === 19 ? 3 : 1;
    const step = n === 19 ? 4 : 2;
    const tgt = this._targets(dt);
    const fall = dt / 1000 * FALLOFF[this.opts.falloff];
    const pfall = dt / 1000 * PEAK_FALLOFF[this.opts.peakFalloff];
    for (let i = 0; i < n; i++) {
      this.levels[i] = Math.max(tgt[i], this.levels[i] - fall);
      if (this.levels[i] >= this.peaks[i]) { this.peaks[i] = this.levels[i]; this.peakHold[i] = 300; }
      else if ((this.peakHold[i] -= dt) <= 0) this.peaks[i] = Math.max(0, this.peaks[i] - pfall);
      const h = Math.round(this.levels[i] * H);
      const x = i * step * S;
      for (let y = 0; y < h; y++) {
        let col;
        if (this.opts.style === 'fire') col = this._heightColor(1 - (h - 1 - y) / (H - 1)); // brightest at the tip
        else if (this.opts.style === 'line') col = this._heightColor(h / H);
        else col = this._heightColor(y / (H - 1));
        c.fillStyle = col;
        c.fillRect(x, (H - 1 - y) * S, bw * S, S);
      }
      const p = Math.round(this.peaks[i] * H);
      if (this.opts.peaks && p > 0) {
        c.fillStyle = COLORS.peak;
        c.fillRect(x, Math.max(0, H - 1 - p) * S, bw * S, S);
      }
    }
  }

  _scope() {
    const c = this.ctx;
    const st = this.getState();
    const an = this.getAnalyser();
    const ys = new Float32Array(W);
    if (st.status === 'playing') {
      if (an) {
        if (!this.wave || this.wave.length !== an.fftSize) this.wave = new Uint8Array(an.fftSize);
        an.getByteTimeDomainData(this.wave);
        const step = Math.floor(this.wave.length / 2 / W);
        for (let x = 0; x < W; x++) ys[x] = (this.wave[x * step] - 128) / 128;
      } else if (st.mode !== 'demo') {
        this.phase += 0.35;
        const lvl = 0.25 + Math.random() * 0.35;
        for (let x = 0; x < W; x++) {
          ys[x] = lvl * (Math.sin(x * 0.31 + this.phase) * 0.6 + Math.sin(x * 0.83 + this.phase * 1.7) * 0.3 + (Math.random() - 0.5) * 0.4);
        }
      }
    }
    const mid = Math.floor(H / 2);
    let prev = null;
    for (let x = 0; x < W; x++) {
      const y = Math.max(0, Math.min(H - 1, Math.round(H / 2 - ys[x] * (H / 2) * 1.6)));
      let lo, hi;
      if (this.opts.scope === 'dots') { lo = hi = y; }
      else if (this.opts.scope === 'solid') { lo = Math.min(mid, y); hi = Math.max(mid, y); }
      else { const a = prev === null ? y : prev; lo = Math.min(a, y); hi = Math.max(a, y); }
      for (let yy = lo; yy <= hi; yy++) {
        const d = Math.abs(yy - H / 2) / (H / 2);
        c.fillStyle = d > 0.75 ? COLORS.hot : d > 0.45 ? COLORS.mid : COLORS.lit;
        c.fillRect(x * S, yy * S, S, S);
      }
      prev = y;
    }
  }
}
