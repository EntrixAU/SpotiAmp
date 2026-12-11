// Demo mode: plays procedurally generated music so SpotiAmp works without a
// Spotify account (and so the EQ / visualizer act on real audio).
import { BasePlayer } from './base.js';
import { SynthEngine, makeSong } from './synth.js';

const T = (n, artist, title, secs, genre) => ({
  uri: `demo:track:${n}`, id: String(n), title, artist, album: 'SpotiAmp Demo Tape', durationMs: secs * 1000,
  art: null, thumb: null, playable: true, genre, seed: 1000 + n * 7919, artistIds: [],
});

export const DEMO_TRACKS = [
  T(1, 'Analog Sunrise', 'Cassette Weather', 118, 'synth'),
  T(2, 'Glass Pilots', 'Low Orbit', 131, 'synth'),
  T(3, 'Neon Harbor', 'Midnight Transit', 124, 'synth'),
  T(4, 'The Velvet Static', 'Dial Tone Heart', 102, 'lofi'),
  T(5, 'Mono Lake Club', 'Paper Satellites', 140, 'lofi'),
  T(6, 'Ruby Arcade', 'Insert Coin', 96, 'chip'),
  T(7, 'Saltwater Modem', '56k Dreams', 115, 'chip'),
  T(8, 'Hollow Pines', 'Weekend Signal', 127, 'lofi'),
  T(9, 'Night Bus Choir', 'Last Stop', 150, 'synth'),
  T(10, 'Copper Moth', 'Lamplight', 108, 'lofi'),
  T(11, 'Pixel Harbor', 'Low Tide', 92, 'chip'),
  T(12, 'Marble Fax', 'Carbon Copy', 121, 'synth'),
];

export const DEMO_PLAYLISTS = [
  { id: 'all', uri: 'demo:playlist:all', name: 'Late Night Drive (Demo)', owner: 'SpotiAmp', tracks: DEMO_TRACKS },
  { id: 'chip', uri: 'demo:playlist:chip', name: 'Chiptune Corner (Demo)', owner: 'SpotiAmp', tracks: DEMO_TRACKS.filter((t) => t.genre === 'chip') },
  { id: 'lofi', uri: 'demo:playlist:lofi', name: 'Lo-fi Study (Demo)', owner: 'SpotiAmp', tracks: DEMO_TRACKS.filter((t) => t.genre === 'lofi') },
  { id: 'synth', uri: 'demo:playlist:synth', name: 'Synthwave Sampler (Demo)', owner: 'SpotiAmp', tracks: DEMO_TRACKS.filter((t) => t.genre === 'synth') },
];

export class DemoPlayer extends BasePlayer {
  constructor() {
    super();
    this.engine = new SynthEngine();
    this.state.mode = 'demo';
    this.state.ready = true;
    this.state.device = 'This browser (demo synth)';
    this.state.kbps = 'PCM';
    this.state.khz = '';
    this._endTimer = null;
    this._history = [];
    this.upNext = [];
  }

  async init() { this.emit({}); }

  _startAt(index, posMs, autoplay = true) {
    const track = this.queue[index];
    if (!track) return;
    clearTimeout(this._endTimer);
    const ctx = this.engine.ensure();
    const khz = ctx ? String(Math.round(ctx.sampleRate / 1000)) : '44';
    this.emit({ track, index, duration: track.durationMs, position: posMs, status: autoplay ? 'playing' : 'paused', khz });
    if (autoplay) this._run();
    else this.engine.stopVoices();
  }

  _run() {
    const s = this.state;
    const track = s.track;
    if (!track) return;
    const song = makeSong(track.seed || 1, track.genre);
    this.engine.start(song, s.position / 1000, track.durationMs / 1000);
    clearTimeout(this._endTimer);
    this._endTimer = setTimeout(() => this._onEnded(), Math.max(0, track.durationMs - s.position));
  }

  /** Pop the next queued track that's still in the playlist (by uri). */
  _takeQueued() {
    while (this.upNext.length) {
      const t = this.upNext.shift();
      const i = this.queue.findIndex((q) => q.uri === t.uri);
      if (i >= 0) return i;
    }
    return -1;
  }

  async enqueue(track) { this.upNext.push(track); }

  _onEnded() {
    const s = this.state;
    if (s.repeat === 'track') return this._startAt(s.index, 0);
    const q = this._takeQueued();
    if (q >= 0) { this._history.push(s.index); return this._startAt(q, 0); }
    const n = this._nextIndex(1);
    if (n === -1) { this.engine.stopVoices(); this.emit({ status: 'stopped', position: 0 }); return; }
    this._history.push(s.index);
    this._startAt(n, 0);
  }

  _nextIndex(dir) {
    const s = this.state;
    const len = this.queue.length;
    if (!len) return -1;
    if (s.shuffle && dir > 0) {
      if (len === 1) return s.repeat === 'off' ? -1 : 0;
      let i;
      do { i = Math.floor(Math.random() * len); } while (i === s.index);
      return i;
    }
    const i = s.index + dir;
    if (i >= len) return s.repeat === 'context' ? 0 : -1;
    if (i < 0) return s.repeat === 'context' ? len - 1 : 0;
    return i;
  }

  async playIndex(i) {
    if (i < 0 || i >= this.queue.length) return;
    if (this.state.index >= 0) this._history.push(this.state.index);
    this._startAt(i, 0);
  }

  async play() {
    const s = this.state;
    if (s.status === 'playing') return this._startAt(s.index, 0); // Winamp: Play while playing restarts
    if (!s.track || s.index < 0) {
      if (!this.queue.length) return;
      return this._startAt(Math.max(0, s.index), 0);
    }
    this.emit({ status: 'playing' });
    this._run();
  }

  async pause() {
    const s = this.state;
    if (s.status === 'playing') {
      const pos = this.getPosition();
      clearTimeout(this._endTimer);
      this.engine.stopVoices();
      this.emit({ status: 'paused', position: pos });
    } else if (s.status === 'paused') {
      this.play();
    }
  }

  async stop() {
    clearTimeout(this._endTimer);
    this.engine.stopVoices();
    this.emit({ status: 'stopped', position: 0 });
  }

  async next() {
    const q = this._takeQueued();
    let n = q >= 0 ? q : this._nextIndex(1);
    if (n === -1) n = 0;
    if (this.state.index >= 0) this._history.push(this.state.index);
    this._startAt(n, 0, this.state.status === 'playing' || this.state.status === 'paused' ? this.state.status === 'playing' : true);
  }

  async previous() {
    const s = this.state;
    let p;
    if (s.shuffle && this._history.length) p = this._history.pop();
    else p = this._nextIndex(-1);
    if (p < 0) p = 0;
    this._startAt(p, 0, s.status !== 'paused');
  }

  async seek(ms) {
    const s = this.state;
    if (!s.track) return;
    const pos = Math.max(0, Math.min(ms, s.duration - 250));
    this.emit({ position: pos });
    if (s.status === 'playing') this._run();
  }

  async setVolume(v) { this.engine.volume = v; this.engine.applyVolume(); this.emit({ volume: v }); }
  async setShuffle(on) { this.emit({ shuffle: !!on }); }
  async setRepeat(mode) { this.emit({ repeat: mode }); }
  setEq(eq) { this.engine.eq = eq; this.engine.applyEq(); }
  setBalance(b) { this.engine.balance = b; this.engine.applyVolume(); }
  getAnalyser() { return this.engine.analyser || null; }
  destroy() { this.stop(); this.engine.ctx?.close?.(); }
}
