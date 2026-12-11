// 10-band graphic equalizer window.
import { Slider } from './ui/slider.js';
import { setupCanvas, S, COLORS } from './lcd.js';
import { EQ_FREQS } from './players/synth.js';

const LABELS = ['60', '170', '310', '600', '1K', '3K', '6K', '12K', '14K', '16K'];
const KEY = 'spotiamp.eq';

// dB values for 10 bands; original presets in the spirit of the classics.
export const PRESETS = {
  'Flat': [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Classical': [0, 0, 0, 0, 0, 0, -4, -4, -4, -6],
  'Club': [0, 0, 5, 3, 3, 3, 2, 0, 0, 0],
  'Dance': [6, 4, 1, 0, 0, -3, -4, -4, 0, 0],
  'Full Bass': [7, 7, 7, 4, 1, -3, -5, -6, -6, -6],
  'Full Bass & Treble': [5, 4, 0, -4, -3, 1, 5, 7, 8, 8],
  'Full Treble': [-6, -6, -6, -2, 1, 7, 10, 10, 10, 11],
  'Headphones': [3, 7, 3, -2, -1, 1, 3, 6, 8, 9],
  'Large Hall': [6, 6, 3, 3, 0, -3, -3, -3, 0, 0],
  'Live': [-3, 0, 2, 3, 3, 3, 2, 1, 1, 1],
  'Party': [4, 4, 0, 0, 0, 0, 0, 0, 4, 4],
  'Pop': [-1, 3, 4, 5, 3, 0, -1, -1, -1, -1],
  'Reggae': [0, 0, 0, -3, 0, 4, 4, 0, 0, 0],
  'Rock': [5, 3, -3, -5, -2, 2, 5, 6, 6, 6],
  'Soft': [3, 1, 0, -1, 0, 2, 5, 6, 7, 8],
  'Ska': [-1, -3, -3, 0, 2, 3, 5, 6, 6, 6],
  'Soft Rock': [2, 2, 1, 0, -2, -3, -2, 0, 1, 5],
  'Techno': [5, 3, 0, -3, -3, 0, 5, 6, 6, 5],
};

// genre keyword -> preset, used by AUTO
const AUTO_MAP = [
  [/classical|orchestra|baroque|opera/, 'Classical'],
  [/edm|house|techno|trance|electro|dubstep/, 'Techno'],
  [/dance|disco/, 'Dance'],
  [/hip hop|rap|trap|bass|drill/, 'Full Bass'],
  [/reggae|dub/, 'Reggae'],
  [/ska/, 'Ska'],
  [/metal|punk|grunge|rock/, 'Rock'],
  [/pop|k-pop/, 'Pop'],
  [/jazz|soul|blues|lo-?fi|chill|ambient|acoustic|folk/, 'Soft'],
  [/live/, 'Live'],
  [/chip|8-?bit|synth/, 'Full Bass & Treble'],
];

export function presetForGenres(genres = []) {
  const g = genres.join(' ').toLowerCase();
  for (const [re, p] of AUTO_MAP) if (re.test(g)) return p;
  return 'Flat';
}

const toDb = (v) => Math.round((v - 0.5) * 24 * 10) / 10;
const toV = (db) => db / 24 + 0.5;

export class Equalizer {
  constructor({ root, onChange }) {
    this.root = root;
    this.onChange = onChange || (() => {});
    const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; } })();
    this.state = { on: true, auto: false, preamp: 0, bands: new Array(10).fill(0), preset: 'Flat', ...(saved || {}) };
    this.graph = setupCanvas(root.querySelector('#eq-graph'), 113, 19);
    this.btnOn = root.querySelector('#eq-on');
    this.btnAuto = root.querySelector('#eq-auto');
    const fmt = (v) => `${toDb(v) > 0 ? '+' : ''}${toDb(v)} dB`;
    this.pre = new Slider(root.querySelector('#eq-pre'), {
      vertical: true, value: toV(this.state.preamp), keyStep: 1 / 24, label: fmt,
      onInput: (v) => { this.state.preamp = toDb(v); this._changed(); },
    });
    const bandsEl = root.querySelector('#eq-bands');
    this.sliders = LABELS.map((lab, i) => {
      const s = document.createElement('div');
      s.className = 'slider v eqs';
      s.style.left = i * 18 + 'px';
      s.tabIndex = 0;
      s.setAttribute('role', 'slider');
      s.setAttribute('aria-label', `${lab}Hz`);
      s.title = `${lab}Hz`;
      s.innerHTML = '<div class="fill"></div><div class="thumb"></div>';
      bandsEl.appendChild(s);
      const l = document.createElement('span');
      l.className = 'band-label';
      l.style.left = i * 18 + 'px';
      l.textContent = lab;
      bandsEl.appendChild(l);
      return new Slider(s, {
        vertical: true, value: toV(this.state.bands[i]), keyStep: 1 / 24, label: fmt,
        onInput: (v) => { this.state.bands[i] = toDb(v); this.state.preset = 'Custom'; this._changed(); },
      });
    });
    this.btnOn.addEventListener('click', () => { this.state.on = !this.state.on; this._changed(); });
    this.btnAuto.addEventListener('click', () => { this.state.auto = !this.state.auto; this._changed(); });
    this._sync();
  }

  _changed() {
    this._sync();
    try { localStorage.setItem(KEY, JSON.stringify(this.state)); } catch { /* ignore */ }
    this.onChange(this.state);
  }

  _sync() {
    this.btnOn.setAttribute('aria-pressed', String(this.state.on));
    this.btnAuto.setAttribute('aria-pressed', String(this.state.auto));
    this.drawGraph();
  }

  applyPreset(name) {
    const p = PRESETS[name];
    if (!p) return;
    this.state.bands = [...p];
    this.state.preset = name;
    this.sliders.forEach((s, i) => { s.value = toV(p[i]); });
    this._changed();
  }

  reset() {
    this.state.preamp = 0;
    this.pre.value = 0.5;
    this.applyPreset('Flat');
  }

  /** Linear gain multiplier at a frequency (used by the simulated visualizer). */
  gainAt(freq) {
    if (!this.state.on) return 1;
    const lf = Math.log(freq);
    const lfs = EQ_FREQS.map(Math.log);
    let db;
    if (lf <= lfs[0]) db = this.state.bands[0];
    else if (lf >= lfs[9]) db = this.state.bands[9];
    else {
      let i = 0;
      while (lf > lfs[i + 1]) i++;
      const t = (lf - lfs[i]) / (lfs[i + 1] - lfs[i]);
      db = this.state.bands[i] * (1 - t) + this.state.bands[i + 1] * t;
    }
    return Math.pow(10, (db + this.state.preamp) / 40); // softened
  }

  drawGraph() {
    const c = this.graph;
    const w = 113, h = 19;
    c.fillStyle = COLORS.bg;
    c.fillRect(0, 0, w * S, h * S);
    // preamp line
    const py = Math.round((0.5 - this.state.preamp / 24) * (h - 1));
    c.fillStyle = '#0b3d1e';
    c.fillRect(0, py * S, w * S, S);
    // smooth curve (Catmull-Rom through band points)
    const pts = this.state.bands.map((db, i) => [i / 9 * (w - 1), (0.5 - db / 24) * (h - 1)]);
    let prev = null;
    for (let x = 0; x < w; x++) {
      const p = x / (w - 1) * 9;
      const i = Math.min(8, Math.floor(p));
      const t = p - i;
      const p0 = pts[Math.max(0, i - 1)][1], p1 = pts[i][1], p2 = pts[i + 1][1], p3 = pts[Math.min(9, i + 2)][1];
      const y = Math.round(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t));
      const yy = Math.max(0, Math.min(h - 1, y));
      const a = prev ?? yy;
      for (let k = Math.min(a, yy); k <= Math.max(a, yy); k++) {
        c.fillStyle = !this.state.on ? '#2a4a35' : k < 5 ? '#ff5a36' : k < 8 ? '#e3e34a' : '#1ed760';
        c.fillRect(x * S, k * S, S, S);
      }
      prev = yy;
    }
  }
}
