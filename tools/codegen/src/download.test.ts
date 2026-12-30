import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { download } from './download.js';

test('download: retries 429, 5xx and dropped connections, not 404; gives up after the delays', async (t) => {
  const hits: Record<string, number> = {};
  const server = createServer((req, res) => {
    const url = req.url ?? '';
    hits[url] = (hits[url] ?? 0) + 1;
    if (url === '/gone') res.writeHead(404).end();
    else if (url === '/limited' || hits[url] === 1) res.writeHead(429).end();
    else if (hits[url] === 2) res.writeHead(503).end();
    else if (hits[url] === 3) req.socket.destroy();
    else res.end('data');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  assert.equal(await download(`${base}/flaky`, [1, 1, 1]), 'data');
  assert.equal(hits['/flaky'], 4);
  await assert.rejects(download(`${base}/gone`, [1, 1, 1]), /\/gone: HTTP 404/);
  assert.equal(hits['/gone'], 1);
  await assert.rejects(download(`${base}/limited`, [1, 1]), /\/limited: HTTP 429/);
  assert.equal(hits['/limited'], 3);
});
