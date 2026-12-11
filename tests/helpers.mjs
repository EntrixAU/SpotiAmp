import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

export function loadPlaywright() {
  try { return require('playwright'); } catch { /* fall through */ }
  try { return require('/opt/node-tools/node_modules/playwright'); } catch { /* fall through */ }
  throw new Error('playwright is not installed: run `npm install`');
}

/** Collect console errors / page errors for a page. */
export function trackErrors(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  return errors;
}

export async function waitFor(page, fn, arg, timeout = 5000) {
  return page.waitForFunction(fn, arg, { timeout, polling: 50 });
}

export const state = (page) => page.evaluate(() => {
  const s = window.spotiamp.player.state;
  return { status: s.status, index: s.index, title: s.track?.title, shuffle: s.shuffle, repeat: s.repeat, volume: s.volume, mode: s.mode, ready: s.ready, position: window.spotiamp.player.getPosition(), duration: s.duration };
});
