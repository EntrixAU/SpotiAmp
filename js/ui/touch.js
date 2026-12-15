// Touch helpers for phones and tablets:
// - long-press opens the same context menus a right-click does (iOS Safari
//   never fires `contextmenu`, Android fires it inconsistently);
// - "tap assist": a tap that lands just beside one of the skin's small buttons
//   presses that button, so finger-sized taps work on 9-pixel controls.

const LONG_MS = 480;
const MOVE_PX = 10;
const ASSIST_PX = 14;
const NO_MENU = 'button, .slider, input, select, textarea, .menu, .dialog';
const INTERACTIVE = 'button, .slider, input, select, textarea, a, label, .pl-list, .pl-scroll, canvas, [data-drag], .menu, .dialog, .eq-graph';

let fired = false;
/** True if a long-press menu opened during the current/last touch gesture. */
export function longPressFired() { return fired; }

export function installTouch(root = document) {
  let timer = 0;
  let start = null;

  root.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    fired = false;
    clearTimeout(timer);
    start = { x: e.clientX, y: e.clientY, target: e.target };
    if (e.target.closest?.(NO_MENU)) return;
    timer = setTimeout(() => {
      fired = true;
      navigator.vibrate?.(12);
      start.target.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, clientX: start.x, clientY: start.y, button: 2,
      }));
    }, LONG_MS);
  }, true);

  root.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'touch' || !start) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > MOVE_PX) clearTimeout(timer);
  }, true);

  const end = (e) => {
    if (e.pointerType !== 'touch') return;
    clearTimeout(timer);
    if (e.type === 'pointerup' && start && !fired && Math.hypot(e.clientX - start.x, e.clientY - start.y) <= MOVE_PX) {
      assist(e, start.target);
    }
    start = null;
  };
  root.addEventListener('pointerup', end, true);
  root.addEventListener('pointercancel', end, true);

  // The browser's own long-press menu (Android) would duplicate ours.
  root.addEventListener('contextmenu', (e) => {
    if (e.isTrusted && (start || fired) && matchMedia('(pointer: coarse)').matches) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  // A long press must not also count as a tap.
  root.addEventListener('click', (e) => {
    if (fired) { e.preventDefault(); e.stopImmediatePropagation(); fired = false; }
  }, true);
}

/** Tap on dead space next to a small button: press the nearest button. */
function assist(e, target) {
  if (target.closest?.(INTERACTIVE)) return;
  const desk = document.getElementById('desktop');
  if (!desk?.contains(target)) return;
  let best = null;
  let bestD = ASSIST_PX;
  for (const b of desk.querySelectorAll('button')) {
    if (b.disabled || b.closest('[hidden]') || b.closest('.shaded .body')) continue;
    const r = b.getBoundingClientRect();
    if (!r.width) continue;
    const dx = Math.max(r.left - e.clientX, 0, e.clientX - r.right);
    const dy = Math.max(r.top - e.clientY, 0, e.clientY - r.bottom);
    const d = Math.hypot(dx, dy);
    if (d < bestD) { bestD = d; best = b; }
  }
  if (best) { e.preventDefault(); best.click(); }
}
