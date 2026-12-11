// End-to-end tests for the classic-player features: EQ presets/EQF, windowshade,
// visualizer options, playlist reorder/queue/saved lists/M3U, skins,
// preferences and extra shortcuts. Runs in demo mode.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startServer } from './serve.mjs';
import { loadPlaywright, trackErrors, waitFor, state } from './helpers.mjs';
import { buildEqf } from '../js/eq.js';

const { chromium } = loadPlaywright();
let server, browser;
before(async () => {
  server = await startServer();
  browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
});
after(async () => { await browser?.close(); await server?.close(); });

async function fresh() {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 800 }, acceptDownloads: true });
  await ctx.addInitScript(() => localStorage.setItem('spotiamp.welcomed', '1'));
  const page = await ctx.newPage();
  const errors = trackErrors(page);
  await page.goto(server.url);
  await waitFor(page, () => window.spotiamp?.player?.state.ready);
  return { ctx, page, errors };
}
const titles = (page) => page.evaluate(() => window.spotiamp.pl.tracks.map((t) => t.title));

test('EQ: user presets, .eqf export/import, windowshade, LIVE status in demo', async () => {
  const { ctx, page, errors } = await fresh();
  assert.equal(await page.evaluate(() => window.spotiamp.eq.status), 'LIVE', 'demo audio is really processed');

  // save a custom preset
  await page.click('#eq-presets');
  await page.click('.menu-item:has-text("Rock")');
  await page.click('#eq-presets');
  await page.click('.menu-item:has-text("Save current as preset")');
  await page.fill('#prompt-in', 'My Rock');
  await page.click('#prompt-ok');
  assert.deepEqual(await page.evaluate(() => Object.keys(window.spotiamp.eq.userPresets)), ['My Rock']);
  await page.click('#eq-presets');
  await page.click('.menu-item:has-text("Flat")');
  await page.click('#eq-presets');
  assert.equal(await page.locator('.menu-head:has-text("Your presets")').count(), 1);
  await page.click('.menu-item:has-text("My Rock")');
  assert.deepEqual(await page.evaluate(() => window.spotiamp.eq.state.bands), [5, 3, -3, -5, -2, 2, 5, 6, 6, 6]);

  // export .eqf
  await page.click('#eq-presets');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('.menu-item:has-text("Export .EQF")')]);
  assert.equal(download.suggestedFilename(), 'spotiamp.eqf');
  const bytes = fs.readFileSync(await download.path());
  assert.equal(bytes.subarray(0, 27).toString('latin1'), 'Winamp EQ library file v1.1');

  // import .eqf
  const eqf = Buffer.from(buildEqf([{ name: 'Imported Smile', bands: [9, 6, 0, -3, -6, -3, 0, 6, 9, 12], preamp: -3 }]));
  await page.click('#eq-presets');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('.menu-item:has-text("Import .EQF")')]);
  await chooser.setFiles({ name: 'smile.eqf', mimeType: 'application/octet-stream', buffer: eqf });
  await waitFor(page, () => window.spotiamp.eq.state.preset === 'Imported Smile');
  const st = await page.evaluate(() => window.spotiamp.eq.state);
  assert.ok(Math.abs(st.bands[9] - 12) < 0.3 && Math.abs(st.preamp + 3) < 0.3, JSON.stringify(st));
  assert.ok(Math.abs((await page.evaluate(() => window.spotiamp.player.engine.eq.preamp)) + 3) < 0.3, 'engine got the imported preamp');

  // delete preset
  await page.click('#eq-presets');
  await page.click('.menu-item:has-text("Delete presets")');
  await page.click('#delpreset-dialog li:has-text("My Rock") button');
  assert.deepEqual(await page.evaluate(() => Object.keys(window.spotiamp.eq.userPresets)), ['Imported Smile']);
  await page.keyboard.press('Escape');

  // EQ windowshade
  await page.dblclick('#win-eq .tb-title');
  assert.equal(await page.evaluate(() => document.getElementById('win-eq').offsetHeight), 14);
  await page.click('#win-eq [data-action="shade-eq"]');
  assert.equal(await page.evaluate(() => document.getElementById('win-eq').offsetHeight), 116);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('visualizer options: right-click menu, fire/thin/scope styles render', async () => {
  const { ctx, page } = await fresh();
  await page.dblclick('.pl-row[data-i="0"]');
  await page.click('#vis', { button: 'right' });
  await page.click('.menu-item:has-text("Fire style")');
  await page.click('#vis', { button: 'right' });
  await page.click('.menu-item:has-text("Thin bands")');
  let o = await page.evaluate(() => window.spotiamp.vis.opts);
  assert.equal(o.style, 'fire');
  assert.equal(o.bands, 'thin');
  assert.equal(await page.evaluate(() => window.spotiamp.vis.bars), 38);
  await page.waitForTimeout(3200);
  const lit = () => page.evaluate(() => {
    const c = document.getElementById('vis');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 150) n++;
    return n;
  });
  assert.ok(await lit() > 30, 'thin fire spectrum draws');
  await page.click('#vis', { button: 'right' });
  await page.click('.menu-item:has-text("Oscilloscope")');
  await page.click('#vis', { button: 'right' });
  await page.click('.menu-item:has-text("Solid")');
  o = await page.evaluate(() => window.spotiamp.vis.opts);
  assert.deepEqual([o.mode, o.scope], ['scope', 'solid']);
  await page.waitForTimeout(200);
  assert.ok(await lit() > 30, 'solid scope draws');
  // persisted
  await page.reload();
  await waitFor(page, () => window.spotiamp?.player);
  assert.equal(await page.evaluate(() => window.spotiamp.vis.opts.scope), 'solid');
  await ctx.close();
});

test('playlist: drag to reorder, Alt+arrows, queue next (Q)', async () => {
  const { ctx, page } = await fresh();
  const before = await titles(page);
  const r0 = await page.locator('.pl-row[data-i="0"]').boundingBox();
  const r2 = await page.locator('.pl-row[data-i="2"]').boundingBox();
  await page.mouse.move(r0.x + 30, r0.y + r0.height / 2);
  await page.mouse.down();
  await page.mouse.move(r0.x + 30, r2.y + r2.height / 2, { steps: 6 });
  await page.mouse.up();
  let after = await titles(page);
  assert.deepEqual(after.slice(0, 3), [before[1], before[2], before[0]], 'first row dragged to third');
  assert.deepEqual(await page.evaluate(() => [...window.spotiamp.pl.sel]), [2]);

  await page.keyboard.press('Alt+ArrowUp');
  after = await titles(page);
  assert.equal(after[1], before[0]);

  // queue: play row 0, queue row 6, next -> row 6
  await page.dblclick('.pl-row[data-i="0"]');
  await page.click('.pl-row[data-i="6"]');
  await page.keyboard.press('q');
  await page.keyboard.press('b');
  assert.equal((await state(page)).index, 6, 'queued track plays next');
  await page.keyboard.press('b');
  assert.equal((await state(page)).index, 7, 'then normal order resumes');
  await ctx.close();
});

test('playlist: saved lists and M3U export/import', async () => {
  const { ctx, page, errors } = await fresh();
  const original = await titles(page);
  await page.keyboard.press('Control+s');
  await page.fill('#prompt-in', 'Keepers');
  await page.click('#prompt-ok');
  // export
  await page.click('[data-plmenu="list"]');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('.menu-item:has-text("Export M3U")')]);
  const m3u = fs.readFileSync(await download.path(), 'utf8');
  assert.match(m3u, /^#EXTM3U/);
  assert.match(m3u, /#EXTINF:118,Analog Sunrise - Cassette Weather\ndemo:track:1/);

  // clear, then reload the saved list
  await page.click('[data-plmenu="rem"]');
  await page.click('.menu-item:has-text("Clear playlist")');
  assert.equal(await page.locator('.pl-row').count(), 0);
  await page.click('[data-plmenu="list"]');
  await page.click('.menu-item:has-text("Saved lists")');
  await page.click('#lists-dialog li:has-text("Keepers") button[data-a="load"]');
  assert.deepEqual(await titles(page), original);
  assert.match(await page.textContent('#pl-title'), /KEEPERS/);

  // import the M3U we exported (replaces the list)
  await page.click('[data-plmenu="rem"]');
  await page.click('.menu-item:has-text("Clear playlist")');
  await page.click('[data-plmenu="add"]');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('.menu-item:has-text("Import M3U")')]);
  await chooser.setFiles({ name: 'mine.m3u8', mimeType: 'audio/x-mpegurl', buffer: Buffer.from(m3u) });
  await waitFor(page, () => window.spotiamp.pl.tracks.length > 0);
  assert.deepEqual(await titles(page), original);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('skins and preferences dialog', async () => {
  const { ctx, page } = await fresh();
  await page.keyboard.press('Control+p');
  await page.waitForSelector('#prefs-dialog');
  await page.selectOption('#pf-skin', 'amber');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.skin), 'amber');
  const lit = await page.evaluate(async () => (await import('./js/lcd.js')).COLORS.lit);
  assert.equal(lit, '#ffb000', 'LCD canvases use the skin colour');
  await page.uncheck('#pf-numbers');
  assert.doesNotMatch(await page.textContent('.pl-row[data-i="0"]'), /^1\./);
  await page.selectOption('#pf-style', 'line');
  assert.equal(await page.evaluate(() => window.spotiamp.vis.opts.style), 'line');
  await page.keyboard.press('Escape');
  await page.reload();
  await waitFor(page, () => window.spotiamp?.player);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.skin), 'amber', 'skin persisted');
  for (const skin of ['steel', 'ocean', 'synth', 'graphite']) {
    await page.keyboard.press('Control+p');
    await page.selectOption('#pf-skin', skin);
    await page.keyboard.press('Escape');
  }
  assert.equal(await page.evaluate(() => document.documentElement.dataset.skin), undefined);
  await ctx.close();
});

test('shortcuts: fade-out stop, Ctrl+Z/B, numpad, wheel volume, marquee drag, Ctrl+T', async () => {
  const { ctx, page } = await fresh();
  await page.evaluate(() => { window.spotiamp.prefs.fadeMs = 600; });
  await page.dblclick('.pl-row[data-i="3"]');
  const v0 = (await state(page)).volume;
  await page.keyboard.press('Shift+V');
  await page.waitForTimeout(250);
  assert.ok((await state(page)).volume < v0, 'volume fading');
  await waitFor(page, () => window.spotiamp.player.state.status === 'stopped');
  await page.waitForTimeout(50);
  assert.ok(Math.abs((await state(page)).volume - v0) < 1e-6, 'volume restored after fade');

  await page.keyboard.press('Control+b');
  assert.equal((await state(page)).index, 11);
  await page.keyboard.press('Control+z');
  assert.equal((await state(page)).index, 0);
  await page.keyboard.press('Numpad6');
  assert.equal((await state(page)).index, 1);

  const before = (await state(page)).volume;
  const box = await page.locator('#win-main .lcd').boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.wheel(0, 200);
  assert.ok((await state(page)).volume < before, 'wheel down lowers volume');

  // drag the marquee: offset changes, no info dialog
  await page.waitForTimeout(100);
  const mb = await page.locator('#marquee').boundingBox();
  const off0 = await page.evaluate(() => window.spotiamp.marquee.offset);
  await page.mouse.move(mb.x + 120, mb.y + 5);
  await page.mouse.down();
  await page.mouse.move(mb.x + 40, mb.y + 5, { steps: 5 });
  await page.mouse.up();
  assert.notEqual(await page.evaluate(() => window.spotiamp.marquee.offset), off0);
  assert.equal(await page.isVisible('#info-dialog'), false);
  await page.click('#marquee');
  await page.waitForSelector('#info-dialog');
  await page.keyboard.press('Escape');

  const r0 = await page.evaluate(() => window.spotiamp.prefs.remaining);
  await page.keyboard.press('Control+t');
  assert.equal(await page.evaluate(() => window.spotiamp.prefs.remaining), !r0);
  await ctx.close();
});
