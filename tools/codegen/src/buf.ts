import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createFileRegistry, type FileRegistry, fromBinary } from '@bufbuild/protobuf';
import { FileDescriptorSetSchema } from '@bufbuild/protobuf/wkt';

const require = createRequire(import.meta.url);
const BUF = require.resolve('@bufbuild/buf/bin/buf');
const TS_PROTO = require.resolve('ts-proto/protoc-gen-ts_proto');

/** ts-proto options, design §2.2. */
const TS_PROTO_OPTIONS = [
  'forceLong=bigint',
  'useDate=true',
  'stringEnums=true',
  'enumsAsLiterals=true',
  'oneof=properties',
  'outputServices=generic-definitions',
  'outputJsonMethods=false',
  'exportCommonSymbols=false',
  'importSuffix=.js',
  'esModuleInterop=true',
];

/** A buf v2 module, `path` relative to the build input directory. */
export interface BufModule {
  path: string;
  excludes?: string[];
}

/** Compiles the protos under `input` into a buf image (a FileDescriptorSet with source info). */
export function buildImage(input: string, modules: BufModule[], tmp: string): string {
  const image = join(tmp, 'image.binpb');
  const config = JSON.stringify({ version: 'v2', modules });
  execFileSync(BUF, ['build', input, '--config', config, '-o', image], { stdio: 'inherit' });
  return image;
}

/** Compiles `cloudapi/` (with its googleapis dependency) under the repo `root`. */
export function buildCloudapi(root: string, tmp: string): string {
  return buildImage(
    join(root, 'cloudapi'),
    [{ path: '.', excludes: ['third_party'] }, { path: 'third_party/googleapis' }],
    tmp,
  );
}

export function loadRegistry(image: string): FileRegistry {
  return createFileRegistry(fromBinary(FileDescriptorSetSchema, readFileSync(image)));
}

/** Runs ts-proto over every file of the image. Returns proto file name → generated TS. */
export function runTsProto(image: string, tmp: string): Map<string, string> {
  const out = join(tmp, 'ts-proto');
  const plugin = {
    local: TS_PROTO,
    out,
    strategy: 'all',
    include_imports: true,
    include_wkt: true,
    opt: TS_PROTO_OPTIONS,
  };
  const template = JSON.stringify({ version: 'v2', plugins: [plugin] });
  execFileSync(BUF, ['generate', image, '--template', template], { stdio: 'inherit' });
  const files = new Map<string, string>();
  for (const rel of readdirSync(out, { recursive: true, encoding: 'utf8' }).sort()) {
    if (rel.endsWith('.ts')) {
      files.set(rel.replace(/\.ts$/, '.proto'), readFileSync(join(out, rel), 'utf8'));
    }
  }
  return files;
}
