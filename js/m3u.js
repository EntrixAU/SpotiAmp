// M3U playlists. Entries are Spotify URIs (or open.spotify.com links, or demo
// URIs) with #EXTINF metadata, so lists round-trip between SpotiAmp users.
import { parseSpotifyUrl } from './api.js';

export function toM3U(tracks, name = '') {
  const lines = ['#EXTM3U'];
  if (name) lines.push(`#PLAYLIST:${name.replace(/[\r\n]/g, ' ')}`);
  for (const t of tracks) {
    const secs = Math.round((t.durationMs || 0) / 1000) || -1;
    lines.push(`#EXTINF:${secs},${`${t.artist} - ${t.title}`.replace(/[\r\n]/g, ' ')}`);
    lines.push(t.uri);
  }
  return lines.join('\n') + '\n';
}

/** Returns { name, entries: [{ uri, artist, title, durationMs }] } */
export function parseM3U(text) {
  const out = { name: '', entries: [] };
  let info = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#PLAYLIST:')) { out.name = line.slice(10).trim(); continue; }
    if (line.startsWith('#EXTINF:')) {
      const m = line.match(/^#EXTINF:(-?\d+)[^,]*,(.*)$/);
      if (m) {
        const [artist, ...rest] = m[2].split(' - ');
        info = { durationMs: Math.max(0, Number(m[1])) * 1000, artist: rest.length ? artist.trim() : '', title: (rest.length ? rest.join(' - ') : artist).trim() };
      }
      continue;
    }
    if (line.startsWith('#')) continue;
    let uri = null;
    if (/^demo:track:\d+$/.test(line)) uri = line;
    else {
      const ref = parseSpotifyUrl(line);
      if (ref && (ref.type === 'track' || ref.type === 'episode')) uri = `spotify:${ref.type}:${ref.id}`;
    }
    if (uri) out.entries.push({ uri, ...(info || {}) });
    info = null;
  }
  return out;
}
