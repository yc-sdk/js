import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changedDirs, formatNotes, nextVersion, registryHas } from './release.js';

test('nextVersion: minor, or the next prerelease number', () => {
  assert.equal(nextVersion('1.0.0'), '1.1.0');
  assert.equal(nextVersion('1.3.2'), '1.4.0');
  assert.equal(nextVersion('2.0.0-rc.0'), '2.0.0-rc.1');
  assert.equal(nextVersion('2.0.0-rc.9'), '2.0.0-rc.10');
  assert.throws(() => nextVersion('2.0.0-beta'), /2\.0\.0-beta/);
  assert.throws(() => nextVersion('1.0'), /1\.0/);
});

test('changedDirs: packages with shipped changes; a bare package.json bump does not count', () => {
  assert.deepEqual(
    changedDirs([
      'packages/mdb/src/postgresql/v1/balancer.ts',
      'packages/mdb/package.json',
      'packages/vpc/package.json',
      'packages/core/README.md',
      'packages/core/src/endpoint-data.ts',
      '',
    ]),
    ['core', 'mdb'],
  );
});

test('formatNotes: cloudapi range, changed and new packages', () => {
  assert.equal(
    formatNotes({
      from: 'v0.147.0',
      to: 'v0.149.0',
      changed: ['@yc-sdk/core', '@yc-sdk/mdb'],
      added: [],
    }),
    'cloudapi: v0.147.0 → v0.149.0 (https://github.com/yandex-cloud/cloudapi/compare/v0.147.0...v0.149.0)\n\n' +
      'Changed packages: @yc-sdk/core, @yc-sdk/mdb\n',
  );
  assert.equal(
    formatNotes({ from: 'v0.149.0', to: 'v0.149.0', changed: [], added: ['@yc-sdk/foo'] }),
    'cloudapi: v0.149.0 (unchanged)\n\nChanged packages: none\nNew packages: @yc-sdk/foo\n',
  );
});

test('registryHas: 200 and 404 answer, anything else throws', () => {
  assert.equal(registryHas(200, 'u'), true);
  assert.equal(registryHas(404, 'u'), false);
  assert.throws(
    () => registryHas(429, 'https://registry.npmjs.org/x'),
    /registry\.npmjs\.org\/x: HTTP 429/,
  );
  assert.throws(() => registryHas(503, 'u'), /HTTP 503/);
});
