// Playlist editor list: virtualised rows, selection, keyboard, custom scrollbar.
import { formatClock } from './lcd.js';

const ROW = 9;

export class PlaylistView {
  constructor({ list, scroll, onPlay, onChange, showNumbers = true }) {
    this.list = list;
    this.scroll = scroll;
    this.thumb = scroll.querySelector('.pl-scroll-thumb');
    this.onPlay = onPlay || (() => {});
    this.onChange = onChange || (() => {});
    this.tracks = [];
    this.name = '';
    this.contextUri = null;
    this.sel = new Set();
    this.cursor = -1;
    this.anchor = -1;
    this.current = -1;
    this.top = 0;
    this._lastTap = { i: -1, t: 0 };
    this.showNumbers = showNumbers !== false;
    this._bind();
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.render()).observe(list);
  }

  get rows() { return Math.max(1, Math.floor(this.list.clientHeight / ROW)); }
  get maxTop() { return Math.max(0, this.tracks.length - this.rows); }

  setTracks(tracks, { name = '', contextUri = null, keepScroll = false } = {}) {
    this.tracks = tracks;
    this.name = name;
    this.contextUri = contextUri;
    this.sel.clear();
    this.cursor = tracks.length ? 0 : -1;
    if (!keepScroll) this.top = 0;
    this.render();
    this.onChange();
  }

  setCurrent(i) {
    if (i === this.current) return;
    this.current = i;
    this.render();
  }

  ensureVisible(i) {
    if (i < 0) return;
    if (i < this.top) this.top = i;
    else if (i >= this.top + this.rows) this.top = i - this.rows + 1;
    this.top = Math.max(0, Math.min(this.top, this.maxTop));
  }

  scrollBy(n) {
    this.top = Math.max(0, Math.min(this.maxTop, this.top + n));
    this.render();
  }

  render() {
    const { tracks, rows } = this;
    this.top = Math.max(0, Math.min(this.top, this.maxTop));
    if (!tracks.length) {
      this.pool = [];
      this.list.innerHTML = `<div class="pl-empty">Playlist is empty.<br><br>Press <b>LIST OPTS</b> or the <b>eject</b> button to open your Spotify playlists, liked songs or search.</div>`;
    } else {
      // Re-use row elements (replacing nodes under the pointer would swallow clicks).
      if (!this.pool?.length || this.pool[0].parentNode !== this.list) { this.list.replaceChildren(); this.pool = []; }
      const count = Math.min(tracks.length - this.top, rows + 1);
      while (this.pool.length < count) {
        const r = document.createElement('div');
        r.setAttribute('role', 'option');
        const a = document.createElement('span'); a.className = 't';
        const d = document.createElement('span'); d.className = 'd';
        r.append(a, d);
        this.list.appendChild(r);
        this.pool.push(r);
      }
      while (this.pool.length > count) this.pool.pop().remove();
      for (let k = 0; k < count; k++) {
        const i = this.top + k;
        const t = tracks[i];
        const r = this.pool[k];
        r.className = 'pl-row' + (this.sel.has(i) ? ' sel' : '') + (i === this.current ? ' cur' : '') + (t.playable === false ? ' unplayable' : '');
        r.dataset.i = i;
        r.setAttribute('aria-selected', String(this.sel.has(i)));
        if (i === this.current) r.setAttribute('aria-current', 'true'); else r.removeAttribute('aria-current');
        r.firstChild.textContent = `${this.showNumbers ? `${i + 1}. ` : ''}${t.artist} - ${t.title}`;
        r.lastChild.textContent = t.durationMs ? formatClock(t.durationMs) : '';
        r.title = `${t.artist} - ${t.title}${t.album ? `\n${t.album}` : ''}`;
      }
    }
    // scrollbar
    const track = this.scroll.clientHeight - this.thumb.offsetHeight;
    this.thumb.style.top = (this.maxTop ? this.top / this.maxTop * track : 0) + 'px';
    this.thumb.style.display = this.maxTop ? '' : 'none';
  }

  totals() {
    let all = 0, sel = 0;
    this.tracks.forEach((t, i) => { all += t.durationMs || 0; if (this.sel.has(i)) sel += t.durationMs || 0; });
    return { all, sel };
  }

  // -------------------------------------------------------------- editing
  removeSelected() {
    if (!this.sel.size) return;
    this.tracks = this.tracks.filter((_, i) => !this.sel.has(i));
    this.sel.clear();
    this.cursor = Math.min(this.cursor, this.tracks.length - 1);
    this.contextUri = null;
    this.render(); this.onChange();
  }
  crop() {
    if (!this.sel.size) return;
    this.tracks = this.tracks.filter((_, i) => this.sel.has(i));
    this.sel.clear();
    this.contextUri = null;
    this.render(); this.onChange();
  }
  clear() { this.setTracks([], { name: '' }); }
  append(tracks) {
    this.tracks = this.tracks.concat(tracks);
    this.contextUri = null;
    this.render(); this.onChange();
  }
  selectAll() { this.tracks.forEach((_, i) => this.sel.add(i)); this.render(); this.onChange(); }
  selectNone() { this.sel.clear(); this.render(); this.onChange(); }
  invert() {
    const n = new Set();
    this.tracks.forEach((_, i) => { if (!this.sel.has(i)) n.add(i); });
    this.sel = n; this.render(); this.onChange();
  }
  sortBy(key) {
    const cmp = (a, b) => String(a[key]).localeCompare(String(b[key]), undefined, { sensitivity: 'base' });
    this.tracks = [...this.tracks].sort((a, b) => cmp(a, b) || String(a.title).localeCompare(String(b.title)));
    this.sel.clear(); this.contextUri = null; this.render(); this.onChange();
  }
  reverse() { this.tracks = [...this.tracks].reverse(); this.sel.clear(); this.contextUri = null; this.render(); this.onChange(); }
  randomize() {
    const a = [...this.tracks];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    this.tracks = a; this.sel.clear(); this.contextUri = null; this.render(); this.onChange();
  }

  /** Move the selected rows by `delta` positions (keeps their order). */
  moveSelection(delta) {
    if (!this.sel.size || !delta) return false;
    const idx = [...this.sel].sort((a, b) => a - b);
    if (idx[0] + delta < 0 || idx[idx.length - 1] + delta >= this.tracks.length) return false;
    const moving = idx.map((i) => this.tracks[i]);
    const rest = this.tracks.filter((_, i) => !this.sel.has(i));
    const insertAt = idx[0] + delta;
    rest.splice(insertAt, 0, ...moving);
    this.tracks = rest;
    this.sel = new Set(moving.map((_, k) => insertAt + k));
    this.cursor = Math.max(0, Math.min(this.tracks.length - 1, this.cursor + delta));
    this.anchor = this.cursor;
    this.contextUri = null; // order no longer matches the Spotify playlist/album
    this.ensureVisible(this.cursor);
    this.render(); this.onChange();
    return true;
  }

  selectOnly(i) {
    this.sel = new Set([i]);
    this.cursor = this.anchor = i;
    this.ensureVisible(i);
    this.render(); this.onChange();
  }

  // -------------------------------------------------------------- events
  /** Row index under the pointer (by coordinates: rows are re-rendered on click). */
  _rowFromEvent(e) {
    const rect = this.list.getBoundingClientRect();
    const scale = rect.height / (this.list.clientHeight || 1) || 1;
    const i = this.top + Math.floor((e.clientY - rect.top) / scale / ROW);
    return i >= 0 && i < this.tracks.length && e.clientY >= rect.top ? i : -1;
  }

  /**
   * Touch: swipe scrolls (with momentum), tap selects, double-tap plays.
   * Long-press (context menu) is handled globally by ui/touch.js.
   */
  _touch(e) {
    const L = this.list;
    cancelAnimationFrame(this._fling);
    const scale = L.getBoundingClientRect().height / (L.clientHeight || 1) || 1;
    const sy = e.clientY;
    const t0 = this.top;
    let moved = false;
    let pos = t0;
    let samples = [{ y: e.clientY, t: performance.now() }];
    const move = (ev) => {
      if (!moved && Math.abs(ev.clientY - sy) < 8) return;
      moved = true;
      pos = Math.max(0, Math.min(this.maxTop, t0 - (ev.clientY - sy) / scale / ROW));
      const top = Math.round(pos);
      if (top !== this.top) { this.top = top; this.render(); }
      samples.push({ y: ev.clientY, t: performance.now() });
      if (samples.length > 6) samples = samples.slice(-6);
    };
    const up = (ev) => {
      L.removeEventListener('pointermove', move);
      L.removeEventListener('pointerup', up);
      L.removeEventListener('pointercancel', up);
      if (ev.type !== 'pointerup') return;
      if (moved) {
        // momentum: rows per ms from the last few samples
        const a = samples[0];
        const b = samples[samples.length - 1];
        let v = b.t > a.t && performance.now() - b.t < 80 ? -(b.y - a.y) / scale / ROW / (b.t - a.t) : 0;
        let last = performance.now();
        const step = (now) => {
          const dt = now - last;
          last = now;
          pos = Math.max(0, Math.min(this.maxTop, pos + v * dt));
          v *= Math.pow(0.996, dt);
          const top = Math.round(pos);
          if (top !== this.top) { this.top = top; this.render(); }
          if (Math.abs(v) > 0.002 && pos > 0 && pos < this.maxTop) this._fling = requestAnimationFrame(step);
        };
        if (Math.abs(v) > 0.01) this._fling = requestAnimationFrame(step);
        return;
      }
      const i = this._rowFromEvent(ev);
      if (i < 0) return;
      const now = performance.now();
      if (this._lastTap.i === i && now - this._lastTap.t < 400) {
        this._lastTap = { i: -1, t: 0 };
        this.onPlay(i);
        return;
      }
      this._lastTap = { i, t: now };
      this.sel = new Set([i]);
      this.anchor = i;
      this.cursor = i;
      this.render(); this.onChange();
    };
    L.addEventListener('pointermove', move);
    L.addEventListener('pointerup', up);
    L.addEventListener('pointercancel', up);
  }

  _bind() {
    const L = this.list;
    L.addEventListener('wheel', (e) => { e.preventDefault(); this.scrollBy(Math.sign(e.deltaY) * 3); }, { passive: false });
    L.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') { this._touch(e); return; }
      L.focus({ preventScroll: true });
      const i = this._rowFromEvent(e);
      if (i < 0) return;
      if (e.shiftKey && this.anchor >= 0) {
        this.sel = new Set();
        for (let k = Math.min(this.anchor, i); k <= Math.max(this.anchor, i); k++) this.sel.add(k);
      } else if (e.ctrlKey || e.metaKey) {
        if (this.sel.has(i)) this.sel.delete(i); else this.sel.add(i);
        this.anchor = i;
      } else if (!this.sel.has(i) || this.sel.size > 1) {
        this.sel = new Set([i]);
        this.anchor = i;
      }
      this.cursor = i;
      this.render(); this.onChange();
      // mouse: drag selected rows to reorder (like the classic playlist editor)
      if (!e.shiftKey && !e.ctrlKey && !e.metaKey && e.button === 0) {
        let last = i;
        L.setPointerCapture?.(e.pointerId);
        const move = (ev) => {
          const j = Math.max(0, Math.min(this.tracks.length - 1, this._rowFromEvent(ev) < 0 ? (ev.clientY < L.getBoundingClientRect().top ? this.top - 1 : this.top + this.rows) : this._rowFromEvent(ev)));
          if (j !== last && this.moveSelection(j - last)) last = j;
        };
        const up = () => { L.removeEventListener('pointermove', move); L.removeEventListener('pointerup', up); L.removeEventListener('pointercancel', up); };
        L.addEventListener('pointermove', move);
        L.addEventListener('pointerup', up);
        L.addEventListener('pointercancel', up);
      }
    });
    L.addEventListener('dblclick', (e) => {
      const i = this._rowFromEvent(e);
      if (i >= 0) this.onPlay(i);
    });
    L.addEventListener('keydown', (e) => {
      const n = this.tracks.length;
      if (!n) return;
      let c = this.cursor < 0 ? 0 : this.cursor;
      const k = e.key;
      if (e.altKey && (k === 'ArrowDown' || k === 'ArrowUp')) { e.preventDefault(); e.stopPropagation(); this.moveSelection(k === 'ArrowDown' ? 1 : -1); return; }
      if (k === 'ArrowDown') c = Math.min(n - 1, c + 1);
      else if (k === 'ArrowUp') c = Math.max(0, c - 1);
      else if (k === 'PageDown') c = Math.min(n - 1, c + this.rows);
      else if (k === 'PageUp') c = Math.max(0, c - this.rows);
      else if (k === 'Home') c = 0;
      else if (k === 'End') c = n - 1;
      else if (k === 'Enter') { e.preventDefault(); e.stopPropagation(); this.onPlay(c); return; }
      else if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); e.stopPropagation(); this.removeSelected(); return; }
      else if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'a') { e.preventDefault(); e.stopPropagation(); this.selectAll(); return; }
      else return;
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) {
        if (this.anchor < 0) this.anchor = this.cursor;
        this.sel = new Set();
        for (let q = Math.min(this.anchor, c); q <= Math.max(this.anchor, c); q++) this.sel.add(q);
      } else { this.sel = new Set([c]); this.anchor = c; }
      this.cursor = c;
      this.ensureVisible(c);
      this.render(); this.onChange();
    });
    // scrollbar drag
    this.scroll.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.scroll.setPointerCapture?.(e.pointerId);
      const set = (ev) => {
        const r = this.scroll.getBoundingClientRect();
        const tr = this.thumb.getBoundingClientRect();
        const t = (ev.clientY - r.top - tr.height / 2) / (r.height - tr.height || 1);
        this.top = Math.round(Math.max(0, Math.min(1, t)) * this.maxTop);
        this.render();
      };
      set(e);
      const up = () => { this.scroll.removeEventListener('pointermove', set); this.scroll.removeEventListener('pointerup', up); };
      this.scroll.addEventListener('pointermove', set);
      this.scroll.addEventListener('pointerup', up);
    });
  }
}
