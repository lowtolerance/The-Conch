import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUTTONS, COMMANDS, configure, configureDevice, createRoom, dispatch, observe,
  press, removeRule, restoreRoom, setRule,
} from '../src/conch.mjs';

const appliance = (room, id) => room.devices.find(d => d.id === id);
const steps = result => result.trace.map(t => [t.device, t.command]);

test('Xbox selection reconciles the room once and leaves the previous state untouched', () => {
  const initial = createRoom();
  const result = dispatch(initial, 'xbox');
  assert.equal(result.ok, true);
  assert.deepEqual(initial, createRoom());
  assert.deepEqual(steps(result), [
    ['xbox', 'Power on'], ['tv', 'Power on'], ['tv', 'Select HDMI 1'],
    ['bar', 'Power on'], ['tv', 'Audio to Soundbar'],
  ]);
  assert.ok(result.trace.every(t => t.protocol === 'cec' && t.confidence === 'confirmed' && t.why));
  assert.equal(result.room.activeSource, 'xbox');
  assert.equal(result.room.input, 'HDMI 1');
  assert.equal(result.room.output, 'bar');
  assert.deepEqual(dispatch(result.room, 'xbox').trace, []);
});

test('movie night, playback, navigation and standby target the right devices', () => {
  const xbox = press(createRoom(), 'A').room;
  assert.deepEqual(steps(dispatch(xbox, 'play')), [['xbox', 'Play']]);
  const movie = press(xbox, 'C');
  assert.deepEqual(steps(movie), [
    ['stream', 'Power on'], ['tv', 'Select HDMI 2'], ['xbox', 'Power off'], ['stream', 'Play'],
  ]);
  assert.equal(movie.room.playing, true);
  assert.deepEqual(dispatch(movie.room, 'movie').trace, []);
  for (const command of ['up', 'down', 'left', 'right', 'ok', 'back', 'home', 'pause']) {
    assert.deepEqual(steps(dispatch(movie.room, command)), [['stream', COMMANDS[command]]]);
  }
  const off = dispatch(movie.room, 'off');
  assert.deepEqual(steps(off), [['stream', 'Power off'], ['bar', 'Power off'], ['tv', 'Power off']]);
  assert.deepEqual(off.room, createRoom());
  assert.deepEqual(dispatch(off.room, 'off').trace, []);
});

test('audio follows the selected output and falls back per device or for the room', () => {
  const first = dispatch(createRoom(), 'stream').room;
  const louder = dispatch(first, 'volumeUp');
  assert.deepEqual(steps(louder), [['bar', 'Volume up']]);
  assert.equal(louder.room.volume, 21);
  const tv = configure(louder.room, { audioTarget: 'tv' });
  const quieter = dispatch(configureDevice(tv, 'tv', { protocols: ['ir'] }), 'volumeDown');
  assert.deepEqual(steps(quieter), [['tv', 'Audio to TV'], ['bar', 'Power off'], ['tv', 'Volume down']]);
  assert.deepEqual(quieter.trace.map(t => t.protocol), ['ir', 'cec', 'ir']);
  assert.equal(quieter.room.volume, 20);
  const muted = dispatch(configure(first, { cec: false }), 'mute');
  assert.equal(muted.room.muted, true);
  assert.equal(muted.trace[0].protocol, 'ir');
  assert.equal(muted.trace[0].confidence, 'estimated');
  assert.match(muted.trace[0].why, /disabled/);
  assert.equal(dispatch(muted.room, 'mute').room.muted, false);
  assert.deepEqual(dispatch({ ...first, volume: 100 }, 'volumeUp').trace, []);
  assert.deepEqual(dispatch({ ...first, volume: 0 }, 'volumeDown').trace, []);
});

test('a missing route rolls back a whole scene, including earlier simulated sends', () => {
  const room = configureDevice(configure(createRoom(), { cec: false }), 'bar', { protocols: ['cec'] });
  const before = structuredClone(room);
  for (const result of [dispatch(room, 'movie'), press(room, 'A')]) {
    assert.equal(result.ok, false);
    assert.match(result.reason, /Soundbar/);
    assert.deepEqual(result.trace, []);
    assert.deepEqual(result.room, before);
  }
  assert.throws(() => setRule(room, 'B', 'movie'), /No available/);
  assert.throws(() => setRule(room, 'A', 'mute'), /No available/);
  assert.ok(dispatch(configure(room, { audioTarget: 'tv' }), 'movie').ok);
});

test('power toggles cannot guess unknown or estimated state, even through a mapping', () => {
  const room = configure(createRoom(), { cec: false });
  const selected = dispatch(setRule(room, 'RED', 'power'), 'xbox').room;
  assert.equal(appliance(selected, 'xbox').confidence, 'estimated');
  const unknown = observe(selected, 'xbox', 'unknown');
  for (const state of [room, selected, unknown]) {
    const attempt = dispatch(state, 'power');
    assert.equal(attempt.ok, false);
    assert.deepEqual(attempt.room, state);
    assert.deepEqual(attempt.trace, []);
  }
  assert.equal(press(unknown, 'RED').ok, false);
  const confirmed = observe(unknown, 'xbox', 'on');
  const off = press(confirmed, 'RED');
  assert.deepEqual(steps(off), [['xbox', 'Power off']]);
  assert.equal(off.room.activeSource, null);
  assert.equal(appliance(off.room, 'tv').power, 'on');
  assert.equal(appliance(off.room, 'xbox').confidence, 'estimated');
  assert.equal(dispatch(off.room, 'play').ok, false);
  assert.equal(observe(confirmed, 'tv', 'off').activeSource, null);
});

test('buttons learn and replace one mapping, persist locally, and can be cleared', () => {
  let room = configureDevice(createRoom(), 'tv', { name: '  Salon 📺  ' });
  for (const id of BUTTONS) room = setRule(room, id, 'stream');
  room = setRule(room, 'A', 'movie');
  const restored = restoreRoom(JSON.parse(JSON.stringify(room)));
  assert.equal(appliance(restored, 'tv').name, 'Salon 📺');
  assert.deepEqual(restored, room);
  assert.equal(restored.rules.length, BUTTONS.length);
  assert.equal(press(restored, 'A').room.playing, true);
  assert.equal(press(restored, 'GREEN').room.playing, false);
  assert.equal(press(removeRule(restored, 'A'), 'A').ok, false);
  restored.devices[0].protocols.pop();
  assert.equal(room.devices[0].protocols.length, 2);
});

test('invalid mappings, ambiguous identity and malformed saves fail closed', () => {
  const room = createRoom();
  for (const command of ['__proto__', 'constructor', 'play;off', ['play'], null]) {
    assert.throws(() => setRule(room, 'A', command), TypeError);
    assert.equal(dispatch(room, command).ok, false);
  }
  assert.throws(() => setRule(room, 'E', 'play'), TypeError);
  assert.throws(() => configure(room, { audioTarget: 'stream' }), TypeError);
  for (const patch of [{ name: ' tv' }, { name: '\n' }, { protocols: [] }, { protocols: ['fake'] }]) {
    assert.throws(() => configureDevice(room, 'bar', patch), TypeError);
  }
  for (const bad of [
    { version: 2 }, { volume: 101 }, { activeSource: 'tv' }, { playing: true },
    { devices: room.devices.slice(1) }, { rules: [...room.rules, room.rules[0]] },
    { rules: [{ button: 'A', command: 'play', run: 'script' }] }, { unknown: 'field' },
  ]) assert.throws(() => restoreRoom({ ...room, ...bad }), TypeError);
  assert.deepEqual(room, createRoom());
});

test('a saturated volume step cannot inadvertently change outputs', () => {
  const xbox = dispatch(createRoom(), 'xbox').room;
  const room = configure(xbox, {audioTarget: 'tv'});
  for (const [volume, action] of [[100, 'volumeUp'], [0, 'volumeDown']]) {
    const previous = {...room, volume};
    const result = dispatch(previous, action);
    assert.equal(result.ok, true);
    assert.deepEqual(result.trace, []);
    assert.deepEqual(result.room, previous);
  }
});

test('learning distinguishes unreachable sources from an existing direct route', () => {
  const cecTV = configureDevice(createRoom(), 'tv', {protocols: ['cec']});
  const stranded = configure(cecTV, {cec: false});
  for (const action of ['movie', 'play', 'ok', 'volumeUp']) {
    assert.throws(() => setRule(stranded, 'RED', action), /No available/);
  }
  const playing = configure(dispatch(cecTV, 'xbox').room, {cec: false});
  const mapped = setRule(setRule(playing, 'RED', 'play'), 'GREEN', 'volumeUp');
  assert.equal(press(mapped, 'RED').trace[0].device, 'xbox');
  assert.equal(press(mapped, 'GREEN').trace[0].device, 'bar');
});
