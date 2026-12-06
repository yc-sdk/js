import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type RetryConfig, YcError } from '@yc-sdk/core';
import { serviceConfig } from './retry.js';

const DEFAULT_POLICY = {
  maxAttempts: 4,
  initialBackoff: '0.1s',
  maxBackoff: '20s',
  backoffMultiplier: 2,
  retryableStatusCodes: ['UNAVAILABLE'],
};

test('default: one policy for every method, temporary budget', () => {
  assert.deepEqual(serviceConfig(), {
    config: {
      methodConfig: [{ name: [{}], retryPolicy: DEFAULT_POLICY }],
      retryThrottling: { maxTokens: 6, tokenRatio: 0.1 },
    },
    maxAttempts: 4,
  });
});

test('persistent budget', () => {
  assert.deepEqual(serviceConfig({ throttling: 'persistent' }).config.retryThrottling, {
    maxTokens: 100,
    tokenRatio: 0.1,
  });
});

test('entries are merged: default ← service ← method; maxAttempts 1 drops the policy', () => {
  const { config, maxAttempts } = serviceConfig({
    methods: {
      'yandex.cloud.compute.v1.InstanceService': {
        maxAttempts: 6,
        codes: ['UNAVAILABLE', 'RESOURCE_EXHAUSTED'],
      },
      'yandex.cloud.compute.v1.InstanceService/Get': {
        initialBackoffMs: 250,
        maxBackoffMs: undefined,
      },
      'yandex.cloud.vpc.v1.NetworkService/Delete': { maxAttempts: 1 },
    },
  });
  const codes = ['UNAVAILABLE', 'RESOURCE_EXHAUSTED'];
  assert.deepEqual(config.methodConfig.slice(1), [
    {
      name: [{ service: 'yandex.cloud.compute.v1.InstanceService' }],
      retryPolicy: { ...DEFAULT_POLICY, maxAttempts: 6, retryableStatusCodes: codes },
    },
    {
      name: [{ service: 'yandex.cloud.compute.v1.InstanceService', method: 'Get' }],
      retryPolicy: {
        ...DEFAULT_POLICY,
        maxAttempts: 6,
        initialBackoff: '0.25s',
        retryableStatusCodes: codes,
      },
    },
    { name: [{ service: 'yandex.cloud.vpc.v1.NetworkService', method: 'Delete' }] },
  ]);
  assert.equal(maxAttempts, 6);
});

test('an invalid config is a YcError', () => {
  const invalid = [
    { throttling: 'sometimes' },
    { methods: { InstanceService: {} } },
    { methods: { 'a.B/c/d': {} } },
    { methods: { 'a.B': { maxAttempts: 0 } } },
    { methods: { 'a.B': { maxAttempts: 2.5 } } },
    { methods: { 'a.B': { codes: [] } } },
    { methods: { 'a.B': { codes: ['NOPE'] } } },
    { methods: { 'a.B': { initialBackoffMs: 0 } } },
    { methods: { 'a.B': { initialBackoffMs: 500, maxBackoffMs: 100 } } },
  ];
  for (const retry of invalid) {
    assert.throws(() => serviceConfig(retry as RetryConfig), YcError, JSON.stringify(retry));
  }
});
