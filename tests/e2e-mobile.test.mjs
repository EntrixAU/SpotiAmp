// Phones: the portrait layout fills the screen exactly, and the player works
// with real touch input (tap, double-tap, swipe with momentum, long-press menus,
// sliders, taps beside the small buttons).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './serve.mjs';
import { loadPlaywright, trackErrors, waitFor, state } from './helpers.mjs';

const { chromium, devices } = loadPlaywright();
let server, browser;
before(async () => {
  server = await startServer();
  browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
});
after(async () => { await browser?.close(); await server?.close(); });

async function phone(device = 'iPhone 15 Pro') {
  const ctx = await browser.newContext({ ...devices[device] });
  await ctx.addInitScript(() => localStorage.setItem('spotiamp.welcomed', '1'));
  const page = await ctx.newPage();
  const errors = trackErrors(page);
  await page.goto(server.url);
  await waitFor(page, () => window.spotiamp?.player?.state.ready);
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y]) => ({ x, y })) });
  return { ctx, page, errors, touch };
}

const boxes = (page) => page.evaluate(() => Object.fromEntries(['main', 'eq', 'pl'].map((n) => {
  const el = document.getElementById('win-' + n);
  const b = el.getBoundingClientRect();
  return [n, { l: b.left, r: b.right, t: b.top, b: b.bottom, hidden: el.hidden }];
})));
const near = (a, b, msg) => assert.ok(Math.abs(a - b) <= 1.5, `${msg}: ${a} vs ${b}`);
const center = async (page, sel) => { const b = await page.locator(sel).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };

for (const device of ['iPhone SE', 'iPhone 15 Pro', 'iPhone 15 Pro Max', 'Pixel 7', 'Galaxy S9+']) {
  test(`portrait layout fills the screen exactly: ${device}`, async () => {
    const { ctx, page, errors } = await phone(device);
    const { width: W, height: H } = devices[device].viewport;
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('phone')), true);
    const b = await boxes(page);
    for (const n of ['main', 'eq', 'pl']) { near(b[n].l, 0, `${n} left`); near(b[n].r, W, `${n} right`); }
    near(b.main.t, 0, 'main top');
    near(b.eq.t, b.main.b, 'eq docked under main');
    near(b.pl.t, b.eq.b, 'playlist docked under eq');
    near(b.pl.b, H, 'playlist reaches the bottom');
    const doc = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]);
    assert.deepEqual(doc, [W, H], 'nothing scrolls');
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

test('phone: hiding / shading windows re-packs the column; rotation leaves and re-enters phone mode', async () => {
  const { ctx, page } = await phone('Pixel 7');
  const { width: W, height: H } = devices['Pixel 7'].viewport;
  await page.tap('#btn-eq');
  let b = await boxes(page);
  assert.equal(b.eq.hidden, true);
  near(b.pl.t, b.main.b, 'playlist moves up');
  near(b.pl.b, H, 'and still reaches the bottom');
  await page.tap('#btn-eq');
  b = await boxes(page);
  near(b.pl.t, b.eq.b, 'eq back in place');

  // windows can't be dragged out of place on a phone
  const t = await page.locator('#win-main .tb-stripes').first().boundingBox();
  await page.mouse.move(t.x + 5, t.y + 3);
  await page.mouse.down();
  await page.mouse.move(t.x + 80, t.y + 120, { steps: 4 });
  await page.mouse.up();
  near((await boxes(page)).main.t, 0, 'main stays put');

  // landscape: normal floating layout that fits the screen
  await page.setViewportSize({ width: H, height: W });
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('phone')), false);
  b = await boxes(page);
  for (const n of ['main', 'eq', 'pl']) assert.ok(b[n].l >= 0 && b[n].r <= H + 1 && b[n].b <= W + 1, `${n} fits in landscape ${JSON.stringify(b[n])}`);
  await page.setViewportSize({ width: W, height: H });
  await page.waitForTimeout(150);
  b = await boxes(page);
  near(b.main.r, W, 'back to full width');
  near(b.pl.b, H, 'back to full height');
  await ctx.close();
});

test('phone touch: tap selects, double-tap plays, swipe scrolls with momentum', async () => {
  const { ctx, page, errors, touch } = await phone();
  // make the list long enough to scroll
  await page.evaluate(() => {
    const t = window.spotiamp.pl.tracks;
    window.spotiamp.pl.setTracks([...t, ...t, ...t, ...t, ...t].map((x, i) => ({ ...x, title: `${x.title} #${i}` })), { name: 'LONG' });
  });
  await page.tap('.pl-row[data-i="2"]');
  assert.deepEqual(await page.evaluate(() => [...window.spotiamp.pl.sel]), [2]);
  assert.equal((await state(page)).status, 'stopped', 'a single tap does not play');
  await page.tap('.pl-row[data-i="4"]');
  await page.waitForTimeout(60);
  await page.tap('.pl-row[data-i="4"]');
  await waitFor(page, () => window.spotiamp.player.state.status === 'playing');
  assert.equal((await state(page)).index, 4);

  // fast upward swipe: scrolls, keeps going after release, selects nothing
  const lb = await page.locator('#pl-list').boundingBox();
  const x = lb.x + lb.width / 2;
  await touch('touchStart', [[x, lb.y + lb.height - 20]]);
  for (let k = 1; k <= 6; k++) { await touch('touchMove', [[x, lb.y + lb.height - 20 - k * 40]]); await page.waitForTimeout(8); }
  await touch('touchEnd', []);
  const top1 = await page.evaluate(() => window.spotiamp.pl.top);
  assert.ok(top1 > 5, `swipe scrolled (top ${top1})`);
  await page.waitForTimeout(400);
  const top2 = await page.evaluate(() => window.spotiamp.pl.top);
  assert.ok(top2 > top1, `momentum carried on (${top1} -> ${top2})`);
  assert.deepEqual(await page.evaluate(() => [...window.spotiamp.pl.sel]), [4], 'swiping does not change the selection');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone touch: long-press menus, sliders, and taps beside small buttons', async () => {
  const { ctx, page, touch } = await phone();
  // long-press a playlist row -> track menu for that row
  const [rx, ry] = await center(page, '.pl-row[data-i="5"]');
  await touch('touchStart', [[rx, ry]]);
  await page.waitForTimeout(650);
  await touch('touchEnd', []);
  await page.waitForSelector('.menu .menu-item:has-text("Play next")');
  assert.deepEqual(await page.evaluate(() => [...window.spotiamp.pl.sel]), [5]);
  assert.equal(await page.locator('.menu').count(), 1, 'exactly one menu');
  await page.tap('.menu .menu-item:has-text("Move down")');
  assert.match(await page.evaluate(() => window.spotiamp.pl.tracks[6].title), /Insert Coin/);
  assert.equal(await page.locator('.menu').count(), 0);

  // long-press the main window -> main menu, which fits on screen
  const mb = await page.locator('#win-main .body').boundingBox();
  await touch('touchStart', [[mb.x + mb.width / 2, mb.y + 40]]);
  await page.waitForTimeout(650);
  await touch('touchEnd', []);
  await page.waitForSelector('.menu .menu-item:has-text("Preferences")');
  const menu = await page.locator('.menu').boundingBox();
  const vp = page.viewportSize();
  assert.ok(menu.x >= 0 && menu.x + menu.width <= vp.width && menu.y >= 0 && menu.y + menu.height <= vp.height + 1, JSON.stringify(menu));
  // tap outside the menu closes it
  const lb = await page.locator('#pl-list').boundingBox();
  assert.ok(menu.x > lb.x + 20, 'menu leaves part of the list uncovered');
  await page.touchscreen.tap(lb.x + 10, lb.y + lb.height / 2);
  assert.equal(await page.locator('.menu').count(), 0, 'tap elsewhere closes it');
  // the EQ window has the main menu too
  const [ex, ey] = await center(page, '#win-eq .tb-title');
  await touch('touchStart', [[ex, ey]]);
  await page.waitForTimeout(650);
  await touch('touchEnd', []);
  await page.waitForSelector('.menu .menu-item:has-text("Preferences")');
  await page.keyboard.press('Escape');

  // drag the volume slider with a finger
  const vb = await page.locator('#volume').boundingBox();
  await touch('touchStart', [[vb.x + vb.width * 0.7, vb.y + vb.height / 2]]);
  await touch('touchMove', [[vb.x + 2, vb.y + vb.height / 2]]);
  await page.waitForTimeout(200); // finger comes to rest (an instant lift is a fling, and the next tap would only stop it)
  await touch('touchEnd', []);
  assert.ok((await state(page)).volume < 0.1, 'volume dragged down');

  // a tap just below the (small) play button still presses it
  const pb = await page.locator('#btn-play').boundingBox();
  await page.touchscreen.tap(pb.x + pb.width / 2, pb.y + pb.height + 5);
  await waitFor(page, () => window.spotiamp.player.state.status === 'playing');

  // double-tap the EQ title bar shades it, and the playlist grows into the space
  const plTop = (await boxes(page)).pl.t;
  const [tx, ty] = await center(page, '#win-eq .tb-title');
  await page.touchscreen.tap(tx, ty);
  await page.waitForTimeout(80);
  await page.touchscreen.tap(tx, ty);
  await waitFor(page, () => document.getElementById('win-eq').classList.contains('shaded'));
  const b = await boxes(page);
  assert.ok(b.pl.t < plTop - 50, 'playlist moved up');
  near(b.pl.b, vp.height, 'playlist still reaches the bottom');
  await ctx.close();
});

test('phone: keeps clear of the notch and the home indicator (safe-area insets)', async () => {
  const { ctx, page } = await phone('iPhone 15 Pro');
  const { width: W, height: H } = devices['iPhone 15 Pro'].viewport;
  await page.evaluate(() => {
    const wm = window.spotiamp.wm;
    wm._insets = () => ({ t: 47, r: 0, b: 34, l: 0 });
    wm.layoutPhone();
  });
  const b = await boxes(page);
  near(b.main.t, 47, 'below the status bar / notch');
  near(b.pl.b, H - 34, 'above the home indicator');
  near(b.main.r - b.main.l, W, 'still full width');
  await ctx.close();
});

test('phone: long dialogs and menus scroll with a finger', async () => {
  const { ctx, page, touch } = await phone('iPhone SE');
  await page.evaluate(() => window.spotiamp.prefsDialog());
  const body = page.locator('#prefs-dialog .dialog-body');
  const bb = await body.boundingBox();
  const x = bb.x + 20;
  await touch('touchStart', [[x, bb.y + bb.height - 20]]);
  for (let k = 1; k <= 8; k++) { await touch('touchMove', [[x, bb.y + bb.height - 20 - k * 30]]); await page.waitForTimeout(16); }
  await page.waitForTimeout(150);
  await touch('touchEnd', []);
  await page.waitForTimeout(300);
  assert.ok(await body.evaluate((el) => el.scrollTop) > 50, 'preferences scrolled');
  await ctx.close();
});

test('installable web app: manifest and icons are served', async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(server.url);
  const href = await page.getAttribute('link[rel="manifest"]', 'href');
  const res = await page.request.get(new URL(href, server.url).href);
  assert.equal(res.status(), 200);
  const m = await res.json();
  assert.equal(m.display, 'standalone');
  for (const icon of m.icons) assert.equal((await page.request.get(new URL(icon.src, server.url).href)).status(), 200, icon.src);
  assert.equal((await page.request.get(new URL(await page.getAttribute('link[rel="apple-touch-icon"]', 'href'), server.url).href)).status(), 200);
  assert.match(await page.getAttribute('meta[name="viewport"]', 'content'), /viewport-fit=cover/);
  await ctx.close();
});
