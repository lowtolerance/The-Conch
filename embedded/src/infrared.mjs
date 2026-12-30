// Local USB transport only. Simulation never opens a port. The board owns
// waveforms and validates them again on every replay.
import {failure, openCommand, routeRoom} from './cec.mjs';
import {CAPABILITIES, COMMANDS, createRoom} from './ocean.mjs';

const labels = {...COMMANDS, powerOn: 'Power on', powerOff: 'Power off',
  hdmi1: 'Select HDMI 1', hdmi2: 'Select HDMI 2', audioTv: 'Audio to TV', audioBar: 'Audio to soundbar'};
const variants = {selectInput: ['hdmi1', 'hdmi2'], selectAudio: ['audioTv', 'audioBar']};
export const IR_SLOTS = Object.freeze(createRoom().devices.flatMap(({id, role}) =>
  CAPABILITIES[role].flatMap(action => variants[action] ?? [action]).map(action =>
    Object.freeze({key: id + '.' + action, device: id, label: labels[action]}))));
const slots = new Set(IR_SLOTS.map(s => s.key));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const errors = new Map(Object.entries({
  TIMEOUT: 'The board timed out. Check the receiver or transmitter.',
  INVALID: 'No complete IR frame. Try a short, clean press.',
  OVERFLOW: 'This frame is too long for the receiver.',
  DAMAGED: 'The stored signal is damaged. Learn it again.',
  MISSING: 'No saved signal for that action.',
  STORAGE: 'Board storage failed. Check the NVS partition.',
  RMT: 'IR hardware error. Check the board and restart it.',
  SLOT: 'This signal slot is unavailable on the connected board.',
  CARRIER: 'Unsupported IR carrier frequency.',
}));

function validate(key) {
  if (!slots.has(key)) throw Error('Unknown infrared signal slot.');
  return key;
}

// Only a single operation may own the port. A disconnect invalidates every
// outstanding operation. Never retry an ambiguous write to a physical device.
export class IRController {
  #serial;
  #link;
  #busy = false;
  #stopped = false;
  #sequence = Date.now() >>> 0;
  #slots = new Set();
  #delay;
  onDisconnect;

  constructor(serial = globalThis.navigator?.serial, delay = wait) {
    this.#serial = serial;
    this.#delay = delay;
  }
  get transport() { return this.#link?.wifi ? 'Wi-Fi' : 'USB'; }

  connectWifi() {
    return this.#exclusive(async () => {
      if (this.connected) return;
      const link = this.#link = {wifi: true};
      try {
        this.#sequence = 0;
        link.key = await this.#post(link, '');
        if (!/^[a-f0-9]{32}$/.test(link.key) ||
            await this.#request('HELLO') !== 'CONCH_IR_1' || await this.#request('CAPS') !== 'CEC1')
          throw Error('Expected a Conch C7 board.');
        link.cec = true;
        await this.#refresh();
        link.ready = true;
      } catch (e) {
        await this.#close(link);
        throw e;
      }
    });
  }

  async #post(link, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), body.includes(' LEARN ') ? 12000 : 5500);
    try {
      const headers = {'X-Conch': '7'};
      if (link.key) headers['X-Session'] = link.key;
      const result = await fetch(body ? '/command' : '/pair', {
        method: 'POST', headers, body, cache: 'no-store', mode: 'same-origin',
        credentials: 'omit', redirect: 'error', signal: controller.signal,
      });
      if (!result.ok) throw Error('Session lost');
      return await result.text();
    } catch {
      await this.#close(link, true);
      throw Error('Wi-Fi session lost. Check devices before reconnecting.');
    } finally { clearTimeout(timer); }
  }

  async #exchange(link, prefix, body) {
    const reply = await this.#post(link, prefix + body);
    if (reply.startsWith(prefix) && !/[\r\n]/.test(reply)) {
      const answer = reply.slice(prefix.length);
      if (answer === 'OK') return '';
      if (answer.startsWith('OK ')) return answer.slice(3);
      if (answer.startsWith('ERR ')) throw Error(errors.get(answer.slice(4)) ?? 'Board rejected request.');
    }
    await this.#close(link, true);
    throw Error('Unexpected Wi-Fi reply. Check physical devices.');
  }

  discover() {
    return this.#exclusive(async () => {
      if (!this.cecActive) throw failure('INACTIVE');
      const devices = [];
      for (const address of [0, 5, 4, 8, 11]) {
        const reply = await this.#cecRequest('CEC PROBE ' + address);
        if (reply === 'NACK') continue;
        if (reply === 'INVALID') throw Error('Discovery requires C7 firmware.');
        const match = /^FOUND ([A-F0-9]{4}) ([0-7])$/.exec(reply);
        if (!match && reply !== 'PRESENT') throw failure(reply);
        devices.push({address, path: match?.[1], type: match && Number(match[2])});
      }
      return devices;
    });
  }

  get supported() { return !!this.#serial?.requestPort; }
  get cecSupported() { return !!this.#link?.cec; }
  get cecActive() { return !!this.#link?.active; }
  get connected() { return !!this.#link?.ready; }
  get slots() { return new Set(this.#slots); }
  get busy() { return this.#busy; }

  async #exclusive(operation) {
    if (this.#busy) throw Error('A hardware operation is in progress.');
    this.#busy = true;
    try { return await operation(); }
    finally { this.#busy = false; }
  }

  connect() {
    return this.#exclusive(async () => {
      if (!this.supported) throw Error('Web Serial is unavailable in this browser.');
      if (this.connected) return;
      const port = await this.#serial.requestPort();
      await port.open({baudRate: 115200, bufferSize: 4096});
      const link = this.#link = {port};
      try {
        link.reader = port.readable.getReader();
        link.writer = port.writable.getWriter();
        link.lost = () => this.#close(link, true);
        port.addEventListener('disconnect', link.lost);
        void this.#listen(link);
        const id = await this.#request('HELLO');
        if (id !== 'CONCH_IR_1') throw Error('Expected Conch C5, C6 or C7 firmware on this port.');
        // Original C5 firmware rejects CAPS. Keep its IR interface usable.
        try { link.cec = (await this.#request('CAPS')) === 'CEC1'; }
        catch (error) { if (error.code !== 'COMMAND') throw error; }
        await this.#refresh();
        if (link !== this.#link) throw Error('Lost USB connection.');
        link.ready = true;
      } catch (e) {
        await this.#close(link);
        throw e;
      }
    });
  }

  disconnect() {
    return this.#exclusive(async () => {
      try { if (this.cecActive) await this.#release(); }
      finally { await this.#close(this.#link); }
    });
  }
  stop() { this.#stopped = true; }

  async #close(link, lost = false) {
    if (!link || link !== this.#link) return;
    this.#link = undefined;
    this.#slots.clear();
    this.stop();
    link.pending?.fail(Error('Board disconnected. Check physical device states.'));
    if (lost && link.ready) this.onDisconnect?.();
    if (link.wifi) return;
    if (link.lost) link.port.removeEventListener('disconnect', link.lost);
    // A removed USB device may already have closed either stream.
    await Promise.allSettled([link.reader?.cancel(), link.writer?.abort()]);
    link.reader?.releaseLock();
    link.writer?.releaseLock();
    try { await link.port.close(); } catch { /* port removed */ }
  }

  async #listen(link) {
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (link === this.#link) {
        const {value, done} = await link.reader.read();
        if (done) break;
        buffer += decoder.decode(value, {stream: true});
        const lines = buffer.split('\n');
        buffer = lines.pop();
        if (buffer.length > 1024) break;
        for (const line of lines) {
          const pending = link.pending;
          if (!pending || !line.startsWith(pending.prefix)) continue; // boot log or stale reply
          const reply = line.slice(pending.prefix.length).replace(/\r$/, '');
          if (reply === 'OK') pending.done('');
          else if (reply.startsWith('OK ')) pending.done(reply.slice(3));
          else if (reply.startsWith('ERR ')) {
            const code = reply.slice(4);
            pending.fail(Object.assign(Error(errors.get(code) ?? 'Board rejected the command.'), {code}));
          } else throw Error('Invalid reply');
        }
      }
    } catch { /* reject any pending request and disarm */ }
    await this.#close(link, true);
  }

  #request(body) {
    const link = this.#link;
    if (!link || link.pending) throw Error('Board unavailable.');
    this.#sequence = (this.#sequence + 1) >>> 0;
    const prefix = 'C5 ' + this.#sequence.toString(16).padStart(8, '0') + ' ';
    if (link.wifi) return this.#exchange(link, prefix, body);
    const packet = new TextEncoder().encode(prefix + body + '\n');
    const hello = body === 'HELLO';
    return new Promise((resolve, reject) => {
      const finish = (callback, value) => {
        clearTimeout(timeout);
        clearInterval(retry);
        link.pending = null;
        callback(value);
      };
      const write = () => {
        link.writer.write(packet).catch(() => this.#close(link, true));
      };
      // Opening a UART bridge can reset the board. Only HELLO may be retried.
      const retry = hello ? setInterval(write, 600) : undefined;
      const timeout = setTimeout(() => {
        finish(reject, Error('No reply from the board. Reconnect and check the device before retrying.'));
        void this.#close(link, true);
      }, body.startsWith('LEARN ') ? 11000 : 4000);
      link.pending = {prefix, done: value => finish(resolve, value), fail: e => finish(reject, e)};
      write();
    });
  }

  async #refresh() {
    const reply = await this.#request('LIST');
    const keys = reply ? reply.split(' ').map(validate) : [];
    if (new Set(keys).size !== keys.length) throw Error('Invalid board inventory.');
    this.#slots = new Set(keys);
  }

  learn(key, hz) {
    return this.#exclusive(async () => {
      if (![36000, 38000, 40000, 56000].includes(hz)) throw Error('Unsupported IR carrier.');
      validate(key);
      // Learning blocks the board's command task for up to eight seconds.
      if (this.cecActive) await this.#release();
      const reply = await this.#request('LEARN ' + key + ' ' + hz);
      const [count, carrier] = reply.split(' ').map(Number);
      if (reply !== count + ' ' + hz || carrier !== hz ||
          !Number.isInteger(count) || count < 7 || count > 255 || !(count % 2))
        throw Error('Unrecognized capture reply. Reconnect and check the slot.');
      this.#slots.add(key);
      return {count, hz};
    });
  }

  forget(key) {
    return this.#exclusive(async () => {
      await this.#request('FORGET ' + validate(key));
      this.#slots.delete(key);
    });
  }

  send(key) {
    return this.#exclusive(async () => {
      if (!this.#slots.has(validate(key))) throw Error('Learn this signal first.');
      await this.#request('SEND ' + key);
    });
  }

  async #cecRequest(body) {
    const status = await this.#request(body);
    if (status === 'INACTIVE' && this.#link) this.#link.active = false;
    return status;
  }

  openCEC(config) {
    return this.#exclusive(async () => {
      if (!this.cecSupported || this.cecActive) throw Error('Use a connected C6 board with CEC closed.');
      const status = await this.#cecRequest(openCommand(config));
      if (status !== 'READY') throw failure(status);
      this.#link.active = true;
    });
  }

  async #release() {
    const status = await this.#cecRequest('CEC CLOSE');
    if (status !== 'CLOSED') throw failure(status);
    this.#link.active = false;
  }

  closeCEC() {
    return this.#exclusive(async () => { if (this.cecActive) await this.#release(); });
  }

  queryPower(device) {
    return this.#exclusive(async () => {
      if (!this.cecActive) throw failure('INACTIVE');
      if (!['tv', 'bar', 'xbox', 'stream'].includes(device)) throw failure('INVALID');
      const status = await this.#cecRequest('CEC POWER ' + device);
      if (!['ON', 'OFF', 'STARTING', 'STOPPING'].includes(status)) throw failure(status);
      return status.toLowerCase();
    });
  }

  runRoom(previous, plan) {
    return this.#exclusive(async () => {
      if (!this.cecActive) throw failure('INACTIVE');
      this.#stopped = false;
      await this.#refresh();
      return routeRoom(previous, plan, {
        slots: {valid: key => slots.has(key), learned: this.#slots},
        request: body => this.#cecRequest(body),
        stopped: () => this.#stopped || !this.cecActive,
        delay: this.#delay,
      });
    });
  }

  run(trace) {
    return this.#exclusive(async () => {
      this.#stopped = false;
      const plan = trace.map(step => {
        if (step.protocol !== 'ir' || !validate(step.signal).startsWith(step.device + '.'))
          throw Error('Live control requires an entirely infrared route.');
        return step.signal;
      });
      // Check the complete route against flash before sending even one step.
      await this.#refresh();
      const missing = plan.filter(key => !this.#slots.has(key));
      if (missing.length) throw Error('Learn these signals first — ' + missing.join(', ') + '. Nothing sent.');
      let sent = 0;
      for (const key of plan) {
        if (this.#stopped || !this.connected) throw Error('Stopped after ' + sent + ' signals.');
        try { await this.#request('SEND ' + key); }
        catch (e) { throw Error(e.message + ' Completed ' + sent + ' signals. The last send is uncertain.'); }
        if (++sent < plan.length) await this.#delay(key.endsWith('.powerOn') ? 1200 : 200);
      }
    });
  }
}
