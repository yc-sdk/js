import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DescFile } from '@bufbuild/protobuf';
import { inputBlocks } from './input.js';
import { compileFixtures } from './testing.js';

const { registry } = compileFixtures();

test('Input: required keys, oneof exception, repeated, map, WKT mapping, nested messages', () => {
  const file = registry.getFile('yandex/cloud/demo/v1/types.proto') as DescFile;
  assert.equal(
    inputBlocks(file, registry.getExtension('yandex.cloud.required')),
    `export declare namespace Thing {
  type Input = {
    id: string;
    displayName?: string;
    on?: boolean;
    blob?: Uint8Array;
    count?: number;
    ratio?: number;
    size?: bigint;
    kind?: Thing_Kind;
    part: Thing_Part.Input;
    tags: string[];
    parts?: Thing_Part.Input[];
    labels: { [key: string]: string };
    partsBySize?: Map<bigint, Thing_Part.Input>;
    kinds?: { [key: number]: Thing_Kind };
    flags?: Map<boolean, string>;
    createdAt?: Date;
    limit?: bigint | undefined;
    note: string | undefined;
    mask?: string[];
    spec?: { [key: string]: any };
    value?: any;
    list?: Array<any>;
    ttl?: Duration.Input;
    extra?: Any.Input;
    times?: Date[];
    name?: string;
    namedPart?: Thing_Part.Input;
  };
}

export declare namespace Thing_Part {
  type Input = {
    id: string;
  };
}

export declare namespace Config28 {
  type Input = {
    policy?: Config28_CleanupPolicy;
    upperCase?: string;
    field1?: string;
  };
}

export declare namespace DateMessage {
  type Input = {
    config?: Config28.Input;
  };
}
`,
  );
});

test('Input: without the required extension every key is optional', () => {
  const file = registry.getFile('yandex/cloud/demo/v1/types.proto') as DescFile;
  assert.doesNotMatch(inputBlocks(file, undefined), /^ {4}\w+: /m);
});
