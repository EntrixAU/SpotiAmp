// Spectrum analyser / oscilloscope in the main window LCD (76 x 16 logical px).
// Demo mode feeds real FFT data; Spotify audio is DRM-protected and can't be
// analysed, so in Spotify mode we synthesize a plausible, beat-pulsing spectrum
// shaped by the EQ and volume.
import { setupCanvas, S, COLORS } from './lcd.js';

const W = 76, H = 16, BARS = 19;
const MODES = ['spectrum', 'scope', 'off'];
const BAND_FREQS = Array.from({ length: BARS }, (_, i) => 40 * Math.pow(16000 / 40, i / (BARS - 1)));

export class Visualizer {
  constructor(canvas, { getAnalyser, getState, getEqGain }) {
    this.ctx = setupCanvas(canvas, W, H);
    this.getAnalyser = getAnalyser;
    this.getState = getState;
    this.getEqGain = getEqGain || (() => 1);
    this.mode = localStorage.getItem('spotiamp.vis') || 'spectrum';
    if (!MODES.includes(this.mode)) this.mode = 'spectrum';
    this.levels = new Float32Array(BARS);
    this.peaks = new Float32Array(BARS);
    this.peakHold = new Float32Array(BARS);
    this.noise = new Float32Array(BARS);
    this.freq = null;
    this.wave = null;
    this.phase = 0;
    this.last = performance.now();
    canvas.addEventListener('click', () => this.cycle());
  }

  cycle() {
    this.mode = MODES[(MODES.indexOf(this.mode) + 1) % MODES.length];
    localStorage.setItem('spotiamp.vis', this.mode);
    return this.mode;
  }
  setMode(m) { if (MODES.includes(m)) { this.mode = m; localStorage.setItem('spotiamp.vis', m); } }

  /** Returns target levels 0..1 for each bar. */
  _targets(now, dt) {
    const st = this.getState();
    const out = new Float32Array(BARS);
    const playing = st.status === 'playing';
    const an = this.getAnalyser();
    if (an && playing) {
      if (!this.freq || this.freq.length !== an.frequencyBinCount) this.freq = new Uint8Array(an.frequencyBinCount);
      an.getByteFrequencyData(this.freq);
      const nyq = an.context.sampleRate / 2;
      for (let i = 0; i < BARS; i++) {
        const lo = i === 0 ? 20 : Math.sqrt(BAND_FREQS[i - 1] * BAND_FREQS[i]);
        const hi = i === BARS - 1 ? 18000 : Math.sqrt(BAND_FREQS[i] * BAND_FREQS[i + 1]);
        const a = Math.max(0, Math.floor(lo / nyq * this.freq.length));
        const b = Math.max(a + 1, Math.ceil(hi / nyq * this.freq.length));
        let m = 0;
        for (let k = a; k < b && k < this.freq.length; k++) m = Math.max(m, this.freq[k]);
        out[i] = Math.pow(m / 255, 1.4) * 1.08;
      }
      return out;
    }
    if (!playing || st.mode === 'demo') return out;
    // Simulated spectrum for DRM audio.
    const bpm = 118;
    const pos = (st.positionNow ?? 0) / 1000;
    const beat = (pos * bpm / 60) % 1;
    const kick = Math.exp(-beat * 7);
    const snare = Math.exp(-(((pos * bpm / 60) + 0.5) % 2) * 5);
    const vol = Math.max(0.15, st.volume ?? 0.8);
    for (let i = 0; i < BARS; i++) {
      this.noise[i] += ((Math.random() - 0.5) * 0.9 - this.noise[i] * 0.6) * Math.min(1, dt / 60);
      const x = i / (BARS - 1);
      let v = 0.72 - x * 0.45 + this.noise[i];
      v += (1 - x) * (1 - x) * kick * 0.35 + (x > 0.35 && x < 0.8 ? snare * 0.25 : 0) + (x > 0.7 ? Math.random() * 0.12 : 0);
      v *= this.getEqGain(BAND_FREQS[i]);
      out[i] = Math.max(0, Math.min(1, v * (0.55 + vol * 0.5)));
    }
    return out;
  }

  draw(now) {
    const dt = Math.min(100, now - this.last);
    this.last = now;
    const c = this.ctx;
    c.fillStyle = COLORS.bg;
    c.fillRect(0, 0, W * S, H * S);
    if (this.mode === 'off') return;
    if (this.mode === 'scope') return this._scope(now);
    const tgt = this._targets(now, dt);
    const fall = dt / 1000 * 2.2;
    for (let i = 0; i < BARS; i++) {
      this.levels[i] = Math.max(tgt[i], this.levels[i] - fall);
      if (this.levels[i] >= this.peaks[i]) { this.peaks[i] = this.levels[i]; this.peakHold[i] = 300; }
      else if ((this.peakHold[i] -= dt) <= 0) this.peaks[i] = Math.max(0, this.peaks[i] - dt / 1000 * 0.9);
      const h = Math.round(this.levels[i] * H);
      for (let y = 0; y < h; y++) {
        const t = y / (H - 1);
        c.fillStyle = t > 0.8 ? '#ff5a36' : t > 0.55 ? '#e3e34a' : '#1ed760';
        c.fillRect(i * 4 * S, (H - 1 - y) * S, 3 * S, S);
      }
      const p = Math.round(this.peaks[i] * H);
      if (p > 0) {
        c.fillStyle = COLORS.peak;
        c.fillRect(i * 4 * S, Math.max(0, H - 1 - p) * S, 3 * S, S);
      }
    }
  }

  _scope(now) {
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
    let prev = null;
    for (let x = 0; x < W; x++) {
      const y = Math.max(0, Math.min(H - 1, Math.round(H / 2 - ys[x] * (H / 2) * 1.6)));
      const a = prev === null ? y : prev;
      const lo = Math.min(a, y), hi = Math.max(a, y);
      for (let yy = lo; yy <= hi; yy++) {
        const d = Math.abs(yy - H / 2) / (H / 2);
        c.fillStyle = d > 0.75 ? '#ff5a36' : d > 0.45 ? '#e3e34a' : '#1ed760';
        c.fillRect(x * S, yy * S, S, S);
      }
      prev = y;
    }
  }
}
