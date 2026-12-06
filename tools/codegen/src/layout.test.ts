import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coreRoot, type Route, rewriteImports, route, specifier, srcPath } from './layout.js';

test('route: folder → package, the rest of the path → subpath', () => {
  assert.deepEqual(route('yandex/cloud/compute/v1/instance.proto'), {
    pkg: 'compute',
    subpath: 'v1',
    base: 'instance',
  });
  assert.deepEqual(route('yandex/cloud/compute/v1/instancegroup/ig.proto'), {
    pkg: 'compute',
    subpath: 'v1/instancegroup',
    base: 'ig',
  });
  // The path wins over the proto package (`package speechkit.stt.v3`).
  assert.deepEqual(route('yandex/cloud/ai/stt/v3/stt.proto'), {
    pkg: 'ai',
    subpath: 'stt/v3',
    base: 'stt',
  });
});

test('route: protos at the folder root → root export', () => {
  assert.deepEqual(route('yandex/cloud/access/access.proto'), {
    pkg: 'access',
    subpath: '',
    base: 'access',
  });
});

test('route: core files', () => {
  assert.deepEqual(route('google/protobuf/timestamp.proto'), {
    pkg: 'core',
    subpath: 'google/protobuf',
    base: 'timestamp',
  });
  assert.deepEqual(route('google/rpc/status.proto'), {
    pkg: 'core',
    subpath: 'google/rpc',
    base: 'status',
  });
  assert.deepEqual(route('yandex/cloud/operation/operation.proto'), {
    pkg: 'core',
    subpath: 'operation',
    base: 'operation',
  });
  assert.deepEqual(route('yandex/cloud/endpoint/api_endpoint.proto'), {
    pkg: 'core',
    subpath: 'endpoint',
    base: 'api_endpoint',
  });
  assert.deepEqual(route('yandex/cloud/iam/v1/iam_token_service.proto'), {
    pkg: 'core',
    subpath: 'iam/v1',
    base: 'iam_token_service',
    home: { pkg: 'iam', subpath: 'v1' },
  });
  assert.equal(route('yandex/cloud/iam/v1/key.proto')?.pkg, 'iam');
});

test('route: option-only files are not generated', () => {
  for (const file of [
    'google/api/annotations.proto',
    'google/protobuf/descriptor.proto',
    'yandex/cloud/api/operation.proto',
    'yandex/cloud/validation.proto',
  ]) {
    assert.equal(route(file), undefined, file);
  }
});

test('route: unknown paths throw', () => {
  assert.throws(() => route('foo/bar.proto'), /foo\/bar\.proto: no package rule/);
  assert.throws(() => route('yandex/cloud/new.proto'), /no package rule/);
});

test('srcPath', () => {
  assert.equal(srcPath(r('compute', 'v1', 'disk')), 'packages/compute/src/v1/disk');
  assert.equal(srcPath(r('access', '', 'access')), 'packages/access/src/access');
  assert.equal(
    srcPath(r('core', 'operation', 'operation')),
    'packages/core/src/gen/operation/operation',
  );
});

test('specifier and coreRoot', () => {
  const disk = r('compute', 'v1', 'disk');
  assert.equal(specifier(disk, r('compute', 'v1', 'image')), './image.js');
  assert.equal(specifier(disk, r('compute', 'v1/instancegroup', 'ig')), './instancegroup/ig.js');
  assert.equal(specifier(r('compute', 'v1/instancegroup', 'ig'), disk), '../disk.js');
  assert.equal(specifier(disk, r('access', '', 'access')), '@yc-sdk/access');
  assert.equal(
    specifier(disk, r('core', 'google/protobuf', 'timestamp')),
    '@yc-sdk/core/google/protobuf',
  );
  const op = r('core', 'operation', 'operation');
  assert.equal(specifier(op, r('core', 'google/protobuf', 'any')), '../google/protobuf/any.js');
  assert.equal(coreRoot(disk), '@yc-sdk/core');
  assert.equal(coreRoot(op), '../../index.js');
});

test('rewriteImports covers every row of §3.3', () => {
  const routes = new Map(
    [
      'yandex/cloud/compute/v1/instance.proto',
      'yandex/cloud/compute/v1/disk.proto',
      'yandex/cloud/compute/v1/instancegroup/ig.proto',
      'yandex/cloud/access/access.proto',
      'yandex/cloud/operation/operation.proto',
      'google/protobuf/any.proto',
    ].map((f) => [f, route(f) as Route]),
  );
  const resolve = (f: string) => {
    const found = routes.get(f);
    if (!found) throw new Error(`${f} is not generated`);
    return found;
  };
  const src = [
    'import { BinaryReader, BinaryWriter } from "@bufbuild/protobuf/wire";',
    'import { Any } from "../../../../google/protobuf/any.js";',
    'import {',
    '  ListAccessBindingsRequest,',
    '  SetAccessBindingsRequest,',
    '} from "../../access/access.js";',
    'import { Operation } from "../../operation/operation.js";',
    'import { Disk } from "./disk.js";',
    'import { Ig } from "./instancegroup/ig.js";',
    'const x = "import { Fake } from \\"nope\\";";',
  ].join('\n');
  assert.equal(
    rewriteImports(src, 'yandex/cloud/compute/v1/instance.proto', resolve),
    [
      'import { BinaryReader, BinaryWriter } from "@yc-sdk/core/wire";',
      'import { Any } from "@yc-sdk/core/google/protobuf";',
      'import {',
      '  ListAccessBindingsRequest,',
      '  SetAccessBindingsRequest,',
      '} from "@yc-sdk/access";',
      'import { Operation } from "@yc-sdk/core/operation";',
      'import { Disk } from "./disk.js";',
      'import { Ig } from "./instancegroup/ig.js";',
      'const x = "import { Fake } from \\"nope\\";";',
    ].join('\n'),
  );
  assert.equal(
    rewriteImports(
      'import { BinaryReader } from "@bufbuild/protobuf/wire";\nimport { Any } from "../../../google/protobuf/any.js";',
      'yandex/cloud/operation/operation.proto',
      resolve,
    ),
    'import { BinaryReader } from "@bufbuild/protobuf/wire";\nimport { Any } from "../google/protobuf/any.js";',
  );
  assert.throws(
    () => rewriteImports('import Long from "long";', 'yandex/cloud/compute/v1/disk.proto', resolve),
    /disk\.proto: unexpected import "long"/,
  );
  assert.throws(
    () =>
      rewriteImports(
        'import { X } from "../../validation.js";',
        'yandex/cloud/compute/v1/disk.proto',
        resolve,
      ),
    /yandex\/cloud\/validation\.proto is not generated/,
  );
});

test('rewriteImports throws on an aliased import', () => {
  const src = 'import { Status as Status1 } from "./y.js";';
  assert.throws(
    () => rewriteImports(src, 'yandex/cloud/a/v1/x.proto', () => r('a', 'v1', 'y')),
    /x\.proto: aliased import/,
  );
});

function r(pkg: string, subpath: string, base: string): Route {
  return { pkg, subpath, base };
}
