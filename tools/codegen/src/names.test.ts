import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DescEnum, DescMessage } from '@bufbuild/protobuf';
import { clientName, tsField, tsMethod, tsName } from './names.js';
import { compileFixtures } from './testing.js';

const { registry, tsProto } = compileFixtures();

test('names follow ts-proto renames', () => {
  const msg = (n: string) => registry.getMessage(`yandex.cloud.demo.v1.${n}`) as DescMessage;
  const config = msg('Config2_8');
  assert.equal(tsName(config), 'Config28');
  assert.equal(
    tsName(registry.getEnum('yandex.cloud.demo.v1.Config2_8.Cleanup_policy') as DescEnum),
    'Config28_CleanupPolicy',
  );
  assert.equal(tsName(msg('Thing.Part')), 'Thing_Part');
  assert.equal(tsName(msg('Date')), 'DateMessage');
  assert.deepEqual(config.fields.map(tsField), ['policy', 'upperCase', 'field1']);
  const service = registry.getService('yandex.cloud.demo.v1.WidgetService');
  assert.equal(
    tsMethod(service?.methods.find((m) => m.name === 'ListOperations') as never),
    'listOperations',
  );
});

test('client names', () => {
  assert.equal(
    clientName(registry.getService('yandex.cloud.demo.v1.WidgetService') as never),
    'WidgetClient',
  );
  assert.equal(
    clientName(registry.getService('yandex.cloud.demo.v1.Recognizer') as never),
    'RecognizerClient',
  );
});

test('every fixture message, field, enum and method name exists in ts-proto output', () => {
  for (const file of registry.files) {
    const src = tsProto.get(file.proto.name) ?? '';
    const walk = (messages: DescMessage[]) => {
      for (const m of messages) {
        const body = src.split(`\nexport interface ${tsName(m)} {\n`)[1]?.split('\n}\n')[0];
        assert.ok(body !== undefined, `interface ${tsName(m)} in ${file.proto.name}`);
        for (const f of m.fields)
          assert.match(body, new RegExp(`^  ${tsField(f)}\\??:`, 'm'), `${m.typeName}.${f.name}`);
        for (const e of m.nestedEnums) assert.ok(src.includes(`\nexport const ${tsName(e)} = {`));
        walk(m.nestedMessages);
      }
    };
    walk(file.messages);
    for (const e of file.enums) assert.ok(src.includes(`\nexport const ${tsName(e)} = {`));
    for (const s of file.services) {
      for (const m of s.methods)
        assert.ok(src.includes(`    ${tsMethod(m)}: {\n      name: "${m.name}",`));
    }
  }
});
