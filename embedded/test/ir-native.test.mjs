import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {firmware} from './ir-host.mjs';

test('RMT pulse conversion, records, serial parser, failed replacements and replay guards', t => {
  execFileSync(firmware(t), {stdio: 'inherit', timeout: 10000});
});

test('TAF Embedded serial menu navigation, confirmation and offline slot operations', t => {
  execFileSync(firmware(t, 'menu'), {stdio: 'inherit', timeout: 10000});
});

for (const variant of ['wire', 'service']) {
  test('Native HDMI-CEC ' + variant, t => {
    execFileSync(firmware(t, variant), {stdio: 'inherit', timeout: 10000});
  });
}
