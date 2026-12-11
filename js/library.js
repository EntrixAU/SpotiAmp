// "Open" dialog: your playlists, liked songs, search and open-by-URL.
import { openDialog, esc, toast } from './ui/menu.js';
import { parseSpotifyUrl } from './api.js';
import { DEMO_PLAYLISTS, DEMO_TRACKS } from './players/demo-player.js';
import { formatClock } from './lcd.js';

// ---------------------------------------------------------------- sources
export function demoSource() {
  return {
    kind: 'demo',
    async playlists() { return DEMO_PLAYLISTS.map(({ tracks, ...p }) => ({ ...p, total: tracks.length })); },
    async playlistTracks(p) { return DEMO_PLAYLISTS.find((x) => x.id === p.id)?.tracks || []; },
    async liked() { return DEMO_TRACKS.filter((_, i) => i % 3 === 0); },
    async search(q) {
      const s = q.toLowerCase();
      return {
        tracks: DEMO_TRACKS.filter((t) => `${t.artist} ${t.title} ${t.genre}`.toLowerCase().includes(s)),
        albums: [],
        playlists: DEMO_PLAYLISTS.filter((p) => p.name.toLowerCase().includes(s)).map(({ tracks, ...p }) => ({ ...p, total: tracks.length })),
      };
    },
    async album() { return { name: '', tracks: [] }; },
    async openUrl() { throw new Error('Connect Spotify to open Spotify links (demo mode).'); },
  };
}

export function spotifySource(api) {
  return {
    kind: 'spotify',
    playlists: () => api.myPlaylists(),
    playlistTracks: (p) => api.playlistTracks(p.id),
    liked: () => api.likedTracks(),
    search: (q) => api.search(q),
    album: (id) => api.albumTracks(id),
    async openUrl(url) {
      const ref = parseSpotifyUrl(url);
      if (!ref) throw new Error('Not a Spotify track, album or playlist link.');
      if (ref.type === 'track') {
        const t = await api.track(ref.id);
        return { name: `${t.artist} - ${t.title}`, tracks: [t], contextUri: null };
      }
      if (ref.type === 'album') {
        const a = await api.albumTracks(ref.id);
        return { name: a.name, tracks: a.tracks, contextUri: a.uri };
      }
      if (ref.type === 'playlist') {
        const [meta, tracks] = await Promise.all([api.getPlaylistMeta(ref.id).catch(() => ({ name: 'Playlist', uri: `spotify:playlist:${ref.id}` })), api.playlistTracks(ref.id)]);
        return { name: meta.name, tracks, contextUri: meta.uri };
      }
      throw new Error(`Opening ${ref.type} links isn't supported yet.`);
    },
  };
}

// ---------------------------------------------------------------- dialog
/**
 * app: { source, load(tracks, {name, contextUri, play}), add(tracks, {play}) }
 */
export function openLibrary(app, tab = 'playlists') {
  const body = document.createElement('div');
  body.innerHTML = `
    <div class="tabs" role="tablist">
      <button role="tab" data-tab="playlists">Playlists</button>
      <button role="tab" data-tab="liked">Liked Songs</button>
      <button role="tab" data-tab="search">Search</button>
      <button role="tab" data-tab="url">Open URL</button>
    </div>
    <div class="tab-body"></div>`;
  const dlg = openDialog({ title: 'Open', body, buttons: [{ label: 'Close' }], id: 'library-dialog' });
  const tb = body.querySelector('.tab-body');
  const cache = (openLibrary.cache ||= {});
  if (cache.kind !== app.source.kind) { for (const k of Object.keys(cache)) delete cache[k]; cache.kind = app.source.kind; }

  const busy = (msg = 'Loading…') => { tb.innerHTML = `<p class="spinner">${esc(msg)}</p>`; };
  const fail = (e) => { tb.innerHTML = `<p style="color:#ff8b80">${esc(e.message || e)}</p>`; };

  const loadAndClose = async (promise, opts) => {
    try {
      busy('Loading tracks…');
      const tracks = await promise;
      if (!tracks.length) { toast('No playable tracks found there', { error: true }); dlg.close(); return; }
      if (opts.append) app.add(tracks, opts); else app.load(tracks, opts);
      dlg.close();
    } catch (e) { fail(e); }
  };

  const trackLi = (t) => {
    const li = document.createElement('li');
    li.innerHTML = `${t.thumb ? `<img alt="" src="${esc(t.thumb)}">` : ''}<div class="meta"><div>${esc(t.title)}</div><div class="sub">${esc(t.artist)}${t.album ? ' · ' + esc(t.album) : ''} · ${formatClock(t.durationMs)}</div></div>
      <div class="act"><button data-a="play" title="Add to playlist and play">▶ Play</button><button data-a="add" title="Add to end of playlist">+ Add</button></div>`;
    li.addEventListener('click', (e) => {
      const a = e.target.closest('button')?.dataset.a;
      if (a === 'add') { app.add([t], {}); toast(`Added: ${t.title}`); return; }
      app.add([t], { play: true }); dlg.close();
    });
    return li;
  };

  const listLi = (p, kind) => {
    const li = document.createElement('li');
    const sub = kind === 'album' ? p.artist : `${p.owner ? 'by ' + p.owner : ''}${p.total != null ? ` · ${p.total} tracks` : ''}`;
    li.innerHTML = `${p.art ? `<img alt="" src="${esc(p.art)}">` : ''}<div class="meta"><div>${esc(p.name)}</div><div class="sub">${esc(sub)}</div></div>
      <div class="act"><button data-a="play" title="Replace playlist and play">▶ Play</button><button data-a="load" title="Replace playlist">Load</button><button data-a="add" title="Append to playlist">+ Add</button></div>`;
    li.addEventListener('click', (e) => {
      const a = e.target.closest('button')?.dataset.a || 'load';
      const promise = kind === 'album' ? app.source.album(p.id).then((r) => r.tracks) : app.source.playlistTracks(p);
      loadAndClose(promise, { name: p.name, contextUri: p.uri, play: a === 'play', append: a === 'add' });
    });
    return li;
  };

  const tabs = {
    async playlists() {
      busy();
      try {
        const pls = cache.playlists ||= await app.source.playlists();
        if (!pls.length) { tb.innerHTML = '<p>No playlists found in your library.</p>'; return; }
        const ul = document.createElement('ul'); ul.className = 'results';
        pls.forEach((p) => ul.appendChild(listLi(p, 'playlist')));
        tb.replaceChildren(ul);
      } catch (e) { cache.playlists = null; fail(e); }
    },
    async liked() {
      busy();
      try {
        const tracks = cache.liked ||= await app.source.liked();
        const head = document.createElement('div');
        head.style.cssText = 'display:flex;gap:8px;align-items:center;margin-bottom:4px';
        head.innerHTML = `<span class="muted" style="flex:1">${tracks.length} liked songs</span><button class="btn primary" data-a="play">▶ Play all</button><button class="btn" data-a="load">Load all</button>`;
        head.addEventListener('click', (e) => {
          const a = e.target.closest('button')?.dataset.a;
          if (a) loadAndClose(Promise.resolve(tracks), { name: 'Liked Songs', contextUri: null, play: a === 'play' });
        });
        const ul = document.createElement('ul'); ul.className = 'results';
        tracks.slice(0, 300).forEach((t) => ul.appendChild(trackLi(t)));
        tb.replaceChildren(head, ul);
      } catch (e) { cache.liked = null; fail(e); }
    },
    search() {
      tb.innerHTML = `<div class="field"><label for="lib-q">Search Spotify</label><input class="input" id="lib-q" placeholder="Artist, song, album or playlist" autocomplete="off" data-no-submit="1"></div><div class="search-res"></div>`;
      const q = tb.querySelector('#lib-q');
      const res = tb.querySelector('.search-res');
      let timer, seq = 0;
      const run = async () => {
        const text = q.value.trim();
        if (!text) { res.innerHTML = ''; return; }
        const my = ++seq;
        res.innerHTML = '<p class="spinner">Searching…</p>';
        try {
          const r = await app.source.search(text);
          if (my !== seq) return;
          res.innerHTML = '';
          const section = (title, items, fn) => {
            if (!items.length) return;
            const h = document.createElement('p'); h.className = 'muted'; h.style.margin = '10px 0 0'; h.textContent = title;
            const ul = document.createElement('ul'); ul.className = 'results';
            items.forEach((x) => ul.appendChild(fn(x)));
            res.append(h, ul);
          };
          section('Tracks', r.tracks, trackLi);
          section('Albums', r.albums, (a) => listLi(a, 'album'));
          section('Playlists', r.playlists, (p) => listLi(p, 'playlist'));
          if (!res.children.length) res.innerHTML = '<p>No results.</p>';
        } catch (e) { if (my === seq) res.innerHTML = `<p style="color:#ff8b80">${esc(e.message)}</p>`; }
      };
      q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 350); });
      q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(timer); run(); } });
      if (cache.lastQuery) { q.value = cache.lastQuery; run(); }
      q.addEventListener('change', () => { cache.lastQuery = q.value; });
      setTimeout(() => q.focus(), 0);
    },
    url() {
      tb.innerHTML = `<div class="field"><label for="lib-url">Spotify link or URI</label><input class="input" id="lib-url" placeholder="https://open.spotify.com/playlist/…" autocomplete="off" data-no-submit="1"></div>
        <div class="url-actions" style="display:flex;gap:8px"><button class="btn primary" data-a="play">▶ Play</button><button class="btn" data-a="load">Load</button><button class="btn" data-a="add">+ Add</button></div>
        <p class="muted" style="margin-top:10px">Paste a track, album or playlist link (Share → Copy link in Spotify).</p>`;
      const inp = tb.querySelector('#lib-url');
      const go = async (a) => {
        try {
          busy('Opening…');
          const r = await app.source.openUrl(inp.value);
          loadAndClose(Promise.resolve(r.tracks), { name: r.name, contextUri: r.contextUri, play: a !== 'load', append: a === 'add' });
        } catch (e) { tabs.url(); toast(e.message, { error: true }); }
      };
      tb.querySelector('.url-actions').addEventListener('click', (e) => { const a = e.target.closest('button')?.dataset.a; if (a) go(a); });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go('play'); });
      setTimeout(() => inp.focus(), 0);
    },
  };

  const select = (name) => {
    body.querySelectorAll('[role=tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
    tabs[name]();
  };
  body.querySelector('.tabs').addEventListener('click', (e) => { const t = e.target.closest('[data-tab]'); if (t) select(t.dataset.tab); });
  select(tab);
  return dlg;
}
