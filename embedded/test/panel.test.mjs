import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFile, mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {captureApp, assertCleanCapture, assertAccessible} from '@lowtolerance/taf/testing';
import {pack} from '../../../TAF/embedded/protocol.mjs';
import {root, native, sources} from '../../../TAF/embedded/targets.mjs';
import {decode} from '../../../TAF/embedded/studio.mjs';
import {configure, configureDevice, createRoom, dispatch, observe, setRule} from '../src/conch.mjs';
import {compilePanel} from '../panel/compile.mjs';
import {writePanel} from '../build.mjs';

const keys = ['up', 'down', 'left', 'right', 'enter', 'escape', 'tab', 'backtab', 'b', 'home'];

async function nativeFrames(dir, trace) {
  const win = process.platform === 'win32';
  const exe = join(dir, win ? 'studio.exe' : 'studio');
  // Compile the original TAF Studio harness. The local copy resolves our own
  // generated registry first, without touching TAF or its pedalboard files.
  await copyFile(join(native, 'taf_shell.c'), join(dir, 'taf_shell.c'));
  execFileSync(process.env.CC || (win ? 'gcc' : 'cc'), [
    '-std=c11', '-Wall', '-Wextra', '-Werror', '-O2', '-DCONFIG_TAF_I2S=1', '-I', native,
    ...sources.map(file => join(file === 'taf_shell.c' ? dir : native, file)),
    join(root, 'esp32s3/native/studio.c'), '-o', exe,
  ], {stdio: 'inherit'});
  const open = ['home', 'down', 'down', 'down', 'enter'];
  const input = [...open, ...trace].map((key, i) => (i + 1) + ' ' + keys.indexOf(key) + '\n').join('');
  const lines = execFileSync(exe, {input, encoding: 'utf8'}).trim().split(/\r?\n/);
  assert.equal(lines.length, open.length + trace.length + 1);
  return lines.slice(open.length).map(line => decode(line).grid);
}

// Replay each prefix in desktop TAF and compare all 600 characters AND colors
// with the frame captured from the unmodified embedded event loop.
async function replay(t, room, trace) {
  const dir = await mkdtemp(fileURLToPath(new URL('../.test-', import.meta.url)));
  t.after(() => rm(dir, {recursive: true, force: true}));
  await writePanel(dir, room);
  const app = (await import(pathToFileURL(join(dir, 'island.mjs')))).default;
  const grids = await nativeFrames(dir, trace);
  const frames = [];
  for (const [i, grid] of grids.entries()) {
    const screen = await captureApp(app, {
      cols: 40, rows: 15, mouse: false, steps: trace.slice(0, i).map(key => ({key})),
    });
    assertCleanCapture(screen);
    assertAccessible(screen);
    const desktop = pack(screen.frame);
    assert.equal(desktop.length, 1200);
    const diff = desktop.findIndex((byte, j) => byte !== grid[j]);
    assert.equal(diff, -1, 'Native mismatch in frame ' + i + ' at byte ' + diff);
    frames.push(screen.frame.ch.join(''));
  }
  return frames;
}

test('TAF and native ESP32-S3 simulator agree on switching, volume, transport, remap and all off', async t => {
  const f = await replay(t, createRoom(), [
    'left', 'down', 'right', 'right', 'enter', 'up', 'enter', 'down', 'down', 'right', 'left',
    'down', 'enter', 'right', 'enter', 'up', 'enter',
  ]);
  assert.match(f[0], /THE CONCH.*TV off/);
  assert.match(f[1], /Xbox H1.*5 steps.*CEC/);
  assert.match(f[4], /Bar 22/);
  assert.match(f[5], /Bar 22 muted/);
  assert.match(f[7], /Stream H2 Play.*Movie night/);
  assert.match(f[10], /Pause .*Stream/);
  assert.match(f[11], /Stream H2 Play/);
  assert.match(f[13], /Xbox H1/);
  assert.match(f[14], /A +Watch TV/);
  assert.match(f[15], /Stream H2/);
  assert.match(f.at(-1), /TV off.*All off/);
});

test('an exported IR room respects a learned power guard, volume ceiling and TV output on both targets', async t => {
  const configured = configure(createRoom(), {cec: false, audioTarget: 'tv'});
  const room = setRule(dispatch(configured, 'stream').room, 'A', 'power');
  const f = await replay(t, {...room, volume: 99}, [
    'down', 'right', 'right', 'left', 'down', 'down', 'enter', 'up', 'enter',
  ]);
  assert.match(f[0], /IR ONLY.*Stream H2.*TV 99.*A +Source power/);
  assert.match(f[2], /TV 100.*IR \(estimated\)/);
  assert.match(f[3], /TV 100.*Volume limit/);
  assert.match(f[4], /TV 99/);
  assert.match(f[7], /Stream H2.*Blocked .*confirm source power/);
  assert.match(f[9], /TV off/);
});

test('panel generation is deterministic and handles restricted profiles without embedding arbitrary strings', () => {
  let room = configure(createRoom(), {cec: false, audioTarget: 'tv'});
  room = configureDevice(room, 'bar', {name: '私人 <room>', protocols: ['cec']});
  room = observe(observe(room, 'xbox', 'on'), 'stream', 'on');
  const built = compilePanel(room);
  assert.ok(built.source.length <= 32768);
  assert.deepEqual(compilePanel(room), built);
  assert.doesNotMatch(built.desktop, /私人|fetch\(/);
  assert.throws(() => compilePanel({...room, volume: '200'}), TypeError);
});
