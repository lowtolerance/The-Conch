import {
  BUTTONS, COMMANDS, PROTOCOLS, configure, configureDevice, createRoom, dispatch,
  observe, press, removeRule, restoreRoom, setRule,
} from '../src/conch.mjs';

const $ = selector => document.querySelector(selector);
const dialog = $('dialog');
const detail = $('#detail');
const store = 'the-conch.room.v1';
const events = [];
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
  return el('p', 'Choose Xbox, Watch TV or Movie night. See each simulated command and why it was sent here.', 'help');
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

function run(command, key) {
  const result = key ? press(room, key) : dispatch(room, command);
  const label = (key ? key + ' · ' : '') + COMMANDS[command];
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
  open('Device settings', field('Name', title), ...choices, field('Simulate power feedback', power),
    el('p', 'Infrared can only estimate power. Confirm the state here before using Source power.', 'help'),
    actions(apply));
}

function settings() {
  const audio = select({bar: name('bar'), tv: name('tv')}, room.audioTarget);
  const cec = checkbox('Enable HDMI-CEC', room.cec);
  const apply = button('Save settings', () => save(() => configure(room,
    {cec: cec.firstChild.checked, audioTarget: audio.value}), 'Settings saved'), 'primary');
  open('Room settings', field('Audio output', audio),
    el('p', 'The next source or volume command will switch the audio output.', 'help'),
    cec, el('p', 'Use infrared when HDMI-CEC is disabled or unavailable on a device.', 'help'),
    el('p', 'This simulation runs in your browser. The room and mappings stay on this device. Activity clears on reload.', 'help'),
    actions(button('Reset room', reset, 'danger'), apply));
}

function reset() {
  open('Reset room?', el('p', 'Clear local device changes, button mappings and activity and restore the default room.', 'help'),
    actions(button('Cancel', settings), button('Restore defaults', () => {
      events.length = 0;
      save(createRoom, 'Room reset', true);
    }, 'primary')));
}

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
  if (dialog.open || event.metaKey || event.altKey || event.ctrlKey) return;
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
