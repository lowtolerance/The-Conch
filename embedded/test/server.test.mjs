import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request} from 'node:http';
import {islandServer} from '../start.mjs';

test('Island serves static assets with no device API or access to private files', async t => {
  const server = islandServer().listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const port = server.address().port;
  const send = async (path, method = 'GET') => {
    const req = request({host: '127.0.0.1', port, method, path});
    req.end();
    const [res] = await once(req, 'response');
    res.resume();
    return res;
  };
  for (const path of ['/', '/island.css', '/island.mjs?v=1', '/src/conch.mjs']) {
    const res = await send(path);
    assert.equal(res.statusCode, 200, path);
    assert.match(res.headers['content-security-policy'], /default-src 'none'/);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
  }
  assert.equal((await send('/', 'HEAD')).statusCode, 200);
  assert.equal((await send('/', 'POST')).statusCode, 405);
  for (const path of ['/src/../start.mjs', '/src/%2e%2e/start.mjs', '/.git/config', '/conch-room.json',
    '/src/start.mjs', '/src/theConch.js', '/out/portable_apps.h', '/api/control', '/package.json']) {
    assert.equal((await send(path)).statusCode, 404, path);
  }
});
