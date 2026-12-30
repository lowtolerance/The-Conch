// Specialize the actual room router into a bounded TAF Embedded JSX app.
// The board never interprets room JSON or arbitrary code, and needs no host.
import {compileApps} from '../../../TAF/embedded/portable.mjs';
import {BUTTONS, COMMANDS, dispatch, restoreRoom, setRule} from '../src/conch.mjs';

const actions = [null, ...Object.keys(COMMANDS)];
const id = command => actions.indexOf(command);
const quote = JSON.stringify;

// TAF limits expression depth. A balanced decision tree bounds each lookup
// by ceil(log2(n)) comparisons. Collapse runs of the same output.
function lookup(key, values, start = 0) {
  if (values.every(v => v === values[0])) return values[0];
  const middle = Math.floor(values.length / 2);
  const left = lookup(key, values.slice(0, middle), start);
  const right = lookup(key, values.slice(middle), start + middle);
  return '(' + key + ' < ' + (start + middle) + ' ? ' + left + ' : ' + right + ')';
}

function summary(command, result) {
  if (!result.ok) {
    if (result.reason.startsWith('Confirm')) return 'Blocked / confirm source power';
    if (result.reason.startsWith('Select')) return 'Blocked / select a source';
    if (result.reason.startsWith('Turn on')) return 'Blocked / turn on the TV';
    return 'Blocked / no route';
  }
  if (!result.trace.length) return COMMANDS[command] + ' / no change';
  const protocols = new Set(result.trace.map(t => t.protocol));
  const via = protocols.size > 1 ? 'CEC + IR' : protocols.has('ir') ? 'IR (estimated)' : 'CEC';
  const targets = {tv: 'TV', bar: 'Bar', xbox: 'Xbox', stream: 'Stream'};
  const target = result.trace.length > 1 ? result.trace.length + ' steps' : targets[result.trace[0].device];
  return COMMANDS[command] + ' / ' + target + ' / ' + via;
}

function sceneTitle(room) {
  const [tv] = room.devices;
  if (!room.activeSource) return tv.power === 'off' ? 'TV off' : tv.power === 'unknown' ? 'TV ?' : 'No source';
  const source = room.devices.find(d => d.id === room.activeSource);
  return (room.activeSource === 'xbox' ? 'Xbox H1' : 'Stream H2') +
    (source.power === 'unknown' ? ' ?' : room.playing ? ' Play' : '');
}

function graph(initial) {
  const scenes = [], indexes = new Map(), transitions = [];
  function add(room) {
    // Level and mute are scalar registers. Inactive device estimates have
    // no effect on routing. Only active source power can be toggled.
    const key = JSON.stringify([room.activeSource, room.input, room.output, room.playing,
      ...room.devices.map(d => [d.power, d.id === room.activeSource && d.confidence])]);
    if (!indexes.has(key)) {
      if (scenes.length === 64) throw new RangeError('Room exceeds 64 panel scenes');
      indexes.set(key, scenes.length);
      scenes.push({...room, volume: 20, muted: false});
    }
    return indexes.get(key);
  }
  add(initial);
  // Iteration also visits the newly discovered states until the graph closes.
  for (const room of scenes) {
    transitions.push(actions.map(command => {
      if (!command) return {next: add(room), label: 'No button mapping'};
      const result = dispatch(room, command);
      return {
        next: add(result.room), label: summary(command, result),
        change: result.room.volume - room.volume, mute: result.room.muted,
      };
    }));
  }
  return {scenes, transitions};
}

function send(action) {
  return '() => { cmd = ' + action + '; tick = !tick; }';
}

function controls(room) {
  // Rules can be edited with left/right on the panel for the current session.
  // A saved rule that lost its route still displays, but cannot bypass routing.
  const available = actions.map(command => {
    if (command === null) return true;
    try { setRule(room, 'A', command); return true; }
    catch (error) { if (error instanceof TypeError) return false; throw error; }
  });
  function step(key, direction) {
    if (available.every(Boolean)) {
      const last = actions.length - 1;
      return direction > 0 ? key + ' === ' + last + ' ? 0 : ' + key + ' + 1' :
        key + ' === 0 ? ' + last + ' : ' + key + ' - 1';
    }
    return lookup(key, actions.map((_, index) => {
      do { index = (index + direction + actions.length) % actions.length; } while (!available[index]);
      return String(index);
    }));
  }
  const slots = [], rows = [];
  for (const [index, button] of BUTTONS.entries()) {
    const key = 'key' + index;
    const mapping = room.rules.find(rule => rule.button === button);
    slots.push(key + ' = ' + id(mapping?.command ?? null));
    const title = lookup(key, actions.map(action => quote(COMMANDS[action] ?? 'Unmapped')));
    rows.push(`    <button id="${button}" y={${7 + index}} onActivate={${send(key)}}
      onLeft={() => ${key} = ${step(key, -1)}} onRight={() => ${key} = ${step(key, 1)}}>
      {\`${button.padEnd(8)}\${${title}}\`}
    </button>`);
  }
  return {slots: slots.join(', '), rows: rows.join('\n')};
}

export function panelSource(snapshot) {
  const room = restoreRoom(snapshot);
  const {scenes, transitions} = graph(room);
  const {slots, rows} = controls(room);
  const titles = lookup('scene', scenes.map(s => quote(sceneTitle(s))));
  function table(field) {
    return lookup('cmd', actions.map((_, i) =>
      lookup('scene', transitions.map((row, j) => field(row[i], j, i)))));
  }
  const labels = table(t => quote(t.label));
  const next = table((t, j) => t.next === j ? 'scene' : String(t.next));
  const mask = (command, field) => lookup('scene',
    transitions.map(row => String(Boolean(row[id(command)][field]))));
  const up = id('volumeUp'), down = id('volumeDown');
  const target = room.audioTarget === 'bar' ? 'Bar' : 'TV';
  return `export default function Island() {
  let scene = 0, cmd = 0, tick = false, limit = false, ready = false, volume = ${room.volume}, muted = ${room.muted}, status = "";
  let ${slots};
  useEffect(() => {
    limit = (cmd === ${up} && volume === 100) || (cmd === ${down} && volume === 0);
    status = ${labels};
    status = !ready ? "Left / Enter / Right for shortcuts" : limit ? "Volume limit" : status;
    ready = true;
    volume = cmd === ${up} && volume < 100 && ${mask('volumeUp', 'change')} ? volume + 1 :
      cmd === ${down} && volume > 0 && ${mask('volumeDown', 'change')} ? volume - 1 : volume;
    muted = cmd === ${id('mute')} && ${mask('mute', 'mute')} ? !muted : muted;
    scene = limit ? scene : ${next};
  }, [tick]);
  return <layer title="The Conch">
    <text y={0} fg={14}>THE CONCH    /    ${room.cec ? 'CEC + IR' : 'IR ONLY'}    /    SIM</text>
    <text y={1} fg={15}>{\`\${${titles}}   |   ${target} \${volume}\${muted ? " muted" : ""}\`}</text>
    <text y={2} fg={11}>{status}</text>
    <button id="source" y={3} onActivate={${send(id('movie'))}}
      onLeft={${send(id('xbox'))}} onRight={${send(id('stream'))}}>Xbox   /   Movie night   /   TV</button>
    <button id="volume" y={4} onActivate={${send(id('mute'))}}
      onLeft={${send(down)}} onRight={${send(up)}}>Vol -   /   Mute   /   Vol +</button>
    <button id="transport" y={5} onActivate={${send(id('off'))}}
      onLeft={${send(id('play'))}} onRight={${send(id('pause'))}}>Play   /   All off   /   Pause</button>
    <text y={6} fg={14}>Left/right remap    Enter sends</text>
${rows}
  </layer>;
}
`;
}

export function compilePanel(snapshot) {
  const source = panelSource(snapshot);
  const {header, apps: [app]} = compileApps([{name: 'island.jsx', source}]);
  return {source, header, desktop: app.desktop};
}
