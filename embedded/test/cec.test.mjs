import test from 'node:test';
import assert from 'node:assert/strict';
import {openCommand, routeRoom} from '../src/cec.mjs';
import {IR_SLOTS} from '../src/infrared.mjs';
import {configureDevice, createRoom, dispatch} from '../src/conch.mjs';

const config = {ownPath: '3000', xboxAddress: 4, xboxPath: '1000', streamAddress: 8, streamPath: '2000'};

test('CEC addressing accepts explicit topologies and rejects collisions, impossible paths and injection', () => {
  assert.equal(openCommand(config), 'CEC OPEN 3000 4 1000 8 2000');
  assert.equal(openCommand({...config, xboxPath: '1b00', streamAddress: 11}), 'CEC OPEN 3000 4 1B00 11 2000');
  for (const ownPath of ['0000', '3002', 'ffff', 'aa0b', '10', 'x100', '1000', '4000\n', {}, null])
    assert.throws(() => openCommand({...config, ownPath}));
  for (const xboxAddress of [0, 5, 8, 14, 15, -1, '4', '4\nSEND'])
    assert.throws(() => openCommand({...config, xboxAddress}));
});

function channel(learned, results) {
  const keys = new Set(IR_SLOTS.map(s => s.key));
  const writes = [];
  return {
    writes, slots: {valid: key => keys.has(key), learned: new Set(learned)},
    request: async line => { writes.push(line); return results.shift(); },
    stopped: () => false, delay: async () => {},
  };
}

test('preflight checks required IR-only signals before the first CEC action', async () => {
  const room = configureDevice(createRoom(), 'bar', {protocols: ['ir']});
  const plan = dispatch(room, 'xbox');
  const missing = channel([], []);
  await assert.rejects(routeRoom(room, plan, missing), /Learn bar.powerOn/);
  assert.deepEqual(missing.writes, []);
  const mixed = channel(['bar.powerOn'], ['ACK', 'ACK', 'BROADCAST', 'IR', 'ACK']);
  const result = await routeRoom(room, plan, mixed);
  assert.equal(mixed.writes[3], 'CEC RUN bar.powerOn xbox IR');
  assert.equal(result.trace[3].delivery, 'IR');
  assert.equal(result.trace[2].delivery, 'BROADCAST');
  assert.equal(result.room.devices[2].confidence, 'estimated');
  assert.equal(plan.room.devices[2].confidence, 'confirmed');
  const injected = {...plan, trace: [...plan.trace, {...plan.trace[0], signal: 'tv.powerOn\nSEND'}]};
  const blocked = channel(['bar.powerOn'], []);
  await assert.rejects(routeRoom(room, injected, blocked), /Invalid hardware route/);
  assert.equal(blocked.writes.length, 0);
});

test('partial execution reports delivered steps, with no retry for ambiguous or refused sends', async () => {
  const room = createRoom();
  const plan = dispatch(room, 'xbox');
  for (const status of ['UNCERTAIN', 'REFUSED', 'BUSY', 'INACTIVE', 'TIMEOUT', '', 'bad']) {
    const link = channel(['tv.powerOn'], ['ACK', status]);
    await assert.rejects(routeRoom(room, plan, link), e =>
      e.trace.length === 1 && e.trace[0].delivery === 'ACK' && /1 of 5/.test(e.message));
    assert.deepEqual(link.writes, ['CEC RUN xbox.powerOn xbox ONLY', 'CEC RUN tv.powerOn xbox AUTO']);
  }
  const link = channel(['tv.powerOn'], ['ACK', 'IR_UNSUPPORTED']);
  link.stopped = () => link.writes.length === 2;
  await assert.rejects(routeRoom(room, plan, link), e =>
    /Stopped/.test(e.message) && e.trace[1].protocol === 'ir' && e.trace[1].confidence === 'estimated');
  assert.equal(link.writes.length, 2);
  assert.deepEqual(room, createRoom());
});
