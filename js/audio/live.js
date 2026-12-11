// Live processing of Spotify audio.
//
// Spotify streams are DRM-protected, so a page can't route its own Spotify
// playback through Web Audio. What Chromium browsers *can* do is capture the
// audio of another tab (getDisplayMedia) and mute that tab's own output
// (suppressLocalAudioPlayback). So SpotiAmp runs the Spotify player in a small
// "audio engine" tab, captures it, and plays it back through a real EQ,
// balance and analyser here.
import { EqChain } from './eq-chain.js';

export const ENGINE_TITLE = 'SpotiAmp audio engine';
const CHANNEL = 'spotiamp-engine';

export function liveSupport() {
  const md = globalThis.navigator?.mediaDevices;
  if (!md?.getDisplayMedia) return { ok: false, why: 'This browser cannot capture tab audio.' };
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)) return { ok: false, why: 'Tab audio capture is not available on mobile browsers.' };
  const sc = md.getSupportedConstraints?.() || {};
  if (!sc.suppressLocalAudioPlayback) return { ok: false, why: 'Live EQ needs desktop Chrome or Edge (version 109 or newer).' };
  return { ok: true };
}

/** Ask any engine tab left over from a previous visit to shut down. */
export function shutdownStrayEngines() {
  try { const bc = new BroadcastChannel(CHANNEL); bc.postMessage('shutdown'); bc.close(); } catch { /* unsupported */ }
}

export class LiveAudio extends EventTarget {
  constructor() {
    super();
    this.win = null;
    this.stream = null;
    this.ctx = null;
    this.chain = null;
    this.eq = { on: true, preamp: 0, bands: new Array(10).fill(0) };
    this.balance = 0;
    this._watch = null;
  }

  get active() { return !!this.stream; }
  get analyser() { return this.chain?.analyser || null; }
  engineOpen() { return !!this.win && !this.win.closed; }

  /** Must run inside a user gesture (pop-up). */
  openEngine(volume = 0.8) {
    if (this.engineOpen()) { this.win.focus(); return this.win; }
    const w = window.open(`engine.html?v=${volume.toFixed(2)}`, 'spotiamp-engine', 'popup,width=460,height=320');
    if (!w) throw new Error('The pop-up was blocked. Allow pop-ups for this site and try again.');
    this.win = w;
    clearInterval(this._watch);
    this._watch = setInterval(() => {
      if (!this.engineOpen()) {
        clearInterval(this._watch);
        this.win = null;
        this.dispatchEvent(new CustomEvent('engine-closed'));
      }
    }, 700);
    return w;
  }

  /** Resolves with { player, deviceId } once the engine tab's Spotify player is connected. */
  async engineReady(timeoutMs = 120000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      if (!this.engineOpen()) throw new Error('The audio engine window was closed.');
      const eng = this.win.spotiampEngine;
      if (eng?.deviceId && eng.player) return { player: eng.player, deviceId: eng.deviceId };
      // (an engine error is shown in the engine window, where the user can retry)
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error('The audio engine did not start in time.');
  }

  /** Must run inside a user gesture: shows the browser's "share a tab" picker. */
  async startCapture() {
    const controller = globalThis.CaptureController ? new CaptureController() : null;
    const opts = {
      video: { displaySurface: 'browser' },
      audio: { suppressLocalAudioPlayback: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      preferCurrentTab: false,
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'exclude',
      systemAudio: 'exclude',
      monitorTypeSurfaces: 'exclude',
    };
    if (controller) opts.controller = controller;
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia(opts);
    } catch (e) {
      if (e.name === 'NotAllowedError') throw new Error('Sharing was cancelled.');
      throw e;
    }
    try { controller?.setFocusBehavior?.('no-focus-change'); } catch { /* too late / unsupported */ }
    const audio = stream.getAudioTracks()[0];
    const surface = stream.getVideoTracks()[0]?.getSettings?.().displaySurface;
    stream.getVideoTracks().forEach((t) => t.stop());
    if (!audio || (surface && surface !== 'browser')) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error(`No tab audio was shared. Pick the "${ENGINE_TITLE}" tab and keep "Also share tab audio" switched on.`);
    }
    this.stop();
    this.stream = stream;
    const ctx = new AudioContext({ latencyHint: 'playback' });
    this.ctx = ctx;
    this.src = ctx.createMediaStreamSource(new MediaStream([audio]));
    this.chain = new EqChain(ctx);
    this.chain.applyEq(this.eq);
    this.chain.setBalance(this.balance);
    this.src.connect(this.chain.input);
    this.chain.connect(ctx.destination);
    audio.addEventListener('ended', () => this.stop('ended'));
    if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
    this.dispatchEvent(new CustomEvent('change', { detail: { active: true } }));
  }

  setEq(eq) { this.eq = eq; this.chain?.applyEq(eq); }
  setBalance(b) { this.balance = b; this.chain?.setBalance(b); }

  stop(reason = 'user') {
    if (!this.stream) return;
    this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    try { this.chain?.disconnect(); this.ctx?.close(); } catch { /* ignore */ }
    this.chain = null;
    this.ctx = null;
    this.dispatchEvent(new CustomEvent('change', { detail: { active: false, reason } }));
  }

  closeEngine() {
    clearInterval(this._watch);
    shutdownStrayEngines();
    try { this.win?.close(); } catch { /* ignore */ }
    this.win = null;
  }
}
