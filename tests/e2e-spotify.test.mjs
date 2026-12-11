// Spotify mode against a mocked Web API + fake Web Playback SDK, and the full
// PKCE login redirect flow. No network access to Spotify is needed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './serve.mjs';
import { loadPlaywright, trackErrors, waitFor, state } from './helpers.mjs';

const { chromium } = loadPlaywright();
let server, browser;
before(async () => { server = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await server?.close(); });

const CLIENT_ID = '0123456789abcdef0123456789abcdef';

const FAKE_SDK = `
window.__sdk = { calls: [], player: null };
class Player {
  constructor(o) { this.o = o; this.l = {}; window.__sdk.player = this; }
  addListener(e, f) { (this.l[e] ||= []).push(f); return true; }
  emit(e, d) { (this.l[e] || []).forEach((f) => f(d)); }
  connect() { setTimeout(() => this.emit('ready', { device_id: 'dev123' }), 30); return Promise.resolve(true); }
  activateElement() { window.__sdk.calls.push('activate'); }
  getCurrentState() { return Promise.resolve(window.__sdk.state || null); }
  resume() { window.__sdk.calls.push('resume'); return Promise.resolve(); }
  pause() { window.__sdk.calls.push('pause'); return Promise.resolve(); }
  togglePlay() { window.__sdk.calls.push('toggle'); return Promise.resolve(); }
  nextTrack() { window.__sdk.calls.push('next'); return Promise.resolve(); }
  previousTrack() { window.__sdk.calls.push('previous'); return Promise.resolve(); }
  seek(ms) { window.__sdk.calls.push('seek:' + ms); return Promise.resolve(); }
  setVolume(v) { window.__sdk.calls.push('volume:' + v.toFixed(2)); return Promise.resolve(); }
  disconnect() {}
}
window.Spotify = { Player };
setTimeout(() => window.onSpotifyWebPlaybackSDKReady && window.onSpotifyWebPlaybackSDKReady(), 0);
`;

const T = (id, name, artist, ms) => ({ uri: `spotify:track:${id}`, id, name, duration_ms: ms, artists: [{ name: artist, id: 'ar_' + id }], album: { name: 'Album ' + id, images: [{ url: 'https://i.scdn.co/image/big' }] } });

/** Install API mocks; returns the list of recorded requests. */
async function mockSpotify(ctx, { premium = true, sdk = true } = {}) {
  const calls = [];
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await ctx.route('https://i.scdn.co/**', (r) => r.fulfill({ contentType: 'image/png', body: PNG }));
  await ctx.route('https://sdk.scdn.co/spotify-player.js', (r) => (sdk ? r.fulfill({ contentType: 'text/javascript', body: FAKE_SDK }) : r.abort()));
  await ctx.route('https://api.spotify.com/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname.replace('/v1', '');
    calls.push({ method: req.method(), path: p, query: Object.fromEntries(url.searchParams), body: req.postData() ? JSON.parse(req.postData()) : null, auth: req.headers().authorization });
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/me') return json({ id: 'u1', display_name: 'Test User', product: premium ? 'premium' : 'free' });
    if (p === '/me/playlists' && req.method() === 'POST') return json({ id: 'newpl', uri: 'spotify:playlist:newpl', name: JSON.parse(req.postData()).name }, 201);
    if (p === '/playlists/newpl/items') return json({ snapshot_id: 's1' }, 201);
    if (p === '/me/playlists') return json({ items: [
      { id: 'pl1', uri: 'spotify:playlist:pl1', name: 'Road Trip', owner: { display_name: 'Test User' }, items: { total: 3 }, images: [] },
      { id: 'pl2', uri: 'spotify:playlist:pl2', name: 'Old Faves', owner: { display_name: 'Test User' }, tracks: { total: 1 }, images: [] },
    ], next: null });
    if (p === '/playlists/pl1/items') return json({ items: [
      { item: T('t1', 'Song One', 'Artist A', 200000), track: true },
      { item: T('t2', 'Song Two', 'Artist B', 180000), track: true },
      { item: null, track: false }, // unavailable entry
      { item: { ...T('t3', 'Local', 'X', 1000), uri: 'spotify:local:x', is_local: true } },
    ], next: null });
    if (p === '/playlists/pl2/items') return json({ error: { status: 403, message: 'Forbidden' } }, 403);
    if (p === '/playlists/pl2/tracks') return json({ items: [{ track: T('t9', 'Legacy Song', 'Old Band', 240000) }], next: null });
    if (p === '/me/tracks') return json({ items: [{ track: T('t5', 'Liked One', 'Fav', 210000) }], next: null });
    if (p === '/search') return json({
      tracks: { items: [T('s1', 'Searched Song', 'Finder', 190000)] },
      albums: { items: [{ id: 'al1', uri: 'spotify:album:al1', name: 'Found Album', artists: [{ name: 'Finder' }], images: [] }] },
      playlists: { items: [null] },
    });
    if (p === '/me/player' && req.method() === 'GET') return route.fulfill({ status: 204 });
    if (p === '/me/player/devices') return json({ devices: [{ id: 'dev123', name: 'SpotiAmp', type: 'Computer', is_active: true, volume_percent: 80 }, { id: 'phone', name: 'My Phone', type: 'Smartphone', is_active: false }] });
    if (p.startsWith('/me/player')) return route.fulfill({ status: 204 });
    if (p.startsWith('/artists/')) return json({ genres: ['alternative rock'] });
    return json({ error: { status: 404, message: 'not mocked: ' + p } }, 404);
  });
  return calls;
}

async function loggedInContext({ expired = false, scope } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 800 } });
  await ctx.addInitScript(([id, expired, scope]) => {
    if (sessionStorage.getItem('__init')) return;
    sessionStorage.setItem('__init', '1');
    localStorage.setItem('spotiamp.clientId', id);
    localStorage.setItem('spotiamp.welcomed', '1');
    localStorage.setItem('spotiamp.token', JSON.stringify({ access_token: 'tok1', refresh_token: 'ref1', expires_at: expired ? Date.now() - 1000 : Date.now() + 3600e3, ...(scope ? { scope } : {}) }));
  }, [CLIENT_ID, expired, scope]);
  return ctx;
}

const sdkState = (track, extra = {}) => ({
  paused: false, position: 1000, duration: track.duration_ms, shuffle: false, repeat_mode: 0, loading: false,
  track_window: { current_track: track }, ...extra,
});

test('Spotify mode: load playlist, play via SDK device, controls hit the right endpoints', async () => {
  const ctx = await loggedInContext();
  const calls = await mockSpotify(ctx);
  const page = await ctx.newPage();
  const errors = trackErrors(page);
  await page.goto(server.url);
  await waitFor(page, () => window.spotiamp?.mode === 'spotify' && window.spotiamp.player.state.ready && window.spotiamp.player.deviceId === 'dev123');
  assert.equal(calls.find((c) => c.path === '/me').auth, 'Bearer tok1');

  // Empty playlist -> library opens automatically
  await page.waitForSelector('#library-dialog .results li');
  assert.equal(await page.locator('#library-dialog .results li').count(), 2);
  await page.click('#library-dialog .results li:has-text("Road Trip") button[data-a="load"]');
  await page.waitForSelector('#library-dialog', { state: 'detached' });
  assert.equal(await page.locator('.pl-row').count(), 2, 'null & local entries are skipped');
  assert.ok(calls.some((c) => c.path === '/playlists/pl1/items'));
  assert.match(await page.textContent('#pl-title'), /ROAD TRIP/);

  await page.dblclick('.pl-row[data-i="1"]');
  await waitFor(page, () => true);
  await page.waitForTimeout(100);
  const play = calls.find((c) => c.method === 'PUT' && c.path === '/me/player/play');
  assert.ok(play, 'play request sent');
  assert.equal(play.query.device_id, 'dev123');
  assert.deepEqual(play.body, { context_uri: 'spotify:playlist:pl1', offset: { uri: 'spotify:track:t2' } });

  // SDK reports the track playing
  await page.evaluate((st) => { window.__sdk.state = st; window.__sdk.player.emit('player_state_changed', st); }, sdkState(T('t2', 'Song Two', 'Artist B', 180000)));
  let s = await state(page);
  assert.equal(s.status, 'playing');
  assert.equal(s.index, 1);
  assert.equal(await page.evaluate(() => window.spotiamp.marquee.text), '2. Artist B - Song Two (3:00)');
  assert.equal(await page.getAttribute('.pl-row[data-i="1"]', 'aria-current'), 'true');

  // transport via SDK
  await page.keyboard.press('b');
  await page.keyboard.press('z');
  await page.click('#btn-pause');
  await page.keyboard.press('ArrowDown');
  const sdkCalls = await page.evaluate(() => window.__sdk.calls);
  for (const c of ['next', 'previous', 'pause']) assert.ok(sdkCalls.includes(c), `${c} in ${sdkCalls}`);
  assert.ok(sdkCalls.some((c) => c.startsWith('volume:')));
  assert.ok(sdkCalls.includes('activate'), 'activateElement called on gesture');

  // shuffle / repeat via Web API with device id
  await page.click('#btn-shuffle');
  await page.click('#btn-repeat');
  await page.waitForTimeout(100);
  const sh = calls.find((c) => c.path === '/me/player/shuffle');
  assert.deepEqual([sh.method, sh.query.state, sh.query.device_id], ['PUT', 'true', 'dev123']);
  const rp = calls.find((c) => c.path === '/me/player/repeat');
  assert.equal(rp.query.state, 'context');

  // stop = pause + seek 0, displays stopped even though SDK reports paused
  await page.evaluate((st) => { window.__sdk.state = st; window.__sdk.player.emit('player_state_changed', st); }, sdkState(T('t2', 'Song Two', 'Artist B', 180000)));
  await page.click('#btn-stop');
  await page.evaluate((st) => window.__sdk.player.emit('player_state_changed', st), sdkState(T('t2', 'Song Two', 'Artist B', 180000), { paused: true, position: 0 }));
  assert.equal((await state(page)).status, 'stopped');
  assert.ok((await page.evaluate(() => window.__sdk.calls)).includes('seek:0'));

  // playback moved to another device -> remote mode
  await page.evaluate(() => window.__sdk.player.emit('player_state_changed', null));
  assert.equal(await page.evaluate(() => window.spotiamp.player.local), false);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('legacy /tracks fallback, liked songs, search and add', async () => {
  const ctx = await loggedInContext();
  const calls = await mockSpotify(ctx);
  const page = await ctx.newPage();
  const errors = trackErrors(page);
  await page.goto(server.url);
  await page.waitForSelector('#library-dialog .results li');
  await page.click('#library-dialog .results li:has-text("Old Faves") button[data-a="load"]');
  await page.waitForSelector('#library-dialog', { state: 'detached' });
  assert.ok(calls.some((c) => c.path === '/playlists/pl2/tracks'), 'fell back to legacy endpoint');
  assert.match(await page.textContent('.pl-row[data-i="0"]'), /Old Band - Legacy Song/);

  await page.keyboard.press('l');
  await page.click('[data-tab="liked"]');
  await page.waitForSelector('#library-dialog .results li:has-text("Liked One")');
  await page.click('#library-dialog .results li:has-text("Liked One") button[data-a="add"]');

  await page.click('[data-tab="search"]');
  await page.fill('#lib-q', 'find');
  await page.waitForSelector('#library-dialog .search-res li:has-text("Searched Song")');
  const search = calls.find((c) => c.path === '/search');
  assert.equal(search.query.limit, '10');
  assert.equal(search.query.type, 'track,album,playlist');
  await page.click('#library-dialog .search-res li:has-text("Searched Song") button[data-a="play"]');
  await page.waitForSelector('#library-dialog', { state: 'detached' });
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.pl-row').count(), 3);
  const play = calls.filter((c) => c.path === '/me/player/play').pop();
  // queue is no longer a pure playlist -> plays by URIs with offset
  assert.deepEqual(play.body, { uris: ['spotify:track:t9', 'spotify:track:t5', 'spotify:track:s1'], offset: { position: 2 } });
  // the only expected browser error is the intentional 403 from /items
  assert.deepEqual(errors.filter((e) => !/status of 403/.test(e)), []);
  await ctx.close();
});

test('EQ AUTO picks a preset from the artist genres (GET /artists, restored Dec 2026)', async () => {
  const ctx = await loggedInContext();
  const calls = await mockSpotify(ctx);
  const page = await ctx.newPage();
  await page.goto(server.url);
  await page.waitForSelector('#library-dialog .results li');
  await page.keyboard.press('Escape');
  await page.click('#eq-auto');
  await page.evaluate((st) => window.__sdk.player.emit('player_state_changed', st), sdkState(T('t1', 'Song One', 'Artist A', 200000)));
  await waitFor(page, () => window.spotiamp.eq.state.preset === 'Rock');
  assert.ok(calls.some((c) => c.path === '/artists/ar_t1'));
  await ctx.close();
});

test('expired token is refreshed before calling the API', async () => {
  const ctx = await loggedInContext({ expired: true });
  const calls = await mockSpotify(ctx);
  let tokenBody = null;
  await ctx.route('https://accounts.spotify.com/api/token', (r) => {
    tokenBody = new URLSearchParams(r.request().postData());
    r.fulfill({ contentType: 'application/json', body: JSON.stringify({ access_token: 'tok2', expires_in: 3600 }) });
  });
  const page = await ctx.newPage();
  await page.goto(server.url);
  await waitFor(page, () => window.spotiamp?.mode === 'spotify');
  assert.equal(tokenBody.get('grant_type'), 'refresh_token');
  assert.equal(tokenBody.get('refresh_token'), 'ref1');
  assert.equal(tokenBody.get('client_id'), CLIENT_ID);
  assert.equal(calls.find((c) => c.path === '/me').auth, 'Bearer tok2');
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('spotiamp.token')));
  assert.equal(stored.refresh_token, 'ref1', 'keeps the old refresh token when none is returned');
  await ctx.close();
});

test('no SDK (e.g. non-Premium): falls back to remote control of the active device', async () => {
  const ctx = await loggedInContext();
  const calls = await mockSpotify(ctx, { premium: false, sdk: false });
  const page = await ctx.newPage();
  await page.goto(server.url);
  await waitFor(page, () => window.spotiamp?.mode === 'spotify' && window.spotiamp.player.state.ready, null, 15000);
  assert.equal(await page.evaluate(() => window.spotiamp.player.local), false);
  await page.waitForSelector('#library-dialog');
  await page.keyboard.press('Escape');
  await page.keyboard.press('b');
  await page.waitForTimeout(100);
  const next = calls.find((c) => c.path === '/me/player/next');
  assert.ok(next, 'next sent through Web API');
  assert.equal(next.query.device_id, undefined, 'targets the active device');

  // devices dialog lists devices and transfers
  await page.click('#btn-menu');
  await page.click('.menu-item:has-text("Devices")');
  await page.waitForSelector('#devices-dialog .results li:has-text("My Phone")');
  await page.click('#devices-dialog .results li:has-text("My Phone")');
  await page.waitForTimeout(100);
  const tr = calls.find((c) => c.method === 'PUT' && c.path === '/me/player');
  assert.deepEqual(tr.body, { device_ids: ['phone'], play: false });
  await ctx.close();
});

test('PKCE login: connect -> Spotify authorize -> redirect back -> token exchange', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 800 } });
  await ctx.addInitScript((id) => { if (!localStorage.getItem('spotiamp.welcomed')) { localStorage.setItem('spotiamp.welcomed', '1'); localStorage.setItem('spotiamp.clientId', id); } }, CLIENT_ID);
  const calls = await mockSpotify(ctx);
  let authUrl = null;
  await ctx.route('https://accounts.spotify.com/authorize**', (r) => { authUrl = new URL(r.request().url()); r.fulfill({ contentType: 'text/html', body: '<h1>Spotify login (mock)</h1>' }); });
  let tokenBody = null;
  await ctx.route('https://accounts.spotify.com/api/token', (r) => {
    tokenBody = new URLSearchParams(r.request().postData());
    r.fulfill({ contentType: 'application/json', body: JSON.stringify({ access_token: 'fresh', refresh_token: 'r2', expires_in: 3600, scope: 'streaming' }) });
  });
  const page = await ctx.newPage();
  const errors = trackErrors(page);
  await page.goto(server.url);
  await waitFor(page, () => window.spotiamp?.mode === 'demo');
  await page.click('#btn-menu');
  await page.click('.menu-item:has-text("Connect Spotify")');
  await page.waitForURL(/accounts\.spotify\.com/);
  assert.equal(authUrl.searchParams.get('client_id'), CLIENT_ID);
  assert.equal(authUrl.searchParams.get('redirect_uri'), server.url);
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  const st = authUrl.searchParams.get('state');

  // Spotify redirects back with ?code
  await page.goto(`${server.url}?code=authcode123&state=${st}`);
  await waitFor(page, () => window.spotiamp?.mode === 'spotify');
  await page.waitForSelector('#library-dialog');
  await page.keyboard.press('Escape');
  assert.equal(tokenBody.get('grant_type'), 'authorization_code');
  assert.equal(tokenBody.get('code'), 'authcode123');
  assert.equal(tokenBody.get('redirect_uri'), server.url);
  assert.ok(tokenBody.get('code_verifier').length >= 43);
  assert.equal(page.url(), server.url, 'code removed from the address bar');
  assert.equal(calls.find((c) => c.path === '/me').auth, 'Bearer fresh');

  // a replayed / forged redirect is rejected
  await page.goto(`${server.url}?code=evil&state=wrong`);
  await page.waitForSelector('#toast.show.error');
  assert.match(await page.textContent('#toast'), /state_mismatch/);
  assert.deepEqual(errors.filter((e) => !/401|403/.test(e)), []);

  // logout returns to demo mode
  await page.click('#btn-menu');
  await page.click('.menu-item:has-text("Log out")');
  await waitFor(page, () => window.spotiamp.mode === 'demo');
  assert.equal(await page.evaluate(() => localStorage.getItem('spotiamp.token')), null);
  await ctx.close();
});

test('queue next (Q) and Save to Spotify create a real Spotify queue entry / playlist', async () => {
  const ctx = await loggedInContext();
  const calls = await mockSpotify(ctx);
  const page = await ctx.newPage();
  const errors = trackErrors(page);
  await page.goto(server.url);
  await page.waitForSelector('#library-dialog .results li');
  await page.click('#library-dialog .results li:has-text("Road Trip") button[data-a="load"]');
  await page.waitForSelector('#library-dialog', { state: 'detached' });

  await page.click('.pl-row[data-i="1"]');
  await page.keyboard.press('q');
  await waitFor(page, () => true);
  await page.waitForTimeout(100);
  const q = calls.find((c) => c.method === 'POST' && c.path === '/me/player/queue');
  assert.ok(q, 'queue request sent');
  assert.equal(q.query.uri, 'spotify:track:t2');
  assert.equal(q.query.device_id, 'dev123');

  await page.click('[data-plmenu="list"]');
  await page.click('.menu-item:has-text("Save to Spotify")');
  await page.fill('#prompt-in', 'Road Trip copy');
  await page.click('#prompt-ok');
  await page.waitForSelector('#toast:has-text("Saved")');
  const create = calls.find((c) => c.method === 'POST' && c.path === '/me/playlists');
  assert.equal(create.body.name, 'Road Trip copy');
  const add = calls.find((c) => c.method === 'POST' && c.path === '/playlists/newpl/items');
  assert.deepEqual(add.body.uris, ['spotify:track:t1', 'spotify:track:t2']);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Save to Spotify with an old login asks to reconnect for the new permission', async () => {
  const ctx = await loggedInContext({ scope: 'streaming user-read-private' });
  const calls = await mockSpotify(ctx);
  const page = await ctx.newPage();
  await page.goto(server.url);
  await page.waitForSelector('#library-dialog .results li');
  await page.click('#library-dialog .results li:has-text("Road Trip") button[data-a="load"]');
  await page.waitForSelector('#library-dialog', { state: 'detached' });
  await page.click('[data-plmenu="list"]');
  await page.click('.menu-item:has-text("Save to Spotify")');
  await page.waitForSelector('.dialog:has-text("Permission needed")');
  assert.ok(!calls.some((c) => c.method === 'POST' && c.path === '/me/playlists'));
  await ctx.close();
});
