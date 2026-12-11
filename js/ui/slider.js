// Pixel-skin slider (horizontal or vertical) with pointer, wheel and keyboard support.
// Values are always 0..1. Vertical sliders: 1 = top.
export class Slider {
  constructor(el, { vertical = false, value = 0, fill = 'left', keyStep = 0.05, onInput, onChange, label } = {}) {
    this.el = el;
    this.vertical = vertical;
    this.fillMode = fill;
    this.keyStep = keyStep;
    this.onInput = onInput || (() => {});
    this.onChange = onChange || (() => {});
    this.label = label || ((v) => `${Math.round(v * 100)}%`);
    this.thumb = el.querySelector('.thumb');
    this.fill = el.querySelector('.fill');
    this.dragging = false;
    this.disabled = false;
    this._v = value;
    el.setAttribute('aria-valuemin', '0');
    el.setAttribute('aria-valuemax', '100');
    if (vertical) el.setAttribute('aria-orientation', 'vertical');
    el.addEventListener('pointerdown', (e) => this._down(e));
    el.addEventListener('keydown', (e) => this._key(e));
    el.addEventListener('wheel', (e) => {
      if (this.disabled) return;
      e.preventDefault();
      const d = (e.deltaY < 0 ? 1 : -1) * this.keyStep;
      this._set(this._v + d, true, true);
    }, { passive: false });
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.render()).observe(el);
    this.render();
  }

  get value() { return this._v; }
  set value(v) {
    if (this.dragging) return; // don't fight the user
    this._v = Math.max(0, Math.min(1, v));
    this.render();
  }

  setDisabled(d) { this.disabled = d; this.el.classList.toggle('disabled', d); }

  _set(v, input = true, change = false) {
    this._v = Math.max(0, Math.min(1, v));
    this.render();
    if (input) this.onInput(this._v);
    if (change) this.onChange(this._v);
  }

  _fromPointer(e) {
    const r = this.el.getBoundingClientRect();
    const tr = this.thumb.getBoundingClientRect();
    if (this.vertical) {
      const span = r.height - tr.height;
      return 1 - (e.clientY - r.top - tr.height / 2) / (span || 1);
    }
    const span = r.width - tr.width;
    return (e.clientX - r.left - tr.width / 2) / (span || 1);
  }

  _down(e) {
    if (this.disabled || e.button > 0) return;
    e.preventDefault();
    e.stopPropagation();
    this.el.focus({ preventScroll: true });
    this.dragging = true;
    this.el.classList.add('dragging');
    this.el.setPointerCapture?.(e.pointerId);
    this._set(this._fromPointer(e));
    const move = (ev) => this._set(this._fromPointer(ev));
    const up = (ev) => {
      this.el.removeEventListener('pointermove', move);
      this.el.removeEventListener('pointerup', up);
      this.el.removeEventListener('pointercancel', up);
      this.dragging = false;
      this.el.classList.remove('dragging');
      if (ev.type === 'pointerup') this._set(this._fromPointer(ev), false);
      this.onChange(this._v);
    };
    this.el.addEventListener('pointermove', move);
    this.el.addEventListener('pointerup', up);
    this.el.addEventListener('pointercancel', up);
  }

  _key(e) {
    if (this.disabled) return;
    const k = e.key;
    let v = null;
    const inc = this.vertical ? ['ArrowUp', 'ArrowRight'] : ['ArrowRight', 'ArrowUp'];
    const dec = this.vertical ? ['ArrowDown', 'ArrowLeft'] : ['ArrowLeft', 'ArrowDown'];
    if (inc.includes(k)) v = this._v + this.keyStep;
    else if (dec.includes(k)) v = this._v - this.keyStep;
    else if (k === 'PageUp') v = this._v + this.keyStep * 4;
    else if (k === 'PageDown') v = this._v - this.keyStep * 4;
    else if (k === 'Home') v = 0;
    else if (k === 'End') v = 1;
    if (v === null) return;
    e.preventDefault();
    e.stopPropagation();
    this._set(v, true, true);
  }

  render() {
    const v = this._v;
    const el = this.el;
    el.setAttribute('aria-valuenow', String(Math.round(v * 100)));
    el.setAttribute('aria-valuetext', this.label(v));
    if (!this.thumb) return;
    if (this.vertical) {
      const h = el.clientHeight - this.thumb.offsetHeight;
      const top = (1 - v) * h;
      this.thumb.style.top = top + 'px';
      if (this.fill) {
        const c = h / 2 + this.thumb.offsetHeight / 2;
        const p = top + this.thumb.offsetHeight / 2;
        this.fill.style.bottom = 'auto';
        this.fill.style.top = Math.min(c, p) + 'px';
        this.fill.style.height = Math.abs(c - p) + 'px';
      }
    } else {
      const w = el.clientWidth - this.thumb.offsetWidth;
      this.thumb.style.left = v * w + 'px';
      if (this.fill) {
        if (this.fillMode === 'left') this.fill.style.width = Math.max(0, v * w + this.thumb.offsetWidth / 2 - 1) + 'px';
        else this.fill.style.width = '0';
      }
    }
  }
}
