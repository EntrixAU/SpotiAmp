// End-to-end tests of demo mode (no Spotify account needed).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './serve.mjs';
import { loadPlaywright, trackErrors, waitFor, state } from './helpers.mjs';

const { chromium } = loadPlaywright();
let server, browser;

before(async () => {
  server = await startServer();
  browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
});
after(async () => { await browser?.close(); await server?.close(); });

async function fresh(viewport = { width: 1400, height: 800 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  const errors = trackErrors(page);
  await page.goto(server.url);
  await waitFor(page, () => window.spotiamp?.player?.state.ready);
  return { ctx, page, errors };
}

test('first visit shows the welcome dialog, then demo mode loads a playlist', async () => {
  const { ctx, page, errors } = await fresh();
  await page.waitForSelector('#welcome-dialog');
  await page.click('#btn-try-demo');
  await page.waitForSelector('#welcome-dialog', { state: 'detached' });
  assert.equal(await page.locator('.pl-row').count() > 5, true);
  assert.equal((await state(page)).mode, 'demo');
  assert.match(await page.textContent('#pl-title'), /LATE NIGHT DRIVE/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('playback: double-click, pause/resume, next/prev, stop, keyboard', async () => {
  const { ctx, page, errors } = await fresh();
  await page.keyboard.press('Escape'); // close welcome
  await page.dblclick('.pl-row[data-i="2"]');
  await waitFor(page, () => window.spotiamp.player.state.status === 'playing');
  let s = await state(page);
  assert.equal(s.index, 2);
  assert.equal(s.title, 'Midnight Transit');
  assert.equal(await page.evaluate(() => window.spotiamp.marquee.text), '3. Neon Harbor - Midnight Transit (2:04)');
  assert.equal(await page.getAttribute('.pl-row[data-i="2"]', 'aria-current'), 'true');
  await page.waitForTimeout(1100);
  s = await state(page);
  assert.ok(s.position > 900, `position advanced (${s.position})`);

  await page.click('#btn-pause');
  s = await state(page);
  assert.equal(s.status, 'paused');
  const p1 = s.position;
  await page.waitForTimeout(400);
  assert.equal((await state(page)).position, p1, 'position frozen while paused');
  await page.click('#btn-pause');
  assert.equal((await state(page)).status, 'playing');

  await page.keyboard.press('b');
  assert.equal((await state(page)).index, 3);
  await page.keyboard.press('z');
  assert.equal((await state(page)).index, 2);
  await page.click('#btn-next');
  assert.equal((await state(page)).index, 3);

  await page.keyboard.press('ArrowRight');
  assert.ok((await state(page)).position >= 5000);

  await page.click('#btn-stop');
  s = await state(page);
  assert.equal(s.status, 'stopped');
  assert.equal(s.position, 0);
  await page.keyboard.press('x');
  assert.equal((await state(page)).status, 'playing');

  // space toggles
  await page.keyboard.press('Space');
  assert.equal((await state(page)).status, 'paused');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('real audio drives the visualizer in demo mode', async () => {
  const { ctx, page } = await fresh();
  await page.keyboard.press('Escape');
  await page.dblclick('.pl-row[data-i="0"]');
  await page.waitForTimeout(3500); // intro has pads only; drums arrive after 2 bars
  const lit = await page.evaluate(() => {
    const c = document.getElementById('vis');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 1] > 100) n++;
    return n;
  });
  assert.ok(lit > 50, `visualizer shows signal (${lit} lit px)`);
  const ctxState = await page.evaluate(() => window.spotiamp.player.engine.ctx.state);
  assert.equal(ctxState, 'running');
  await ctx.close();
});

test('shuffle, repeat, volume, balance, seek bar', async () => {
  const { ctx, page } = await fresh();
  await page.keyboard.press('Escape');
  await page.click('#btn-shuffle');
  assert.equal(await page.getAttribute('#btn-shuffle', 'aria-pressed'), 'true');
  assert.equal((await state(page)).shuffle, true);
  await page.click('#btn-repeat');
  assert.equal((await state(page)).repeat, 'context');
  await page.click('#btn-repeat');
  assert.equal((await state(page)).repeat, 'track');
  assert.equal(await page.getAttribute('#btn-repeat', 'data-mode'), 'track');
  await page.click('#btn-repeat');
  assert.equal((await state(page)).repeat, 'off');

  const v0 = (await state(page)).volume;
  await page.keyboard.press('ArrowDown');
  assert.ok(Math.abs((await state(page)).volume - (v0 - 0.05)) < 1e-6);
  // click near the left of the volume slider
  const vb = await page.locator('#volume').boundingBox();
  await page.mouse.click(vb.x + 4, vb.y + vb.height / 2);
  assert.ok((await state(page)).volume < 0.1);

  const bb = await page.locator('#balance').boundingBox();
  await page.mouse.click(bb.x + bb.width - 2, bb.y + bb.height / 2);
  assert.ok(await page.evaluate(() => window.spotiamp.prefs.balance > 0.9));

  await page.dblclick('.pl-row[data-i="0"]');
  const sb = await page.locator('#seek').boundingBox();
  await page.mouse.click(sb.x + sb.width / 2, sb.y + sb.height / 2);
  const s = await state(page);
  assert.ok(Math.abs(s.position / s.duration - 0.5) < 0.08, `seeked to ~50% (${(s.position / s.duration).toFixed(2)})`);
  await ctx.close();
});

test('equalizer: toggle window, presets, sliders, ON button', async () => {
  const { ctx, page } = await fresh();
  await page.keyboard.press('Escape');
  await page.click('#btn-eq');
  assert.equal(await page.isHidden('#win-eq'), true);
  assert.equal(await page.getAttribute('#btn-eq', 'aria-pressed'), 'false');
  await page.keyboard.press('Alt+g');
  assert.equal(await page.isVisible('#win-eq'), true);

  await page.click('#eq-presets');
  await page.click('.menu-item:has-text("Rock")');
  const eq = await page.evaluate(() => window.spotiamp.eq.state);
  assert.equal(eq.preset, 'Rock');
  assert.deepEqual(eq.bands, [5, 3, -3, -5, -2, 2, 5, 6, 6, 6]);
  // engine received it
  assert.deepEqual(await page.evaluate(() => window.spotiamp.player.engine.eq.bands), eq.bands);

  // keyboard on a band slider
  const band = page.locator('#eq-bands .slider').first();
  await band.focus();
  await page.keyboard.press('ArrowUp');
  assert.equal(await page.evaluate(() => window.spotiamp.eq.state.bands[0]), 6);
  assert.equal(await page.evaluate(() => window.spotiamp.eq.state.preset), 'Custom');

  await page.click('#eq-on');
  assert.equal(await page.getAttribute('#eq-on', 'aria-pressed'), 'false');
  assert.equal(await page.evaluate(() => window.spotiamp.eq.state.on), false);
  await ctx.close();
});

test('windows: shade, docked drag, playlist toggle, double size', async () => {
  const { ctx, page } = await fresh();
  await page.keyboard.press('Escape');
  const before = await page.evaluate(() => ({ main: [document.getElementById('win-main').offsetLeft, document.getElementById('win-main').offsetTop], eq: [document.getElementById('win-eq').offsetLeft, document.getElementById('win-eq').offsetTop] }));
  const tb = await page.locator('#win-main .tb-title').boundingBox();
  await page.mouse.move(tb.x + 5, tb.y + 5);
  await page.mouse.down();
  await page.mouse.move(tb.x + 45, tb.y + 25, { steps: 5 });
  await page.mouse.up();
  const after = await page.evaluate(() => ({ main: [document.getElementById('win-main').offsetLeft, document.getElementById('win-main').offsetTop], eq: [document.getElementById('win-eq').offsetLeft, document.getElementById('win-eq').offsetTop] }));
  const dx = after.main[0] - before.main[0];
  assert.ok(dx > 5, 'main moved');
  assert.equal(after.eq[0] - before.eq[0], dx, 'docked EQ moved with main');

  await page.dblclick('#win-main .tb-title');
  assert.equal(await page.evaluate(() => document.getElementById('win-main').classList.contains('shaded')), true);
  assert.equal(await page.evaluate(() => document.getElementById('win-main').offsetHeight), 14);
  // EQ docked below follows up
  assert.equal(await page.evaluate(() => document.getElementById('win-eq').offsetTop - document.getElementById('win-main').offsetTop), 14);
  await page.dblclick('#win-main .titlebar', { position: { x: 120, y: 5 } });
  assert.equal(await page.evaluate(() => document.getElementById('win-main').offsetHeight), 116);

  await page.click('#btn-pl');
  assert.equal(await page.isHidden('#win-pl'), true);
  await page.click('#btn-pl');
  assert.equal(await page.isVisible('#win-pl'), true);

  await page.click('[data-clutter="d"]');
  const z1 = await page.evaluate(() => window.spotiamp.wm.zoom);
  await page.click('[data-clutter="d"]');
  const z2 = await page.evaluate(() => window.spotiamp.wm.zoom);
  assert.notEqual(z1, z2);
  await ctx.close();
});

test('playlist editing, jump-to, library dialog, persistence', async () => {
  const { ctx, page, errors } = await fresh();
  await page.keyboard.press('Escape');
  const n0 = await page.evaluate(() => window.spotiamp.pl.tracks.length);
  await page.click('.pl-row[data-i="0"]');
  await page.keyboard.press('Delete');
  assert.equal(await page.evaluate(() => window.spotiamp.pl.tracks.length), n0 - 1);

  // jump to file
  await page.keyboard.press('j');
  await page.waitForSelector('#jump-dialog');
  await page.fill('#jump-q', 'insert');
  await page.keyboard.press('Enter');
  await waitFor(page, () => window.spotiamp.player.state.track?.title === 'Insert Coin');

  // library: load another demo playlist
  await page.click('#btn-eject');
  await page.waitForSelector('#library-dialog .results li');
  assert.equal(await page.locator('#library-dialog .results li').count(), 4);
  await page.click('#library-dialog .results li:has-text("Chiptune Corner") button[data-a="load"]');
  await page.waitForSelector('#library-dialog', { state: 'detached' });
  assert.equal(await page.locator('.pl-row').count(), 3);
  assert.match(await page.textContent('#pl-title'), /CHIPTUNE CORNER/);

  // search tab in demo
  await page.keyboard.press('l');
  await page.click('[data-tab="search"]');
  await page.fill('#lib-q', 'harbor');
  await page.waitForSelector('#library-dialog .search-res li');
  await page.click('#library-dialog .search-res li:has-text("Low Tide") button[data-a="add"]');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.pl-row').count(), 4);

  // menus: sort by title
  await page.click('[data-plmenu="misc"]');
  await page.click('.menu-item:has-text("Sort by title")');
  const titles = await page.evaluate(() => window.spotiamp.pl.tracks.map((t) => t.title));
  assert.deepEqual(titles, [...titles].sort((a, b) => a.localeCompare(b)));

  // persistence across reload
  await page.reload();
  await waitFor(page, () => window.spotiamp?.player?.state.ready);
  assert.equal(await page.locator('.pl-row').count(), 4);
  assert.match(await page.textContent('#pl-title'), /CHIPTUNE CORNER/);
  assert.equal(await page.isVisible('#welcome-dialog'), false, 'welcome only once');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('main menu, setup dialog validation, track info, about', async () => {
  const { ctx, page } = await fresh();
  await page.keyboard.press('Escape');
  await page.click('#btn-menu');
  await page.click('.menu-item:has-text("Spotify setup")');
  await page.waitForSelector('#setup-dialog');
  assert.match(await page.textContent('#setup-redirect'), /^http:\/\/127\.0\.0\.1:\d+\/$/);
  await page.fill('#client-id', 'not-valid');
  await page.click('#btn-save-connect');
  assert.equal(await page.isVisible('#setup-dialog'), true, 'invalid id keeps dialog open');
  await page.keyboard.press('Escape');

  await page.dblclick('.pl-row[data-i="1"]');
  await page.keyboard.press('i');
  await page.waitForSelector('#info-dialog');
  assert.match(await page.textContent('#info-dialog'), /Low Orbit/);
  await page.keyboard.press('Escape');
  await page.click('#btn-about');
  assert.match(await page.textContent('.dialog'), /Not affiliated/);
  await ctx.close();
});

test('mobile viewport: windows fit horizontally and stack', async () => {
  const { ctx, page, errors } = await fresh({ width: 390, height: 844 });
  await page.keyboard.press('Escape');
  const r = await page.evaluate(() => ['win-main', 'win-eq', 'win-pl'].map((id) => document.getElementById(id).getBoundingClientRect()).map((b) => ({ l: b.left, r: b.right, t: b.top, b: b.bottom })));
  for (const b of r) { assert.ok(b.l >= 0 && b.r <= 390, JSON.stringify(b)); assert.ok(b.b <= 844 + 1, JSON.stringify(b)); }
  assert.ok(r[1].t >= r[0].b - 1 && r[2].t >= r[1].b - 1, 'stacked vertically');
  assert.deepEqual(errors, []);
  await ctx.close();
});
