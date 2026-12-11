// Procedural chiptune-ish synth used by demo mode. Every demo "track" is a seed
// that deterministically generates tempo, key, chord progression and patterns.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SCALES = {
  minor: [0, 2, 3, 5, 7, 8, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
};
const PROGS = [[0, 5, 3, 4], [0, 3, 4, 3], [0, 4, 5, 3], [5, 3, 0, 4], [0, 6, 5, 4]];

export const EQ_FREQS = [60, 170, 310, 600, 1000, 3000, 6000, 12000, 14000, 16000];

const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

export function makeSong(seed, genre = 'synth') {
  const r = mulberry32(seed);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const bpm = genre === 'lofi' ? 72 + Math.floor(r() * 14) : genre === 'chip' ? 140 + Math.floor(r() * 30) : 96 + Math.floor(r() * 30);
  const scaleName = genre === 'lofi' ? 'dorian' : pick(['minor', 'major', 'minor', 'dorian']);
  const scale = SCALES[scaleName];
  const root = 45 + Math.floor(r() * 10); // A2..F#3
  const prog = pick(PROGS);
  const pat = (density) => Array.from({ length: 16 }, () => r() < density);
  const kick = Array.from({ length: 16 }, (_, i) => i % 4 === 0 || (r() < 0.12 && i % 2 === 0));
  const snare = Array.from({ length: 16 }, (_, i) => i === 4 || i === 12 || (r() < 0.06));
  const hat = genre === 'lofi' ? Array.from({ length: 16 }, (_, i) => i % 2 === 0) : pat(0.6).map((v, i) => v || i % 4 === 2);
  const bass = Array.from({ length: 16 }, (_, i) => i % 4 === 0 || r() < 0.3);
  const lead = pat(genre === 'chip' ? 0.7 : 0.45);
  const melody = Array.from({ length: 64 }, () => Math.floor(r() * 7) + (r() < 0.3 ? 7 : 0));
  const leadWave = genre === 'chip' ? 'square' : pick(['triangle', 'sawtooth', 'square']);
  return { bpm, scale, root, prog, kick, snare, hat, bass, lead, melody, leadWave, genre, swing: genre === 'lofi' ? 0.12 : 0 };
}

function degreeToMidi(song, degree, octave) {
  const n = song.scale.length;
  const o = Math.floor(degree / n);
  const d = ((degree % n) + n) % n;
  return song.root + 12 * (octave + o) + song.scale[d];
}

/** Audio graph + step scheduler. */
export class SynthEngine {
  constructor() {
    this.ctx = null;
    this.voice = null;
    this.timer = null;
    this.song = null;
    this.eq = { on: true, preamp: 0, bands: new Array(10).fill(0) };
    this.volume = 0.8;
    this.balance = 0;
  }

  ensure() {
    if (this.ctx) return this.ctx;
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return null;
    const ctx = new AC();
    this.ctx = ctx;
    this.pre = ctx.createGain();
    this.filters = EQ_FREQS.map((f, i) => {
      const b = ctx.createBiquadFilter();
      b.type = i === 0 ? 'lowshelf' : i === EQ_FREQS.length - 1 ? 'highshelf' : 'peaking';
      b.frequency.value = f;
      b.Q.value = 1.1;
      return b;
    });
    this.comp = ctx.createDynamicsCompressor();
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.6;
    this.panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    this.master = ctx.createGain();
    let node = this.pre;
    for (const f of this.filters) { node.connect(f); node = f; }
    node.connect(this.comp);
    this.comp.connect(this.analyser);
    if (this.panner) { this.analyser.connect(this.panner); this.panner.connect(this.master); } else this.analyser.connect(this.master);
    this.master.connect(ctx.destination);
    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const ch = this.noise.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
    this.applyEq(); this.applyVolume();
    return ctx;
  }

  applyEq() {
    if (!this.ctx) return;
    const on = this.eq.on;
    const t = this.ctx.currentTime;
    this.pre.gain.setTargetAtTime(Math.pow(10, (on ? this.eq.preamp : 0) / 20) * 0.55, t, 0.02);
    this.filters.forEach((f, i) => f.gain.setTargetAtTime(on ? this.eq.bands[i] : 0, t, 0.02));
  }
  applyVolume() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.volume * this.volume, t, 0.02);
    if (this.panner) this.panner.pan.setTargetAtTime(this.balance, t, 0.02);
  }

  /** Start playing `song` from `pos` seconds; `durationSec` used for fade-out. */
  start(song, pos, durationSec) {
    const ctx = this.ensure();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    this.stopVoices();
    this.song = song;
    this.durationSec = durationSec;
    const voice = ctx.createGain();
    voice.connect(this.pre);
    this.voice = voice;
    const stepDur = 60 / song.bpm / 4;
    const t0 = ctx.currentTime + 0.05 - pos; // ctx time of song position 0
    let step = Math.ceil(pos / stepDur);
    const tick = () => {
      const horizon = ctx.currentTime + 0.15;
      while (t0 + step * stepDur < horizon) {
        const songT = step * stepDur;
        if (songT >= durationSec) break;
        const when = Math.max(ctx.currentTime, t0 + songT + ((step % 2) ? song.swing * stepDur : 0));
        this.scheduleStep(voice, song, step, when, stepDur, songT, durationSec);
        step++;
      }
    };
    tick();
    this.timer = setInterval(tick, 30);
  }

  stopVoices() {
    clearInterval(this.timer);
    this.timer = null;
    if (this.voice) {
      const v = this.voice;
      try { v.gain.setTargetAtTime(0, this.ctx.currentTime, 0.01); } catch { /* ignore */ }
      setTimeout(() => v.disconnect(), 80);
      this.voice = null;
    }
  }

  env(dest, when, attack, hold, release, peak) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(peak, when + attack);
    g.gain.setValueAtTime(peak, when + attack + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, when + attack + hold + release);
    g.connect(dest);
    return g;
  }

  osc(dest, type, freq, when, dur) {
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, when);
    o.connect(dest);
    o.start(when);
    o.stop(when + dur + 0.05);
    return o;
  }

  noiseHit(dest, when, dur, hp, peak) {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = 'highpass'; f.frequency.value = hp;
    const g = this.env(dest, when, 0.002, 0, dur, peak);
    src.connect(f); f.connect(g);
    src.start(when, Math.random() * 0.5);
    src.stop(when + dur + 0.05);
  }

  scheduleStep(dest, song, step, when, stepDur, songT, total) {
    const s = step % 16;
    const bar = Math.floor(step / 16);
    const chordDeg = song.prog[bar % song.prog.length];
    const intro = bar < 2;
    const fade = Math.max(0, Math.min(1, (total - songT) / 4));
    const lvl = (x) => Math.max(0.0002, x * fade);
    // pad on bar start
    if (s === 0) {
      for (const d of [0, 2, 4]) {
        const g = this.env(dest, when, 0.08, stepDur * 12, stepDur * 4, lvl(0.035));
        this.osc(g, song.genre === 'chip' ? 'square' : 'sine', midiHz(degreeToMidi(song, chordDeg + d, 1)), when, stepDur * 16);
      }
    }
    if (!intro) {
      if (song.kick[s]) {
        const g = this.env(dest, when, 0.001, 0.02, 0.18, lvl(0.9));
        const o = this.osc(g, 'sine', 150, when, 0.22);
        o.frequency.exponentialRampToValueAtTime(42, when + 0.15);
      }
      if (song.snare[s]) this.noiseHit(dest, when, 0.14, 1200, lvl(0.32));
      if (song.hat[s]) this.noiseHit(dest, when, 0.03, 7000, lvl(song.genre === 'lofi' ? 0.08 : 0.12));
    }
    if (song.bass[s]) {
      const g = this.env(dest, when, 0.005, stepDur * 0.9, 0.08, lvl(0.22));
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 600; lp.connect(g);
      this.osc(lp, 'sawtooth', midiHz(degreeToMidi(song, chordDeg, 0)), when, stepDur * 1.2);
    }
    if (song.lead[s] && bar % 8 >= 2) {
      const deg = chordDeg + song.melody[(step + (bar % 4) * 3) % song.melody.length];
      const g = this.env(dest, when, 0.005, stepDur * 0.6, 0.12, lvl(song.leadWave === 'triangle' ? 0.14 : 0.06));
      this.osc(g, song.leadWave, midiHz(degreeToMidi(song, deg, 2)), when, stepDur * 1.1);
    }
  }
}
