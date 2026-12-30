// The server only serves UI code. Each browser owns its own room.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';

const publicFiles = new Map([
  ['/', 'public/index.html'],
  ['/index.html', 'public/index.html'],
  ['/island.css', 'public/island.css'],
  ['/island.mjs', 'public/island.mjs'],
  ['/src/cec.mjs', 'src/cec.mjs'],
  ['/src/infrared.mjs', 'src/infrared.mjs'],
  ['/src/conch.mjs', 'src/conch.mjs'],
  ['/src/ocean.mjs', 'src/ocean.mjs'],
]);
const types = {html: 'text/html', css: 'text/css', mjs: 'text/javascript'};

export function islandServer() {
  return createServer(async (req, res) => {
    res.setHeader('Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405, {Allow: 'GET, HEAD'}).end();
      return;
    }
    const path = req.url.split('?')[0];
    // Share the pure ESM model only. Don't serve the historical project, build
    // tooling, exported configurations, dotfiles or arbitrary filesystem paths.
    const file = publicFiles.get(path);
    if (!file) return res.writeHead(404).end();
    try {
      const body = await readFile(new URL(file, import.meta.url));
      res.writeHead(200, {
        'Content-Type': types[file.split('.').at(-1)] + '; charset=utf-8',
        'Content-Length': body.length,
      }).end(body);
    } catch (e) {
      res.writeHead(e.code === 'ENOENT' ? 404 : 500).end();
    }
  });
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? '8787');
  const lan = process.argv.includes('--lan');
  const host = lan ? '0.0.0.0' : '127.0.0.1';
  islandServer().listen(port, host, function () {
    console.log('The Island   http://127.0.0.1:' + this.address().port);
    if (lan) console.log('Serving the simulator on all IPv4 interfaces. Each browser has its own room.');
  });
}
