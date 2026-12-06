import assert from 'node:assert/strict';
import { test } from 'node:test';
import { YcError } from '@yc-sdk/core';
import { type ListCall, paginate, resolveIdBy } from './paginate.js';

type Item = { id: string; name: string };

/** A list method over fixed pages; `requests` records what it was called with. */
function pages(...list: Item[][]) {
  const requests: Record<string, unknown>[] = [];
  const call: ListCall = async (request) => {
    requests.push(request);
    const index = request.pageToken ? Number(request.pageToken) : 0;
    return { items: list[index], nextPageToken: index + 1 < list.length ? String(index + 1) : '' };
  };
  return { call, requests };
}

const item = (id: string, name = id): Item => ({ id, name });

test('pages are requested lazily; iteration stops at an empty nextPageToken', async () => {
  const { call, requests } = pages([item('a'), item('b')], [item('c')], [item('d')]);
  const iterator = paginate<Item>(call, { folderId: 'f', pageSize: 2 }, undefined, 'items');
  assert.equal((await iterator.next()).value?.id, 'a');
  assert.equal(requests.length, 1);
  const rest: string[] = [];
  for await (const i of iterator) rest.push(i.id);
  assert.deepEqual(rest, ['b', 'c', 'd']);
  assert.deepEqual(requests, [
    { folderId: 'f', pageSize: 2, pageToken: undefined },
    { folderId: 'f', pageSize: 2, pageToken: '1' },
    { folderId: 'f', pageSize: 2, pageToken: '2' },
  ]);
});

test('the signal is checked between pages', async () => {
  const { call, requests } = pages([item('a')], [item('b')]);
  const ac = new AbortController();
  const reason = new Error('stop');
  await assert.rejects(
    (async () => {
      for await (const _ of paginate<Item>(call, {}, { signal: ac.signal }, 'items'))
        ac.abort(reason);
    })(),
    (err) => err === reason,
  );
  assert.equal(requests.length, 1);
});

test('resolveId: escaped filter, exact name match only', async () => {
  const name = 'web "1" \\ x';
  const { call, requests } = pages(
    [item('near', `${name}-2`), item('id-1', name)],
    [item('other')],
  );
  const query = { folderId: 'f', name };
  assert.equal(await resolveIdBy(call, '/a.S/List', query, undefined, 'items'), 'id-1');
  assert.equal(requests[0].filter, 'name="web \\"1\\" \\\\ x"');
  assert.equal(requests[0].name, undefined);
  assert.equal(requests[0].folderId, 'f');
});

test('resolveId: no match is a YcError with the method and the query', async () => {
  const { call } = pages([item('a')]);
  const query = { folderId: 'f', big: 1n, name: 'web' };
  await assert.rejects(
    resolveIdBy(call, '/a.S/List', query, undefined, 'items'),
    (err) =>
      err instanceof YcError &&
      err.message === 'no resource named "web" found by /a.S/List with {"folderId":"f","big":"1"}',
  );
});

test('resolveId: two matches are a YcError; the search stops at the second', async () => {
  const { call, requests } = pages([item('1', 'web'), item('2', 'web')], [item('3', 'web')]);
  await assert.rejects(
    resolveIdBy(call, '/a.S/List', { name: 'web' }, undefined, 'items'),
    (err) => err instanceof YcError && err.message.startsWith('more than one resource named "web"'),
  );
  assert.equal(requests.length, 1);
});
