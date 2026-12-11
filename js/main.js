// SpotiAmp — application glue.
import * as auth from './auth.js';
import { SpotifyApi } from './api.js';
import { DemoPlayer, DEMO_PLAYLISTS } from './players/demo-player.js';
import { SpotifyPlayer } from './players/spotify-player.js';
import { setupCanvas, drawTime, drawStatus, drawSmallText, formatTime, formatClock, Marquee, S, COLORS } from './lcd.js';
import { drawText } from './font.js';
import { Slider } from './ui/slider.js';
import { WindowManager } from './ui/windows.js';
import { openMenu, openDialog, closeAllDialogs, isDialogOpen, isMenuOpen, toast, esc } from './ui/menu.js';
import { Visualizer } from './visualizer.js';
import { Equalizer, PRESETS, presetForGenres } from './eq.js';
import { PlaylistView } from './playlist.js';
import { openLibrary, demoSource, spotifySource } from './library.js';

export const VERSION = '1.0.0';
const $ = (s) => document.querySelector(s);
const K_PL = 'spotiamp.playlist';
const K_PREFS = 'spotiamp.prefs';

class App {
  constructor() {
    this.player = null;
    this.mode = null;
    this.user = null;
    this.prefs = { volume: 0.8, balance: 0, remaining: false, ...(JSON.parse(localStorage.getItem(K_PREFS) || '{}')) };
    this.genreCache = new Map();
    this.lastTrackUri = null;
    this._buildUi();
  }

  savePrefs() { localStorage.setItem(K_PREFS, JSON.stringify(this.prefs)); }

  // ================================================================ UI setup
  _buildUi() {
    const main = $('#win-main');
    this.wm = new WindowManager({ main, eq: $('#win-eq'), pl: $('#win-pl') }, { onLayout: () => this._syncToggles() });
    this.wm.focus('main');

    this.cStatus = setupCanvas($('#status'), 9, 9);
    this.cTime = setupCanvas($('#time'), 63, 13);
    this.cKbps = setupCanvas($('#kbps'), 15, 8);
    this.cKhz = setupCanvas($('#khz'), 11, 8);
    this.cPlInfo = setupCanvas($('#pl-info'), 68, 8);
    this.cPlTime = setupCanvas($('#pl-time'), 68, 8);
    this.cShadeTime = setupCanvas($('#shade-time'), 30, 8);
    this.cShadeTitle = setupCanvas($('#shade-title'), 150, 8);
    this.marquee = new Marquee($('#marquee'), 154, 12);
    this.vis = new Visualizer($('#vis'), {
      getAnalyser: () => this.player?.getAnalyser() || null,
      getState: () => ({ ...(this.player?.state || {}), positionNow: this.player?.getPosition() }),
      getEqGain: (f) => this.eq.gainAt(f),
    });

    // sliders
    this.volume = new Slider($('#volume'), {
      value: this.prefs.volume, keyStep: 0.05,
      onInput: (v) => {
        this.marquee.flash(`VOLUME: ${Math.round(v * 100)}%`);
        this.prefs.volume = v;
        this.player?.setVolume(v).catch((e) => this._err(e));
      },
      onChange: () => this.savePrefs(),
    });
    this.balance = new Slider($('#balance'), {
      value: (this.prefs.balance + 1) / 2, fill: 'none', keyStep: 0.1,
      label: (v) => this._balLabel(v),
      onInput: (v) => {
        let b = v * 2 - 1;
        if (Math.abs(b) < 0.08) b = 0;
        this.prefs.balance = b;
        this.marquee.flash(`BALANCE: ${this._balLabel(v)}`);
        this.player?.setBalance(b);
      },
      onChange: () => { if (this.prefs.balance === 0) this.balance.value = 0.5; this.savePrefs(); },
    });
    this.seek = new Slider($('#seek'), {
      value: 0, fill: 'none', keyStep: 0.02,
      label: (v) => formatClock(v * (this.player?.state.duration || 0)),
      onInput: (v) => {
        const d = this.player?.state.duration || 0;
        this.marquee.flash(`SEEK TO: ${formatClock(v * d)}/${formatClock(d)} (${Math.round(v * 100)}%)`, 900);
      },
      onChange: (v) => {
        const d = this.player?.state.duration || 0;
        if (d) this.player.seek(v * d).catch((e) => this._err(e));
      },
    });

    // EQ
    this.eq = new Equalizer({
      root: $('#win-eq'),
      onChange: (st) => this.player?.setEq(st),
    });
    $('#eq-presets').addEventListener('click', (e) => this._presetMenu(e.currentTarget));

    // playlist
    this.pl = new PlaylistView({
      list: $('#pl-list'),
      scroll: $('#pl-scroll'),
      onPlay: (i) => this.playIndex(i),
      onChange: () => { this._plInfo(); this._savePlaylist(); this.player?.setQueue(this.pl.tracks, this.pl.contextUri); },
    });
    this.wm.bindResize($('#pl-resize'), 'pl', 116, () => this.pl.render());
    document.querySelectorAll('[data-plmenu]').forEach((b) => b.addEventListener('click', () => this._plMenu(b)));
    document.querySelectorAll('[data-mini]').forEach((b) => b.addEventListener('click', () => this._transport(b.dataset.mini)));

    // transport
    const bind = (id, fn) => $(id).addEventListener('click', fn);
    bind('#btn-prev', () => this._transport('prev'));
    bind('#btn-play', () => this._transport('play'));
    bind('#btn-pause', () => this._transport('pause'));
    bind('#btn-stop', () => this._transport('stop'));
    bind('#btn-next', () => this._transport('next'));
    bind('#btn-eject', () => this.openLibrary());
    bind('#btn-shuffle', () => this.toggleShuffle());
    bind('#btn-repeat', () => this.cycleRepeat());
    bind('#btn-eq', () => this.toggleWindow('eq'));
    bind('#btn-pl', () => this.toggleWindow('pl'));
    bind('#btn-about', () => this.about());
    bind('#btn-menu', (e) => this.mainMenu(e.currentTarget));
    $('#time').addEventListener('click', () => { this.prefs.remaining = !this.prefs.remaining; this.savePrefs(); });
    $('#marquee').addEventListener('click', () => this.trackInfo());
    document.querySelectorAll('[data-clutter]').forEach((b) => b.addEventListener('click', (e) => this._clutter(b.dataset.clutter, e.currentTarget)));
    document.querySelectorAll('[data-action]').forEach((b) => b.addEventListener('click', () => this._winAction(b.dataset.action)));
    main.addEventListener('contextmenu', (e) => { e.preventDefault(); this.mainMenu({ x: e.clientX, y: e.clientY }); });
    $('#pl-list').addEventListener('contextmenu', (e) => { e.preventDefault(); this._plContext(e); });

    // activate SDK audio element on first gesture (needed on mobile/Safari)
    document.addEventListener('pointerdown', () => this.player?.activate?.(), true);
    document.addEventListener('keydown', (e) => this._keys(e));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.player?._poll?.(); });

    this._syncToggles();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  _balLabel(v) {
    const b = v * 2 - 1;
    if (Math.abs(b) < 0.08) return 'CENTER';
    return `${Math.round(Math.abs(b) * 100)}% ${b < 0 ? 'LEFT' : 'RIGHT'}`;
  }

  _err(e) {
    console.warn(e);
    toast(e?.message || String(e), { error: true });
  }

  _syncToggles() {
    if (!this.wm) return;
    $('#btn-eq').setAttribute('aria-pressed', String(!$('#win-eq').hidden));
    $('#btn-pl').setAttribute('aria-pressed', String(!$('#win-pl').hidden));
    const d = document.querySelector('[data-clutter="d"]');
    d?.setAttribute('aria-pressed', String(this.wm.zoom >= 2));
    document.querySelector('[data-clutter="a"]')?.setAttribute('aria-pressed', String(this.wm.zoomMode === 'auto'));
    requestAnimationFrame(() => this.pl?.render());
  }

  toggleWindow(name, force) {
    const on = force ?? this.wm.wins[name].hidden;
    this.wm.setVisible(name, on);
    if (on) this.wm.focus(name);
  }

  _winAction(a) {
    if (a === 'close-eq') this.toggleWindow('eq', false);
    else if (a === 'close-pl') this.toggleWindow('pl', false);
    else if (a === 'shade') this.wm.toggleShade('main');
    else if (a === 'shade-pl') this.wm.toggleShade('pl');
    else if (a === 'minimize') {
      const allShaded = $('#win-main').classList.contains('shaded');
      this.wm.toggleShade('main', !allShaded);
      if (!$('#win-pl').hidden) this.wm.toggleShade('pl', !allShaded);
    } else if (a === 'close-main') this.closeApp();
  }

  _clutter(k, el) {
    if (k === 'o') this.mainMenu(el);
    else if (k === 'a') { this.wm.setZoom('auto'); this._syncToggles(); }
    else if (k === 'i') this.trackInfo();
    else if (k === 'd') { this.wm.setZoom(this.wm.zoom >= 2 ? 1 : 2); this._syncToggles(); }
    else if (k === 'v') { const m = this.vis.cycle(); this.marquee.flash(`VIS: ${m.toUpperCase()}`); }
  }

  // ================================================================ modes
  async start() {
    let redirect = null;
    try { redirect = await auth.handleRedirect(); } catch (e) { redirect = 'error:' + e.message; }
    if (redirect?.startsWith('error:')) toast(`Spotify login failed: ${redirect.slice(6)}`, { error: true });

    if (auth.isLoggedIn() && auth.getClientId()) {
      const ok = await this.startSpotify();
      if (ok) return;
    }
    this.startDemo();
    if (!localStorage.getItem('spotiamp.welcomed')) this.welcome();
  }

  _usePlayer(player) {
    if (this.player) { this.player.destroy(); }
    this.player = player;
    this.mode = player.state.mode;
    document.body.dataset.mode = this.mode;
    player.addEventListener('state', (e) => this._onState(e.detail));
    player.addEventListener('error', (e) => toast(e.detail, { error: true }));
    player.setVolume(this.prefs.volume);
    player.setBalance(this.prefs.balance);
    player.setEq(this.eq.state);
    player.setQueue(this.pl.tracks, this.pl.contextUri);
    this._onState(player.state);
    this._setupMediaSession();
  }

  startDemo() {
    this.source = demoSource();
    const saved = this._loadPlaylist('demo');
    this.pl.setTracks(saved?.tracks || DEMO_PLAYLISTS[0].tracks, { name: saved?.name || DEMO_PLAYLISTS[0].name, contextUri: saved?.contextUri || null });
    this._usePlayer(new DemoPlayer());
    this.player.init();
    this._setPlTitle();
  }

  async startSpotify() {
    this.api = new SpotifyApi((force) => auth.getAccessToken(force));
    try {
      this.user = await this.api.me();
    } catch (e) {
      if (e.status === 401 || /log in|expired|Not logged in/i.test(e.message)) {
        auth.logout();
        toast('Spotify session expired - please connect again', { error: true });
      } else if (e.status === 403) {
        toast('Spotify refused access. Personal-tier apps (formerly Development Mode) only allow accounts added under "User Management" in the Spotify dashboard.', { error: true, ms: 9000 });
      } else this._err(e);
      return false;
    }
    this.source = spotifySource(this.api);
    const saved = this._loadPlaylist('spotify');
    this.pl.setTracks(saved?.tracks || [], { name: saved?.name || '', contextUri: saved?.contextUri || null });
    const player = new SpotifyPlayer(this.api, () => auth.getAccessToken());
    this._usePlayer(player);
    this._setPlTitle();
    toast(`Connected to Spotify as ${this.user.display_name || this.user.id}`);
    if (this.user.product && this.user.product !== 'premium') {
      toast('Spotify Premium is needed to play in the browser - SpotiAmp will remote-control your other devices.', { error: true, ms: 8000 });
    }
    await player.init();
    if (!this.pl.tracks.length) setTimeout(() => this.openLibrary(), 300);
    return true;
  }

  // ================================================================ playlist persistence
  _savePlaylist() {
    if (!this.mode) return;
    const slim = this.pl.tracks.slice(0, 1500).map(({ uri, id, title, artist, album, durationMs, art, thumb, playable, genre, seed, artistIds }) =>
      ({ uri, id, title, artist, album, durationMs, art, thumb, playable, genre, seed, artistIds }));
    try {
      localStorage.setItem(K_PL + '.' + this.mode, JSON.stringify({ name: this.pl.name, contextUri: this.pl.contextUri, tracks: slim }));
    } catch { /* quota */ }
  }
  _loadPlaylist(mode) {
    try { return JSON.parse(localStorage.getItem(K_PL + '.' + mode) || 'null'); } catch { return null; }
  }
  _setPlTitle() {
    const n = this.pl.name ? `PLAYLIST: ${this.pl.name}` : 'SPOTIAMP PLAYLIST';
    $('#pl-title').textContent = n.toUpperCase().slice(0, 34);
  }

  load(tracks, { name = '', contextUri = null, play = false } = {}) {
    this.pl.setTracks(tracks, { name, contextUri });
    this._setPlTitle();
    toast(`Loaded ${tracks.length} tracks${name ? ` from "${name}"` : ''}`);
    if (play) this.playIndex(0);
  }

  add(tracks, { play = false } = {}) {
    const start = this.pl.tracks.length;
    this.pl.append(tracks);
    if (!this.pl.name) { this.pl.name = 'Untitled'; this._setPlTitle(); }
    if (play) this.playIndex(start);
  }

  playIndex(i) {
    if (!this.player) return;
    this.player.setQueue(this.pl.tracks, this.pl.contextUri);
    this.player.playIndex(i).catch((e) => this._err(e));
  }

  // ================================================================ transport
  _transport(a) {
    const p = this.player;
    if (!p) return;
    const pressed = { prev: '#btn-prev', play: '#btn-play', pause: '#btn-pause', stop: '#btn-stop', next: '#btn-next' }[a];
    if (pressed) { const b = $(pressed); b.classList.add('pressed'); setTimeout(() => b.classList.remove('pressed'), 120); }
    let r;
    if (a === 'prev') r = p.previous();
    else if (a === 'next') r = p.next();
    else if (a === 'stop') r = p.stop();
    else if (a === 'pause') r = p.pause();
    else if (a === 'eject') return this.openLibrary();
    else if (a === 'play') {
      // Winamp: Play plays the selected track if one is selected and nothing is playing.
      const sel = [...this.pl.sel];
      if (p.state.status !== 'playing' && sel.length === 1 && sel[0] !== p.state.index) r = this.playIndex(sel[0]);
      else if (p.state.status === 'stopped' && p.state.index < 0 && this.pl.tracks.length) r = this.playIndex(0);
      else r = p.play();
    }
    Promise.resolve(r).catch((e) => this._err(e));
  }

  toggleShuffle() {
    const on = !this.player.state.shuffle;
    this.player.setShuffle(on).catch((e) => this._err(e));
    this.marquee.flash(`SHUFFLE: ${on ? 'ON' : 'OFF'}`);
  }

  cycleRepeat() {
    const order = ['off', 'context', 'track'];
    const next = order[(order.indexOf(this.player.state.repeat) + 1) % 3];
    this.player.setRepeat(next).catch((e) => this._err(e));
    this.marquee.flash(`REPEAT: ${{ off: 'OFF', context: 'ALL', track: 'TRACK' }[next]}`);
  }

  // ================================================================ state -> UI
  _onState(s) {
    const main = $('#win-main');
    main.classList.toggle('playing', s.status === 'playing');
    main.classList.toggle('paused', s.status === 'paused');
    $('#btn-shuffle').setAttribute('aria-pressed', String(!!s.shuffle));
    const rep = $('#btn-repeat');
    rep.setAttribute('aria-pressed', String(s.repeat !== 'off'));
    rep.dataset.mode = s.repeat;
    rep.title = `Repeat (R): ${{ off: 'off', context: 'all', track: 'one track' }[s.repeat]}`;
    if (!this.volume.dragging && Math.abs(this.volume.value - s.volume) > 0.01) this.volume.value = s.volume;
    $('#ind-stereo').classList.toggle('on', s.status !== 'stopped' && !!s.track);
    drawSmallText(this.cKbps, s.track ? String(s.kbps || '') : '', 'right');
    drawSmallText(this.cKhz, s.track ? String(s.khz || '') : '', 'right');
    this.seek.setDisabled(!s.track || !s.duration);
    this.pl.setCurrent(s.index);

    const t = s.track;
    if (t) {
      const num = s.index >= 0 ? `${s.index + 1}. ` : '';
      this.marquee.setText(`${num}${t.artist} - ${t.title} (${formatClock(s.duration || t.durationMs)})`);
      document.title = `${s.status === 'playing' ? '▶ ' : ''}${t.artist} - ${t.title} · SpotiAmp`;
    } else {
      const who = this.mode === 'spotify' ? `CONNECTED${this.user ? ' AS ' + (this.user.display_name || this.user.id) : ''} - PRESS EJECT TO OPEN MUSIC` : 'DEMO MODE - PRESS O > CONNECT SPOTIFY';
      this.marquee.setText(`SPOTIAMP ${VERSION} - ${who}`);
      document.title = 'SpotiAmp';
    }
    if (t && t.uri !== this.lastTrackUri) {
      this.lastTrackUri = t.uri;
      this._onTrackChange(t);
    }
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = s.status === 'playing' ? 'playing' : s.status === 'paused' ? 'paused' : 'none';
    }
  }

  async _onTrackChange(t) {
    if ('mediaSession' in navigator && globalThis.MediaMetadata) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: t.title, artist: t.artist, album: t.album || 'SpotiAmp',
        artwork: t.art ? [{ src: t.art, sizes: '640x640', type: 'image/jpeg' }] : [],
      });
    }
    if (this.eq.state.auto) {
      let genres = [];
      if (t.genre) genres = [t.genre];
      else if (this.api && t.artistIds?.[0]) {
        const id = t.artistIds[0];
        if (!this.genreCache.has(id)) {
          try { this.genreCache.set(id, await this.api.artistGenres(id)); } catch { this.genreCache.set(id, []); }
        }
        genres = this.genreCache.get(id);
      }
      const preset = presetForGenres(genres);
      if (preset !== this.eq.state.preset) { this.eq.applyPreset(preset); this.marquee.flash(`EQ: ${preset.toUpperCase()}`); }
    }
  }

  _setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const h = (a, fn) => { try { navigator.mediaSession.setActionHandler(a, fn); } catch { /* unsupported */ } };
    h('play', () => this._transport('play'));
    h('pause', () => this._transport('pause'));
    h('stop', () => this._transport('stop'));
    h('previoustrack', () => this._transport('prev'));
    h('nexttrack', () => this._transport('next'));
    h('seekto', (d) => this.player?.seek(d.seekTime * 1000));
  }

  _plInfo() {
    const { all, sel } = this.pl.totals();
    drawSmallText(this.cPlInfo, `${formatClock(sel)}/${formatClock(all)}`, 'left');
  }

  // ================================================================ render loop
  _loop(now) {
    requestAnimationFrame(this._loop);
    const p = this.player;
    if (!p) return;
    const s = p.state;
    const pos = p.getPosition();
    const dur = s.duration || 0;
    const blinkOff = s.status === 'paused' && Math.floor(now / 500) % 2 === 1;
    if (s.status === 'stopped' || !s.track) {
      drawTime(this.cTime, { neg: false, mm: '  ', ss: '  ' }, false);
    } else {
      const rem = this.prefs.remaining && dur;
      drawTime(this.cTime, formatTime(rem ? dur - pos : pos, !!rem), !blinkOff);
    }
    drawStatus(this.cStatus, s.status === 'stopped' || !s.track ? 'stopped' : s.status, s.buffering);
    this.marquee.tick(now);
    this.vis.draw(now);
    if (!this.seek.dragging) this.seek.value = dur ? pos / dur : 0;
    // playlist mini time + shade bar (≈10 fps)
    if (!this._lastSlow || now - this._lastSlow > 100) {
      this._lastSlow = now;
      const txt = s.track && s.status !== 'stopped' ? `${this.prefs.remaining && dur ? '-' : ''}${formatClock(this.prefs.remaining && dur ? dur - pos : pos)}` : '';
      drawSmallText(this.cPlTime, txt, 'center');
      if ($('#win-main').classList.contains('shaded')) {
        drawSmallText(this.cShadeTime, txt, 'right');
        const c = this.cShadeTitle;
        c.fillStyle = COLORS.bg; c.fillRect(0, 0, c.canvas.width, c.canvas.height);
        c.fillStyle = COLORS.lit;
        drawText(c, s.track ? `${s.track.artist} - ${s.track.title}` : 'SPOTIAMP', 1, 1, S);
      }
    }
  }

  // ================================================================ keyboard
  _keys(e) {
    if (isDialogOpen() || isMenuOpen()) return;
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target.isContentEditable) return;
    const k = e.key.toLowerCase();
    const p = this.player;
    if (!p) return;
    if (e.altKey && k === 'g') { e.preventDefault(); this.toggleWindow('eq'); return; }
    if (e.altKey && k === 'e') { e.preventDefault(); this.toggleWindow('pl'); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'd') { e.preventDefault(); this._clutter('d'); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const map = {
      z: () => this._transport('prev'), x: () => this._transport('play'), c: () => this._transport('pause'),
      v: () => this._transport('stop'), b: () => this._transport('next'), ' ': () => this._transport(p.state.status === 'playing' ? 'pause' : 'play'),
      s: () => this.toggleShuffle(), r: () => this.cycleRepeat(), l: () => this.openLibrary(), j: () => this.jump(),
      i: () => this.trackInfo(),
      arrowleft: () => p.state.track && p.seek(p.getPosition() - 5000),
      arrowright: () => p.state.track && p.seek(p.getPosition() + 5000),
      arrowup: () => this._nudgeVolume(0.05),
      arrowdown: () => this._nudgeVolume(-0.05),
    };
    const fn = map[k];
    if (!fn) return;
    // let focused list/sliders keep their own arrows
    if (k.startsWith('arrow') && (e.target.closest?.('.slider') || e.target.closest?.('.pl-list'))) return;
    e.preventDefault();
    Promise.resolve(fn()).catch((err) => this._err(err));
  }

  _nudgeVolume(d) {
    const v = Math.max(0, Math.min(1, this.player.state.volume + d));
    this.volume.value = v;
    this.prefs.volume = v;
    this.savePrefs();
    this.marquee.flash(`VOLUME: ${Math.round(v * 100)}%`);
    return this.player.setVolume(v);
  }

  // ================================================================ menus
  mainMenu(at) {
    const s = this.player?.state || {};
    const loggedIn = this.mode === 'spotify';
    const z = this.wm.zoomMode;
    openMenu([
      { head: `SpotiAmp ${VERSION}` },
      loggedIn
        ? { label: `Log out (${this.user?.display_name || this.user?.id || 'Spotify'})`, action: () => this.logout() }
        : { label: 'Connect Spotify…', action: () => this.connect() },
      { label: 'Spotify setup…', action: () => this.setup() },
      { label: 'Devices…', disabled: !loggedIn, action: () => this.devices() },
      { sep: true },
      { label: 'Open (playlists, liked, search)…', key: 'L', action: () => this.openLibrary() },
      { label: 'Jump to track…', key: 'J', action: () => this.jump() },
      { label: 'Track info…', key: 'I', disabled: !s.track, action: () => this.trackInfo() },
      { sep: true },
      { label: 'Equalizer', key: 'Alt+G', checked: !$('#win-eq').hidden, action: () => this.toggleWindow('eq') },
      { label: 'Playlist editor', key: 'Alt+E', checked: !$('#win-pl').hidden, action: () => this.toggleWindow('pl') },
      { label: 'Size: auto-fit', checked: z === 'auto', action: () => { this.wm.setZoom('auto'); this._syncToggles(); } },
      { label: 'Size: 1x', checked: z === 1, action: () => { this.wm.setZoom(1); this._syncToggles(); } },
      { label: 'Size: 2x (double)', key: 'Ctrl+D', checked: z === 2, action: () => { this.wm.setZoom(2); this._syncToggles(); } },
      { label: 'Size: 3x', checked: z === 3, action: () => { this.wm.setZoom(3); this._syncToggles(); } },
      { label: 'Reset window layout', action: () => { this.wm.reset(); this._syncToggles(); } },
      { sep: true },
      { label: 'Visualization: spectrum', checked: this.vis.mode === 'spectrum', action: () => this.vis.setMode('spectrum') },
      { label: 'Visualization: oscilloscope', checked: this.vis.mode === 'scope', action: () => this.vis.setMode('scope') },
      { label: 'Visualization: off', checked: this.vis.mode === 'off', action: () => this.vis.setMode('off') },
      { label: 'Show time remaining', checked: !!this.prefs.remaining, action: () => { this.prefs.remaining = !this.prefs.remaining; this.savePrefs(); } },
      { sep: true },
      { label: 'Keyboard shortcuts…', action: () => this.shortcuts() },
      { label: 'About SpotiAmp…', action: () => this.about() },
    ], at);
  }

  _presetMenu(el) {
    openMenu([
      { head: 'Load preset' },
      ...Object.keys(PRESETS).map((name) => ({ label: name, checked: this.eq.state.preset === name, action: () => { this.eq.applyPreset(name); this.marquee.flash(`EQ: ${name.toUpperCase()}`); } })),
      { sep: true },
      { label: 'Reset (flat, preamp 0 dB)', action: () => this.eq.reset() },
    ], el);
  }

  _plMenu(btn) {
    const which = btn.dataset.plmenu;
    const P = this.pl;
    const hasSel = P.sel.size > 0;
    const items = {
      add: [
        { head: 'Add' },
        { label: 'Search Spotify…', action: () => this.openLibrary('search') },
        { label: 'Add Spotify link (URL)…', action: () => this.openLibrary('url') },
        { label: 'Liked Songs…', action: () => this.openLibrary('liked') },
        { label: 'Playlists…', action: () => this.openLibrary('playlists') },
      ],
      rem: [
        { head: 'Remove' },
        { label: 'Remove selected', key: 'Del', disabled: !hasSel, action: () => P.removeSelected() },
        { label: 'Crop (keep selected)', disabled: !hasSel, action: () => P.crop() },
        { label: 'Clear playlist', disabled: !P.tracks.length, action: () => { P.clear(); this._setPlTitle(); } },
      ],
      sel: [
        { head: 'Select' },
        { label: 'Select all', key: 'Ctrl+A', action: () => P.selectAll() },
        { label: 'Select none', action: () => P.selectNone() },
        { label: 'Invert selection', action: () => P.invert() },
      ],
      misc: [
        { head: 'Sort / misc' },
        { label: 'Sort by title', action: () => P.sortBy('title') },
        { label: 'Sort by artist', action: () => P.sortBy('artist') },
        { label: 'Sort by album', action: () => P.sortBy('album') },
        { label: 'Randomize list', action: () => P.randomize() },
        { label: 'Reverse list', action: () => P.reverse() },
        { sep: true },
        { label: 'Track info…', disabled: !hasSel && !this.player?.state.track, action: () => this.trackInfo(hasSel ? P.tracks[[...P.sel][0]] : null) },
        { label: 'Jump to track…', key: 'J', action: () => this.jump() },
      ],
      list: [
        { head: 'Library' },
        { label: 'Open playlists…', action: () => this.openLibrary('playlists') },
        { label: 'Liked Songs…', action: () => this.openLibrary('liked') },
        { label: 'Search…', action: () => this.openLibrary('search') },
        { label: 'Open URL…', action: () => this.openLibrary('url') },
        { sep: true },
        { label: 'New (clear) playlist', action: () => { P.clear(); this._setPlTitle(); } },
      ],
    }[which];
    btn.classList.add('open');
    openMenu(items, btn, { onClose: () => btn.classList.remove('open') });
  }

  _plContext(e) {
    const P = this.pl;
    const row = e.target.closest('.pl-row');
    if (row && !P.sel.has(Number(row.dataset.i))) P.selectOnly(Number(row.dataset.i));
    const first = [...P.sel][0];
    openMenu([
      { label: 'Play', disabled: first === undefined, action: () => this.playIndex(first) },
      { label: 'Track info…', disabled: first === undefined, action: () => this.trackInfo(P.tracks[first]) },
      { label: 'Open in Spotify', disabled: first === undefined || !P.tracks[first]?.uri.startsWith('spotify:'), action: () => window.open(`https://open.spotify.com/track/${P.tracks[first].id}`, '_blank', 'noopener') },
      { sep: true },
      { label: 'Remove', key: 'Del', disabled: !P.sel.size, action: () => P.removeSelected() },
      { label: 'Crop', disabled: !P.sel.size, action: () => P.crop() },
    ], { x: e.clientX, y: e.clientY });
  }

  // ================================================================ dialogs
  openLibrary(tab) { return openLibrary(this, tab); }

  jump() {
    const body = document.createElement('div');
    body.innerHTML = `<div class="field"><label for="jump-q">Jump to track</label><input class="input" id="jump-q" placeholder="Type to filter…" autocomplete="off" data-no-submit="1"></div><ul class="results" id="jump-res"></ul>`;
    const dlg = openDialog({ title: 'Jump to file', body, buttons: [{ label: 'Close' }], id: 'jump-dialog' });
    const q = body.querySelector('#jump-q');
    const ul = body.querySelector('#jump-res');
    let matches = [];
    let active = 0;
    const draw = () => {
      const s = q.value.trim().toLowerCase();
      matches = this.pl.tracks.map((t, i) => ({ t, i })).filter(({ t }) => !s || `${t.artist} ${t.title} ${t.album}`.toLowerCase().includes(s)).slice(0, 200);
      active = Math.min(active, Math.max(0, matches.length - 1));
      ul.innerHTML = matches.map(({ t, i }, k) => `<li data-i="${i}" class="${k === active ? 'active' : ''}"><div class="meta"><div>${i + 1}. ${esc(t.artist)} - ${esc(t.title)}</div></div><span>${formatClock(t.durationMs)}</span></li>`).join('') || '<li>No matches</li>';
    };
    const go = (i) => { if (i >= 0) { this.pl.selectOnly(i); this.playIndex(i); dlg.close(); } };
    q.addEventListener('input', () => { active = 0; draw(); });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { active = Math.min(matches.length - 1, active + 1); draw(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); draw(); e.preventDefault(); }
      else if (e.key === 'Enter') { go(matches[active]?.i ?? -1); }
    });
    ul.addEventListener('click', (e) => { const li = e.target.closest('li[data-i]'); if (li) go(Number(li.dataset.i)); });
    draw();
  }

  trackInfo(track) {
    const t = track || this.player?.state.track;
    if (!t) { toast('Nothing playing'); return; }
    const link = t.uri?.startsWith('spotify:track:') ? `https://open.spotify.com/track/${t.id}` : null;
    openDialog({
      title: 'Track info',
      id: 'info-dialog',
      body: `${t.art ? `<img class="art" alt="Album art" src="${esc(t.art)}">` : ''}
        <dl class="info-grid">
          <dt>Title</dt><dd>${esc(t.title)}</dd>
          <dt>Artist</dt><dd>${esc(t.artist)}</dd>
          <dt>Album</dt><dd>${esc(t.album || '-')}</dd>
          <dt>Length</dt><dd>${formatClock(t.durationMs)}</dd>
          <dt>URI</dt><dd><code>${esc(t.uri)}</code></dd>
          ${this.player ? `<dt>Output</dt><dd>${esc(this.player.state.device || '')}</dd>` : ''}
        </dl>
        ${link ? `<p style="margin-top:12px"><a href="${link}" target="_blank" rel="noopener">Open in Spotify ↗</a></p>` : ''}`,
    });
  }

  async devices() {
    const dlg = openDialog({ title: 'Spotify devices', id: 'devices-dialog', body: '<p class="spinner">Loading devices…</p>', buttons: [{ label: 'Close' }] });
    try {
      const list = await this.player.devices();
      if (!list.length) { dlg.body.innerHTML = '<p>No devices found. Open Spotify on a phone, computer or speaker.</p>'; return; }
      const ul = document.createElement('ul');
      ul.className = 'results';
      for (const d of list) {
        const li = document.createElement('li');
        li.innerHTML = `<div class="meta"><div>${esc(d.name)}${d.id === this.player.deviceId ? ' (this browser)' : ''}</div><div class="sub">${esc(d.type)}${d.is_active ? ' · active' : ''}${d.volume_percent != null ? ` · vol ${d.volume_percent}%` : ''}</div></div><div class="act"><button>Play here</button></div>`;
        li.addEventListener('click', async () => {
          try { await this.player.transferTo(d.id); toast(`Playing on ${d.name}`); dlg.close(); } catch (e) { this._err(e); }
        });
        ul.appendChild(li);
      }
      dlg.body.replaceChildren(ul);
    } catch (e) { dlg.body.innerHTML = `<p style="color:#ff8b80">${esc(e.message)}</p>`; }
  }

  welcome() {
    localStorage.setItem('spotiamp.welcomed', '1');
    openDialog({
      title: 'Welcome to SpotiAmp',
      id: 'welcome-dialog',
      body: `<h2>Your Spotify, with that late-90s desktop player feel.</h2>
        <p>SpotiAmp is a retro-style player for <b>Spotify</b> that runs entirely in your browser.</p>
        <p>You're in <b>demo mode</b>: it plays generated chiptune tracks so you can try the player, EQ and visualizer right now.</p>
        <p>To play your own music, connect a Spotify account. You'll need a free Spotify developer app (takes 2 minutes); playing audio in the browser needs <b>Spotify Premium</b>.</p>`,
      buttons: [
        { label: 'Set up Spotify…', action: () => { setTimeout(() => this.setup(), 0); } },
        { label: 'Try the demo', primary: true, id: 'btn-try-demo' },
      ],
    });
  }

  setup() {
    const redirect = auth.redirectUri();
    const body = document.createElement('div');
    body.innerHTML = `
      <ol>
        <li>Open the <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener">Spotify Developer Dashboard</a> and create an app.</li>
        <li>Add this exact <b>Redirect URI</b>:<br><code id="setup-redirect"></code> <button class="btn" id="copy-redirect" style="min-width:0;padding:2px 8px;margin-left:4px">Copy</button></li>
        <li>Tick <b>Web API</b> and <b>Web Playback SDK</b>, save, and copy the app's <b>Client ID</b>.</li>
        <li>In <b>User Management</b>, add the Spotify account(s) that will log in (Personal-tier apps allow up to 5 besides the owner, and the owner needs Premium).</li>
      </ol>
      <div class="field"><label for="client-id">Client ID</label><input class="input" id="client-id" placeholder="32-character hex Client ID" autocomplete="off" spellcheck="false"></div>
      <p class="muted">The Client ID isn't secret - SpotiAmp uses PKCE so no client secret is ever needed. It is stored only in this browser. You can also hard-code it in <code>config.js</code>.</p>`;
    body.querySelector('#setup-redirect').textContent = redirect;
    const inp = body.querySelector('#client-id');
    inp.value = auth.getClientId();
    body.querySelector('#copy-redirect').addEventListener('click', () => navigator.clipboard?.writeText(redirect).then(() => toast('Redirect URI copied'), () => {}));
    openDialog({
      title: 'Spotify setup',
      id: 'setup-dialog',
      body,
      buttons: [
        { label: 'Cancel' },
        {
          label: 'Save & connect', primary: true, id: 'btn-save-connect',
          action: () => {
            const id = inp.value.trim();
            if (!/^[0-9a-f]{32}$/i.test(id)) { toast('That does not look like a Spotify Client ID (32 hex characters)', { error: true }); return false; }
            auth.setClientId(id);
            this.connect();
          },
        },
      ],
    });
  }

  async connect() {
    if (!auth.getClientId()) return this.setup();
    try { await auth.login(); } catch (e) { this._err(e); }
  }

  logout() {
    auth.logout();
    this.user = null;
    this.api = null;
    toast('Logged out of Spotify');
    this.startDemo();
  }

  closeApp() {
    openDialog({
      title: 'Close SpotiAmp',
      body: `<p>${this.mode === 'spotify' ? 'Stop playback and log out of Spotify?' : 'Stop playback?'}</p>`,
      buttons: [
        { label: 'Cancel' },
        { label: this.mode === 'spotify' ? 'Stop & log out' : 'Stop', primary: true, action: async () => { await this.player?.stop().catch(() => {}); if (this.mode === 'spotify') this.logout(); } },
      ],
    });
  }

  shortcuts() {
    openDialog({
      title: 'Keyboard shortcuts',
      body: `<dl class="info-grid">
        <dt><kbd>Z</kbd></dt><dd>Previous</dd><dt><kbd>X</kbd></dt><dd>Play / restart</dd>
        <dt><kbd>C</kbd></dt><dd>Pause / resume</dd><dt><kbd>V</kbd></dt><dd>Stop</dd>
        <dt><kbd>B</kbd></dt><dd>Next</dd><dt><kbd>Space</kbd></dt><dd>Play / pause</dd>
        <dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>Seek 5 seconds</dd><dt><kbd>↑</kbd> <kbd>↓</kbd></dt><dd>Volume</dd>
        <dt><kbd>S</kbd> / <kbd>R</kbd></dt><dd>Shuffle / repeat (off, all, one)</dd>
        <dt><kbd>L</kbd></dt><dd>Open playlists, liked songs, search</dd><dt><kbd>J</kbd></dt><dd>Jump to track</dd>
        <dt><kbd>I</kbd></dt><dd>Track info</dd><dt><kbd>Alt+G</kbd> / <kbd>Alt+E</kbd></dt><dd>Toggle equalizer / playlist</dd>
        <dt><kbd>Ctrl+D</kbd></dt><dd>Double size</dd>
        <dt>Playlist</dt><dd>Double-click / Enter plays · Del removes · Shift/Ctrl-click to multi-select · right-click for menu</dd>
        <dt>Windows</dt><dd>Drag title bars (docked windows move together; Shift-drag to undock) · double-click title for windowshade</dd>
      </dl>`,
    });
  }

  about() {
    openDialog({
      title: 'About SpotiAmp',
      body: `<h2>SpotiAmp ${VERSION}</h2>
        <p>A retro desktop-player-style front end for Spotify, built as a static web app.</p>
        <p class="muted">Mode: ${this.mode === 'spotify' ? `Spotify (${esc(this.player?.state.device || '')})` : 'Demo (generated audio)'}<br>
        Spotify audio is DRM-protected, so in Spotify mode the equalizer and balance shape the visualizer rather than the sound. In demo mode they process real audio.</p>
        <p class="muted">Not affiliated with or endorsed by Spotify. Spotify is a trademark of Spotify AB.</p>`,
    });
  }
}

const app = new App();
window.spotiamp = app; // handy for debugging / tests
app.start();
