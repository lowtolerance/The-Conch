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
  assert.equal(ir.cecSupported, true);
  assert.equal(ir.cecActive, false);
  await ir.openCEC({ownPath:'3000', xboxAddress:4, xboxPath:'1000', streamAddress:8, streamPath:'2000'});
  assert.equal(await ir.queryPower('tv'), 'on');
  const live = createRoom();
  const started = await ir.runRoom(live, dispatch(live, 'xbox'));
  assert.deepEqual(started.trace.map(s => s.delivery), ['ACK', 'ACK', 'BROADCAST', 'IR_NACK', 'IR_NACK']);
  assert.ok(started.trace.every(s => s.confidence === 'estimated'));
  assert.equal(started.room.devices[0].confidence, 'estimated');
  assert.equal(started.room.devices[1].confidence, 'estimated');
  const up = await ir.runRoom(started.room, dispatch(started.room, 'volumeUp'));
  assert.equal(up.trace[0].protocol, 'ir');
  assert.equal(up.room.volume, 21);
  assert.equal(sent.length, 10, 'the host must never duplicate the board fallback');
  const onlyCEC = configureDevice(up.room, 'bar', {protocols: ['cec']});
  await assert.rejects(ir.runRoom(onlyCEC, dispatch(onlyCEC, 'volumeUp')), /no enabled IR/);
  const onlyIR = configureDevice(up.room, 'bar', {protocols: ['ir']});
  const direct = await ir.runRoom(onlyIR, dispatch(onlyIR, 'volumeUp'));
  assert.equal(direct.trace[0].delivery, 'IR');
  await ir.learn('bar.volumeUp', 38000);
  assert.equal(ir.cecActive, false);
  await assert.rejects(ir.runRoom(onlyIR, dispatch(onlyIR, 'volumeUp')), /inactive/);
  await ir.closeCEC();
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
      else if (command === 'CAPS') respond('ERR COMMAND');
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
