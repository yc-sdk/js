import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Pkg, packageJson, readme, rootTsconfig, tsconfig } from './scaffold.js';

const iam: Pkg = {
  name: 'iam',
  subpaths: new Map([
    ['v1', ['KeyClient', 'IamTokenClient']],
    ['', []],
  ]),
  deps: ['access'],
};

test('packageJson', () => {
  const json = JSON.parse(packageJson(iam, '1.2.3'));
  assert.deepEqual(Object.keys(json), [
    'name',
    'version',
    'description',
    'license',
    'type',
    'exports',
    'types',
    'sideEffects',
    'engines',
    'files',
    'repository',
    'publishConfig',
    'dependencies',
  ]);
  assert.equal(json.name, '@yc-sdk/iam');
  assert.equal(json.description, 'Yandex Cloud SDK for Node.js: iam');
  assert.deepEqual(json.exports, {
    '.': { types: './dist/index.d.ts', default: './dist/index.js' },
    './v1': { types: './dist/v1/index.d.ts', default: './dist/v1/index.js' },
  });
  assert.deepEqual(json.files, ['dist', '!dist/**/*.test.*', 'NOTICE']);
  assert.deepEqual(json.repository, {
    type: 'git',
    url: 'https://github.com/yc-sdk/js',
    directory: 'packages/iam',
  });
  assert.deepEqual(json.dependencies, { '@yc-sdk/access': '1.2.3', '@yc-sdk/core': '1.2.3' });
});

test('packageJson: no root export → no top-level types', () => {
  const json = JSON.parse(
    packageJson({ name: 'vpc', subpaths: new Map([['v1', []]]), deps: [] }, '1.2.3'),
  );
  assert.equal(json.types, undefined);
  assert.deepEqual(Object.keys(json.exports), ['./v1']);
});

test('tsconfig references core and dependencies', () => {
  assert.deepEqual(JSON.parse(tsconfig(iam)), {
    extends: '../../tsconfig.base.json',
    compilerOptions: { rootDir: 'src', outDir: 'dist' },
    include: ['src'],
    references: [{ path: '../access' }, { path: '../core' }],
  });
});

test('readme lists subpaths with their clients', () => {
  const md = readme(iam);
  assert.ok(md.startsWith('# @yc-sdk/iam\n'));
  assert.ok(md.includes('npm i @yc-sdk/core @yc-sdk/iam\n'));
  assert.ok(
    md.includes('- `@yc-sdk/iam`: types only\n- `@yc-sdk/iam/v1`: `IamTokenClient`, `KeyClient`\n'),
  );
});

test('rootTsconfig: core, codegen, then packages alphabetically', () => {
  assert.deepEqual(JSON.parse(rootTsconfig(['vpc', 'access'])).references, [
    { path: 'packages/core' },
    { path: 'tools/codegen' },
    { path: 'packages/access' },
    { path: 'packages/vpc' },
  ]);
});
