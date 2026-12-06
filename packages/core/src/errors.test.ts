import assert from 'node:assert/strict';
import { test } from 'node:test';
import { YcError } from '@yc-sdk/core';

test('YcError is an Error with its own name and a cause', () => {
  const cause = new Error('root');
  const err = new YcError('boom', { cause });
  assert.ok(err instanceof Error);
  assert.ok(err instanceof YcError);
  assert.equal(err.name, 'YcError');
  assert.equal(err.message, 'boom');
  assert.equal(err.cause, cause);
});
