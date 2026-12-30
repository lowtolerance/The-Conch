// The Conch plans a complete command against a private copy. Only a successful
// plan publishes state and simulated transmissions. No hardware is accessed.
import { COMMANDS, PROTOCOLS, device, protocolFor, restoreRoom } from './ocean.mjs';
export {
  BUTTONS, CAPABILITIES, COMMANDS, PROTOCOLS, configure, configureDevice,
  createRoom, observe, removeRule, restoreRoom, setRule,
} from './ocean.mjs';

class NoRoute extends Error {}

function reject(room, reason) {
  return { room, ok: false, reason, trace: [] };
}

export function press(room, button) {
  const next = restoreRoom(room);
  const rule = next.rules.find(r => r.button === button);
  if (!rule) return reject(room, 'This button has no mapping.');
  const result = dispatch(next, rule.command);
  return { ...result, reason: `${button} → ${COMMANDS[rule.command]}. ${result.reason}` };
}

export function dispatch(room, command) {
  if (typeof command !== 'string' || !Object.hasOwn(COMMANDS, command)) {
    return reject(room, 'Unknown command.');
  }
  const next = restoreRoom(room);
  const trace = [];
  const tv = device(next, 'tv');
  const audio = device(next, next.audioTarget);
  const active = next.activeSource && device(next, next.activeSource);

  function send(target, action, why, label = COMMANDS[action], signal = action) {
    const protocol = protocolFor(next, target, action);
    if (!protocol) throw new NoRoute(`No route for ${label} on ${target.name}.`);
    if (protocol === 'ir') {
      why += next.cec ? ' This device has no CEC route.' : ' HDMI-CEC is disabled.';
    }
    const { confidence } = PROTOCOLS[protocol];
    // Protocol adapters consume stable identifiers, never translated display names.
    trace.push({ device: target.id, command: label, protocol, why, confidence,
      signal: target.id + '.' + signal });
    return confidence;
  }

  function power(target, state, why) {
    if (target.power === state) return;
    const action = state === 'on' ? 'powerOn' : 'powerOff';
    target.confidence = send(target, action, why, 'Power ' + state);
    target.power = state;
  }

  function routeAudio() {
    const bar = device(next, 'bar');
    if (audio === bar) power(bar, 'on', 'The soundbar is the selected audio output.');
    if (next.output !== audio.id) {
      send(tv, 'selectAudio', 'Follow the selected audio output.', 'Audio to ' + audio.name,
        audio.id === 'bar' ? 'audioBar' : 'audioTv');
      next.output = audio.id;
    }
    if (audio !== bar) power(bar, 'off', 'The TV is handling audio.');
  }

  function selectSource(id) {
    const source = device(next, id);
    power(source, 'on', 'Start the selected source.');
    power(tv, 'on', 'The selected source needs a display.');
    if (next.input !== source.input) {
      send(tv, 'selectInput', `${source.name} is connected to ${source.input}.`, 'Select ' + source.input,
        id === 'xbox' ? 'hdmi1' : 'hdmi2');
      next.input = source.input;
    }
    routeAudio();
    if (active && active !== source) power(active, 'off', 'Retire the previous source.');
    if (active !== source) next.playing = false;
    next.activeSource = id;
  }

  function controlSource(action) {
    const source = next.activeSource && device(next, next.activeSource);
    if (!source) throw new NoRoute('Select a source first.');
    if (action === 'power') {
      if (source.confidence !== 'confirmed') {
        throw new NoRoute('Confirm source power before toggling it.');
      }
      power(source, 'off', 'Only the confirmed active source may receive a power toggle.');
      next.activeSource = null;
      next.playing = false;
      return;
    }
    if (source.power !== 'on') throw new NoRoute('Confirm source power first.');
    if ((action === 'play' && next.playing) || (action === 'pause' && !next.playing)) return;
    send(source, action, `${source.name} is the active source.`);
    if (action === 'play' || action === 'pause') next.playing = action === 'play';
  }

  function controlVolume() {
    // A saturated step sends nothing, even if the selected output changed.
    if ((command === 'volumeUp' && next.volume === 100) ||
        (command === 'volumeDown' && next.volume === 0)) return;
    if (tv.power !== 'on') throw new NoRoute('Turn on the display first.');
    routeAudio();
    const delta = command === 'volumeUp' ? 1 : -1;
    if (command === 'mute') next.muted = !next.muted;
    else next.volume += delta;
    send(audio, command, `${audio.name} is the selected audio output.`);
  }

  try {
    switch (command) {
      case 'off':
        for (const target of [...next.devices].reverse()) {
          power(target, 'off', 'All off sends discrete standby to devices that may be on.');
        }
        next.playing = false;
        next.activeSource = next.input = next.output = null;
        break;
      case 'movie':
        selectSource('stream');
        controlSource('play');
        break;
      case 'xbox': case 'stream':
        selectSource(command);
        break;
      case 'volumeUp': case 'volumeDown': case 'mute':
        controlVolume();
        break;
      default:
        controlSource(command);
    }
  } catch (error) {
    if (error instanceof NoRoute) return reject(room, error.message);
    throw error;
  }

  const reason = trace.length ? trace.at(-1).why : 'Already in that state. Nothing sent.';
  return { ok: true, reason, room: next, trace };
}
