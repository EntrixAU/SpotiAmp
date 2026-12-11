// Thin Spotify Web API client with token refresh, 429 back-off and
// fallbacks for the February 2026 endpoint changes (Development Mode, renamed
// to the "Personal" tier in December 2026).
export const API_BASE = 'https://api.spotify.com/v1';

export class ApiError extends Error {
  constructor(status, message, path) {
    super(message || `Spotify API error ${status}`);
    this.status = status;
    this.path = path;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class SpotifyApi {
  /** @param {(force?: boolean) => Promise<string>} getToken */
  constructor(getToken) {
    this.getToken = getToken;
  }

  async req(method, path, { query, body } = {}, attempt = 0, forceRefresh = false) {
    const url = new URL(path.startsWith('http') ? path : API_BASE + path);
    if (query) for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) url.searchParams.set(k, v);
    const token = await this.getToken(forceRefresh);
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 && attempt === 0) return this.req(method, path, { query, body }, 1, true);
    if (res.status === 429 && attempt < 3) {
      const wait = Math.min(10, Number(res.headers.get('Retry-After')) || 1);
      await sleep(wait * 1000);
      return this.req(method, path, { query, body }, attempt + 1);
    }
    if (res.status === 204 || res.status === 202) return null;
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    if (!res.ok) {
      const msg = json?.error?.message || json?.error_description || text || res.statusText;
      throw new ApiError(res.status, `${msg} (${res.status})`, path);
    }
    return json;
  }

  get(path, query) { return this.req('GET', path, { query }); }
  put(path, body, query) { return this.req('PUT', path, { body, query }); }
  post(path, body, query) { return this.req('POST', path, { body, query }); }

  me() { return this.get('/me'); }

  async allPages(path, query, mapItem, max = 2000) {
    const out = [];
    let next = path;
    let q = query;
    while (next && out.length < max) {
      const page = await this.get(next, q);
      q = undefined; // `next` URLs already carry the query
      for (const it of page?.items || []) {
        const m = mapItem(it);
        if (m) out.push(m);
      }
      next = page?.next || null;
    }
    return out;
  }

  myPlaylists() {
    return this.allPages('/me/playlists', { limit: 50 }, (p) => p && ({
      id: p.id,
      uri: p.uri,
      name: p.name,
      owner: p.owner?.display_name || p.owner?.id || '',
      total: p.items?.total ?? p.tracks?.total ?? null,
      art: p.images?.[p.images.length - 1]?.url || p.images?.[0]?.url || null,
    }), 1000);
  }

  /** Playlist entries: tries the 2026 `/items` endpoint first, then legacy `/tracks`. */
  async playlistTracks(id) {
    const map = (entry) => normaliseTrack(pickPlaylistItem(entry));
    try {
      return await this.allPages(`/playlists/${id}/items`, { limit: 50 }, map);
    } catch (e) {
      if (![403, 404].includes(e.status)) throw e;
      return this.allPages(`/playlists/${id}/tracks`, { limit: 50 }, map);
    }
  }

  likedTracks(max = 500) {
    return this.allPages('/me/tracks', { limit: 50 }, (e) => normaliseTrack(e?.item || e?.track), max);
  }

  async albumTracks(id) {
    const album = await this.get(`/albums/${id}`);
    const base = { album: album.name, art: album.images?.[1]?.url || album.images?.[0]?.url || null };
    const first = (album.tracks?.items || []).map((t) => normaliseTrack({ ...t, album: { name: base.album, images: album.images } }));
    let next = album.tracks?.next;
    while (next) {
      const page = await this.get(next);
      first.push(...page.items.map((t) => normaliseTrack({ ...t, album: { name: base.album, images: album.images } })));
      next = page.next;
    }
    return { name: album.name, uri: album.uri, tracks: first.filter(Boolean) };
  }

  async getPlaylistMeta(id) {
    const p = await this.get(`/playlists/${id}`, { fields: 'name,uri,owner(display_name)' });
    return { name: p.name, uri: p.uri };
  }

  async track(id) { return normaliseTrack(await this.get(`/tracks/${id}`)); }

  /**
   * An artist's genres (used by the EQ's AUTO mode). GET /artists was retired for
   * Development Mode apps in Feb 2026 and restored for the Personal tier in Dec 2026;
   * try the single-artist path, then the batch path, and give up quietly.
   */
  async artistGenres(id) {
    try {
      return (await this.get(`/artists/${id}`))?.genres || [];
    } catch (e) {
      if (![403, 404].includes(e.status)) throw e;
      const r = await this.get('/artists', { ids: id });
      return r?.artists?.[0]?.genres || [];
    }
  }

  async search(q, types = ['track', 'album', 'playlist']) {
    // Development Mode / Personal tier apps were capped at limit=10 in Feb 2026.
    const res = await this.get('/search', { q, type: types.join(','), limit: 10 });
    return {
      tracks: (res.tracks?.items || []).map(normaliseTrack).filter(Boolean),
      albums: (res.albums?.items || []).filter(Boolean).map((a) => ({
        id: a.id, uri: a.uri, name: a.name, artist: (a.artists || []).map((x) => x.name).join(', '),
        art: a.images?.[a.images.length - 1]?.url || null,
      })),
      playlists: (res.playlists?.items || []).filter(Boolean).map((p) => ({
        id: p.id, uri: p.uri, name: p.name, owner: p.owner?.display_name || '',
        art: p.images?.[p.images.length - 1]?.url || null,
      })),
    };
  }

  /** Create a private playlist for the current user and add the tracks (2026 + legacy paths). */
  async createPlaylist(name, uris, description = 'Saved from SpotiAmp') {
    let pl;
    try {
      pl = await this.post('/me/playlists', { name, public: false, description });
    } catch (e) {
      if (![403, 404].includes(e.status)) throw e;
      const me = await this.me();
      pl = await this.post(`/users/${encodeURIComponent(me.id)}/playlists`, { name, public: false, description });
    }
    const spotifyUris = uris.filter((u) => /^spotify:(track|episode):/.test(u));
    for (let i = 0; i < spotifyUris.length; i += 100) {
      const chunk = spotifyUris.slice(i, i + 100);
      try {
        await this.post(`/playlists/${pl.id}/items`, { uris: chunk });
      } catch (e) {
        if (![403, 404].includes(e.status)) throw e;
        await this.post(`/playlists/${pl.id}/tracks`, { uris: chunk });
      }
    }
    return { id: pl.id, uri: pl.uri, name: pl.name, url: pl.external_urls?.spotify };
  }

  // ---- player
  queue(uri, deviceId) { return this.post('/me/player/queue', undefined, { uri, device_id: deviceId }); }
  playerState() { return this.get('/me/player', { additional_types: 'track,episode' }); }
  devices() { return this.get('/me/player/devices').then((r) => r?.devices || []); }
  transfer(deviceId, play = false) { return this.put('/me/player', { device_ids: [deviceId], play }); }
  play(deviceId, body) { return this.put('/me/player/play', body, { device_id: deviceId }); }
  pause(deviceId) { return this.put('/me/player/pause', undefined, { device_id: deviceId }); }
  next(deviceId) { return this.post('/me/player/next', undefined, { device_id: deviceId }); }
  previous(deviceId) { return this.post('/me/player/previous', undefined, { device_id: deviceId }); }
  seek(ms, deviceId) { return this.put('/me/player/seek', undefined, { position_ms: Math.round(ms), device_id: deviceId }); }
  volume(pct, deviceId) { return this.put('/me/player/volume', undefined, { volume_percent: Math.round(pct), device_id: deviceId }); }
  shuffle(on, deviceId) { return this.put('/me/player/shuffle', undefined, { state: !!on, device_id: deviceId }); }
  repeat(mode, deviceId) { return this.put('/me/player/repeat', undefined, { state: mode, device_id: deviceId }); }
}

/** A playlist entry's track lives under `item` (2026+) or `track` (legacy, may be a boolean). */
export function pickPlaylistItem(entry) {
  if (!entry) return null;
  if (entry.item && typeof entry.item === 'object') return entry.item;
  if (entry.track && typeof entry.track === 'object') return entry.track;
  return null;
}

/** Convert a Spotify track (or episode) object into SpotiAmp's track shape. */
export function normaliseTrack(t) {
  if (!t || typeof t !== 'object' || !t.uri) return null;
  if (t.is_local) return null; // local files can't be streamed through the Web API
  const images = t.album?.images || t.images || t.show?.images || [];
  return {
    uri: t.uri,
    id: t.id,
    title: t.name || 'Unknown title',
    artist: (t.artists || []).map((a) => a.name).join(', ') || t.show?.name || 'Unknown artist',
    artistIds: (t.artists || []).map((a) => a.id).filter(Boolean),
    album: t.album?.name || '',
    durationMs: t.duration_ms || 0,
    art: images[0]?.url || null,
    thumb: images[images.length - 1]?.url || null,
    playable: t.is_playable !== false,
    linkedUri: t.linked_from?.uri || null,
  };
}

/** Parse Spotify URLs / URIs: open.spotify.com/{type}/{id}, spotify:{type}:{id}. */
export function parseSpotifyUrl(input) {
  const s = String(input || '').trim();
  let m = s.match(/^spotify:(track|album|playlist|artist|episode):([A-Za-z0-9]{10,})$/);
  if (m) return { type: m[1], id: m[2] };
  m = s.match(/open\.spotify\.com\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?(?:embed\/)?(track|album|playlist|artist|episode)\/([A-Za-z0-9]{10,})/i);
  if (m) return { type: m[1].toLowerCase(), id: m[2] };
  return null;
}
