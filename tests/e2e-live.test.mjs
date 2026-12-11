// Live EQ end to end: the engine pop-up plays audio, the main window captures
// it with getDisplayMedia and runs it through the real EQ chain.
// Tab capture needs a headed browser, so this runs only when a display is
// available (CI: `xvfb-run npm test`). Otherwise it is skipped.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './serve.mjs';
import { loadPlaywright, trackErrors, waitFor } from './helpers.mjs';

const { chromium } = loadPlaywright();
const headed = !!process.env.DISPLAY;
let server, browser;
before(async () => {
  if (!headed) return;
  server = await startServer();
  browser = await chromium.launch({
    headless: false,
    args: [
      '--auto-select-tab-capture-source-by-title=SpotiAmp audio engine',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
});
after(async () => { await browser?.close(); await server?.close(); });

// Fake SDK. In the engine window it plays a steady 1 kHz tone once connected,
// standing in for Spotify's (DRM) audio element.
const FAKE_SDK = `
const isEngine = location.pathname.endsWith('engine.html');
class Player {
  constructor(o) { this.o = o; this.l = {}; window.__player = this; }
  addListener(e, f) { (this.l[e] ||= []).push(f); return true; }
  removeListener(e) { delete this.l[e]; return true; }
  emit(e, d) { (this.l[e] || []).forEach((f) => f(d)); }
  connect() {
    if (isEngine) {
      const ctx = new AudioContext();
      const osc = new OscillatorNode(ctx, { frequency: 1000 });
      const g = new GainNode(ctx, { gain: 0.3 });
      osc.connect(g).connect(ctx.destination);
      osc.start();
      window.__tone = ctx;
    }
    setTimeout(() => this.emit('ready', { device_id: isEngine ? 'engine-dev' : 'local-dev' }), 30);
    return Promise.resolve(true);
  }
  activateElement() {}
  getCurrentState() { return Promise.resolve(null); }
  resume() { return Promise.resolve(); } pause() { return Promise.resolve(); }
  togglePlay() { return Promise.resolve(); } nextTrack() { return Promise.resolve(); }
  previousTrack() { return Promise.resolve(); } seek() { return Promise.resolve(); }
  setVolume() { return Promise.resolve(); }
  disconnect() { window.__tone?.close(); }
}
window.Spotify = { Player };
setTimeout(() => window.onSpotifyWebPlaybackSDKReady && window.onSpotifyWebPlaybackSDKReady(), 0);
`;

test('Live EQ: engine pop-up audio is captured and really equalised', { skip: !headed && 'needs a display (run under xvfb-run)' }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 760 } });
  await ctx.addInitScript(() => {
    if (window.opener || sessionStorage.getItem('__init')) return;
    sessionStorage.setItem('__init', '1');
    localStorage.setItem('spotiamp.clientId', '0123456789abcdef0123456789abcdef');
    localStorage.setItem('spotiamp.welcomed', '1');
    localStorage.setItem('spotiamp.playlist.spotify', JSON.stringify({ name: 'x', tracks: [{ uri: 'spotify:track:t1', title: 'Tone', artist: 'Osc', durationMs: 60000 }] }));
    localStorage.setItem('spotiamp.token', JSON.stringify({ access_token: 'tok1', refresh_token: 'ref1', expires_at: Date.now() + 3600e3 }));
  });
  const calls = [];
  await ctx.route('https://sdk.scdn.co/spotify-player.js', (r) => r.fulfill({ contentType: 'text/javascript', body: FAKE_SDK }));
  await ctx.route('https://i.scdn.co/**', (r) => r.abort());
  await ctx.route('https://api.spotify.com/**', (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname.replace('/v1', '');
    calls.push({ method: req.method(), path: p, body: req.postData() });
    const json = (b) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(b) });
    if (p === '/me') return json({ id: 'u1', display_name: 'T', product: 'premium' });
    if (p === '/me/playlists') return json({ items: [], next: null });
    if (p === '/me/player' && req.method() === 'GET') return route.fulfill({ status: 204 });
    return route.fulfill({ status: 204 });
  });

  const page = await ctx.newPage();
  const errors = trackErrors(page);
  await page.goto(server.url);
  await waitFor(page, () => window.spotiamp?.mode === 'spotify' && window.spotiamp.player.deviceId === 'local-dev');
  await page.keyboard.press('Escape'); // library dialog, if it opened
  await page.evaluate(() => window.spotiamp.liveEqDialog());
  await page.waitForSelector('#live-dialog');

  // step 1: open the engine and start it
  const [popup] = await Promise.all([ctx.waitForEvent('page'), page.click('#live-step1')]);
  await popup.waitForLoadState();
  assert.equal(await popup.title(), 'SpotiAmp audio engine');
  await popup.click('#start');
  await waitFor(page, () => window.spotiamp._engineAttached === true, 10000);
  assert.equal(await page.evaluate(() => window.spotiamp.player.deviceId), 'engine-dev');
  const transfer = calls.find((c) => c.method === 'PUT' && c.path === '/me/player' && c.body?.includes('engine-dev'));
  assert.ok(transfer, 'playback transferred to the engine device');
  assert.match(await page.textContent('#live-st1'), /Engine running/);

  // step 2: capture the engine's audio
  await page.bringToFront();
  await page.click('#live-step2');
  await waitFor(page, () => window.spotiamp.live.active, 15000);
  assert.equal(await page.evaluate(() => window.spotiamp.eq.status), 'LIVE');

  const rms = () => page.evaluate(async () => {
    await new Promise((r) => setTimeout(r, 400));
    const a = window.spotiamp.live.analyser;
    const buf = new Float32Array(a.fftSize);
    let best = 0;
    for (let k = 0; k < 6; k++) {
      a.getFloatTimeDomainData(buf);
      best = Math.max(best, Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length));
      await new Promise((r) => setTimeout(r, 50));
    }
    return best;
  });
  const flat = await rms();
  console.log(`# live rms flat=${flat.toFixed(4)}`);
  assert.ok(flat > 0.02, `captured tone is audible (rms ${flat})`);

  // cut the 1 kHz band and the preamp: the captured signal must drop sharply
  await page.evaluate(() => {
    const eq = window.spotiamp.eq;
    eq.setValues({ bands: [0, 0, 0, -12, -12, -12, 0, 0, 0, 0], preamp: -12 }, 'Cut');
  });
  const cut = await rms();
  assert.ok(cut < flat * 0.2, `EQ attenuates the real audio (flat ${flat.toFixed(3)} -> cut ${cut.toFixed(3)})`);

  // switch the EQ off: level comes back
  await page.click('#eq-on');
  const bypass = await rms();
  assert.ok(bypass > flat * 0.6, `EQ off restores the level (${bypass.toFixed(3)})`);

  // turn Live EQ off: engine closes, playback returns to the local player
  await page.waitForSelector('#live-dialog', { state: 'detached' }); // closes itself once live
  await page.evaluate(() => window.spotiamp.liveEqDialog());
  const closed = popup.waitForEvent('close');
  await page.click('#live-off');
  await closed;
  await waitFor(page, () => !window.spotiamp.live.active && window.spotiamp.player.deviceId === 'local-dev', 10000);
  assert.notEqual(await page.evaluate(() => window.spotiamp.eq.status), 'LIVE');
  assert.deepEqual(errors, []);
  await ctx.close();
});
