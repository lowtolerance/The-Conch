import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {Readable} from 'node:stream';
import test from 'node:test';
import assert from 'node:assert/strict';
import {IRController, IR_SLOTS} from '../src/infrared.mjs';
import {configure, configureDevice, createRoom, dispatch, press} from '../src/conch.mjs';
import {firmware} from './ir-host.mjs';

test('Web Serial controller exchanges real C5 frames with the C firmware service', async t => {
  const exe = firmware(t);
  const child = spawn(exe, ['--serial'], {stdio: ['pipe', 'pipe', 'inherit']});
  const closed = once(child, 'close');
  // Windows keeps the executable locked until its process exits. Always
  // release it before the test hook removes the temporary build directory.
  try {
    await exerciseTransport(child);
  } finally {
    if (child.exitCode === null) child.kill();
    await closed;
  }
});

async function exerciseTransport(child) {
  const sent = [], pauses = [];
  const port = Object.assign(new EventTarget(), {
    open: async opts => assert.equal(opts.baudRate, 115200),
    close: async () => child.stdin.end(),
    readable: Readable.toWeb(child.stdout),
    writable: new WritableStream({write(bytes) {
      const command = new TextDecoder().decode(bytes).trim().slice(12);
      if (command.startsWith('SEND ')) sent.push(command.slice(5));
      child.stdin.write(bytes);
    }}),
  });
  const ir = new IRController({requestPort: async () => port}, async ms => pauses.push(ms));
  assert.ok(ir.supported);
  await ir.connect();
  assert.equal(ir.connected, true);
  assert.equal(ir.slots.size, 0);
  const first = ir.learn('tv.powerOn', 38000);
  await assert.rejects(ir.learn('tv.powerOff', 38000), /in progress/);
  assert.deepEqual(await first, {count: 67, hz: 38000});
  await assert.rejects(ir.learn('tv.powerOn\nSEND', 36000), /slot/);
  await assert.rejects(ir.learn('tv.powerOn', 12345), /carrier/);
  const room = configureDevice(configure(createRoom(), {cec: false}), 'bar', {name: 'Home Cinema'});
  const xbox = press(room, 'A');
  await assert.rejects(ir.run(xbox.trace), /tv.hdmi1/);
  await assert.rejects(ir.run(dispatch(createRoom(), 'xbox').trace), /infrared route/);
  assert.deepEqual(sent, []);
  for (const slot of IR_SLOTS) {
    assert.ok(slot.label && slot.key.length <= 15);
    await ir.learn(slot.key, 56000);
  }
  await ir.run(xbox.trace);
  assert.equal(ir.slots.size, 36);
  assert.deepEqual(sent, ['xbox.powerOn', 'tv.powerOn', 'tv.hdmi1', 'bar.powerOn', 'tv.audioBar']);
  assert.deepEqual(pauses, [1200, 1200, 200, 1200]);
  await ir.run(dispatch(xbox.room, 'movie').trace);
  assert.deepEqual(sent.slice(-4), ['stream.powerOn', 'tv.hdmi2', 'xbox.powerOff', 'stream.play']);
  await ir.forget('tv.hdmi1');
  await assert.rejects(ir.send('tv.hdmi1'), /Learn/);
  await assert.rejects(ir.run(xbox.trace), /tv.hdmi1/);
  assert.equal(sent.length, 9);
  await ir.send('bar.mute');
  assert.equal(sent.at(-1), 'bar.mute');
  await ir.disconnect();
  assert.equal(ir.connected, false);
  assert.equal(ir.slots.size, 0);
}

test('fragmented replies, stale IDs, capture failure, cancel and USB loss cannot trigger retries', async () => {
  let rx, lost = 0;
  const sent = [];
  const port = Object.assign(new EventTarget(), {
    open: async () => {}, close: async () => {},
    readable: new ReadableStream({start(controller) { rx = controller; }}),
    writable: new WritableStream({write(bytes) {
      const line = new TextDecoder().decode(bytes);
      const command = line.trim().slice(12);
      const respond = text => {
        for (const chunk of ['boot\r\nC5 outdated OK\n', line.slice(0, 4), line.slice(4, 12), text, '\r', '\n'])
          rx.enqueue(new TextEncoder().encode(chunk));
      };
      if (command === 'HELLO') respond('OK CONCH_IR_1');
      else if (command === 'LIST') respond('OK tv.volumeUp tv.volumeDown');
      else if (command.startsWith('LEARN')) respond('ERR TIMEOUT');
      else if (command.startsWith('SEND')) {
        sent.push(command);
        if (sent.length === 1) respond('OK');
        else port.dispatchEvent(new Event('disconnect'));
      }
    }}),
  });
  const ir = new IRController({requestPort: async () => port}, async () => ir.stop());
  ir.onDisconnect = () => lost++;
  await ir.connect();
  await assert.rejects(ir.learn('tv.volumeUp', 38000), /timed out/);
  const trace = ['tv.volumeUp', 'tv.volumeDown'].map(signal => ({signal, protocol: 'ir', device: 'tv'}));
  await assert.rejects(ir.run(trace), /Stopped after 1/);
  await assert.rejects(ir.run(trace), /disconnected/);
  assert.equal(lost, 1);
  assert.equal(ir.connected, false);
  assert.equal(ir.busy, false);
  assert.deepEqual(sent, ['SEND tv.volumeUp', 'SEND tv.volumeUp']);
});
