import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile, writeFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium, webkit} from 'playwright-core';
import {standalone} from '../build.mjs';
import {islandServer} from '../start.mjs';
import {restoreRoom} from '../src/conch.mjs';
import {compilePanel} from '../panel/compile.mjs';

async function start(t) {
  const browser = process.env.WEBKIT_PATH ?
    await webkit.launch({executablePath: process.env.WEBKIT_PATH}) :
    await chromium.launch(process.env.CHROME_PATH ? {executablePath: process.env.CHROME_PATH} : {channel: 'chrome'});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  return page;
}

test('phone and desktop can configure, route, learn, reload, export, forget and reset entirely locally', async t => {
  const server = islandServer().listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const page = await start(t);
  const remote = [];
  page.on('request', req => { if (!req.url().startsWith(url)) remote.push(req.url()); });
  await page.goto(url);
  for (const width of [1280, 768, 320, 390]) {
    await page.setViewportSize({width, height: 844});
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'width ' + width);
  }
  const cmd = name => page.click('[data-cmd="' + name + '"]');
  const button = name => page.getByRole('button', {name, exact: true}).click();
  const text = selector => page.locator(selector).innerText();
  await cmd('xbox');
  assert.match(await text('#source'), /Xbox.*HDMI 1/);
  await page.click('#latest summary');
  assert.match(await text('#latest'), /TV.*Select HDMI 1/);
  await page.keyboard.press('ArrowRight');
  assert.match(await text('#latest'), /Xbox is the active source/);
  await page.click('#settings-open');
  await page.selectOption('dialog select', 'tv');
  await page.uncheck('dialog input[type=checkbox]');
  await button('Save settings');
  await cmd('volumeUp');
  assert.match(await text('output'), /21/);
  await page.click('#latest summary');
  assert.match(await text('#latest'), /Infrared.*estimated/);
  await page.click('#learn');
  await page.locator('.learn-pad button').filter({hasText: 'RED'}).click();
  await page.selectOption('dialog select', 'mute');
  await button('Save mapping');
  await page.reload();
  await page.click('[title="Press RED"]');
  assert.match(await text('output'), /MUTED 21/);
  await cmd('movie');
  assert.match(await text('#source'), /HDMI 2.*Playing/);
  await cmd('power');
  assert.match(await text('#latest'), /Confirm source power/);
  await page.click('[title="Configure Streamer"]');
  await page.selectOption('dialog select', 'on');
  await button('Save device');
  await cmd('power');
  assert.match(await text('#source'), /No active source/);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
  assert.equal(download.suggestedFilename(), 'conch-room.json');
  const room = restoreRoom(JSON.parse(await readFile(await download.path(), 'utf8')));
  assert.equal(room.audioTarget, 'tv');
  assert.equal(room.cec, false);
  assert.equal(room.rules.at(-1).command, 'mute');
  assert.match(compilePanel(room).source, /IR ONLY/);
  await page.click('[aria-label="Edit button RED"]');
  await button('Remove');
  assert.equal(await page.locator('[title="Press RED"]').count(), 0);
  await page.click('#settings-open');
  await button('Reset room');
  await button('Restore defaults');
  assert.equal(await text('#source'), 'Standby');
  await page.evaluate(() => localStorage.setItem('the-conch.room.v1', '{oops'));
  await page.reload();
  assert.match(await text('#warning'), /saved room/);
  await cmd('stream');
  assert.equal(await page.isVisible('#warning'), false);
  assert.deepEqual(remote, []);
});

test('single-file Island boots with networking disabled', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'conch-offline-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const html = join(dir, 'The-Island.html');
  await writeFile(html, await standalone());
  const page = await start(t);
  // WebKit's offline emulation also blocks file: navigation.
  const attempts = [];
  await page.route(/^https?:/, route => {
    attempts.push(route.request().url());
    return route.abort();
  });
  await page.goto(pathToFileURL(html).href);
  await page.context().setOffline(true);
  await page.click('[data-cmd=movie]');
  assert.match(await page.innerText('#source'), /HDMI 2.*Playing/);
  await page.click('[data-cmd=off]');
  assert.equal(await page.innerText('#source'), 'Standby');
  assert.deepEqual(attempts, []);
});

test('Island uses USB only on request and live IR preflights every route', async t => {
  const page = await start(t);
  const server = islandServer().listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  // Provide the browser's serial port boundary only. The actual controller,
  // UI, planner and byte framing execute in the browser.
  await page.addInitScript(() => {
    const saved = new Set();
    window.writes = [];
    window.sends = [];
    let reader;
    const port = Object.assign(new EventTarget(), {
      async open() {}, async close() {},
      readable: new ReadableStream({start(c) { reader = c; }}),
      writable: new WritableStream({write(bytes) {
        const packet = new TextDecoder().decode(bytes).trim();
        const [tag, id, op, key, hz] = packet.split(' ');
        window.writes.push(op);
        let answer = 'OK';
        if (op === 'HELLO') answer += ' CONCH_IR_1';
        if (op === 'LIST' && saved.size) answer += ' ' + [...saved].join(' ');
        if (op === 'LEARN') { saved.add(key); answer += ' 67 ' + hz; }
        if (op === 'SEND') window.sends.push(key);
        if (op === 'FORGET') saved.delete(key);
        reader.enqueue(new TextEncoder().encode([tag, id, answer].join(' ') + '\r\n'));
      }}),
    });
    Object.defineProperty(navigator, 'serial', {value: {requestPort: async () => port}});
  });
  await page.setViewportSize({width: 390, height: 850});
  await page.goto('http://127.0.0.1:' + server.address().port + '/');
  await page.click('[data-cmd=xbox]');
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  await page.click('#ir-open');
  await page.click('#ir-connect');
  await page.selectOption('#ir-device', 'bar');
  await page.selectOption('#ir-slot', 'bar.volumeUp');
  await page.selectOption('#ir-carrier', '40000');
  await page.click('#ir-learn');
  await page.click('#ir-confirm');
  await page.locator('#ir-status').filter({hasText: '67 pulses at 40 kHz'}).waitFor();
  assert.deepEqual(await page.evaluate(() => window.sends), []);
  await page.click('#ir-send');
  await page.locator('#ir-status').filter({hasText: 'Sent'}).waitFor();
  assert.equal(await page.innerText('output'), 'VOL 20');
  await page.click('#ir-live');
  await page.click('[data-cmd=volumeUp]');
  await page.locator('output').filter({hasText: '21'}).waitFor();
  await page.click('[data-cmd=power]');
  await page.waitForSelector('#ir-confirm');
  await page.click('#close');
  await page.click('[data-cmd=movie]');
  await page.locator('#latest').filter({hasText: 'Nothing sent'}).waitFor();
  assert.match(await page.innerText('#source'), /Xbox/);
  assert.equal(await page.isVisible('#ir-banner'), false);
  assert.deepEqual(await page.evaluate(() => window.sends), ['bar.volumeUp', 'bar.volumeUp']);
  await page.click('#ir-open');
  await page.click('#ir-forget');
  await page.click('#ir-confirm');
  await page.locator('#ir-state').filter({hasText: '0 of 36'}).waitFor();
  assert.ok(await page.isDisabled('#ir-send'));
  await page.click('#ir-disconnect');
  await page.waitForSelector('#ir-connect');
});
