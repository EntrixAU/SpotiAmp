// LCD rendering helpers: crisp pixel canvases, 7-segment time, scrolling marquee.
import { drawText, layout, GLYPH_H } from './font.js';

export const S = 4; // internal canvas resolution multiplier

export const COLORS = {
  lit: '#1ed760',
  dim: '#04160a',
  bg: '#000000',
  red: '#ff3b30',
  peak: '#c8ffd8',
  mid: '#e3e34a',
  hot: '#ff5a36',
  grid: '#0b3d1e',
};

/** Re-read LCD colours from the active skin's CSS variables. */
export function applySkinColors(root = document.documentElement) {
  const cs = getComputedStyle(root);
  const v = (name, fb) => (cs.getPropertyValue(name).trim() || fb);
  COLORS.lit = v('--lit', '#1ed760');
  COLORS.dim = v('--lcd-dim', '#04160a');
  COLORS.bg = v('--lcd', '#000000');
  COLORS.peak = v('--lcd-peak', '#c8ffd8');
  COLORS.mid = v('--lcd-mid', '#e3e34a');
  COLORS.hot = v('--lcd-hot', '#ff5a36');
  COLORS.grid = v('--lcd-grid', '#0b3d1e');
}

/** Size a canvas to logical w x h with S device pixels per logical pixel. */
export function setupCanvas(canvas, w, h) {
  canvas.width = w * S;
  canvas.height = h * S;
  canvas.style.width = w + 'px';
  canvas.style.height = h + 'px';
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  return ctx;
}

// ---- 7-segment digits (9 x 13 logical px) ---------------------------------
const SEG = {
  '0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc',
  '5': 'afgcd', '6': 'afgedc', '7': 'abc', '8': 'abcdefg', '9': 'abcdfg', '-': 'g', ' ': '',
};

function drawSegments(ctx, ch, x, y, lit, dim) {
  const on = SEG[ch] ?? '';
  const seg = (name, rx, ry, rw, rh) => {
    ctx.fillStyle = on.includes(name) ? lit : dim;
    ctx.fillRect((x + rx) * S, (y + ry) * S, rw * S, rh * S);
  };
  seg('a', 1, 0, 7, 1);
  seg('b', 8, 1, 1, 5);
  seg('c', 8, 7, 1, 5);
  seg('d', 1, 12, 7, 1);
  seg('e', 0, 7, 1, 5);
  seg('f', 0, 1, 1, 5);
  seg('g', 1, 6, 7, 1);
}

export function formatTime(ms, negative = false) {
  const total = Math.max(0, Math.floor((ms || 0) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return { neg: negative, mm: String(Math.min(m, 99)).padStart(2, '0'), ss: String(s).padStart(2, '0') };
}

export function formatClock(ms) {
  const total = Math.max(0, Math.floor((ms || 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/** Big time readout: "-MM:SS" in 63 x 13 logical px. */
export function drawTime(ctx, { neg, mm, ss }, visible = true) {
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  const lit = visible ? COLORS.lit : COLORS.dim;
  // minus sign
  ctx.fillStyle = neg && visible ? COLORS.lit : COLORS.dim;
  ctx.fillRect(1 * S, 6 * S, 5 * S, 1 * S);
  drawSegments(ctx, mm[0], 8, 0, lit, COLORS.dim);
  drawSegments(ctx, mm[1], 20, 0, lit, COLORS.dim);
  ctx.fillStyle = lit;
  ctx.fillRect(31 * S, 3 * S, 2 * S, 2 * S);
  ctx.fillRect(31 * S, 8 * S, 2 * S, 2 * S);
  drawSegments(ctx, ss[0], 36, 0, lit, COLORS.dim);
  drawSegments(ctx, ss[1], 48, 0, lit, COLORS.dim);
}

/** Play-state indicator (9 x 9 logical px). state: 'playing' | 'paused' | 'stopped' */
export function drawStatus(ctx, state, buffering = false) {
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.fillStyle = buffering ? COLORS.red : COLORS.lit;
  if (state === 'playing') {
    for (let i = 0; i < 4; i++) ctx.fillRect((2 + i) * S, (1 + i) * S, S, (7 - 2 * i) * S);
    ctx.fillStyle = COLORS.lit;
    ctx.fillRect(0, 1 * S, S, 7 * S);
  } else if (state === 'paused') {
    ctx.fillStyle = COLORS.peak;
    ctx.fillRect(2 * S, 1 * S, 2 * S, 7 * S);
    ctx.fillRect(5 * S, 1 * S, 2 * S, 7 * S);
  } else {
    ctx.fillStyle = COLORS.red;
    ctx.fillRect(1 * S, 1 * S, 7 * S, 7 * S);
  }
}

/** Static small LCD text field (e.g. "320" kbps). */
export function drawSmallText(ctx, text, align = 'left') {
  const w = ctx.canvas.width / S;
  const h = ctx.canvas.height / S;
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.fillStyle = COLORS.lit;
  const tw = layout(text).width - 1;
  const x = align === 'right' ? w - tw - 1 : align === 'center' ? Math.floor((w - tw) / 2) : 1;
  drawText(ctx, text, x, Math.floor((h - GLYPH_H) / 2), S);
}

/** Scrolling song-title marquee, Winamp style "1. ARTIST - TITLE (3:45) *** " */
export class Marquee {
  constructor(canvas, w, h) {
    this.ctx = setupCanvas(canvas, w, h);
    this.w = w; this.h = h;
    this.text = '';
    this.override = null; // temporary text e.g. "VOLUME: 50%"
    this.offset = 0;
    this.scroll = true;
    this.lastStep = 0;
    this.holdUntil = 0;
  }
  /** Manual scrolling (dragging the title). */
  nudge(dx) {
    this.offset -= dx;
    this.holdUntil = performance.now() + 1500;
  }
  setText(text) {
    if (text === this.text) return;
    this.text = text;
    this.offset = 0;
  }
  flash(text, ms = 1200) {
    this.override = text;
    clearTimeout(this._t);
    this._t = setTimeout(() => { this.override = null; }, ms);
  }
  tick(now) {
    const ctx = this.ctx;
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.fillStyle = COLORS.lit;
    const y = Math.floor((this.h - GLYPH_H) / 2);
    if (this.override) { drawText(ctx, this.override, 2, y, S); return; }
    const full = layout(this.text).width;
    if (full <= this.w - 2 || (!this.scroll && now > this.holdUntil)) {
      this.offset = 0;
      drawText(ctx, this.text, 2, y, S);
      return;
    }
    const sep = '  ***  ';
    const loop = this.text + sep;
    const loopW = layout(loop).width;
    if (now > this.holdUntil && now - this.lastStep > 90) { this.offset += 1; this.lastStep = now; }
    this.offset = ((this.offset % loopW) + loopW) % loopW;
    drawText(ctx, loop + loop, 2 - this.offset, y, S);
  }
}
