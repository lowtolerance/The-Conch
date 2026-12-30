// Hardware route preparation. The board owns ACK interpretation and the one
// permitted IR substitution. A serial timeout is never a reason to send again.
import {restoreRoom} from './ocean.mjs';

const errors = new Map(Object.entries({
  INACTIVE: 'CEC is inactive. Open the bus again.',
  OCCUPIED: 'Logical address E is in use. The Conch did not claim it.',
  INVALID: 'Check the CEC addresses and device configuration.',
  BUSY: 'The CEC bus is busy or held low. Check the interface.',
  UNCERTAIN: 'CEC delivery is uncertain. No IR retry was attempted.',
  REFUSED: 'The device refused the CEC request.',
  TIMEOUT: 'No matching CEC reply arrived.',
  NACK: 'No CEC acknowledgement and no enabled IR backup.',
  UNSUPPORTED: 'Unsupported CEC command and no enabled IR backup.',
  MISSING: 'The IR backup is missing.',
  DAMAGED: 'The IR backup is damaged.',
  RMT: 'IR transmission failed.',
  STORAGE: 'Unable to read the learned signal.',
}));

export function failure(status) {
  return Error(errors.get(status) ?? 'Unexpected hardware reply. Check the device before retrying.');
}

export function openCommand(config) {
  const paths = [config.ownPath, config.xboxPath, config.streamPath].map(path => {
    if (typeof path !== 'string' || !/^[1-9a-f]{1,4}0{0,3}$/i.test(path) ||
        path.length !== 4 || path.toUpperCase() === 'FFFF')
      throw Error('Use a four-digit HDMI path with only trailing zeros, such as 1000.');
    return path.toUpperCase();
  });
  const {xboxAddress: xbox, streamAddress: stream} = config;
  if (![4, 8, 11].includes(xbox) || ![4, 8, 11].includes(stream) || xbox === stream ||
      new Set(paths).size !== paths.length) throw Error('Assign distinct physical paths and playback addresses.');
  return ['CEC OPEN', paths[0], xbox, paths[1], stream, paths[2]].join(' ');
}

const receipts = new Map(Object.entries({
  ACK: 'CEC acknowledged delivery. Appliance state is unverified.',
  BROADCAST: 'CEC broadcast transmitted. The selected input is unverified.',
  IR_NACK: 'No CEC address acknowledgement. Sent the learned IR signal once.',
  IR_UNSUPPORTED: 'CEC command unsupported. Sent the learned IR signal once.',
  IR: 'Sent the learned IR signal once.',
}));

export async function routeRoom(previous, plan, {slots, request, stopped, delay}) {
  if (!plan?.ok || !Array.isArray(plan.trace)) throw Error('Cannot execute a rejected plan.');
  const room = restoreRoom(plan.room);
  const source = room.activeSource ?? 'none';
  const trace = [];
  const steps = plan.trace.map(step => {
    const target = previous.devices.find(d => d.id === step.device);
    const signal = step.signal;
    if (!target || !target.protocols.includes(step.protocol) || !slots.valid(signal) ||
        !signal.startsWith(target.id + '.')) throw Error('Invalid hardware route. Nothing sent.');
    const direct = step.protocol === 'ir';
    const backup = target.protocols.includes('ir') && slots.learned.has(signal);
    if (direct && !backup) throw Error('Learn ' + signal + ' first. Nothing sent.');
    return {step, direct, backup};
  });

  for (const {step, direct, backup} of steps) {
    try {
      if (stopped()) throw Error('Stopped before the next command.');
      const mode = direct ? 'IR' : backup ? 'AUTO' : 'ONLY';
      const status = await request(['CEC RUN', step.signal, source, mode].join(' '));
      if (!receipts.has(status) || (direct && status !== 'IR') ||
          (!direct && (status === 'IR' || (status.startsWith('IR_') && !backup)))) throw failure(status);
      const protocol = status.startsWith('IR') ? 'ir' : 'cec';
      const why = step.why + ' ' + receipts.get(status);
      trace.push({...step, protocol, confidence: 'estimated', why, delivery: status});
      if (/\.power(On|Off)$/.test(step.signal))
        room.devices.find(d => d.id === step.device).confidence = 'estimated';
      if (trace.length < steps.length && !stopped()) await delay(step.signal.endsWith('.powerOn') ? 1200 : 200);
    } catch (e) {
      const error = Error(step.signal + ' — ' + e.message + ' Completed ' + trace.length +
        ' of ' + steps.length + ' steps.');
      error.trace = trace;
      throw error;
    }
  }
  const backups = trace.filter(t => t.delivery.startsWith('IR_')).length;
  const reason = backups ? 'Used learned IR fallback for ' + backups + ' of ' + trace.length + ' steps.' :
    trace.at(-1)?.why ?? plan.reason;
  return {...plan, room, trace, reason};
}
