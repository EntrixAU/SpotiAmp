// Window management: dragging with edge snapping, docked-group moves (drag the
// main window and docked windows follow), windowshade, z-order, persistence and
// automatic zoom ("double size") that fits the viewport.
const KEY = 'spotiamp.layout.v1';
const SNAP = 8;
const W = 275;
const MAIN_H = 116;
const EQ_H = 116;
const PL_MIN = 116;

export class WindowManager {
  constructor({ main, eq, pl }, { onLayout } = {}) {
    this.wins = { main, eq, pl };
    this.onLayout = onLayout || (() => {});
    this.z = 10;
    this.zoomMode = 'auto'; // 'auto' | number
    this.zoom = 2;
    this.pinned = false;
    const saved = this._load();
    if (saved) {
      this.zoomMode = saved.zoomMode ?? 'auto';
      this.saved = saved;
    }
    this._applyZoom();
    if (saved?.pos) this._restore(saved); else this.defaultLayout();
    this._phoneCheck();
    this._bind();
    const onResize = () => {
      if (this._phoneCheck()) return;
      if (this.zoomMode === 'auto') {
        const before = this.zoom;
        this._applyZoom();
        if (Math.abs(before - this.zoom) > 0.001 && !this.userMoved) this.defaultLayout();
      }
      this.clampAll();
    };
    addEventListener('resize', onResize);
    addEventListener('orientationchange', () => setTimeout(onResize, 250));
    // iOS reports the final size after the toolbar animation only via visualViewport
    globalThis.visualViewport?.addEventListener('resize', () => { if (this.phone) this._phoneCheck(); });
  }

  // --------------------------------------------------------------- phone layout
  /** Safe-area insets (notch, home indicator) in CSS px. */
  _insets() {
    let probe = document.getElementById('safe-probe');
    if (!probe) {
      probe = document.createElement('div');
      probe.id = 'safe-probe';
      probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
      document.body.appendChild(probe);
    }
    const cs = getComputedStyle(probe);
    return { t: parseFloat(cs.paddingTop) || 0, r: parseFloat(cs.paddingRight) || 0, b: parseFloat(cs.paddingBottom) || 0, l: parseFloat(cs.paddingLeft) || 0 };
  }

  /** Portrait phone (or any narrow, tall window) with automatic sizing. */
  _wantsPhone() {
    return this.zoomMode === 'auto' && innerWidth <= 640 && innerHeight >= innerWidth * 1.15;
  }

  /**
   * Phone mode: the windows are locked in one column that is exactly as wide as
   * the screen; the playlist takes all the height that is left. Returns true if
   * phone mode handled the layout.
   */
  _phoneCheck() {
    const want = this._wantsPhone();
    if (want !== !!this.phone) {
      this.phone = want;
      document.documentElement.classList.toggle('phone', want);
      if (!want) { this._applyZoom(); this.defaultLayout(); return true; }
    }
    if (want) this.layoutPhone();
    return want;
  }

  layoutPhone() {
    const ins = this._insets();
    const vw = innerWidth - ins.l - ins.r;
    const vh = innerHeight - ins.t - ins.b;
    // fill the width, unless the screen is too short for main + EQ + a usable playlist
    const z = Math.max(0.5, Math.min(vw / W, vh / (MAIN_H + EQ_H + PL_MIN)));
    this.zoom = z;
    this.layoutKind = 'stacked';
    document.documentElement.style.setProperty('--zoom', String(z));
    const x = (ins.l + (vw - W * z) / 2) / z;
    let y = ins.t / z;
    const bottom = (ins.t + vh) / z;
    for (const name of ['main', 'eq', 'pl']) {
      const w = this.wins[name];
      if (w.hidden) continue;
      this.move(name, x, y);
      if (name === 'pl' && !w.classList.contains('shaded')) w.style.height = Math.max(PL_MIN, Math.floor(bottom - y)) + 'px';
      y += this.rect(name).h;
    }
    this.onLayout();
  }

  // --------------------------------------------------------------- geometry
  rect(name) {
    const w = this.wins[name];
    return { x: w.offsetLeft, y: w.offsetTop, w: w.offsetWidth, h: w.offsetHeight };
  }
  move(name, x, y) {
    const w = this.wins[name];
    w.style.left = Math.round(x) + 'px';
    w.style.top = Math.round(y) + 'px';
  }
  visible(name) { return !this.wins[name].hidden; }
  viewport() { return { w: innerWidth / this.zoom, h: innerHeight / this.zoom }; }

  _fitZoom() {
    const vw = innerWidth - 16;
    const vh = innerHeight - 16;
    const stacked = Math.min(vw / W, vh / (MAIN_H + EQ_H + 232));
    const side = Math.min(vw / (2 * W), vh / 232);
    const z = Math.max(stacked, side);
    this.layoutKind = side >= stacked ? 'side' : 'stacked';
    // Phones: stacked layout with a playlist that fills the remaining height.
    return Math.max(0.75, Math.min(3, Math.floor(Math.min(z, z >= 2 ? 2 : z) * 20) / 20));
  }

  _applyZoom() {
    let z = this.zoomMode === 'auto' ? this._fitZoom() : Number(this.zoomMode) || 2;
    if (this.zoomMode !== 'auto') this._fitZoom(); // still compute layoutKind
    this.zoom = z;
    document.documentElement.style.setProperty('--zoom', String(z));
  }

  setZoom(mode) {
    this.zoomMode = mode;
    if (this._phoneCheck()) { this.save(); return; }
    this._applyZoom();
    this.userMoved = false;
    this.defaultLayout();
    this.save();
  }

  defaultLayout() {
    if (this.phone) { this.layoutPhone(); return; }
    const { w: vw, h: vh } = this.viewport();
    const m = this.wins;
    if (this.layoutKind === 'side' && vw >= 2 * W + 4) {
      const totalW = 2 * W;
      const x0 = Math.max(4, Math.floor((vw - totalW) / 2));
      const y0 = Math.max(4, Math.floor((vh - 232) / 2));
      this.move('main', x0, y0);
      this.move('eq', x0, y0 + MAIN_H);
      this.move('pl', x0 + W, y0);
      m.pl.style.height = '232px';
    } else {
      const x0 = Math.max(0, Math.floor((vw - W) / 2));
      const avail = vh - MAIN_H - EQ_H - 8;
      const plH = Math.max(PL_MIN, Math.min(420, Math.floor(avail)));
      const total = MAIN_H + EQ_H + plH;
      const y0 = Math.max(4, Math.floor((vh - total) / 2));
      this.move('main', x0, y0);
      this.move('eq', x0, y0 + MAIN_H);
      this.move('pl', x0, y0 + MAIN_H + EQ_H);
      m.pl.style.height = plH + 'px';
    }
    this.onLayout();
  }

  clampAll() {
    if (this.phone) return;
    const { w: vw, h: vh } = this.viewport();
    for (const name of Object.keys(this.wins)) {
      const r = this.rect(name);
      const x = Math.max(-r.w + 40, Math.min(r.x, vw - 40));
      const y = Math.max(0, Math.min(r.y, vh - 14));
      if (x !== r.x || y !== r.y) this.move(name, x, y);
    }
  }

  // --------------------------------------------------------------- docking
  _touching(a, b) {
    const vOverlap = a.y < b.y + b.h && b.y < a.y + a.h;
    const hOverlap = a.x < b.x + b.w && b.x < a.x + a.w;
    return (hOverlap && (Math.abs(a.y + a.h - b.y) <= 1 || Math.abs(b.y + b.h - a.y) <= 1))
      || (vOverlap && (Math.abs(a.x + a.w - b.x) <= 1 || Math.abs(b.x + b.w - a.x) <= 1));
  }

  dockedGroup(start) {
    const names = Object.keys(this.wins).filter((n) => this.visible(n));
    const group = new Set([start]);
    const queue = [start];
    while (queue.length) {
      const cur = queue.shift();
      for (const n of names) {
        if (group.has(n)) continue;
        if (this._touching(this.rect(cur), this.rect(n))) { group.add(n); queue.push(n); }
      }
    }
    return [...group];
  }

  /** Windows stacked directly below `name` (chain), used when its height changes. */
  _below(name) {
    const out = [];
    let cur = this.rect(name);
    const names = Object.keys(this.wins).filter((n) => n !== name && this.visible(n));
    let found = true;
    const seen = new Set([name]);
    while (found) {
      found = false;
      for (const n of names) {
        if (seen.has(n)) continue;
        const r = this.rect(n);
        if (Math.abs(cur.y + cur.h - r.y) <= 1 && r.x < cur.x + cur.w && cur.x < r.x + r.w) {
          out.push(n); seen.add(n); cur = r; found = true; break;
        }
      }
    }
    return out;
  }

  /** Change a window's height and pull/push windows docked under it. */
  changeHeight(name, fn) {
    const below = this._below(name);
    const before = this.rect(name).h;
    fn();
    const delta = this.rect(name).h - before;
    if (delta) for (const n of below) { const r = this.rect(n); this.move(n, r.x, r.y + delta); }
  }

  // --------------------------------------------------------------- events
  focus(name) {
    for (const [n, w] of Object.entries(this.wins)) w.classList.toggle('focused', n === name);
    this.wins[name].style.zIndex = String(++this.z);
  }

  _bind() {
    for (const [name, win] of Object.entries(this.wins)) {
      win.addEventListener('pointerdown', () => this.focus(name), true);
      const bar = win.querySelector('[data-drag]');
      bar.addEventListener('pointerdown', (e) => this._dragStart(e, name));
      bar.addEventListener('dblclick', (e) => {
        if (e.target.closest('button') || this._tapShaded) return;
        this.toggleShade(name);
      });
      // touch: own double-tap detection (dblclick is unreliable on phones)
      let lastTap = 0;
      bar.addEventListener('pointerup', (e) => {
        if (e.pointerType !== 'touch' || e.target.closest('button')) return;
        const now = performance.now();
        if (now - lastTap < 350) {
          lastTap = 0;
          this._tapShaded = true;
          setTimeout(() => { this._tapShaded = false; }, 500);
          this.toggleShade(name);
        } else lastTap = now;
      });
    }
  }

  toggleShade(name, force) {
    const w = this.wins[name];
    this.changeHeight(name, () => w.classList.toggle('shaded', force));
    this.save();
    if (this.phone) this.layoutPhone(); else this.onLayout();
  }

  _dragStart(e, name) {
    if (this.phone || e.button > 0 || e.target.closest('button')) return;
    e.preventDefault();
    const bar = e.currentTarget;
    bar.setPointerCapture?.(e.pointerId);
    const group = name === 'main' && !e.shiftKey ? this.dockedGroup('main') : [name];
    const starts = Object.fromEntries(group.map((n) => [n, this.rect(n)]));
    const sx = e.clientX;
    const sy = e.clientY;
    const others = Object.keys(this.wins).filter((n) => !group.includes(n) && this.visible(n));
    const move = (ev) => {
      let dx = (ev.clientX - sx) / this.zoom;
      let dy = (ev.clientY - sy) / this.zoom;
      // snap the dragged window against others and the viewport
      const r = starts[name];
      const nx = r.x + dx;
      const ny = r.y + dy;
      const { w: vw, h: vh } = this.viewport();
      const xs = [0, vw];
      const ys = [0, vh];
      for (const o of others) { const q = this.rect(o); xs.push(q.x, q.x + q.w); ys.push(q.y, q.y + q.h); }
      let best = SNAP + 1;
      for (const x of xs) for (const edge of [nx, nx + r.w]) { const d = x - edge; if (Math.abs(d) < Math.abs(best)) best = d; }
      if (Math.abs(best) <= SNAP) dx += best;
      best = SNAP + 1;
      for (const y of ys) for (const edge of [ny, ny + r.h]) { const d = y - edge; if (Math.abs(d) < Math.abs(best)) best = d; }
      if (Math.abs(best) <= SNAP) dy += best;
      for (const n of group) this.move(n, starts[n].x + dx, starts[n].y + dy);
    };
    const up = () => {
      bar.removeEventListener('pointermove', move);
      bar.removeEventListener('pointerup', up);
      bar.removeEventListener('pointercancel', up);
      this.userMoved = true;
      this.clampAll();
      this.save();
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', up);
    bar.addEventListener('pointercancel', up);
  }

  /** Bottom-right grip on the playlist: resize in 9px steps (one row). */
  bindResize(grip, name, minH, onResize) {
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      grip.setPointerCapture?.(e.pointerId);
      const sy = e.clientY;
      const h0 = this.rect(name).h;
      const move = (ev) => {
        const dh = Math.round(((ev.clientY - sy) / this.zoom) / 9) * 9;
        this.wins[name].style.height = Math.max(minH, h0 + dh) + 'px';
        onResize?.();
      };
      const up = () => {
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        this.save();
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
    });
  }

  setVisible(name, on) {
    this.wins[name].hidden = !on;
    this.save();
    if (this.phone) this.layoutPhone(); else this.onLayout();
  }

  // --------------------------------------------------------------- persistence
  _load() {
    try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
  }
  _restore(s) {
    for (const [n, p] of Object.entries(s.pos || {})) if (this.wins[n]) this.move(n, p.x, p.y);
    if (s.plH) this.wins.pl.style.height = s.plH + 'px';
    for (const n of s.hidden || []) if (this.wins[n]) this.wins[n].hidden = true;
    for (const n of s.shaded || []) if (this.wins[n]) this.wins[n].classList.add('shaded');
    this.userMoved = !!s.userMoved;
    this.clampAll();
  }
  save() {
    const pos = {};
    for (const n of Object.keys(this.wins)) { const r = this.rect(n); pos[n] = { x: r.x, y: r.y }; }
    const data = {
      zoomMode: this.zoomMode,
      pos,
      plH: this.wins.pl.classList.contains('shaded') ? this.saved?.plH : this.rect('pl').h,
      hidden: Object.keys(this.wins).filter((n) => this.wins[n].hidden),
      shaded: Object.keys(this.wins).filter((n) => this.wins[n].classList.contains('shaded')),
      userMoved: !!this.userMoved,
    };
    this.saved = data;
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* quota */ }
  }
  reset() {
    localStorage.removeItem(KEY);
    for (const w of Object.values(this.wins)) { w.hidden = false; w.classList.remove('shaded'); }
    this.zoomMode = 'auto';
    this.userMoved = false;
    if (this._phoneCheck()) { this.save(); return; }
    this._applyZoom();
    this.defaultLayout();
    this.save();
  }
}
