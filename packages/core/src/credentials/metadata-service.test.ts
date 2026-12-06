import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type TestContext, test } from 'node:test';
import { metadataService, YcCredentialsError } from '@yc-sdk/core';
import { noopLogger } from '../logger.js';
import { bindCredentials } from './provider.js';

const OK = JSON.stringify({ access_token: 'md-token', expires_in: 3600, token_type: 'Bearer' });

/** A fake metadata service; `respond` gets the response and the 1-based request number. */
async function metadata(t: TestContext, respond: (res: ServerResponse, n: number) => void) {
  const requests: IncomingHttpHeaders[] = [];
  const server = createServer((req, res) => {
    requests.push(req.headers);
    respond(res, requests.length);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  const provider = bindCredentials(metadataService({ url: `http://127.0.0.1:${port}/token` }), {
    logger: noopLogger,
    exchangeJwt: () => Promise.reject(new Error('unused')),
  });
  return { provider, requests };
}

test('gets the token with Metadata-Flavor: Google', async (t) => {
  const { provider, requests } = await metadata(t, (res) => res.end(OK));
  assert.equal(await provider.getToken(), 'md-token');
  assert.equal(await provider.getToken(), 'md-token');
  assert.equal(requests.length, 1);
  assert.equal(requests[0]['metadata-flavor'], 'Google');
});

test('the lifetime comes from expires_in', async (t) => {
  const short = JSON.stringify({ access_token: 'md-token', expires_in: 60 });
  const { provider, requests } = await metadata(t, (res) => res.end(short));
  await provider.getToken();
  await provider.getToken();
  assert.equal(requests.length, 2);
});

test('retries 5xx and attempt timeouts', async (t) => {
  const { provider, requests } = await metadata(t, (res, n) => {
    if (n === 1) res.writeHead(503).end();
    else if (n === 3) res.end(OK);
    // n === 2: no response, the 1 s attempt timeout fires
  });
  assert.equal(await provider.getToken(), 'md-token');
  assert.equal(requests.length, 3);
});

test('gives up after 5 attempts', async (t) => {
  const { provider, requests } = await metadata(t, (res) => res.writeHead(500).end());
  await assert.rejects(provider.getToken(), YcCredentialsError);
  assert.equal(requests.length, 5);
});

test('a non-JSON body is not quoted in the error', async (t) => {
  const { provider } = await metadata(t, (res) => res.end('abcSECRETS-not-json'));
  await assert.rejects(provider.getToken(), (err) => {
    assert.ok(err instanceof YcCredentialsError);
    assert.match(err.message, /invalid JSON/);
    assert.ok(!String(err).includes('SECRETS'));
    assert.ok(
      !JSON.stringify(err.cause, Object.getOwnPropertyNames(err.cause ?? {})).includes('SECRETS'),
    );
    return true;
  });
});

test('4xx and an invalid body fail without retries', async (t) => {
  const notFound = await metadata(t, (res) => res.writeHead(404).end());
  await assert.rejects(notFound.provider.getToken(), /HTTP 404/);
  assert.equal(notFound.requests.length, 1);

  const garbage = await metadata(t, (res) => res.end('{"access_token": 1}'));
  await assert.rejects(garbage.provider.getToken(), /no access_token/);
  assert.equal(garbage.requests.length, 1);
});
