import {
  BUTTONS, COMMANDS, PROTOCOLS, configure, configureDevice, createRoom, dispatch,
  observe, press, removeRule, restoreRoom, setRule,
} from '../src/conch.mjs';
import { IRController, IR_SLOTS } from '../src/infrared.mjs';

const $ = selector => document.querySelector(selector);
const dialog = $('dialog');
const detail = $('#detail');
const store = 'the-conch.room.v1';
const events = [];
const ir = new IRController();
// USB permission and real transmission mode are never restored from storage.
let live = false, pending = false;
let irSlot = IR_SLOTS[0].key, carrier = 38000;
let room = load();
let timer;

function warn(text) {
  $('#warning').textContent = text;
  $('#warning').hidden = !text;
}

function load() {
  try {
    const raw = localStorage.getItem(store);
    if (raw !== null) return restoreRoom(JSON.parse(raw));
  } catch {
    warn('Could not read the saved room. Using defaults until your next change.');
  }
  return createRoom();
}

function commit(next) {
  room = next;
  try {
    localStorage.setItem(store, JSON.stringify(room));
    warn('');
  } catch {
    warn('Browser storage is unavailable. Changes will last only in this tab.');
  }
  render();
}

function toast(text) {
  clearTimeout(timer);
  $('#toast').textContent = text;
  timer = setTimeout(() => { $('#toast').textContent = ''; }, 2500);
}

// Keep user-defined names and simulator explanations out of HTML markup.
function el(tag, text = '', className = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function icon(id) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#' + id);
  svg.append(use);
  return svg;
}

function button(text, action, className) {
  const node = el('button', text, className);
  node.type = 'button';
  node.onclick = action;
  return node;
}

function row(...children) {
  const node = el('div', '', 'row');
  node.append(...children);
  return node;
}

function name(id) {
  return room.devices.find(d => d.id === id)?.name;
}

function deviceRow(d) {
  const control = button('', () => editDevice(d), 'device');
  const label = el('span', d.name, 'name');
  const protocols = d.protocols.map(p => p === 'cec' ? 'CEC' : 'IR');
  label.append(el('small', [d.input, ...protocols].filter(Boolean).join(' · ')));
  const power = el('span', d.power[0].toUpperCase() + d.power.slice(1),
    d.power === 'on' ? 'status live' : 'status');
  if (d.confidence !== 'unknown') power.append(el('small', d.confidence));
  control.append(icon(d.id), label, power, icon('edit'));
  control.title = 'Configure ' + d.name;
  return row(control);
}

function ruleRow({button: key, command}) {
  const pressKey = button('', () => run(command, key), 'key');
  pressKey.append(el('span', key, key.length > 1 ? 'badge long' : 'badge'),
    el('span', COMMANDS[command], 'key-label'));
  pressKey.title = 'Press ' + key;
  const edit = button('', () => map(key), 'edit');
  edit.append(icon('edit'));
  edit.setAttribute('aria-label', 'Edit button ' + key);
  return row(pressKey, edit);
}

function eventView(event) {
  const card = el('article', '', 'event');
  card.append(el('h3', event.label, event.ok ? '' : 'blocked'), el('p', event.reason));
  if (event.trace.length) {
    const trace = el('details');
    trace.append(el('summary', 'Show route (' + event.trace.length + ')'));
    for (const step of event.trace) {
      const item = el('div', '', 'step');
      item.append(el('strong', step.target + ' · ' + step.command),
        el('small', PROTOCOLS[step.protocol].name + ' · ' + step.confidence),
        el('p', step.why));
      trace.append(item);
    }
    card.append(trace);
  }
  return card;
}

function emptyHistory() {
  return el('p', 'Choose Xbox, Watch TV or Movie night. See each command and why it was sent here.', 'help');
}

function render() {
  $('#source').textContent = room.activeSource
    ? [name(room.activeSource), room.input, room.playing ? 'Playing' : 'Ready'].join(' · ')
    : room.devices.every(d => d.power === 'off') ? 'Standby' : 'No active source';
  $('#output').textContent = (room.output ? 'Audio via ' : 'Output set to ') + name(room.output || room.audioTarget);
  $('output').value = (room.muted ? 'MUTED ' : 'VOL ') + room.volume;
  for (const cmd of ['xbox', 'stream', 'mute']) {
    const pressed = cmd === 'mute' ? room.muted : cmd === room.activeSource;
    $('[data-cmd=' + cmd + ']').setAttribute('aria-pressed', String(pressed));
  }
  $('#device-list').replaceChildren(...room.devices.map(deviceRow));
  $('#latest').replaceChildren(events.length ? eventView(events[0]) : emptyHistory());
}

// Keep keyboard focus on the virtual keys when their commands change room state.
function renderKeys() {
  $('#buttons').replaceChildren(...room.rules.map(ruleRow));
  if (!room.rules.length) $('#buttons').append(el('p', 'Learn a button to add your first shortcut.', 'help'));
}

async function run(command, key, confirmed = false) {
  if (pending || ir.busy) return;
  let input = live ? configure(room, {cec: false}) : room;
  // Simulated CEC acknowledgements cannot authorize a physical power change.
  if (live && command === 'power' && room.activeSource) {
    if (!confirmed) {
      open('Turn off ' + name(room.activeSource) + '?',
        el('p', 'Check that the active source is on and its learned Off signal is a dedicated power-off command.', 'help'),
        actions(button('Cancel', () => dialog.close()), irButton('confirm', 'Confirm on and send Off', () => {
          dialog.close();
          if (live && ir.connected) run(command, key, true);
        }, 'primary')));
      return;
    }
    input = observe(input, room.activeSource, 'on');
  }
  let result = key ? press(input, key) : dispatch(input, command);
  const label = (live ? 'Live IR · ' : '') + (key ? key + ' · ' : '') + COMMANDS[command];
  if (live && result.ok) {
    busy(true);
    try {
      if (result.trace.length) await ir.run(result.trace);
      if (!live || !ir.connected) throw Error('Transmission interrupted.');
      // Restore the simulator's CEC preference after a successful IR plan.
      result.room = configure(result.room, {cec: room.cec});
    } catch (error) {
      setLive(false);
      result = {ok: false, trace: [], reason: error.message + ' Live IR stopped. Check device states before retrying.'};
    } finally {
      busy(false);
    }
  }
  const trace = result.trace.map(step => ({ ...step, target: name(step.device) }));
  events.unshift({ label, ok: result.ok, reason: result.reason, trace });
  if (events.length > 25) events.pop();
  if (result.ok) commit(result.room);
  else render();
  const last = trace.at(-1);
  toast(last ? [label, last.target, PROTOCOLS[last.protocol].name].join(' · ') : result.reason);
}

function open(title, ...children) {
  $('#title').textContent = title;
  $('#error').hidden = true;
  detail.replaceChildren(...children);
  if (!dialog.open) dialog.showModal();
  else detail.querySelector('select, input, button')?.focus();
  dialog.scrollTop = 0;
}

function save(change, message, keys = false) {
  try {
    const next = change();
    dialog.close();
    commit(next);
    if (keys) renderKeys();
    toast(message);
  } catch (error) {
    $('#error').textContent = error.message;
    $('#error').hidden = false;
  }
}

function actions(...children) {
  const box = el('div', '', 'actions');
  box.append(...children);
  return box;
}

function field(label, input) {
  const box = el('label', label);
  box.append(input);
  return box;
}

function select(choices, value) {
  const menu = el('select');
  for (const [id, text] of Object.entries(choices)) menu.append(new Option(text, id));
  menu.value = value;
  return menu;
}

function checkbox(label, checked) {
  const box = el('label');
  const check = el('input');
  check.type = 'checkbox';
  check.checked = checked;
  box.append(check, label);
  return box;
}

function learn() {
  const pad = el('div', '', 'learn-pad');
  for (const key of BUTTONS) {
    const node = button(key, () => map(key));
    node.append(el('small', room.rules.some(r => r.button === key) ? 'Edit' : 'Free'));
    pad.append(node);
  }
  open('Learn a button', el('p', 'Press a virtual remote button to assign an action.', 'help'), pad);
}

function map(key) {
  const existing = room.rules.find(r => r.button === key);
  const menu = select(COMMANDS, existing?.command || 'xbox');
  const remove = button('Remove', () => save(() => removeRule(room, key), 'Removed ' + key, true), 'danger');
  const apply = button('Save mapping', () => {
    save(() => setRule(room, key, menu.value), key + ' → ' + COMMANDS[menu.value], true);
  }, 'primary');
  open('Button ' + key, field('Action', menu),
    el('p', 'The Conch will choose a device and protocol when you press this button.', 'help'),
    actions(existing ? remove : button('Back', learn), apply));
}

function editDevice(d) {
  const title = el('input');
  title.type = 'text';
  title.value = d.name;
  const choices = Object.entries(PROTOCOLS).map(([p, {name}]) => {
    const box = checkbox(name, d.protocols.includes(p));
    box.firstChild.value = p;
    return box;
  });
  const power = select({keep: 'No change', on: 'Confirm on', off: 'Confirm off', unknown: 'Unknown'}, 'keep');
  const apply = button('Save device', () => save(() => {
    const protocols = choices.map(c => c.firstChild).filter(c => c.checked).map(c => c.value);
    const next = configureDevice(room, d.id, {name: title.value, protocols});
    return power.value === 'keep' ? next : observe(next, d.id, power.value);
  }, 'Device updated'), 'primary');
  open('Device settings', field('Name', title), ...choices, field(live ? 'Update observed power' : 'Simulate power feedback', power),
    el('p', 'Infrared can only estimate power. Confirm the state here before using Source power.', 'help'),
    actions(apply));
}

function settings() {
  const audio = select({bar: name('bar'), tv: name('tv')}, room.audioTarget);
  const cec = checkbox('Enable HDMI-CEC in simulation', room.cec);
  const apply = button('Save settings', () => save(() => configure(room,
    {cec: cec.firstChild.checked, audioTarget: audio.value}), 'Settings saved'), 'primary');
  open('Room settings', field('Audio output', audio),
    el('p', 'The next source or volume command will switch the audio output.', 'help'),
    cec, el('p', 'Live IR always uses learned infrared codes. Room settings and virtual buttons stay in this browser. Activity clears on reload.', 'help'),
    actions(button('Reset room', reset, 'danger'), apply));
}

function reset() {
  open('Reset room?', el('p', 'Stop live IR and restore the default room, button mappings and activity. Codes on the board are unchanged.', 'help'),
    actions(button('Cancel', settings), button('Restore defaults', () => {
      setLive(false);
      events.length = 0;
      save(createRoom, 'Room reset', true);
    }, 'primary')));
}

function busy(value) {
  pending = value;
  // Leave the sticky Stop button usable between frames of a live sequence.
  $('main').inert = $('header').inert = detail.inert = value;
  $('#close').disabled = value;
}

function setLive(value) {
  if (live && !value && pending) ir.stop();
  live = value;
  $('#ir-banner').hidden = !value;
  $('#remote-mode').textContent = value ? 'LIVE' : 'SIM';
  $('.local').textContent = value ? 'Live IR' : ir.connected ? 'USB · Simulation' : 'Local simulation';
}

function irButton(id, label, action, style) {
  const node = button(label, action, style);
  node.id = 'ir-' + id;
  return node;
}

async function perform(message, operation) {
  if (pending || ir.busy) return;
  busy(true);
  const status = $('#ir-status');
  status.className = '';
  status.textContent = message;
  status.scrollIntoView({block: 'nearest'});
  try {
    infrared(await operation());
  } catch (error) {
    infrared(error.message, true);
  } finally {
    busy(false);
  }
}

function infrared(message = '', failed = false) {
  setLive(false);
  const status = el('p', message, failed ? 'blocked' : '');
  status.id = 'ir-status';
  status.setAttribute('role', 'status');
  const help = text => el('p', text, 'help');
  if (!ir.connected) {
    const connect = irButton('connect', 'Connect via USB', () => perform('Connecting…', async () => {
      await ir.connect();
      return 'Connected. Simulation stays on until you enable live IR.';
    }), 'primary');
    connect.disabled = !ir.supported;
    open('Infrared', status,
      help('Plug in a Conch ESP32-S3 to learn and send real remote signals. Codes stay on the board, separate from virtual button mappings.'),
      ir.supported ? help('Choose the Conch serial port. Connecting sends no infrared commands.') :
        help('Web Serial is unavailable here. Open The Island on localhost in a desktop browser with Web Serial. Simulation still works.'),
      actions(connect));
    return;
  }

  const slot = IR_SLOTS.find(s => s.key === irSlot);
  const target = name(slot.device) + ' · ' + slot.label;
  const learned = ir.slots.has(irSlot);
  const state = el('span', 'USB connected · ' + ir.slots.size + ' of ' + IR_SLOTS.length + ' learned');
  state.id = 'ir-state';
  const disconnect = irButton('disconnect', 'Disconnect', () => perform('Disconnecting…', async () => {
    await ir.disconnect();
    return 'USB disconnected.';
  }), 'danger');
  const device = select(Object.fromEntries(room.devices.map(d => [d.id, d.name])), slot.device);
  device.id = 'ir-device';
  device.onchange = () => {
    irSlot = IR_SLOTS.find(s => s.device === device.value).key;
    infrared();
    $('#ir-device').focus();
  };
  const choices = IR_SLOTS.filter(s => s.device === slot.device);
  const action = select(Object.fromEntries(choices.map(s =>
    [s.key, s.label + (ir.slots.has(s.key) ? ' · Learned' : '')])), irSlot);
  action.id = 'ir-slot';
  action.onchange = () => {
    irSlot = action.value;
    infrared();
    $('#ir-slot').focus();
  };
  const hz = select({36000: '36 kHz', 38000: '38 kHz', 40000: '40 kHz', 56000: '56 kHz'}, carrier);
  hz.id = 'ir-carrier';
  hz.onchange = () => { carrier = Number(hz.value); };
  const fields = el('div', '', 'ir-fields');
  fields.append(field('Device', device), field('Carrier', hz));
  const capture = irButton('learn', learned ? 'Replace' : 'Learn code', () => {
    status.textContent = '';
    open(learned ? 'Replace signal?' : 'Learn signal', el('strong', target + ' · ' + carrier / 1000 + ' kHz'),
      help('Point the original remote at the receiver. Start learning, then press the matching button once within 8 seconds.'),
      help('Learn separate On and Off signals. Never assign one power toggle to both.'),
      status, actions(button('Cancel', () => infrared()), irButton('confirm', learned ? 'Replace code' : 'Start learning',
        () => perform('Listening for 8 seconds… Press the remote button now.', async () => {
          const result = await ir.learn(irSlot, carrier);
          return 'Saved ' + target + ' · ' + result.count + ' pulses at ' + result.hz / 1000 + ' kHz.';
        }), 'primary')));
  }, 'primary');
  const test = irButton('send', 'Test send', () => perform('Sending…', async () => {
    await ir.send(irSlot);
    return 'Sent ' + target + ' once. Check the device. This test leaves room state unchanged.';
  }));
  const forget = irButton('forget', 'Forget', () => {
    status.textContent = '';
    open('Forget signal?', el('strong', target), help('Delete this code from the board?'), status,
      actions(button('Cancel', () => infrared()), irButton('confirm', 'Forget code', () =>
        perform('Deleting…', async () => {
          await ir.forget(irSlot);
          return 'Removed ' + target + '.';
        }), 'danger')));
  }, 'danger');
  test.disabled = forget.disabled = !learned;
  const controls = actions(capture, test, forget);
  controls.classList.add('ir-controls');
  const enable = irButton('live', 'Enable live IR', () => {
    if (pending || !ir.connected) return;
    setLive(true);
    dialog.close();
  }, 'primary');
  enable.disabled = !ir.slots.size;
  open('Infrared', status, actions(state, disconnect), fields, field('Signal', action), controls,
    help('Test send transmits once. Live IR sends real signals from the remote and shortcuts. It starts from the simulated room. Check device power and inputs first. Use separate On and Off codes, never a shared toggle.'),
    enable);
}

$('#ir-open').onclick = () => infrared(live ? 'Live IR stopped.' : '');
$('#ir-stop').onclick = () => setLive(false);
ir.onDisconnect = () => {
  setLive(false);
  const message = 'USB connection lost. Simulation is active.';
  if (dialog.open && $('#ir-status') && !pending) infrared(message, true);
  else toast(message);
};
dialog.oncancel = event => { if (pending) event.preventDefault(); };
window.addEventListener('pagehide', () => setLive(false));

$('#export').onclick = () => {
  const link = el('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(room, null, 2)], { type: 'application/json' }));
  link.download = 'conch-room.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
};

$('#history-open').onclick = () => open('Recent activity', ...(events.length ? events.map(eventView) : [emptyHistory()]));
$('#settings-open').onclick = settings;
$('#close').onclick = () => dialog.close();
$('#learn').onclick = learn;
for (const control of document.querySelectorAll('[data-cmd]')) {
  control.title = COMMANDS[control.dataset.cmd];
  control.onclick = () => run(control.dataset.cmd);
}
document.addEventListener('keydown', event => {
  if (event.repeat && (live || $('#ir-status')) && ['Enter', ' '].includes(event.key)) event.preventDefault();
  if (dialog.open || pending || (live && event.repeat) || event.metaKey || event.altKey || event.ctrlKey) return;
  const key = {ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
    '+': 'volumeUp', '-': 'volumeDown'}[event.key];
  if (!key) return;
  event.preventDefault();
  const control = $('[data-cmd=' + key + ']');
  control.classList.add('hit');
  setTimeout(() => control.classList.remove('hit'), 125);
  control.click();
});
render();
renderKeys();
