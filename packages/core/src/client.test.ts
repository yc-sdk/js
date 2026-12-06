import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type MethodDefinition, YcClient, YcError, YcSdk } from '@yc-sdk/core';
import type { Operation } from '@yc-sdk/core/operation';

const list = {} as MethodDefinition<{ name: string }, { items: { id: string }[] }>;
const create = {} as MethodDefinition<{ name: string }, Operation>;
const service = { name: 'S', fullName: 'test.S', methods: { list, create } };

async function* requests() {}

class TestClient extends YcClient {
  constructor() {
    super(new YcSdk(), service);
  }

  calls(): Array<() => unknown> {
    return [
      () => this.unary(list, {}),
      () => this.serverStream(list, {}),
      () => this.clientStream(list, requests()),
      () => this.bidiStream(list, requests()),
      () => this.operation(create, {}),
      () => this.operation(create, {}, undefined, {}),
      () => this.paginate(list, {}, undefined, 'items'),
      () => this.resolveIdBy(list, { name: 'n' }, undefined, 'items'),
    ];
  }
}

test('YcClient helpers are stubs that throw YcError', () => {
  for (const call of new TestClient().calls()) {
    assert.throws(call, (err) => err instanceof YcError && err.message === 'not implemented');
  }
});
