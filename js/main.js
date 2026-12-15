// SpotiAmp — application glue.
import * as auth from './auth.js';
import { SpotifyApi } from './api.js';
import { DemoPlayer, DEMO_PLAYLISTS, DEMO_TRACKS } from './players/demo-player.js';
import { SpotifyPlayer } from './players/spotify-player.js';
import { setupCanvas, drawTime, drawStatus, drawSmallText, formatTime, formatClock, Marquee, S, COLORS, applySkinColors } from './lcd.js';
import { drawText } from './font.js';
import { Slider } from './ui/slider.js';
import { WindowManager } from './ui/windows.js';
import { installTouch } from './ui/touch.js';
import { openMenu, openDialog, closeAllDialogs, isDialogOpen, isMenuOpen, toast, esc } from './ui/menu.js';
import { Visualizer, FALLOFF } from './visualizer.js';
import { Equalizer, PRESETS, presetForGenres, parseEqf } from './eq.js';
import { PlaylistView } from './playlist.js';
import { openLibrary, demoSource, spotifySource } from './library.js';
import { LiveAudio, liveSupport, shutdownStrayEngines, ENGINE_TITLE } from './audio/live.js';
import { toM3U, parseM3U } from './m3u.js';

export const VERSION = '1.1.0';
export const SKINS = { graphite: 'Graphite (default)', steel: 'Brushed Steel', amber: 'Amber Terminal', ocean: 'Deep Ocean', synth: 'Synthwave' };
const K_LISTS = 'spotiamp.savedlists';
const $ = (s) => document.querySelector(s);
const K_PL = 'spotiamp.playlist';
const K_PREFS = 'spotiamp.prefs';

class App {
  constructor() {
    this.player = null;
    this.mode = null;
    this.user = null;
    this.prefs = { volume: 0.8, balance: 0, remaining: false, skin: 'graphite', scrollTitle: true, plNumbers: true, fadeMs: 2000, ...(JSON.parse(localStorage.getItem(K_PREFS) || '{}')) };
    this.genreCache = new Map();
    this.lastTrackUri = null;
    this.live = new LiveAudio();
    this.live.addEventListener('change', (e) => this._onLiveChange(e.detail));
    this.live.addEventListener('engine-closed', () => this._liveOff('The audio engine window was closed'));
    this.applySkin(this.prefs.skin);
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
    this.marquee.scroll = this.prefs.scrollTitle !== false;
    this.vis = new Visualizer($('#vis'), {
      getAnalyser: () => this.player?.getAnalyser() || (this.live.active ? this.live.analyser : null),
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
        this.live.setBalance(b);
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
      onChange: (st) => {
        this.player?.setEq(st);
        this.live.setEq(st);
        if (this.mode === 'spotify' && !this.live.active && !this._eqHinted) {
          this._eqHinted = true;
          toast('Spotify audio is copy-protected: the EQ only shapes the visualizer until you turn on Live EQ (click the EQ display).', { ms: 7000 });
        }
      },
    });
    this.live.setEq(this.eq.state);
    this.live.setBalance(this.prefs.balance);
    $('#eq-presets').addEventListener('click', (e) => this._presetMenu(e.currentTarget));
    $('#eq-graph').addEventListener('click', () => this.liveEqDialog());

    // playlist
    this.pl = new PlaylistView({
      showNumbers: this.prefs.plNumbers,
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
    this._bindMarquee();
    $('#vis').addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); this.visMenu({ x: e.clientX, y: e.clientY }); });
    // mouse wheel over the main window = volume (as in the classic player)
    main.addEventListener('wheel', (e) => {
      if (e.target.closest('.slider')) return;
      e.preventDefault();
      this._nudgeVolume(e.deltaY < 0 ? 0.04 : -0.04);
    }, { passive: false });
    document.querySelectorAll('[data-clutter]').forEach((b) => b.addEventListener('click', (e) => this._clutter(b.dataset.clutter, e.currentTarget)));
    document.querySelectorAll('[data-action]').forEach((b) => b.addEventListener('click', () => this._winAction(b.dataset.action)));
    main.addEventListener('contextmenu', (e) => { e.preventDefault(); this.mainMenu({ x: e.clientX, y: e.clientY }); });
    $('#pl-list').addEventListener('contextmenu', (e) => { e.preventDefault(); this._plContext(e); });
    for (const el of [$('#win-eq'), $('#win-pl .titlebar')]) {
      el.addEventListener('contextmenu', (e) => { e.preventDefault(); this.mainMenu({ x: e.clientX, y: e.clientY }); });
    }

    // activate SDK audio element on first gesture (needed on mobile/Safari)
    document.addEventListener('pointerdown', () => this.player?.activate?.(), true);
    document.addEventListener('keydown', (e) => this._keys(e));
    installTouch(document);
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
    else if (a === 'shade-eq') this.wm.toggleShade('eq');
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
    shutdownStrayEngines();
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
    if (this.live.active || this.live.engineOpen()) { this.live.stop('mode'); this.live.closeEngine(); }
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
    this._eqStatus();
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
    if (e.ctrlKey || e.metaKey) {
      const ctrl = {
        d: () => this._clutter('d'),
        p: () => this.prefsDialog(),
        t: () => { this.prefs.remaining = !this.prefs.remaining; this.savePrefs(); },
        z: () => this.pl.tracks.length && this.playIndex(0),
        b: () => this.pl.tracks.length && this.playIndex(this.pl.tracks.length - 1),
        s: () => this.saveListDialog(),
        o: () => this.openLibrary('url'),
      }[k];
      if (ctrl && !e.altKey && !e.shiftKey) { e.preventDefault(); Promise.resolve(ctrl()).catch((err) => this._err(err)); }
      return;
    }
    if (e.altKey) return;
    if (e.shiftKey && k === 'v') { e.preventDefault(); this.fadeStop().catch((err) => this._err(err)); return; }
    const numpad = { Numpad4: 'prev', Numpad5: 'play', Numpad6: 'next', Numpad8: 'stop', Numpad2: 'pause' }[e.code];
    if (numpad) { e.preventDefault(); this._transport(numpad); return; }
    const map = {
      z: () => this._transport('prev'), x: () => this._transport('play'), c: () => this._transport('pause'),
      v: () => this._transport('stop'), b: () => this._transport('next'), ' ': () => this._transport(p.state.status === 'playing' ? 'pause' : 'play'),
      s: () => this.toggleShuffle(), r: () => this.cycleRepeat(), l: () => this.openLibrary(), j: () => this.jump(),
      i: () => this.trackInfo(),
      q: () => this.enqueueSelected(),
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
      { label: this.live.active ? 'Live EQ: ON…' : 'Live EQ (process Spotify audio)…', checked: this.live.active, disabled: !loggedIn, action: () => this.liveEqDialog() },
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
      { label: 'Visualization options…', action: () => this.visMenu(at instanceof Element ? at : { x: at.x + 20, y: at.y }) },
      { label: 'Show time remaining', key: 'Ctrl+T', checked: !!this.prefs.remaining, action: () => { this.prefs.remaining = !this.prefs.remaining; this.savePrefs(); } },
      { label: 'Preferences…', key: 'Ctrl+P', action: () => this.prefsDialog() },
      { sep: true },
      { label: 'Keyboard shortcuts…', action: () => this.shortcuts() },
      { label: 'About SpotiAmp…', action: () => this.about() },
    ], at);
  }

  _presetMenu(el) {
    const user = Object.keys(this.eq.userPresets);
    openMenu([
      { head: 'Load preset' },
      ...Object.keys(PRESETS).map((name) => ({ label: name, checked: this.eq.state.preset === name, action: () => { this.eq.applyPreset(name); this.marquee.flash(`EQ: ${name.toUpperCase()}`); } })),
      ...(user.length ? [{ head: 'Your presets' }, ...user.map((name) => ({ label: name, checked: this.eq.state.preset === name, action: () => { this.eq.applyPreset(name); this.marquee.flash(`EQ: ${name.toUpperCase()}`); } }))] : []),
      { sep: true },
      { label: 'Save current as preset…', action: () => this._savePresetDialog() },
      { label: 'Delete presets…', disabled: !user.length, action: () => this._deletePresetDialog() },
      { label: 'Import .EQF file…', action: () => this._importEqf() },
      { label: 'Export .EQF file', action: () => this._download(this.eq.exportEqf(), 'spotiamp.eqf') },
      { sep: true },
      { label: 'Reset (flat, preamp 0 dB)', action: () => this.eq.reset() },
      { label: this.live.active ? 'Live EQ: ON…' : 'Live EQ for Spotify…', disabled: this.mode !== 'spotify', action: () => this.liveEqDialog() },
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
        { sep: true },
        { label: 'Import M3U playlist file…', action: () => this.importM3U() },
        { label: 'Saved lists…', action: () => this.savedListsDialog() },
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
        { label: 'Play next (queue selected)', key: 'Q', disabled: !hasSel, action: () => this.enqueueSelected() },
        { label: 'Move selected up', key: 'Alt+↑', disabled: !hasSel, action: () => P.moveSelection(-1) },
        { label: 'Move selected down', key: 'Alt+↓', disabled: !hasSel, action: () => P.moveSelection(1) },
      ],
      list: [
        { head: 'Library' },
        { label: 'Open playlists…', action: () => this.openLibrary('playlists') },
        { label: 'Liked Songs…', action: () => this.openLibrary('liked') },
        { label: 'Search…', action: () => this.openLibrary('search') },
        { label: 'Open URL…', action: () => this.openLibrary('url') },
        { sep: true },
        { label: 'Save list…', key: 'Ctrl+S', disabled: !P.tracks.length, action: () => this.saveListDialog() },
        { label: 'Saved lists…', action: () => this.savedListsDialog() },
        { label: 'Import M3U…', action: () => this.importM3U() },
        { label: 'Export M3U', disabled: !P.tracks.length, action: () => this.exportM3U() },
        { label: 'Save to Spotify as playlist…', disabled: this.mode !== 'spotify' || !P.tracks.length, action: () => this.saveToSpotify() },
        { sep: true },
        { label: 'New (clear) playlist', action: () => { P.clear(); this._setPlTitle(); } },
      ],
    }[which];
    btn.classList.add('open');
    openMenu(items, btn, { onClose: () => btn.classList.remove('open') });
  }

  _plContext(e) {
    const P = this.pl;
    const i = P._rowFromEvent(e);
    if (i >= 0 && !P.sel.has(i)) P.selectOnly(i);
    const first = [...P.sel][0];
    openMenu([
      { label: 'Play', disabled: first === undefined, action: () => this.playIndex(first) },
      { label: 'Play next (queue)', key: 'Q', disabled: first === undefined, action: () => this.enqueueSelected() },
      { label: 'Track info…', disabled: first === undefined, action: () => this.trackInfo(P.tracks[first]) },
      { label: 'Open in Spotify', disabled: first === undefined || !P.tracks[first]?.uri.startsWith('spotify:'), action: () => window.open(`https://open.spotify.com/track/${P.tracks[first].id}`, '_blank', 'noopener') },
      { sep: true },
      { label: 'Move up', key: 'Alt+↑', disabled: !P.sel.size, action: () => P.moveSelection(-1) },
      { label: 'Move down', key: 'Alt+↓', disabled: !P.sel.size, action: () => P.moveSelection(1) },
      { label: 'Remove', key: 'Del', disabled: !P.sel.size, action: () => P.removeSelected() },
      { label: 'Crop', disabled: !P.sel.size, action: () => P.crop() },
    ], { x: e.clientX, y: e.clientY });
  }

  // ================================================================ skins & preferences
  applySkin(name) {
    const skin = SKINS[name] ? name : 'graphite';
    if (skin === 'graphite') delete document.documentElement.dataset.skin;
    else document.documentElement.dataset.skin = skin;
    applySkinColors();
    this.prefs.skin = skin;
    if (this.eq) this.eq.drawGraph();
    if (this.pl) this._plInfo();
    if (this.player) this._onState(this.player.state);
  }

  prefsDialog() {
    const o = this.vis.opts;
    const sel = (id, opts, cur) => `<select class="input" id="${id}">${Object.entries(opts).map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(cur) ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    const chk = (id, on) => `<input type="checkbox" id="${id}"${on ? ' checked' : ''}>`;
    const speeds = { 0: 'Slowest', 1: 'Slow', 2: 'Moderate', 3: 'Fast', 4: 'Fastest' };
    const body = document.createElement('div');
    body.innerHTML = `<div class="prefs-grid">
      <div class="prefs-section">Appearance</div>
      <label for="pf-skin">Skin</label>${sel('pf-skin', SKINS, this.prefs.skin)}
      <label for="pf-size">Size</label>${sel('pf-size', { auto: 'Auto-fit', 1: '1x', 2: '2x (double size)', 3: '3x' }, this.wm.zoomMode)}
      <label for="pf-scroll">Scroll song title</label>${chk('pf-scroll', this.prefs.scrollTitle !== false)}
      <label for="pf-remaining">Show time remaining</label>${chk('pf-remaining', this.prefs.remaining)}
      <label for="pf-numbers">Playlist track numbers</label>${chk('pf-numbers', this.prefs.plNumbers !== false)}
      <div class="prefs-section">Visualization</div>
      <label for="pf-vis">Mode</label>${sel('pf-vis', { spectrum: 'Spectrum analyzer', scope: 'Oscilloscope', off: 'Off' }, o.mode)}
      <label for="pf-style">Analyzer style</label>${sel('pf-style', { normal: 'Normal', fire: 'Fire', line: 'Line' }, o.style)}
      <label for="pf-bands">Analyzer bands</label>${sel('pf-bands', { thick: 'Thick', thin: 'Thin' }, o.bands)}
      <label for="pf-peaks">Show peaks</label>${chk('pf-peaks', o.peaks)}
      <label for="pf-falloff">Analyzer falloff</label>${sel('pf-falloff', speeds, o.falloff)}
      <label for="pf-pfalloff">Peak falloff</label>${sel('pf-pfalloff', speeds, o.peakFalloff)}
      <label for="pf-scope">Oscilloscope style</label>${sel('pf-scope', { dots: 'Dots', lines: 'Lines', solid: 'Solid' }, o.scope)}
      <div class="prefs-section">Playback</div>
      <label for="pf-fade">Fade-out stop (Shift+V)</label>${sel('pf-fade', { 1000: '1 second', 2000: '2 seconds', 3000: '3 seconds', 5000: '5 seconds' }, this.prefs.fadeMs)}
      <label>Live EQ for Spotify</label><button class="btn" id="pf-live" style="justify-self:start">Set up Live EQ…</button>
    </div>`;
    const v = (id) => body.querySelector('#' + id);
    const apply = () => {
      if (v('pf-skin').value !== this.prefs.skin) this.applySkin(v('pf-skin').value);
      const size = v('pf-size').value === 'auto' ? 'auto' : Number(v('pf-size').value);
      if (size !== this.wm.zoomMode) { this.wm.setZoom(size); this._syncToggles(); }
      this.prefs.scrollTitle = v('pf-scroll').checked;
      this.marquee.scroll = this.prefs.scrollTitle;
      this.prefs.remaining = v('pf-remaining').checked;
      this.prefs.plNumbers = v('pf-numbers').checked;
      this.pl.showNumbers = this.prefs.plNumbers;
      this.pl.render();
      this.prefs.fadeMs = Number(v('pf-fade').value);
      this.vis.set({
        mode: v('pf-vis').value, style: v('pf-style').value, bands: v('pf-bands').value, peaks: v('pf-peaks').checked,
        falloff: Number(v('pf-falloff').value), peakFalloff: Number(v('pf-pfalloff').value), scope: v('pf-scope').value,
      });
      this.savePrefs();
    };
    body.addEventListener('change', apply);
    v('pf-live').addEventListener('click', () => this.liveEqDialog());
    openDialog({
      title: 'Preferences', id: 'prefs-dialog', body,
      buttons: [{ label: 'Reset all settings', action: () => this.resetSettings() }, { label: 'Close', primary: true }],
    });
  }

  resetSettings() {
    for (const k of ['spotiamp.prefs', 'spotiamp.eq', 'spotiamp.vis.v2', 'spotiamp.layout.v1']) localStorage.removeItem(k);
    location.reload();
  }

  visMenu(at) {
    const o = this.vis.opts;
    const set = (p) => () => this.vis.set(p);
    openMenu([
      { head: 'Visualization' },
      { label: 'Spectrum analyzer', checked: o.mode === 'spectrum', action: set({ mode: 'spectrum' }) },
      { label: 'Oscilloscope', checked: o.mode === 'scope', action: set({ mode: 'scope' }) },
      { label: 'Off', checked: o.mode === 'off', action: set({ mode: 'off' }) },
      { head: 'Analyzer' },
      { label: 'Normal style', checked: o.style === 'normal', action: set({ style: 'normal' }) },
      { label: 'Fire style', checked: o.style === 'fire', action: set({ style: 'fire' }) },
      { label: 'Line style', checked: o.style === 'line', action: set({ style: 'line' }) },
      { label: 'Thick bands', checked: o.bands === 'thick', action: set({ bands: 'thick' }) },
      { label: 'Thin bands', checked: o.bands === 'thin', action: set({ bands: 'thin' }) },
      { label: 'Show peaks', checked: o.peaks, action: set({ peaks: !o.peaks }) },
      { label: 'Faster falloff', disabled: o.falloff >= FALLOFF.length - 1, action: set({ falloff: o.falloff + 1 }) },
      { label: 'Slower falloff', disabled: o.falloff <= 0, action: set({ falloff: o.falloff - 1 }) },
      { head: 'Oscilloscope' },
      { label: 'Dots', checked: o.scope === 'dots', action: set({ scope: 'dots' }) },
      { label: 'Lines', checked: o.scope === 'lines', action: set({ scope: 'lines' }) },
      { label: 'Solid', checked: o.scope === 'solid', action: set({ scope: 'solid' }) },
      { sep: true },
      { label: 'More options…', key: 'Ctrl+P', action: () => this.prefsDialog() },
    ], at);
  }

  _bindMarquee() {
    const m = $('#marquee');
    m.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      e.preventDefault();
      m.setPointerCapture?.(e.pointerId);
      const zoom = m.getBoundingClientRect().width / 154 || 1;
      let lastX = e.clientX;
      let moved = 0;
      const move = (ev) => {
        const dx = Math.round((ev.clientX - lastX) / zoom);
        if (dx) { this.marquee.nudge(dx); moved += Math.abs(dx); lastX = ev.clientX; }
      };
      const up = (ev) => {
        m.removeEventListener('pointermove', move);
        m.removeEventListener('pointerup', up);
        m.removeEventListener('pointercancel', up);
        if (ev.type === 'pointerup' && moved < 3) this.trackInfo();
      };
      m.addEventListener('pointermove', move);
      m.addEventListener('pointerup', up);
      m.addEventListener('pointercancel', up);
    });
  }

  // ================================================================ live EQ
  _eqStatus() {
    const st = this.mode === 'demo' || this.live.active ? 'LIVE' : this.mode === 'spotify' ? 'VISUAL' : '';
    this.eq.setStatus(st);
  }

  liveEqDialog() {
    if (this.mode !== 'spotify') {
      openDialog({ title: 'Live EQ', body: '<p>In demo mode the equalizer already processes the audio.</p><p>Connect Spotify (O menu → Connect Spotify…) to use Live EQ with your own music.</p>' });
      return;
    }
    const sup = liveSupport();
    const body = document.createElement('div');
    body.innerHTML = `
      <p>Spotify's audio is copy-protected, so a web page can't filter it directly. <b>Live EQ</b> works around that in desktop Chrome and Edge:
      Spotify plays in a small <b>audio engine</b> window, SpotiAmp captures that window's sound (muting the original) and plays it through the equalizer, balance and visualizer.</p>
      ${sup.ok ? '' : `<p style="color:#ff8b80"><b>Not available here:</b> ${esc(sup.why)}</p>`}
      <ol class="steps">
        <li><button class="btn primary" id="live-step1">1. Open audio engine</button><span class="st" id="live-st1"></span></li>
        <li><button class="btn primary" id="live-step2">2. Share engine audio</button><span class="st" id="live-st2"></span></li>
      </ol>
      <p class="muted">Step 1: press <b>Start audio engine</b> in the window that opens, then come back here.
      Step 2: choose the <b>Chrome Tab</b> called “${esc(ENGINE_TITLE)}” and keep <b>Also share tab audio</b> on.
      Live EQ adds a little latency. Turn it off any time here or with the browser's <b>Stop sharing</b> button.</p>`;
    const on = this.live.active || this.live.engineOpen();
    const dlg = openDialog({
      title: 'Live EQ', id: 'live-dialog', body,
      buttons: [...(on ? [{ label: 'Turn off Live EQ', id: 'live-off', action: () => this._liveOff() }] : []), { label: 'Close' }],
    });
    const b1 = body.querySelector('#live-step1');
    const b2 = body.querySelector('#live-step2');
    const st1 = body.querySelector('#live-st1');
    const st2 = body.querySelector('#live-st2');
    const set = (el, txt, cls = '') => { el.textContent = txt; el.className = 'st ' + cls; };
    const refresh = () => {
      const engineReady = this.live.engineOpen() && this._engineAttached;
      b1.disabled = !sup.ok || engineReady;
      b2.disabled = !sup.ok || !engineReady || this.live.active;
      if (engineReady) set(st1, '✓ Engine running', 'ok');
      if (this.live.active) set(st2, '✓ LIVE: Spotify audio goes through the EQ', 'ok');
      else if (!engineReady) set(st2, 'after step 1');
    };
    refresh();
    b1.addEventListener('click', async () => {
      try {
        this.live.openEngine(this.prefs.volume);
        set(st1, 'Press “Start audio engine” in the new window…');
        const { player, deviceId } = await this.live.engineReady();
        await this.player.useEngine(player, deviceId);
        this._engineAttached = true;
        refresh();
      } catch (e) { set(st1, e.message, 'err'); }
    });
    b2.addEventListener('click', async () => {
      try {
        set(st2, 'Choose the engine tab in the browser dialog…');
        await this.live.startCapture();
        refresh();
        setTimeout(() => dlg.close(), 900);
      } catch (e) { set(st2, e.message, 'err'); }
    });
  }

  _onLiveChange({ active, reason }) {
    this._eqStatus();
    if (active) { this.marquee.flash('EQ: LIVE'); toast('Live EQ on: Spotify audio now goes through the equalizer'); }
    else if (reason === 'ended') this._liveOff('tab sharing stopped');
  }

  async _liveOff(msg) {
    const wasEngine = this._engineAttached;
    if (!wasEngine && !this.live.active && !this.live.engineOpen()) return;
    this._engineAttached = false;
    this.live.stop('off');
    this.live.closeEngine();
    this._eqStatus();
    if (wasEngine && this.player?.useLocal) await this.player.useLocal();
    toast(msg ? `Live EQ off: ${msg}` : 'Live EQ off');
  }

  // ================================================================ small helpers
  _prompt(title, label, value = '') {
    return new Promise((resolve) => {
      const body = document.createElement('div');
      body.innerHTML = `<div class="field"><label for="prompt-in"></label><input class="input" id="prompt-in" autocomplete="off"></div>`;
      body.querySelector('label').textContent = label;
      const inp = body.querySelector('input');
      inp.value = value;
      let result = null;
      openDialog({
        title, id: 'prompt-dialog', body,
        buttons: [{ label: 'Cancel' }, { label: 'OK', primary: true, id: 'prompt-ok', action: () => { result = inp.value.trim() || null; } }],
        onClose: () => resolve(result),
      });
      setTimeout(() => inp.select(), 0);
    });
  }

  /** Open a file picker (must be called from a user gesture). */
  _pickFile(accept) {
    return new Promise((resolve) => {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = accept;
      inp.style.display = 'none';
      inp.addEventListener('change', () => { resolve(inp.files[0] || null); inp.remove(); });
      document.body.appendChild(inp);
      inp.click();
    });
  }

  _download(data, filename, type = 'application/octet-stream') {
    const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  _slim(tracks) {
    return tracks.slice(0, 1500).map(({ uri, id, title, artist, album, durationMs, art, thumb, playable, genre, seed, artistIds }) =>
      ({ uri, id, title, artist, album, durationMs, art, thumb, playable, genre, seed, artistIds }));
  }

  // ================================================================ EQ presets
  async _savePresetDialog() {
    const name = await this._prompt('Save EQ preset', 'Preset name', this.eq.state.preset !== 'Custom' && !PRESETS[this.eq.state.preset] ? this.eq.state.preset : '');
    if (!name) return;
    if (PRESETS[name]) { toast('That name belongs to a built-in preset - choose another', { error: true }); return; }
    this.eq.saveUserPreset(name);
    toast(`Saved EQ preset "${name}"`);
  }

  _deletePresetDialog() {
    const body = document.createElement('ul');
    body.className = 'results';
    const fill = () => {
      body.innerHTML = '';
      for (const name of Object.keys(this.eq.userPresets)) {
        const li = document.createElement('li');
        li.innerHTML = '<div class="meta"><div></div></div><div class="act"><button>Delete</button></div>';
        li.querySelector('.meta div').textContent = name;
        li.querySelector('button').addEventListener('click', () => { this.eq.deleteUserPreset(name); fill(); });
        body.appendChild(li);
      }
      if (!body.children.length) body.innerHTML = '<li>No saved presets.</li>';
    };
    fill();
    openDialog({ title: 'Delete EQ presets', id: 'delpreset-dialog', body });
  }

  async _importEqf() {
    const file = await this._pickFile('.eqf,.q1,application/octet-stream');
    if (!file) return;
    try {
      const list = parseEqf(await file.arrayBuffer());
      this.eq.importPresets(list);
      this.eq.applyPreset(list[0].name);
      toast(`Imported ${list.length} EQ preset${list.length > 1 ? 's' : ''} from ${file.name}`);
    } catch (e) { this._err(e); }
  }

  // ================================================================ playlists: saved lists, M3U, Spotify
  _savedLists() { try { return JSON.parse(localStorage.getItem(K_LISTS) || '{}'); } catch { return {}; } }

  async saveListDialog() {
    if (!this.pl.tracks.length) { toast('The playlist is empty'); return; }
    const name = await this._prompt('Save playlist', 'Name', this.pl.name || 'My playlist');
    if (!name) return;
    const lists = this._savedLists();
    lists[name] = { mode: this.mode, contextUri: this.pl.contextUri, tracks: this._slim(this.pl.tracks), saved: Date.now() };
    try { localStorage.setItem(K_LISTS, JSON.stringify(lists)); toast(`Saved playlist "${name}"`); } catch { toast('Not enough browser storage to save this list', { error: true }); }
  }

  savedListsDialog() {
    const body = document.createElement('ul');
    body.className = 'results';
    let dlg;
    const fill = () => {
      body.innerHTML = '';
      const lists = this._savedLists();
      for (const [name, l] of Object.entries(lists)) {
        if (l.mode !== this.mode) continue;
        const li = document.createElement('li');
        li.innerHTML = `<div class="meta"><div></div><div class="sub">${l.tracks.length} tracks</div></div><div class="act"><button data-a="load">Load</button><button data-a="add">+ Add</button><button data-a="del">Delete</button></div>`;
        li.querySelector('.meta div').textContent = name;
        li.addEventListener('click', (e) => {
          const a = e.target.closest('button')?.dataset.a;
          if (a === 'del') { delete lists[name]; localStorage.setItem(K_LISTS, JSON.stringify(lists)); fill(); return; }
          if (a === 'add') this.add(l.tracks);
          else this.load(l.tracks, { name, contextUri: l.contextUri });
          dlg.close();
        });
        body.appendChild(li);
      }
      if (!body.children.length) body.innerHTML = `<li>No saved playlists yet${this.mode === 'demo' ? ' in demo mode' : ''}. Use LIST OPTS → Save list…</li>`;
    };
    fill();
    dlg = openDialog({ title: 'Saved playlists', id: 'lists-dialog', body });
  }

  exportM3U() {
    if (!this.pl.tracks.length) { toast('The playlist is empty'); return; }
    const name = this.pl.name || 'SpotiAmp playlist';
    this._download(toM3U(this.pl.tracks, name), `${name.replace(/[\\/:*?"<>|]+/g, '_')}.m3u8`, 'audio/x-mpegurl');
  }

  async importM3U() {
    const file = await this._pickFile('.m3u,.m3u8,audio/x-mpegurl,text/plain');
    if (!file) return;
    try {
      const { name, entries } = parseM3U(await file.text());
      const tracks = [];
      let skipped = 0;
      let lookups = 0;
      for (const e of entries) {
        if (e.uri.startsWith('demo:')) {
          const t = DEMO_TRACKS.find((d) => d.uri === e.uri);
          if (t && this.mode === 'demo') tracks.push(t); else skipped++;
          continue;
        }
        if (this.mode !== 'spotify') { skipped++; continue; }
        const id = e.uri.split(':')[2];
        if (e.title) tracks.push({ uri: e.uri, id, title: e.title, artist: e.artist || 'Unknown artist', album: '', durationMs: e.durationMs || 0, art: null, thumb: null, playable: true, artistIds: [] });
        else if (lookups++ < 100) { try { tracks.push(await this.api.track(id)); } catch { skipped++; } }
        else skipped++;
      }
      if (!tracks.length) { toast(skipped ? `None of the ${skipped} tracks can be played in ${this.mode} mode` : 'No tracks found in that file', { error: true }); return; }
      this.load(tracks, { name: name || file.name.replace(/\.m3u8?$/i, '') });
      if (skipped) toast(`${skipped} entries skipped`, { error: true });
    } catch (e) { this._err(e); }
  }

  async saveToSpotify() {
    if (this.mode !== 'spotify') { toast('Connect Spotify first (O menu → Connect Spotify…)', { error: true }); return; }
    if (!this.pl.tracks.length) { toast('The playlist is empty'); return; }
    if (!auth.hasScope('playlist-modify-private')) {
      openDialog({
        title: 'Permission needed',
        body: '<p>Saving playlists to Spotify needs an extra permission that your current login doesn\'t have.</p><p>Reconnect to grant it. Your SpotiAmp playlist is kept.</p>',
        buttons: [{ label: 'Cancel' }, { label: 'Reconnect', primary: true, action: () => this.connect() }],
      });
      return;
    }
    const name = await this._prompt('Save to Spotify', 'New Spotify playlist name', this.pl.name || 'SpotiAmp playlist');
    if (!name) return;
    try {
      const r = await this.api.createPlaylist(name, this.pl.tracks.map((t) => t.uri));
      toast(`Saved "${r.name}" (${this.pl.tracks.length} tracks) to your Spotify library`);
    } catch (e) {
      if (e.status === 403) toast('Spotify refused to create the playlist (missing permission - try Log out and Connect again).', { error: true });
      else this._err(e);
    }
  }

  // ================================================================ queue & fade
  async enqueueSelected() {
    const sel = [...this.pl.sel].sort((a, b) => a - b);
    if (!sel.length) { toast('Select tracks in the playlist first'); return; }
    for (const i of sel) await this.player.enqueue(this.pl.tracks[i]);
    this.marquee.flash(`QUEUED: ${sel.length} TRACK${sel.length > 1 ? 'S' : ''}`);
    toast(`Queued ${sel.length} track${sel.length > 1 ? 's' : ''} to play next`);
  }

  async fadeStop() {
    const p = this.player;
    if (p.state.status !== 'playing' || this._fading) return p.stop();
    this._fading = true;
    const v0 = p.state.volume;
    const steps = 15;
    try {
      for (let i = 1; i <= steps; i++) {
        await p.setVolume(v0 * (1 - i / steps));
        await new Promise((r) => setTimeout(r, this.prefs.fadeMs / steps));
      }
      await p.stop();
    } finally {
      await p.setVolume(v0);
      this._fading = false;
    }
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
        <dt><kbd>Shift+V</kbd></dt><dd>Fade out and stop</dd>
        <dt><kbd>Ctrl+Z</kbd> / <kbd>Ctrl+B</kbd></dt><dd>First / last track in playlist</dd>
        <dt><kbd>Q</kbd></dt><dd>Queue selected tracks to play next</dd>
        <dt><kbd>Ctrl+T</kbd></dt><dd>Toggle elapsed / remaining time</dd>
        <dt><kbd>Ctrl+P</kbd></dt><dd>Preferences (skins, visualization, fade)</dd>
        <dt><kbd>Ctrl+S</kbd> / <kbd>Ctrl+O</kbd></dt><dd>Save playlist / open a Spotify link</dd>
        <dt>Numpad <kbd>4</kbd> <kbd>5</kbd> <kbd>6</kbd> <kbd>8</kbd> <kbd>2</kbd></dt><dd>Previous / play / next / stop / pause</dd>
        <dt>Mouse wheel</dt><dd>Volume (over the main window)</dd>
        <dt>Playlist</dt><dd>Double-click / Enter plays · Del removes · drag or Alt+↑/↓ to reorder · Shift/Ctrl-click to multi-select · right-click for menu</dd>
        <dt>Windows</dt><dd>Drag title bars (docked windows move together; Shift-drag to undock) · double-click title for windowshade · drag the song title to scroll it · right-click the visualizer for its options · click the EQ display for Live EQ</dd>
      </dl>`,
    });
  }

  about() {
    openDialog({
      title: 'About SpotiAmp',
      body: `<h2>SpotiAmp ${VERSION}</h2>
        <p>A retro desktop-player-style front end for Spotify, built as a static web app.</p>
        <p class="muted">Mode: ${this.mode === 'spotify' ? `Spotify (${esc(this.player?.state.device || '')})` : 'Demo (generated audio)'}<br>
        Spotify audio is DRM-protected: the equalizer and balance process it only with <b>Live EQ</b> on (desktop Chrome/Edge); otherwise they shape the visualizer. In demo mode they always process real audio.</p>
        <p class="muted">Not affiliated with or endorsed by Spotify. Spotify is a trademark of Spotify AB.</p>`,
    });
  }
}

const app = new App();
window.spotiamp = app; // handy for debugging / tests
app.start();
