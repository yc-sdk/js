import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileFixtures } from './testing.js';

test('buf compiles fixtures with source info; ts-proto emits a file per proto', () => {
  const { registry, tsProto } = compileFixtures();
  const service = registry.getFile('yandex/cloud/demo/v1/widget_service.proto');
  assert.ok(service?.proto.sourceCodeInfo?.location.length);
  assert.ok(
    tsProto.get('yandex/cloud/demo/v1/widget_service.proto')?.includes('WidgetServiceDefinition'),
  );
  assert.ok(tsProto.has('google/protobuf/timestamp.proto'));
  const names = [...registry.files].map((f) => f.proto.name);
  assert.deepEqual([...tsProto.keys()].sort(), names.sort());
});
