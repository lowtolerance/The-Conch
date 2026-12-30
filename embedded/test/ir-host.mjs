import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

export function firmware(t, variant = 'controller') {
  const win = process.platform === 'win32';
  const dir = mkdtempSync(join(tmpdir(), 'conch-ir-'));
  t.after(() => rmSync(dir, {recursive: true, force: true, maxRetries: 4}));
  const exe = join(dir, win ? 'conch.exe' : 'conch');
  const native = fileURLToPath(new URL('../../../TAF/embedded/esp32s3/main/', import.meta.url));
  const main = fileURLToPath(new URL('../esp32s3/main/', import.meta.url));
  const [file, sources] = {
    controller: ['ir_firmware_test', ['ir_panel', 'ir_console', 'ir_signal', 'ir_service', 'cec_control', 'cec_service', 'wifi_frame']],
    menu: ['ir_panel_test', ['ir_panel']],
    wire: ['cec_wire_test', ['cec_phy']],
    service: ['cec_service_test', ['cec_service']],
  }[variant];
  const test = new URL(file + '.c', import.meta.url);
  execFileSync(process.env.CC || (win ? 'gcc' : 'cc'), [
    '-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic', '-O2', '-I', main, '-I', native,
    ...sources.map(s => join(main, s + '.c')), join(native, 'taf_native.c'), fileURLToPath(test), '-o', exe,
  ], {stdio: 'inherit'});
  return exe;
}
