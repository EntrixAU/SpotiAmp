// Context menus and modal dialogs styled like the skin.
const layer = () => document.getElementById('menu-layer');
let current = null;

export function closeMenu() {
  if (!current) return;
  current.cleanup();
  current = null;
}

/**
 * items: [{ label, key, checked, disabled, action }, { sep: true }, { head: 'Title' }]
 * at: { x, y } in viewport px, or an Element to anchor below/above.
 */
export function openMenu(items, at, { onClose } = {}) {
  closeMenu();
  const m = document.createElement('div');
  m.className = 'menu';
  m.setAttribute('role', 'menu');
  for (const it of items) {
    if (it.sep) { const s = document.createElement('div'); s.className = 'menu-sep'; m.appendChild(s); continue; }
    if (it.head) { const h = document.createElement('div'); h.className = 'menu-head'; h.textContent = it.head; m.appendChild(h); continue; }
    const b = document.createElement('button');
    b.className = 'menu-item' + (it.checked ? ' checked' : '');
    b.setAttribute('role', it.checked !== undefined ? 'menuitemcheckbox' : 'menuitem');
    if (it.checked !== undefined) b.setAttribute('aria-checked', String(!!it.checked));
    if (it.disabled) b.setAttribute('aria-disabled', 'true');
    b.innerHTML = `<span></span>${it.key ? `<span class="key"></span>` : ''}`;
    b.firstChild.textContent = it.label;
    if (it.key) b.lastChild.textContent = it.key;
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMenu();
      it.action?.();
    });
    m.appendChild(b);
  }
  layer().appendChild(m);

  let x, y;
  if (at instanceof Element) {
    const r = at.getBoundingClientRect();
    x = r.left; y = r.bottom + 2;
    if (y + m.offsetHeight > innerHeight - 4) y = r.top - m.offsetHeight - 2;
  } else { ({ x, y } = at); }
  x = Math.max(4, Math.min(x, innerWidth - m.offsetWidth - 4));
  y = Math.max(4, Math.min(y, innerHeight - m.offsetHeight - 4));
  m.style.left = x + 'px';
  m.style.top = y + 'px';

  const btns = () => [...m.querySelectorAll('.menu-item:not([aria-disabled="true"])')];
  const onDown = (e) => { if (!m.contains(e.target)) closeMenu(); };
  const onKey = (e) => {
    const list = btns();
    const i = list.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length]?.focus(); }
    else return;
    e.stopPropagation();
  };
  setTimeout(() => document.addEventListener('pointerdown', onDown, true), 0);
  document.addEventListener('keydown', onKey, true);
  const prevFocus = document.activeElement;
  current = {
    el: m,
    cleanup() {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      m.remove();
      onClose?.();
      if (prevFocus && document.contains(prevFocus)) prevFocus.focus?.({ preventScroll: true });
    },
  };
  btns()[0]?.focus({ preventScroll: true });
  return m;
}

export function isMenuOpen() { return !!current; }

// ------------------------------------------------------------------ dialogs
const stack = [];

export function closeAllDialogs() { while (stack.length) stack[stack.length - 1].close(); }
export function isDialogOpen() { return stack.length > 0; }

/**
 * openDialog({ title, body (string html | Element), buttons: [{label, primary, action}] , wide })
 * A button's action may return false to keep the dialog open.
 */
export function openDialog({ title, body, buttons = [{ label: 'OK', primary: true }], onClose, id }) {
  const L = document.getElementById('dialog-layer');
  const d = document.createElement('div');
  d.className = 'dialog';
  d.setAttribute('role', 'dialog');
  d.setAttribute('aria-modal', 'true');
  if (id) d.id = id;
  d.innerHTML = `
    <div class="titlebar"><div class="tb-stripes"></div><span class="tb-title"></span><div class="tb-stripes"></div>
    <button class="tb-btn tb-close" aria-label="Close dialog"></button></div>
    <div class="dialog-body"></div><div class="dialog-footer"></div>`;
  d.querySelector('.tb-title').textContent = title.toUpperCase();
  d.setAttribute('aria-label', title);
  const bodyEl = d.querySelector('.dialog-body');
  if (typeof body === 'string') bodyEl.innerHTML = body; else if (body) bodyEl.appendChild(body);
  const footer = d.querySelector('.dialog-footer');
  const prevFocus = document.activeElement;
  const api = {
    el: d,
    body: bodyEl,
    close() {
      const i = stack.indexOf(api);
      if (i === -1) return;
      stack.splice(i, 1);
      d.remove();
      document.removeEventListener('keydown', onKey, true);
      if (!stack.length) L.classList.remove('active');
      onClose?.();
      if (prevFocus && document.contains(prevFocus)) prevFocus.focus?.({ preventScroll: true });
    },
  };
  for (const b of buttons) {
    const el = document.createElement('button');
    el.className = 'btn' + (b.primary ? ' primary' : '');
    el.textContent = b.label;
    if (b.id) el.id = b.id;
    el.addEventListener('click', async () => {
      const r = await b.action?.(api);
      if (r !== false) api.close();
    });
    footer.appendChild(el);
  }
  if (!buttons.length) footer.remove();
  d.querySelector('.tb-close').addEventListener('click', () => api.close());
  const onKey = (e) => {
    if (stack[stack.length - 1] !== api) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); api.close(); }
    else if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !e.target.dataset.noSubmit) {
      const primary = footer.querySelector('.btn.primary');
      if (primary) { e.preventDefault(); primary.click(); }
    }
    // (player shortcuts are ignored while a dialog is open - see main.js)
  };
  document.addEventListener('keydown', onKey, true);
  L.appendChild(d);
  L.classList.add('active');
  stack.push(api);
  const focusEl = d.querySelector('input, .btn.primary, .btn') || d.querySelector('.tb-close');
  setTimeout(() => focusEl?.focus(), 0);
  return api;
}

// ------------------------------------------------------------------ toast
// Toasts queue up so an error is never replaced by a later info message.
const toastQueue = [];
let toastBusy = false;
export function toast(msg, { error = false, ms = 3200 } = {}) {
  if (toastQueue.some((t) => t.msg === msg)) return;
  toastQueue.push({ msg, error, ms: error ? Math.max(ms, 6000) : ms });
  if (toastQueue.length > 4) toastQueue.splice(0, toastQueue.length - 4);
  if (!toastBusy) nextToast();
}
function nextToast() {
  const t = document.getElementById('toast');
  const item = toastQueue.shift();
  if (!item) { toastBusy = false; t.classList.remove('show'); return; }
  toastBusy = true;
  t.textContent = item.msg;
  t.classList.toggle('error', item.error);
  t.classList.add('show');
  // shorten the display time when more messages are waiting
  setTimeout(nextToast, toastQueue.length ? Math.min(item.ms, 2500) : item.ms);
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
