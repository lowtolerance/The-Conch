import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {firmware} from './ir-host.mjs';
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

test('The Island drives the native CEC service and learned IR fallback over local serial', async t => {
  const server = islandServer().listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const page = await start(t);
  const child = spawn(firmware(t), ['--serial'], {stdio: ['pipe', 'pipe', 'inherit']});
  const closed = once(child, 'close');
  const calls = [];
  try {
    const replies = createInterface({input: child.stdout, crlfDelay: Infinity});
    await page.exposeFunction('serialExchange', async packet => {
      calls.push(packet.trim().slice(12));
      const response = once(replies, 'line');
      child.stdin.write(packet);
      return (await response)[0] + '\r\n';
    });
    await page.addInitScript(() => {
      let rx;
      const port = Object.assign(new EventTarget(), {
        async open() {}, async close() {},
        readable: new ReadableStream({start(c) { rx = c; }}),
        writable: new WritableStream({async write(bytes) {
          const reply = await window.serialExchange(new TextDecoder().decode(bytes));
          rx.enqueue(new TextEncoder().encode(reply));
        }}),
      });
      Object.defineProperty(navigator, 'serial', {value: {requestPort: async () => port}});
    });
    await page.setViewportSize({width: 390, height: 844});
    await page.goto('http://127.0.0.1:' + server.address().port + '/');
    await page.click('#ir-open');
    await page.click('#ir-connect');
    for (const slot of ['tv.audioBar', 'bar.powerOn']) {
      await page.selectOption('#ir-device', slot.split('.')[0]);
      await page.selectOption('#ir-slot', slot);
      await page.click('#ir-learn');
      await page.click('#ir-confirm');
      await page.locator('#ir-status').filter({hasText: '67 pulses'}).waitFor();
    }
    assert.ok(!calls.some(c => c.startsWith('CEC')));
    await page.click('#cec-tab');
    await page.fill('#cec-own-path', '1000');
    await page.click('#cec-open');
    await page.locator('#ir-status').filter({hasText: 'distinct'}).waitFor();
    assert.ok(!calls.some(c => c.startsWith('CEC')));
    await page.fill('#cec-own-path', '3100');
    await page.click('#cec-open');
    await page.click('#cec-query');
    await page.locator('#ir-status').filter({hasText: 'confirmed on'}).waitFor();
    assert.ok(!calls.some(c => c.startsWith('CEC RUN')));
    await page.click('#cec-live');
    await page.click('[data-cmd=xbox]');
    await page.locator('#latest').filter({hasText: 'fallback'}).waitFor({timeout: 12000});
    await page.click('#latest summary');
    const trace = await page.innerText('#latest');
    assert.match(trace, /HDMI-CEC.*estimated/);
    assert.match(trace, /Infrared.*estimated/);
    assert.match(trace, /No CEC address acknowledgement/);
    assert.deepEqual(calls.filter(c => c.startsWith('CEC RUN') || c.startsWith('SEND')), [
      'CEC RUN xbox.powerOn xbox ONLY', 'CEC RUN tv.hdmi1 xbox ONLY',
      'CEC RUN bar.powerOn xbox AUTO', 'CEC RUN tv.audioBar xbox AUTO',
    ]);
    await page.click('[data-cmd=movie]');
    await page.locator('#latest').filter({hasText: 'no enabled IR backup'}).waitFor();
    assert.equal(await page.isVisible('#ir-banner'), false);
    assert.match(await page.innerText('#source'), /Xbox/);
    await page.click('#ir-open');
    await page.click('#cec-close');
    await page.waitForSelector('#cec-open');
    assert.equal(calls.at(-1), 'CEC CLOSE');
    await page.reload();
    assert.equal(await page.isVisible('#ir-banner'), false);
    assert.equal(calls.filter(c => c.startsWith('CEC OPEN')).length, 1);
  } finally {
    child.kill();
    await closed;
  }
});

test('phone connects locally, discovers sources, assigns a path and stops on a lost Wi-Fi send', async t => {
  const {createServer} = await import('node:http');
  const {gzipSync} = await import('node:zlib');
  const html = gzipSync((await standalone()).replace('<head>', '<head><meta name="conch-board" content="7">'));
  const page = await start(t);
  const child = spawn(firmware(t), ['--wifi'], {stdio: ['pipe', 'pipe', 'inherit']});
  const closed = once(child, 'close');
  const replies = createInterface({input: child.stdout, crlfDelay: Infinity});
  const key = 'ab'.repeat(16);
  const commands = [];
  const server = createServer(async (req, res) => {
    if (req.url === '/') return res.writeHead(200, {'Content-Type':'text/html', 'Content-Encoding':'gzip'}).end(html);
    if (req.method !== 'POST' || req.headers['x-conch'] !== '7' ||
        req.headers.origin !== 'http://' + req.headers.host) return res.writeHead(403).end();
    if (req.url === '/pair') return res.end(key);
    if (req.url !== '/command' || req.headers['x-session'] !== key) return res.writeHead(403).end();
    let packet = '';
    for await (const data of req) packet += data;
    const response = once(replies,'line');
    child.stdin.write(packet + '\n');
    const [line] = await response;
    // Chromium may repeat the HTTP POST after a reset. Count only commands
    // accepted by the exact sequence guard used by the S3 HTTP handler.
    if (line === 'REJECTED') return res.writeHead(403).end();
    commands.push(packet.slice(12));
    assert.equal(packet.slice(3,11),commands.length.toString(16).padStart(8,'0'));
    if (packet.includes('CEC RUN bar.volumeUp')) {
      const duplicate = once(replies, 'line');
      child.stdin.write(packet + '\n');
      assert.equal((await duplicate)[0], 'REJECTED');
      return res.destroy();
    }
    res.end(line);
  }).listen(0, '127.0.0.1');
  try {
    await once(server,'listening');
    await page.setViewportSize({width: 375,height: 812});
    await page.goto('http://127.0.0.1:' + server.address().port + '/');
    await page.click('#ir-open');
    assert.deepEqual(commands, []);
    await page.click('#wifi-connect');
    for (const slot of ['bar.powerOn','tv.audioBar','bar.volumeUp']) {
      await page.selectOption('#ir-device',slot.split('.')[0]);
      await page.selectOption('#ir-slot',slot);
      await page.click('#ir-learn');
      await page.click('#ir-confirm');
      await page.locator('#ir-status').filter({hasText:'67 pulses'}).waitFor();
    }
    await page.click('#cec-tab');
    await page.click('#cec-open');
    await page.click('#cec-scan');
    await page.locator('#ir-status').filter({hasText:'Found 3'}).waitFor();
    assert.deepEqual(commands.slice(-5),[0,5,4,8,11].map(n => 'CEC PROBE ' + n));
    assert.ok(!commands.some(c => c.includes('RUN') || c.includes('SEND')));
    await page.click('#cec-close');
    await page.selectOption('#found-xbox','4');
    assert.equal(await page.inputValue('#cec-xbox-path'),'1200');
    await page.click('#cec-open');
    await page.click('#cec-live');
    await page.click('[data-cmd=xbox]');
    await page.locator('#latest').filter({hasText:'fallback for 2 of 5'}).waitFor({timeout: 15000});
    await page.click('[data-cmd=volumeUp]');
    await page.locator('#latest').filter({hasText:'Wi-Fi session lost'}).waitFor();
    assert.equal(await page.isVisible('#ir-banner'), false);
    assert.deepEqual(commands.filter(c => c.includes('RUN') || c.includes('SEND')), [
      'CEC RUN xbox.powerOn xbox ONLY', 'CEC RUN tv.powerOn xbox ONLY',
      'CEC RUN tv.hdmi1 xbox ONLY', 'CEC RUN bar.powerOn xbox AUTO',
      'CEC RUN tv.audioBar xbox AUTO', 'CEC RUN bar.volumeUp xbox AUTO',
    ]);
  } finally {
    server.close();
    child.kill();
    await closed;
  }
});
