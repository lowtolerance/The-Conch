import {gzipSync} from "node:zlib";
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {build} from 'esbuild';
import {createRoom, restoreRoom} from './src/conch.mjs';
import {compilePanel} from './panel/compile.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));

// A self-contained copy of the UI works without the server or Internet.
// A user's exported room is used only for the panel, never embedded in HTML.
export async function standalone() {
  const html = await readFile(join(here, 'public/index.html'), 'utf8');
  const css = await readFile(join(here, 'public/island.css'), 'utf8');
  const {outputFiles} = await build({
    absWorkingDir: here, entryPoints: ['public/island.mjs'], bundle: true, write: false,
    platform: 'browser', format: 'iife', target: 'es2022',
  });
  const script = outputFiles[0].text;
  return html.replace('<link rel="stylesheet" href="/island.css">', () => '<style>' + css + '</style>')
    .replace('<script type="module" src="/island.mjs"></script>', '')
    .replace('</body>', () => '<script>' + script + '</script></body>');
}

export async function writePanel(dir, snapshot) {
  const panel = compilePanel(snapshot);
  await mkdir(dir, {recursive: true});
  await Promise.all([
    writeFile(join(dir, 'island.jsx'), panel.source),
    writeFile(join(dir, 'island.mjs'), panel.desktop),
    writeFile(join(dir, 'portable_apps.h'), panel.header),
  ]);
}

if (import.meta.main) {
  const path = process.argv[2];
  const room = path ? restoreRoom(JSON.parse(await readFile(path, 'utf8'))) : createRoom();
  const dir = join(here, 'out');
  const html = await standalone();
  await writePanel(dir, room);
  await writeFile(join(dir, 'The-Island.html'), html);
  await writeFile(join(dir, 'island.html.gz'), gzipSync(html.replace('<head>', '<head><meta name="conch-board" content="7">')));
  console.log('Built The Island in', dir);
}
