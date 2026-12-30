// The Ocean is a local catalog of simulated devices. Profiles describe roles,
// not claims about the command sets of any particular retail product.
export const PROTOCOLS = Object.freeze({
  cec: Object.freeze({ name: 'HDMI-CEC', confidence: 'confirmed' }),
  ir: Object.freeze({ name: 'Infrared', confidence: 'estimated' }),
});

export const COMMANDS = Object.freeze({
  xbox: 'Play Xbox', stream: 'Watch TV', movie: 'Movie night',
  off: 'All off', power: 'Source power',
  volumeUp: 'Volume up', volumeDown: 'Volume down', mute: 'Mute',
  play: 'Play', pause: 'Pause', up: 'Up', down: 'Down', left: 'Left',
  right: 'Right', ok: 'Select', back: 'Back', home: 'Home',
});

export const BUTTONS = Object.freeze(['A', 'B', 'C', 'D', 'RED', 'GREEN', 'YELLOW', 'BLUE']);

const power = ['powerOn', 'powerOff'];
const audio = ['volumeUp', 'volumeDown', 'mute'];
export const CAPABILITIES = Object.freeze({
  display: Object.freeze([...power, ...audio, 'selectInput', 'selectAudio']),
  audio: Object.freeze([...power, ...audio]),
  source: Object.freeze([...power, 'play', 'pause', 'up', 'down', 'left', 'right', 'ok', 'back', 'home']),
});

const profiles = [
  { id: 'tv', name: 'TV', role: 'display' },
  { id: 'bar', name: 'Soundbar', role: 'audio' },
  { id: 'xbox', name: 'Xbox', role: 'source', input: 'HDMI 1' },
  { id: 'stream', name: 'Streamer', role: 'source', input: 'HDMI 2' },
];
const sources = profiles.filter(p => p.role === 'source');
const defaults = ['xbox', 'stream', 'movie', 'off'];

export function createRoom() {
  return {
    version: 1,
    devices: profiles.map(p => ({ ...p, protocols: ['cec', 'ir'], power: 'off', confidence: 'confirmed' })),
    activeSource: null, input: null, output: null,
    audioTarget: 'bar', volume: 20, muted: false, playing: false, cec: true,
    rules: defaults.map((command, i) => ({ button: BUTTONS[i], command })),
  };
}

function ensure(condition, message) {
  if (!condition) throw new TypeError(message);
}

function fields(value, keys, message) {
  ensure(value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).every(key => keys.includes(key)), message);
}

export function device(room, id) {
  const match = room.devices.find(item => item.id === id);
  ensure(match, 'Choose a device in this room.');
  return match;
}

function validateDevice(item, profile) {
  fields(item, [...Object.keys(profile), 'protocols', 'power', 'confidence'], 'Invalid device profile.');
  ensure(item.id === profile.id && item.role === profile.role && item.input === profile.input,
    'Device does not match its profile.');
  ensure(typeof item.name === 'string' && item.name.trim() && Array.from(item.name).length <= 24 &&
    !/[\p{Cc}\p{Cs}]/u.test(item.name), 'Use a device name of 1–24 characters.');
  ensure(Array.isArray(item.protocols) && item.protocols.length >= 1 && item.protocols.length <= 2 &&
    new Set(item.protocols).size === item.protocols.length &&
    item.protocols.every(p => typeof p === 'string' && Object.hasOwn(PROTOCOLS, p)),
    'Select at least one supported protocol.');
  ensure(item.power === 'unknown' ? item.confidence === 'unknown' :
    ['on', 'off'].includes(item.power) && ['estimated', 'confirmed'].includes(item.confidence),
    'Invalid power state or confidence.');
  return { ...profile, name: item.name.trim(), protocols: [...item.protocols],
    power: item.power, confidence: item.confidence };
}

function validateRule(rule) {
  fields(rule, ['button', 'command'], 'Invalid button mapping.');
  ensure(BUTTONS.includes(rule.button), 'Choose a supported button.');
  ensure(typeof rule.command === 'string' && Object.hasOwn(COMMANDS, rule.command), 'Choose a supported command.');
  return { button: rule.button, command: rule.command };
}

// Treat local storage as input. Rebuild the entire object, including all
// nested arrays, so callers never share mutable references with stored data.
export function restoreRoom(value) {
  fields(value, Object.keys(createRoom()), 'Invalid room data.');
  ensure(value.version === 1, 'Unsupported room version.');
  ensure(Array.isArray(value.devices) && value.devices.length === profiles.length, 'Invalid room devices.');
  const devices = profiles.map((p, i) => validateDevice(value.devices[i], p));
  ensure(new Set(devices.map(d => d.name.toLowerCase())).size === devices.length,
    'Give each device a different name.');
  ensure(typeof value.cec === 'boolean' && typeof value.muted === 'boolean' &&
    typeof value.playing === 'boolean' && Number.isInteger(value.volume) && value.volume >= 0 &&
    value.volume <= 100, 'Invalid simulator settings.');
  ensure(['bar', 'tv'].includes(value.audioTarget) && [null, 'bar', 'tv'].includes(value.output) &&
    (value.input === null || sources.some(p => p.input === value.input)), 'Invalid audio or video route.');
  const active = devices.find(d => d.role === 'source' && d.id === value.activeSource);
  ensure(value.activeSource === null ? !value.playing :
    active && active.power !== 'off' && active.input === value.input && devices[0].power !== 'off',
    'Invalid active source.');
  ensure(Array.isArray(value.rules) && value.rules.length <= BUTTONS.length, 'Invalid button mappings.');
  const rules = Array.from(value.rules, validateRule);
  ensure(new Set(rules.map(r => r.button)).size === rules.length, 'Ambiguous button mapping.');
  return { ...value, devices, rules };
}

export function configure(room, patch) {
  fields(patch, ['audioTarget', 'cec'], 'Unknown room setting.');
  return restoreRoom({ ...room, ...patch });
}

export function configureDevice(room, id, patch) {
  fields(patch, ['name', 'protocols'], 'Unknown device setting.');
  const next = restoreRoom(room);
  Object.assign(device(next, id), patch);
  return restoreRoom(next);
}

export function observe(room, id, power) {
  ensure(['on', 'off', 'unknown'].includes(power), 'Invalid power observation.');
  const next = restoreRoom(room);
  const target = device(next, id);
  target.power = power;
  target.confidence = power === 'unknown' ? 'unknown' : 'confirmed';
  if (power === 'off' && id === 'tv') next.input = next.output = null;
  if (power === 'off' && (id === 'tv' || id === next.activeSource)) {
    next.activeSource = null;
    next.playing = false;
  }
  return next;
}

export function protocolFor(room, target, action) {
  if (!CAPABILITIES[target.role].includes(action)) return null;
  if (room.cec && target.protocols.includes('cec')) return 'cec';
  return target.protocols.includes('ir') ? 'ir' : null;
}

export function setRule(room, button, command) {
  const next = restoreRoom(room);
  const rule = validateRule({ button, command });
  // An inactive source can become active. A button with no usable output
  // even after selection, however, cannot be learned in this configuration.
  const can = (id, action) => protocolFor(next, device(next, id), action);
  const canStart = id => can('tv', 'selectInput') && can(next.audioTarget, 'powerOn') && can(id, 'powerOn');
  let possible;
  if (command === 'off') possible = next.devices.every(d => can(d.id, 'powerOff'));
  else if (audio.includes(command)) {
    possible = can(next.audioTarget, command) &&
      (next.output === next.audioTarget || can('tv', 'selectAudio'));
  } else if (['xbox', 'stream', 'movie'].includes(command)) {
    possible = canStart(command === 'movie' ? 'stream' : command);
  } else {
    // A source that is already active can still receive direct controls
    // if the TV subsequently loses its input-selection protocol.
    possible = sources.some(s => (next.activeSource === s.id || canStart(s.id)) &&
      can(s.id, command === 'power' ? 'powerOff' : command));
  }
  ensure(possible, 'No available protocol can complete this mapping.');
  const index = next.rules.findIndex(r => r.button === button);
  if (index < 0) next.rules.push(rule);
  else next.rules[index] = rule;
  return next;
}

export function removeRule(room, button) {
  ensure(BUTTONS.includes(button), 'Choose a supported button.');
  const next = restoreRoom(room);
  next.rules = next.rules.filter(r => r.button !== button);
  return next;
}
