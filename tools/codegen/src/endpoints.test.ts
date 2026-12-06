import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  buildEndpointData,
  emitEndpointData,
  type Harvested,
  type Overrides,
  parseGoMap,
  parseOverrides,
  walk,
} from './endpoints.js';

const GO_SRC = `package endpoints

import "google.golang.org/protobuf/reflect/protoreflect"

var dynamicEndpoints = map[protoreflect.FullName]string{
 protoreflect.FullName("yandex.cloud.kms.v1.SymmetricCryptoService"):  "kms-crypto",
 protoreflect.FullName("yandex.cloud.compute.v1"):                     "compute",
 // a comment
 protoreflect.FullName("speechkit.stt.v3"): "ai-stt-v3",
}
`;

test('parseGoMap: every rule, sorted, whatever the alignment', () => {
  assert.deepEqual(Object.entries(parseGoMap(GO_SRC)), [
    ['speechkit.stt.v3', 'ai-stt-v3'],
    ['yandex.cloud.compute.v1', 'compute'],
    ['yandex.cloud.kms.v1.SymmetricCryptoService', 'kms-crypto'],
  ]);
});

test('parseGoMap: no rules → error', () => {
  assert.throws(() => parseGoMap('package endpoints\n'), /no prefix rules matched/);
});

test('walk: the longest prefix on a segment boundary', () => {
  const map = { 'yandex.cloud.kms': 1, 'yandex.cloud.kms.v1.SymmetricCryptoService': 2 };
  assert.equal(
    walk('yandex.cloud.kms.v1.SymmetricCryptoService', map),
    'yandex.cloud.kms.v1.SymmetricCryptoService',
  );
  assert.equal(walk('yandex.cloud.kms.v1.SymmetricKeyService', map), 'yandex.cloud.kms');
  assert.equal(walk('yandex.cloud.kmsx.v1.KeyService', map), undefined);
  assert.equal(walk('yandex', map), undefined);
});

const H: Harvested = {
  map: {
    'yandex.cloud.ai.foundation_models.v1': 'ai-foundatation-models',
    'yandex.cloud.compute': 'compute',
    'yandex.cloud.dataproc': 'dataproc',
    'yandex.cloud.loadtesting': 'loadtesting',
    'yandex.cloud.unused': 'unused',
  },
  snapshot: {
    'ai-foundation-models': 'llm.api:443',
    compute: 'compute.api:443',
    dataproc: 'dataproc.api:443',
    'dataproc-manager': 'dataproc-manager.api:443',
    unused: 'unused.api:443',
  },
};
const O: Overrides = {
  prefixes: {
    'speechkit.tts.v3': 'tts.api:443',
    'yandex.cloud.ai.foundation_models': 'ai-foundation-models',
    'yandex.cloud.dataproc.manager': 'dataproc-manager',
  },
  unreachable: {
    'yandex.cloud.compute.v1alpha': 'deprecated',
    'yandex.cloud.loadtesting': 'Unimplemented everywhere',
    'yandex.cloud.mdb.elasticsearch.v1.ClusterService': 'discontinued',
  },
};

test('buildEndpointData: overrides win, addresses skip the snapshot, unused data is dropped', () => {
  const d = buildEndpointData(
    [
      'speechkit.tts.v3.Synthesizer',
      'yandex.cloud.ai.foundation_models.v1.TextGenerationService',
      'yandex.cloud.compute.v1.InstanceService',
      'yandex.cloud.compute.v1alpha.DiskService',
      'yandex.cloud.dataproc.manager.v1.JobService',
      'yandex.cloud.dataproc.v1.ClusterService',
      'yandex.cloud.endpoint.ApiEndpointService',
    ],
    H,
    O,
  );
  // The shorter override beats the deeper go rule; the deeper override coexists with its parent.
  assert.deepEqual(d.map, {
    'speechkit.tts.v3': 'tts.api:443',
    'yandex.cloud.ai.foundation_models': 'ai-foundation-models',
    'yandex.cloud.compute': 'compute',
    'yandex.cloud.dataproc': 'dataproc',
    'yandex.cloud.dataproc.manager': 'dataproc-manager',
  });
  assert.deepEqual(d.snapshot, {
    'ai-foundation-models': 'llm.api:443',
    compute: 'compute.api:443',
    dataproc: 'dataproc.api:443',
    'dataproc-manager': 'dataproc-manager.api:443',
  });
  // An unreachable service that resolves keeps its mapping and is probed.
  assert.equal(d.addresses.get('yandex.cloud.compute.v1alpha.DiskService'), 'compute.api:443');
  assert.equal(d.addresses.get('speechkit.tts.v3.Synthesizer'), 'tts.api:443');
  assert.equal(d.addresses.has('yandex.cloud.endpoint.ApiEndpointService'), false);
  assert.deepEqual(d.unresolved, []);
});

test('buildEndpointData: the resolve gate reports every unresolved service', () => {
  const d = buildEndpointData(
    [
      'yandex.cloud.loadtesting.v1.TestService',
      'yandex.cloud.nope.v1.S',
      'yandex.cloud.unused.v1.S',
    ],
    { ...H, snapshot: { compute: 'compute.api:443' } },
    O,
  );
  assert.deepEqual(d.unresolved, [
    { service: 'yandex.cloud.nope.v1.S', reason: 'no rule' },
    { service: 'yandex.cloud.unused.v1.S', reason: 'id "unused" is not in snapshot' },
  ]);
});

test('buildEndpointData: an unreachable service without a working rule stays out of the map', () => {
  const d = buildEndpointData(
    ['yandex.cloud.loadtesting.v1.TestService', 'yandex.cloud.mdb.elasticsearch.v1.ClusterService'],
    H,
    O,
  );
  assert.deepEqual(d, { map: {}, snapshot: {}, addresses: new Map(), unresolved: [] });
});

test('buildEndpointData: a dead rule stays in the map if the service would fall through', () => {
  const d = buildEndpointData(
    ['yandex.cloud.compute.v1.InstanceService', 'yandex.cloud.compute.v1alpha.DiskService'],
    {
      map: { 'yandex.cloud.compute': 'compute', 'yandex.cloud.compute.v1alpha': 'gone' },
      snapshot: { compute: 'compute.api:443' },
    },
    { prefixes: {}, unreachable: { 'yandex.cloud.compute.v1alpha': 'closed' } },
  );
  // Without the dead rule, the runtime prefix walk would send DiskService to compute.
  assert.deepEqual(d.map, {
    'yandex.cloud.compute': 'compute',
    'yandex.cloud.compute.v1alpha': 'gone',
  });
  assert.deepEqual(d.snapshot, { compute: 'compute.api:443' });
  assert.equal(d.addresses.has('yandex.cloud.compute.v1alpha.DiskService'), false);
  assert.deepEqual(d.unresolved, []);
});

test('emitEndpointData: the core runtime format, deterministic', () => {
  const src = emitEndpointData({
    map: { 'yandex.cloud.compute': 'compute', 'speechkit.tts.v3': 'tts.api:443' },
    snapshot: { compute: 'compute.api:443' },
  });
  assert.equal(
    src,
    '// Generated by tools/codegen from tools/codegen/endpoints/*.json. Do not edit.\n\n' +
      `/** Proto prefix → endpoint id, or 'host:port' if the value contains ':'. */\n` +
      'export const ENDPOINT_MAP: Readonly<Record<string, string>> = {\n' +
      '  "yandex.cloud.compute": "compute",\n' +
      '  "speechkit.tts.v3": "tts.api:443",\n' +
      '};\n\n' +
      `/** Endpoint id → 'host:port': the fallback when discovery is unreachable. */\n` +
      'export const ENDPOINT_SNAPSHOT: Readonly<Record<string, string>> = {\n' +
      '  "compute": "compute.api:443",\n' +
      '};\n',
  );
});

test('parseOverrides: accepts a valid file', () => {
  const text = JSON.stringify(O);
  assert.deepEqual(parseOverrides(text), O);
});

test('parseOverrides: lists every problem', () => {
  const text = JSON.stringify({
    prefixes: {
      'yandex.cloud.b': 'Not An Id',
      'yandex.cloud.a.v1.Service.Method': 'a',
    },
    unreachable: {},
    extra: {},
  });
  assert.throws(
    () => parseOverrides(text),
    (e: Error) => {
      assert.match(
        e.message,
        /sections must be prefixes, unreachable; got extra,prefixes,unreachable/,
      );
      assert.match(e.message, /prefixes: keys are not sorted/);
      assert.match(e.message, /"Not An Id" is neither an endpoint id nor host:port/);
      assert.match(e.message, /yandex\.cloud\.a\.v1\.Service\.Method: method-level keys/);
      return true;
    },
  );
});

test('the committed overrides.json is valid', () => {
  parseOverrides(readFileSync(new URL('../endpoints/overrides.json', import.meta.url), 'utf8'));
});
