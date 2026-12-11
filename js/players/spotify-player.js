// Real Spotify playback. Prefers the Web Playback SDK (a "SpotiAmp" device in
// this browser, Premium required). Falls back to "remote control" mode which
// drives whatever Spotify Connect device is active (phone, desktop app…).
import { BasePlayer } from './base.js';
import { normaliseTrack } from '../api.js';

const SDK_URL = 'https://sdk.scdn.co/spotify-player.js';
const REPEAT = ['off', 'context', 'track'];

export function loadSdk(timeoutMs = 12000) {
  if (globalThis.Spotify?.Player) return Promise.resolve(globalThis.Spotify);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Spotify player SDK did not load')), timeoutMs);
    const prev = globalThis.onSpotifyWebPlaybackSDKReady;
    globalThis.onSpotifyWebPlaybackSDKReady = () => {
      clearTimeout(t);
      prev?.();
      resolve(globalThis.Spotify);
    };
    if (!document.querySelector(`script[src="${SDK_URL}"]`)) {
      const s = document.createElement('script');
      s.src = SDK_URL;
      s.async = true;
      s.onerror = () => { clearTimeout(t); reject(new Error('Could not load the Spotify player SDK')); };
      document.head.appendChild(s);
    }
  });
}

/** Create (but don't connect) a Web Playback SDK player named "SpotiAmp". */
export function createSdkPlayer(Spotify, getToken, volume = 0.8) {
  return new Spotify.Player({
    name: 'SpotiAmp',
    getOAuthToken: (cb) => { getToken().then(cb, () => {}); },
    volume,
  });
}

/** Connect an SDK player; resolves with its device id. */
export function connectSdkPlayer(player, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out connecting')), timeoutMs);
    const fail = (prefix) => ({ message }) => { clearTimeout(timer); reject(new Error(prefix + message)); };
    player.addListener('ready', ({ device_id }) => { clearTimeout(timer); resolve(device_id); });
    player.addListener('initialization_error', fail(''));
    player.addListener('authentication_error', fail('authentication: '));
    player.addListener('account_error', fail('Spotify Premium is required: '));
    player.connect().then((ok) => { if (!ok) { clearTimeout(timer); reject(new Error('could not connect')); } });
  });
}

export class SpotifyPlayer extends BasePlayer {
  constructor(api, getToken) {
    super();
    this.api = api;
    this.getToken = getToken;
    this.sdk = null;
    this.deviceId = null;
    this.local = false;
    this.pollTimer = null;
    this.sdkError = null;
    this._stopped = false;
    this._volTimer = null;
    Object.assign(this.state, { mode: 'spotify', kbps: '320', khz: '44', device: 'connecting…' });
  }

  error(message) { this.dispatchEvent(new CustomEvent('error', { detail: message })); }

  async init() {
    try {
      await this._initSdk();
    } catch (e) {
      this.sdkError = e.message || String(e);
      this.error(`Browser playback unavailable (${this.sdkError}). Controlling your other Spotify devices instead.`);
      this.local = false;
      this.emit({ ready: true, device: 'remote' });
    }
    this._startPolling();
  }

  async _initSdk() {
    const Spotify = await loadSdk();
    const player = createSdkPlayer(Spotify, this.getToken, this.state.volume);
    this.deviceLabel = 'SpotiAmp (this browser)';
    this._attach(player);
    const id = await connectSdkPlayer(player);
    this._onReady(id);
  }

  _onReady(deviceId) {
    this.deviceId = deviceId;
    this.local = true;
    this.emit({ ready: true, device: this.deviceLabel });
  }

  /** Wire our listeners to an SDK player (ours, or the audio-engine tab's). */
  _attach(player) {
    this._detach();
    this.sdk = player;
    this._handlers = {
      ready: ({ device_id }) => this._onReady(device_id),
      not_ready: () => this.emit({ ready: false }),
      player_state_changed: (st) => this._fromSdk(st),
      playback_error: ({ message }) => this.error('Playback error: ' + message),
      autoplay_failed: () => this.error('Browser blocked autoplay - press Play'),
    };
    for (const [e, h] of Object.entries(this._handlers)) player.addListener(e, h);
  }

  _detach() {
    if (this.sdk && this._handlers) {
      for (const [e, h] of Object.entries(this._handlers)) { try { this.sdk.removeListener(e, h); } catch { /* ignore */ } }
    }
    this._handlers = null;
  }

  /**
   * Hand playback to the SDK player running in the audio-engine tab (whose
   * audio SpotiAmp captures for live EQ). Disconnects our in-page device.
   */
  async useEngine(enginePlayer, deviceId) {
    const wasPlaying = this.state.status === 'playing';
    const old = this.sdk;
    this._detach();
    if (old && old !== enginePlayer) { try { old.disconnect(); } catch { /* ignore */ } }
    this.deviceLabel = 'SpotiAmp audio engine (live EQ)';
    this._attach(enginePlayer);
    this._onReady(deviceId);
    try { await this.api.transfer(deviceId, wasPlaying); } catch { /* nothing to transfer yet */ }
  }

  /** Back to a device inside this page (after live EQ is switched off). */
  async useLocal() {
    const wasPlaying = this.state.status === 'playing';
    this._detach();
    this.sdk = null;
    this.local = false;
    try {
      await this._initSdk();
      await this.api.transfer(this.deviceId, wasPlaying).catch(() => {});
    } catch (e) {
      this.error(`Browser playback unavailable (${e.message}). Controlling your other Spotify devices instead.`);
      this.emit({ device: 'remote' });
    }
  }

  /** Must be called synchronously inside a user gesture (mobile/Safari autoplay). */
  activate() { try { this.sdk?.activateElement?.(); } catch { /* ignore */ } }

  _fromSdk(st) {
    if (!st) {
      // Playback moved to another device.
      if (this.local) { this.local = false; this.emit({ device: 'remote' }); this._poll(); }
      return;
    }
    this.local = true;
    const cur = st.track_window?.current_track;
    const track = normaliseTrack(cur ? { ...cur, linked_from: cur.linked_from?.uri ? cur.linked_from : undefined } : null);
    let status = st.paused ? 'paused' : 'playing';
    if (st.paused && this._stopped) status = 'stopped';
    if (!st.paused) this._stopped = false;
    this.emit({
      track: track || this.state.track,
      status,
      position: status === 'stopped' ? 0 : st.position,
      duration: st.duration || track?.durationMs || 0,
      shuffle: !!st.shuffle,
      repeat: REPEAT[st.repeat_mode] || 'off',
      buffering: !!st.loading,
      device: this.deviceLabel || 'SpotiAmp (this browser)',
    });
    this.syncIndex();
  }

  _fromApi(p) {
    if (!p) { this.emit({ device: 'no active device', status: this.state.track ? 'stopped' : this.state.status }); return; }
    const track = normaliseTrack(p.item);
    let status = p.is_playing ? 'playing' : 'paused';
    if (!p.is_playing && this._stopped) status = 'stopped';
    if (p.is_playing) this._stopped = false;
    const patch = {
      track: track || this.state.track,
      status,
      position: status === 'stopped' ? 0 : (p.progress_ms || 0),
      duration: p.item?.duration_ms || 0,
      shuffle: !!p.shuffle_state,
      repeat: p.repeat_state || 'off',
      device: p.device?.name || 'remote',
    };
    if (p.device?.volume_percent != null && !this._volTimer) patch.volume = p.device.volume_percent / 100;
    this.emit(patch);
    this.syncIndex();
  }

  _startPolling() {
    clearInterval(this.pollTimer);
    this.pollTimer = setInterval(() => this._poll(), 2500);
  }

  async _poll() {
    if (this.local || document.hidden) return;
    try { this._fromApi(await this.api.playerState()); } catch { /* transient */ }
  }

  get _dev() { return this.local ? this.deviceId : undefined; }

  async _call(fn) {
    try {
      return await fn();
    } catch (e) {
      // Our SDK device may have been dropped by Spotify; transfer and retry once.
      if (this.deviceId && e.status === 404) {
        try { await this.api.transfer(this.deviceId, false); } catch { /* ignore */ }
        return fn();
      }
      if (e.status === 404 && !this.deviceId) throw new Error('No active Spotify device. Open Spotify on a device, or use Options > Devices.');
      if (e.status === 403) throw new Error('Spotify refused the action (Premium required, or not allowed right now).');
      throw e;
    }
  }

  async playIndex(i) {
    const t = this.queue[i];
    if (!t) return;
    this._stopped = false;
    let body;
    if (this.contextUri && /^spotify:(playlist|album):/.test(this.contextUri)) {
      body = { context_uri: this.contextUri, offset: { uri: t.uri } };
    } else {
      const start = Math.max(0, i - 100);
      const uris = this.queue.slice(start, start + 500).map((x) => x.uri).filter((u) => u.startsWith('spotify:'));
      body = { uris, offset: { position: i - start } };
    }
    this.emit({ track: t, index: i, status: 'playing', position: 0, duration: t.durationMs, buffering: true });
    await this._call(() => this.api.play(this._dev, body));
    setTimeout(() => this._poll(), 600);
  }

  async play() {
    const s = this.state;
    if (s.status === 'playing') return this.seek(0);
    if (!s.track) {
      if (this.queue.length) return this.playIndex(Math.max(0, s.index));
      return;
    }
    this._stopped = false;
    // If the current track isn't the one in Spotify's player (e.g. after a stop), restart it.
    if (this.local && this.sdk) {
      const cur = await this.sdk.getCurrentState();
      if (cur) { this.emit({ status: 'playing' }); return this.sdk.resume(); }
      if (s.index >= 0) return this.playIndex(s.index);
    }
    this.emit({ status: 'playing' });
    await this._call(() => this.api.play(this._dev));
  }

  async pause() {
    const s = this.state;
    if (s.status === 'paused') return this.play();
    if (s.status !== 'playing') return;
    this.emit({ status: 'paused', position: this.getPosition() });
    if (this.local && this.sdk) return this.sdk.pause();
    await this._call(() => this.api.pause(this._dev));
  }

  async stop() {
    if (!this.state.track) return;
    const wasPlaying = this.state.status === 'playing';
    this._stopped = true;
    this.emit({ status: 'stopped', position: 0 });
    if (this.local && this.sdk) { if (wasPlaying) await this.sdk.pause(); await this.sdk.seek(0); return; }
    if (wasPlaying) await this._call(() => this.api.pause(this._dev));
    await this._call(() => this.api.seek(0, this._dev)).catch(() => {});
  }

  async next() {
    this._stopped = false;
    if (this.local && this.sdk) return this.sdk.nextTrack();
    await this._call(() => this.api.next(this._dev));
    setTimeout(() => this._poll(), 500);
  }

  async previous() {
    this._stopped = false;
    if (this.local && this.sdk) return this.sdk.previousTrack();
    await this._call(() => this.api.previous(this._dev));
    setTimeout(() => this._poll(), 500);
  }

  async seek(ms) {
    if (!this.state.track) return;
    const pos = Math.max(0, Math.min(ms, (this.state.duration || ms) - 500));
    this.emit({ position: pos });
    if (this.state.status === 'stopped') return;
    if (this.local && this.sdk) return this.sdk.seek(Math.round(pos));
    await this._call(() => this.api.seek(pos, this._dev));
  }

  async setVolume(v) {
    this.emit({ volume: v });
    if (this.local && this.sdk) return this.sdk.setVolume(Math.max(0, Math.min(1, v)));
    clearTimeout(this._volTimer);
    this._volTimer = setTimeout(() => {
      this._volTimer = null;
      this._call(() => this.api.volume(v * 100, this._dev)).catch((e) => this.error(e.message));
    }, 200);
  }

  async setShuffle(on) {
    this.emit({ shuffle: !!on });
    await this._call(() => this.api.shuffle(on, this._dev));
  }

  async setRepeat(mode) {
    this.emit({ repeat: mode });
    await this._call(() => this.api.repeat(mode, this._dev));
  }

  async enqueue(track) {
    if (!track?.uri?.startsWith('spotify:')) return;
    await this._call(() => this.api.queue(track.uri, this._dev));
  }

  async devices() { return this.api.devices(); }

  async transferTo(id) {
    const playing = this.state.status === 'playing';
    await this.api.transfer(id, playing);
    this.local = id === this.deviceId;
    this.emit({ device: this.local ? this.deviceLabel : 'remote' });
    setTimeout(() => this._poll(), 800);
  }

  destroy() {
    clearInterval(this.pollTimer);
    this._detach();
    try { this.sdk?.disconnect(); } catch { /* ignore */ }
  }
}
