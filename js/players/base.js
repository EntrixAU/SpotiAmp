// Common player interface used by the UI. Concrete players: DemoPlayer, SpotifyPlayer.
export class BasePlayer extends EventTarget {
  constructor() {
    super();
    this.queue = [];
    this.contextUri = null;
    this.state = {
      mode: 'base',
      status: 'stopped', // 'playing' | 'paused' | 'stopped'
      position: 0,
      duration: 0,
      track: null,
      index: -1,
      volume: 0.8,
      shuffle: false,
      repeat: 'off', // 'off' | 'context' | 'track'
      ready: false,
      buffering: false,
      kbps: '',
      khz: '',
      device: '',
    };
    this._posAt = performance.now();
  }

  emit(patch = {}) {
    if ('position' in patch || 'status' in patch) this._posAt = performance.now();
    Object.assign(this.state, patch);
    this.dispatchEvent(new CustomEvent('state', { detail: this.state }));
  }

  /** Interpolated playback position in ms. */
  getPosition() {
    const s = this.state;
    if (s.status !== 'playing') return s.position;
    const p = s.position + (performance.now() - this._posAt);
    return s.duration ? Math.min(p, s.duration) : p;
  }

  setQueue(tracks, contextUri = null) {
    this.queue = tracks;
    this.contextUri = contextUri;
    this.syncIndex();
  }

  /** Re-locate the current track inside the queue (after queue edits). */
  syncIndex() {
    const uri = this.state.track?.uri;
    let idx = -1;
    if (uri) {
      idx = this.queue.findIndex((t) => t.uri === uri || (t.linkedUri && t.linkedUri === uri) || (this.state.track.linkedUri && t.uri === this.state.track.linkedUri));
      // Prefer the previously known index if duplicates exist
      const prev = this.state.index;
      if (prev >= 0 && this.queue[prev] && (this.queue[prev].uri === uri)) idx = prev;
    }
    if (idx !== this.state.index) this.emit({ index: idx });
  }

  // To be implemented by subclasses
  async init() {}
  async playIndex(_i) {}
  async play() {}
  async pause() {}
  async togglePlay() { return this.state.status === 'playing' ? this.pause() : this.play(); }
  async stop() {}
  async next() {}
  async previous() {}
  async seek(_ms) {}
  /** Play `track` after the current one (Spotify queue / demo up-next). */
  async enqueue(_track) {}
  async setVolume(_v) {}
  async setShuffle(_on) {}
  async setRepeat(_mode) {}
  setEq(_eq) {}
  setBalance(_b) {}
  /** Frequency / waveform data for the visualizer, or null if unavailable. */
  getAnalyser() { return null; }
  destroy() {}
}
