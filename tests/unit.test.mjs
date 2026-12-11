import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codeChallenge, base64url, randomString, buildAuthUrl, redirectUri, SCOPES } from '../js/auth.js';
import { normaliseTrack, pickPlaylistItem, parseSpotifyUrl } from '../js/api.js';
import { layout, normalise, hasGlyph } from '../js/font.js';
import { formatTime, formatClock } from '../js/lcd.js';
import { makeSong, mulberry32 } from '../js/players/synth.js';
import { presetForGenres, PRESETS } from '../js/eq.js';

// minimal localStorage for auth helpers
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};

test('PKCE code challenge matches RFC 7636 appendix B vector', async () => {
  assert.equal(await codeChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});

test('base64url has no padding or unsafe chars', () => {
  assert.equal(base64url(new Uint8Array([251, 255, 191])), '-_-_');
  assert.equal(base64url(new Uint8Array([1])), 'AQ');
});

test('randomString uses only PKCE-unreserved characters', () => {
  const s = randomString(128);
  assert.equal(s.length, 128);
  assert.match(s, /^[A-Za-z0-9\-._~]+$/);
});

test('buildAuthUrl includes the PKCE parameters and stores verifier/state', async () => {
  const url = new URL(await buildAuthUrl('abc123', 'https://me.github.io/spotiamp/'));
  assert.equal(url.origin + url.pathname, 'https://accounts.spotify.com/authorize');
  const p = url.searchParams;
  assert.equal(p.get('client_id'), 'abc123');
  assert.equal(p.get('response_type'), 'code');
  assert.equal(p.get('code_challenge_method'), 'S256');
  assert.equal(p.get('redirect_uri'), 'https://me.github.io/spotiamp/');
  assert.equal(p.get('scope'), SCOPES.join(' '));
  assert.ok(p.get('scope').includes('streaming'));
  const verifier = localStorage.getItem('spotiamp.pkce.verifier');
  assert.equal(p.get('code_challenge'), await codeChallenge(verifier));
  assert.equal(p.get('state'), localStorage.getItem('spotiamp.pkce.state'));
});

test('redirectUri strips index.html and keeps the sub-path (GitHub Pages)', () => {
  assert.equal(redirectUri({ origin: 'https://u.github.io', pathname: '/SpotiAmp/index.html' }), 'https://u.github.io/SpotiAmp/');
  assert.equal(redirectUri({ origin: 'http://127.0.0.1:8080', pathname: '/' }), 'http://127.0.0.1:8080/');
});

test('pickPlaylistItem supports 2026 `item` and legacy `track`, ignores boolean track', () => {
  const t = { uri: 'spotify:track:1' };
  assert.equal(pickPlaylistItem({ item: t, track: true }), t);
  assert.equal(pickPlaylistItem({ track: t }), t);
  assert.equal(pickPlaylistItem({ track: true }), null);
  assert.equal(pickPlaylistItem(null), null);
});

test('normaliseTrack maps the Spotify track shape', () => {
  const t = normaliseTrack({
    uri: 'spotify:track:abc', id: 'abc', name: 'Song', duration_ms: 123000,
    artists: [{ name: 'A', id: 'a1' }, { name: 'B', id: 'b1' }],
    album: { name: 'Alb', images: [{ url: 'big' }, { url: 'small' }] },
    is_playable: false,
  });
  assert.deepEqual(
    { title: t.title, artist: t.artist, album: t.album, durationMs: t.durationMs, art: t.art, thumb: t.thumb, playable: t.playable, artistIds: t.artistIds },
    { title: 'Song', artist: 'A, B', album: 'Alb', durationMs: 123000, art: 'big', thumb: 'small', playable: false, artistIds: ['a1', 'b1'] },
  );
  assert.equal(normaliseTrack({ uri: 'spotify:local:x', is_local: true }), null);
  assert.equal(normaliseTrack(null), null);
});

test('parseSpotifyUrl handles links, intl links and URIs', () => {
  assert.deepEqual(parseSpotifyUrl('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=x'), { type: 'playlist', id: '37i9dQZF1DXcBWIGoYBM5M' });
  assert.deepEqual(parseSpotifyUrl('https://open.spotify.com/intl-de/track/4uLU6hMCjMI75M1A2tKUQC'), { type: 'track', id: '4uLU6hMCjMI75M1A2tKUQC' });
  assert.deepEqual(parseSpotifyUrl('spotify:album:1DFixLWuPkv3KT3TnV35m3'), { type: 'album', id: '1DFixLWuPkv3KT3TnV35m3' });
  assert.equal(parseSpotifyUrl('https://example.com/track/123'), null);
  assert.equal(parseSpotifyUrl(''), null);
});

test('bitmap font: normalises accents and lays out known glyphs', () => {
  assert.equal(normalise('Beyoncé – “Halo”'), 'BEYONCE - "HALO"');
  assert.ok([...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,:-()'].every(hasGlyph));
  const l = layout('AB');
  assert.equal(l.runs.length, 2);
  assert.equal(l.width, 8);
  const cjk = layout('東京', () => 6);
  assert.equal(cjk.runs[0].type, 'text');
});

test('time formatting', () => {
  assert.deepEqual(formatTime(83_000), { neg: false, mm: '01', ss: '23' });
  assert.equal(formatClock(3_723_000), '1:02:03');
  assert.equal(formatClock(59_999), '0:59');
});

test('synth songs are deterministic per seed', () => {
  assert.deepEqual(makeSong(42, 'chip'), makeSong(42, 'chip'));
  assert.notDeepEqual(makeSong(42, 'chip').melody, makeSong(43, 'chip').melody);
  const r = mulberry32(1);
  for (let i = 0; i < 100; i++) { const v = r(); assert.ok(v >= 0 && v < 1); }
});

test('EQ presets and AUTO genre mapping', () => {
  for (const [name, bands] of Object.entries(PRESETS)) {
    assert.equal(bands.length, 10, name);
    assert.ok(bands.every((b) => b >= -12 && b <= 12), name);
  }
  assert.equal(presetForGenres(['progressive house']), 'Techno');
  assert.equal(presetForGenres(['alternative rock']), 'Rock');
  assert.equal(presetForGenres(['dance pop']), 'Dance');
  assert.equal(presetForGenres([]), 'Flat');
});

import { parseEqf, buildEqf } from '../js/eq.js';
import { toM3U, parseM3U } from '../js/m3u.js';

test('EQF: build/parse round trip, Winamp byte scale (0 = +12 dB, 63 = -12 dB)', () => {
  const presets = [
    { name: 'Loud', bands: [12, 6, 0, -6, -12, 3, -3, 9, -9, 0], preamp: -4 },
    { name: 'Flat', bands: new Array(10).fill(0), preamp: 0 },
  ];
  const bytes = buildEqf(presets);
  assert.equal(String.fromCharCode(...bytes.slice(0, 31)), 'Winamp EQ library file v1.1\x1a!--');
  assert.equal(bytes.length, 31 + 2 * 268);
  assert.equal(bytes[31 + 257], 0, '+12 dB -> byte 0');
  assert.equal(bytes[31 + 257 + 4], 63, '-12 dB -> byte 63');
  const back = parseEqf(bytes.buffer);
  assert.deepEqual(back.map((p) => p.name), ['Loud', 'Flat']);
  back[0].bands.forEach((b, i) => assert.ok(Math.abs(b - presets[0].bands[i]) <= 0.25, `band ${i}: ${b}`));
  assert.ok(Math.abs(back[0].preamp - -4) <= 0.25);
  assert.throws(() => parseEqf(new TextEncoder().encode('nope').buffer), /Not a Winamp EQ/);
});

test('M3U: export and re-import keeps URIs and metadata; accepts open.spotify links', () => {
  const tracks = [
    { uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', title: 'Song - Remix', artist: 'Band', durationMs: 213000 },
    { uri: 'demo:track:3', title: 'Midnight Transit', artist: 'Neon Harbor', durationMs: 124000 },
  ];
  const text = toM3U(tracks, 'Road trip');
  assert.match(text, /^#EXTM3U\n#PLAYLIST:Road trip\n#EXTINF:213,Band - Song - Remix\nspotify:track:4uLU6hMCjMI75M1A2tKUQC\n/);
  const r = parseM3U(text);
  assert.equal(r.name, 'Road trip');
  assert.deepEqual(r.entries[0], { uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', durationMs: 213000, artist: 'Band', title: 'Song - Remix' });
  assert.equal(r.entries[1].uri, 'demo:track:3');
  const r2 = parseM3U('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=1\r\nC:\\music\\file.mp3\n');
  assert.deepEqual(r2.entries, [{ uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC' }]);
});
