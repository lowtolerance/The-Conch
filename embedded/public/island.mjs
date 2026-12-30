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
const onboard = !!document.querySelector('meta[name="conch-board"][content="7"]');
let detected = [];
// USB permission and real transmission mode are never restored from storage.
let live = false, pending = false;
let hardwareTab = 'ir', queryDevice = 'tv';
let irSlot = IR_SLOTS[0].key, carrier = 38000;
const cecStore = 'the-conch.cec.v1';
const topology = loadTopology();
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

// HDMI 1 and 2 are stable simulator inputs and IR slot names. A physical
// CEC source can be on a different port, including behind a switch.
function inputLabel(source) {
  if (live !== 'cec' || !source.input) return source.input;
  const path = topology[source.id + 'Path'];
  return /^[1-9]000$/.test(path) ? 'HDMI ' + path[0] : 'CEC ' + path;
}

function deviceRow(d) {
  const control = button('', () => editDevice(d), 'device');
  const label = el('span', d.name, 'name');
  const protocols = d.protocols.map(p => p === 'cec' ? 'CEC' : 'IR');
  label.append(el('small', [inputLabel(d), ...protocols].filter(Boolean).join(' · ')));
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

function record(event) {
  events.unshift(event);
  if (events.length > 25) events.pop();
}

function render() {
  const source = room.devices.find(d => d.id === room.activeSource);
  $('#source').textContent = source
    ? [source.name, inputLabel(source), room.playing ? 'Playing' : 'Ready'].join(' · ')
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
  const mode = live;
  let input = mode ? configure(room, {cec: mode === 'cec'}) : room;
  // Simulated CEC acknowledgements cannot authorize a physical power change.
  if (live && command === 'power' && room.activeSource) {
    if (!confirmed) {
      open('Turn off ' + name(room.activeSource) + '?',
        el('p', 'Check that the active source is on and any learned Off signal is a dedicated power-off command.', 'help'),
        actions(button('Cancel', () => dialog.close()), panelButton('ir-confirm', 'Confirm on and send Off', () => {
          dialog.close();
          if (live && ir.connected) run(command, key, true);
        }, 'primary')));
      return;
    }
    input = observe(input, room.activeSource, 'on');
  }
  let result = key ? press(input, key) : dispatch(input, command);
  const label = (mode ? modeLabel(mode) + ' · ' : '') + (key ? key + ' · ' : '') + COMMANDS[command];
  if (mode && result.ok) {
    busy(true);
    try {
      if (mode === 'cec') {
        const selection = result.trace.find(step => ['tv.hdmi1', 'tv.hdmi2'].includes(step.signal));
        if (selection) {
          const source = room.devices.find(d => d.id === result.room.activeSource);
          selection.command = 'Select ' + inputLabel(source);
          selection.why = source.name + ' uses CEC path ' + topology[source.id + 'Path'] +
            '. The matching IR slot is ' + selection.signal + '.';
        }
        result = await ir.runRoom(room, result);
      } else if (result.trace.length) await ir.run(result.trace);
      if (!live || !ir.connected)
        throw Object.assign(Error('Transmission interrupted.'), {trace: result.trace});
      // Restore the simulator's preference after using the live route.
      result.room = configure(result.room, {cec: room.cec});
    } catch (error) {
      result = {ok: false, trace: error.trace ?? [], reason: error.message + ' Check device states before retrying.'};
    } finally {
      busy(false);
    }
  }
  if (mode && !result.ok) {
    setLive(false);
    result.reason += ' Live control stopped.';
  }
  const trace = result.trace.map(step => ({ ...step, target: name(step.device) }));
  record({ label, ok: result.ok, reason: result.reason, trace });
  if (result.ok) commit(result.room);
  else render();
  const last = trace.at(-1);
  toast(result.ok && last ? [label, last.target, PROTOCOLS[last.protocol].name].join(' · ') : result.reason);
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
    cec, el('p', 'Choose a live mode in Hardware. Room settings and virtual buttons stay in this browser. Activity clears on reload.', 'help'),
    actions(button('Reset room', reset, 'danger'), apply));
}

function reset() {
  open('Reset room?', el('p', 'Stop live control and reset the room, button mappings and activity. Hardware addresses and learned IR codes stay unchanged.', 'help'),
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

function modeLabel(value) {
  return value === 'cec' ? 'Live CEC + IR' : 'Live IR';
}

function setLive(value) {
  if (live && !value && pending) ir.stop();
  const changed = live !== value;
  live = value;
  $('#ir-banner').hidden = !value;
  $('#ir-banner span').textContent = value ? modeLabel(value) + ' · Remote controls real devices' : '';
  $('#remote-mode').textContent = value ? 'LIVE' : 'SIM';
  $('.local').textContent = value ? modeLabel(value) : ir.connected ? ir.transport + ' · Simulation' : 'Local simulation';
  $('#ir-open').classList.toggle('connected', ir.connected);
  if (changed) render();
}

function panelButton(id, label, action, style) {
  const node = button(label, action, style);
  node.id = id;
  return node;
}

async function perform(message, operation) {
  if (pending || ir.busy) return;
  busy(true);
  const status = $('#ir-status');
  status.className = '';
  status.textContent = message;
  status.scrollIntoView({block: 'nearest'});
  let result, failed = false;
  try {
    result = await operation();
  } catch (error) {
    failed = true;
    result = error.message;
  } finally {
    busy(false);
  }
  hardware(result, failed);
  // Read the result first and keep focus off the Disconnect button.
  $('#ir-status').focus();
}

// Keep topology separate from the portable C4 room and from live permissions.
function loadTopology() {
  const defaults = {ownPath: '3000', xboxPath: '1000', streamPath: '2000', xboxAddress: 4, streamAddress: 8};
  try {
    const stored = JSON.parse(localStorage.getItem(cecStore));
    if (!stored) return defaults;
    const fields = Object.keys(defaults).map(key => {
      const value = stored[key];
      const valid = key.endsWith('Path') ? typeof value === 'string' && /^[0-9a-f]{4}$/i.test(value) :
        [4, 8, 11].includes(value);
      return [key, valid ? value : defaults[key]];
    });
    return Object.fromEntries(fields);
  } catch {
    return defaults;
  }
}

function cecSetup() {
  const grid = el('div', '', 'cec-grid');
  for (const [id, label] of [['own', 'Conch'], ['xbox', name('xbox')], ['stream', name('stream')]]) {
    const path = el('input');
    path.id = 'cec-' + id + '-path';
    path.type = 'text';
    path.autocomplete = 'off';
    path.spellcheck = false;
    path.value = topology[id + 'Path'];
    path.oninput = () => { topology[id + 'Path'] = path.value.trim().toUpperCase(); };
    const address = id === 'own' ? select({14: '14'}, 14) :
      select({4: '4', 8: '8', 11: '11'}, topology[id + 'Address']);
    address.id = 'cec-' + id + '-address';
    address.disabled = id === 'own';
    address.onchange = () => { topology[id + 'Address'] = Number(address.value); };
    address.setAttribute('aria-label', label + ' logical address');
    grid.append(field(label + ' path', path), field('Logical', address));
  }
  const choices = [];
  for (const id of ['xbox', 'stream']) {
    const sources = detected.filter(d => d.type === 4 && [4, 8, 11].includes(d.address));
    if (!sources.length) break;
    const options = Object.fromEntries(sources.map(d => [d.address, d.path + ' · address ' + d.address]));
    const pick = select({'': 'Choose a discovered source', ...options}, '');
    pick.id = 'found-' + id;
    pick.onchange = () => {
      const device = sources.find(d => d.address === Number(pick.value));
      if (!device) return;
      topology[id + 'Address'] = device.address;
      topology[id + 'Path'] = device.path;
      $('#cec-' + id + '-path').value = device.path;
      $('#cec-' + id + '-address').value = String(device.address);
    };
    choices.push(field('Assign to ' + name(id), pick));
  }
  const start = panelButton('cec-open', 'Open CEC session', () => perform('Checking CEC address 14…', async () => {
    await ir.openCEC({...topology});
    try { localStorage.setItem(cecStore, JSON.stringify(topology)); }
    catch { return 'CEC active. Addresses will last only in this tab.'; }
    return 'CEC active. The remote is still in simulation.';
  }), 'primary');
  return [
    el('p', 'Use the physical path of each HDMI port. For example, HDMI 1 is 1000. Confirm the logical addresses of both playback devices.', 'help'),
    ...choices, grid, el('p', 'Opening a session joins the HDMI bus and saves the addresses in this browser. TV uses 0 and the sound system uses 5.', 'help'),
    start,
  ];
}

async function checkPower() {
  const label = 'HDMI-CEC · ' + name(queryDevice) + ' power';
  try {
    const power = await ir.queryPower(queryDevice);
    const confirmed = power === 'on' || power === 'off';
    const reason = name(queryDevice) + (confirmed ? ' confirmed ' + power + '.' :
      ' is ' + power + '. Check power again when the transition finishes.');
    record({label, reason, ok: true, trace: []});
    if (confirmed) commit(observe(room, queryDevice, power));
    else render();
    return reason;
  } catch (error) {
    record({label, reason: error.message, ok: false, trace: []});
    render();
    throw error;
  }
}

function cecControls() {
  if (!ir.cecActive) return cecSetup();
  const end = panelButton('cec-close', 'End CEC', () => perform('Leaving the HDMI bus…', async () => {
    await ir.closeCEC();
    return 'CEC session ended. Hardware stays connected.';
  }), 'danger');
  const device = select(Object.fromEntries(room.devices.map(d => [d.id, d.name])), queryDevice);
  device.id = 'cec-query-device';
  device.onchange = () => { queryDevice = device.value; };
  const query = panelButton('cec-query', 'Check power', () => perform('Waiting for a power report…', checkPower));
  const check = el('div', '', 'cec-check');
  check.append(field('Device', device), query);
  const scan = panelButton('cec-scan', 'Discover devices', () => perform('Checking TV, audio and playback addresses…', async () => {
    detected = [];
    detected = await ir.discover();
    return detected.length ? 'Found ' + detected.length + ' devices. End CEC to assign discovered sources.' :
      'No replies. Check the interface and CEC settings.';
  }));
  const found = detected.map(d => el('p', (d.address === 0 ? 'TV' : d.address === 5 ? 'Sound system' : 'Playback') +
    ' · address ' + d.address + ' · ' + (d.path ?? 'path unknown'), 'help'));
  const enable = panelButton('cec-live', 'Enable live CEC + IR', () => {
    if (pending || !ir.connected || !ir.cecActive) return;
    setLive('cec');
    dialog.close();
  }, 'primary');
  return [
    actions(el('strong', 'Conch · ' + topology.ownPath + ' · 14'), end), scan, ...found, check,
    ...(topology.xboxPath === '1000' && topology.streamPath === '2000' ? [] : [
      el('p', 'Check learned TV inputs. The HDMI 1 slot must select ' + name('xbox') +
        ' and HDMI 2 must select ' + name('stream') + ', even when the CEC paths differ.', 'help'),
    ]),
    el('p', 'Check power before going live. Only an on or off report confirms power. A CEC acknowledgement indicates delivery.', 'help'),
    el('p', 'Live control prefers CEC and can fall back to learned IR. Stop live leaves CEC open for power checks. The session expires after 5 minutes without CEC commands.', 'help'),
    enable,
  ];
}

function hardware(message = '', failed = false) {
  setLive(false);
  const status = el('p', message, failed ? 'blocked' : '');
  status.id = 'ir-status';
  status.tabIndex = -1;
  status.setAttribute('role', 'status');
  const help = text => el('p', text, 'help');
  if (!ir.connected) {
    detected = [];
    if (onboard) {
      hardwareTab = 'ir';
      const join = panelButton('wifi-connect', 'Connect via Wi-Fi', () => perform('Connecting…', async () => {
        await ir.connectWifi();
        return 'Wi-Fi connected. Live control is off.';
      }), 'primary');
      open('Hardware', status, help('Use this phone as the controller on the private Conch network. Connecting replaces any previous session. Open HDMI-CEC to discover devices.'), actions(join));
      return;
    }
    const connect = panelButton('ir-connect', 'Connect via USB', () => perform('Connecting…', async () => {
      await ir.connect();
      return ir.cecSupported ? 'Connected. Live control is off.' : 'IR only. Install C7 firmware for HDMI-CEC.';
    }), 'primary');
    connect.disabled = !ir.supported;
    hardwareTab = 'ir';
    open('Hardware', status,
      help('Connect the Conch ESP32-S3 to learn infrared signals and configure HDMI-CEC. Live control starts off.'),
      ir.supported ? help('Choose the Conch USB serial port. You can test a signal or check device power before using the remote.') :
        help('Web Serial is unavailable here. Open The Island on localhost in a desktop browser with Web Serial. Simulation still works.'),
      help('For phone control, join the Conch Wi-Fi network and open http://192.168.4.1/ in your browser.'), actions(connect));
    return;
  }

  const slot = IR_SLOTS.find(s => s.key === irSlot);
  const target = name(slot.device) + ' · ' + slot.label;
  const learned = ir.slots.has(irSlot);
  const state = el('span', ir.transport + ' connected · ' + ir.slots.size + ' of ' + IR_SLOTS.length + ' learned');
  state.id = 'ir-state';
  const disconnect = panelButton('ir-disconnect', 'Disconnect', () => perform('Disconnecting…', async () => {
    await ir.disconnect();
    return 'Hardware disconnected.';
  }), 'danger');
  const sections = [status, actions(state, disconnect)];
  if (ir.cecSupported) {
    const tabs = el('div', '', 'hardware-tabs');
    for (const [id, label] of [['ir', 'Infrared'], ['cec', ir.cecActive ? 'CEC active' : 'HDMI-CEC']]) {
      const tab = panelButton(id + '-tab', label, () => {
        hardwareTab = id;
        hardware();
        $('#' + id + '-tab').focus();
      });
      tab.setAttribute('aria-pressed', String(id === hardwareTab));
      tabs.append(tab);
    }
    sections.push(tabs);
    if (hardwareTab === 'cec') {
      open('Hardware', ...sections, ...cecControls());
      return;
    }
  }

  const device = select(Object.fromEntries(room.devices.map(d => [d.id, d.name])), slot.device);
  device.id = 'ir-device';
  device.onchange = () => {
    irSlot = IR_SLOTS.find(s => s.device === device.value).key;
    hardware();
    $('#ir-device').focus();
  };
  const choices = IR_SLOTS.filter(s => s.device === slot.device);
  const action = select(Object.fromEntries(choices.map(s =>
    [s.key, s.label + (ir.slots.has(s.key) ? ' · Learned' : '')])), irSlot);
  action.id = 'ir-slot';
  action.onchange = () => {
    irSlot = action.value;
    hardware();
    $('#ir-slot').focus();
  };
  const hz = select({36000: '36 kHz', 38000: '38 kHz', 40000: '40 kHz', 56000: '56 kHz'}, carrier);
  hz.id = 'ir-carrier';
  hz.onchange = () => { carrier = Number(hz.value); };
  const fields = el('div', '', 'ir-fields');
  fields.append(field('Device', device), field('Carrier', hz));
  const capture = panelButton('ir-learn', learned ? 'Replace' : 'Learn code', () => {
    status.textContent = '';
    open(learned ? 'Replace signal?' : 'Learn signal', el('strong', target + ' · ' + carrier / 1000 + ' kHz'),
      help('Point the original remote at the receiver. Start learning, then press the matching button once within 8 seconds.'),
      ...(ir.cecActive ? [help('Starting IR learning will end the current CEC session.')] : []),
      help('Learn separate On and Off signals. Never assign one power toggle to both.'),
      status, actions(button('Cancel', () => hardware()), panelButton('ir-confirm', learned ? 'Replace code' : 'Start learning',
        () => perform('Listening for 8 seconds… Press the remote button now.', async () => {
          const result = await ir.learn(irSlot, carrier);
          return 'Saved ' + target + ' · ' + result.count + ' pulses at ' + result.hz / 1000 + ' kHz.';
        }), 'primary')));
  }, 'primary');
  const test = panelButton('ir-send', 'Test send', () => perform('Sending…', async () => {
    await ir.send(irSlot);
    return 'Sent ' + target + ' once. Check the device. This test leaves room state unchanged.';
  }));
  const forget = panelButton('ir-forget', 'Forget', () => {
    status.textContent = '';
    open('Forget signal?', el('strong', target), help('Delete this code from the board?'), status,
      actions(button('Cancel', () => hardware()), panelButton('ir-confirm', 'Forget code', () =>
        perform('Deleting…', async () => {
          await ir.forget(irSlot);
          return 'Removed ' + target + '.';
        }), 'danger')));
  }, 'danger');
  test.disabled = forget.disabled = !learned;
  const controls = actions(capture, test, forget);
  controls.classList.add('ir-controls');
  const enable = panelButton('ir-live', 'Enable live IR', () => {
    if (pending || !ir.connected) return;
    setLive('ir');
    dialog.close();
  }, 'primary');
  enable.disabled = !ir.slots.size;
  open('Hardware', ...sections, fields, field('Signal', action), controls,
    help('Test send transmits once. Live IR sends real signals from the remote and shortcuts. It starts from the simulated room. Check device power and inputs first. Use separate On and Off codes, never a shared toggle.'),
    enable);
}

$('#ir-open').onclick = () => hardware(live ? 'Live control stopped.' : '');
$('#ir-stop').onclick = () => setLive(false);
ir.onDisconnect = () => {
  setLive(false);
  const message = 'Hardware connection lost. Simulation is active.';
  if (dialog.open && $('#ir-status') && !pending) hardware(message, true);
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
