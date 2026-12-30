import {openLocalSession} from '@lowtolerance/taf/term/client';
import {Disconnected} from '@lowtolerance/taf/session';
import {runApp} from '@lowtolerance/taf/runtime';
import {stdioTransport} from '@lowtolerance/taf/transport/stdio';
import island from '../out/island.mjs';

if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('The panel requires an interactive terminal.');
if (process.stdout.columns < 40 || process.stdout.rows < 15) throw Error('Use at least 40 columns and 15 rows.');
const terminal = stdioTransport();
try {
  await runApp(await openLocalSession(terminal), island);
} catch (error) {
  if (!(error instanceof Disconnected)) throw error;
} finally {
  terminal.close();
}
