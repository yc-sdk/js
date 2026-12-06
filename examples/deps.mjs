// Dependency checks (master spec §8.1), run in the consumer project. Direct dependencies: core only
// @grpc/grpc-js and @bufbuild/protobuf, every other package only @yc-sdk/*. Anywhere in the tree: none of
// the forbidden packages. protobufjs and long are not on that list: @grpc/grpc-js pulls them in through
// @grpc/proto-loader; the allowlist keeps them out of our own dependencies.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const errors = [];
const scope = 'node_modules/@yc-sdk';
for (const dir of readdirSync(scope)) {
  const pkg = JSON.parse(readFileSync(join(scope, dir, 'package.json'), 'utf8'));
  const allowed =
    pkg.name === '@yc-sdk/core'
      ? (d) => d === '@grpc/grpc-js' || d === '@bufbuild/protobuf'
      : (d) => d.startsWith('@yc-sdk/');
  for (const dep of Object.keys(pkg.dependencies ?? {})) {
    if (!allowed(dep)) errors.push(`${pkg.name} depends on ${dep}`);
  }
}
const forbidden = new Set(['axios', 'luxon', 'lodash', 'log4js', 'jsonwebtoken']);
const tree = execFileSync('npm', ['ls', '--omit=dev', '--all', '--parseable'], {
  encoding: 'utf8',
});
if (!tree.includes('/node_modules/@yc-sdk/core'))
  errors.push('npm ls listed no @yc-sdk/core: the tree scan checked nothing');
for (const path of tree.split('\n')) {
  if (forbidden.has(basename(path))) errors.push(`forbidden package installed: ${path}`);
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log('dependencies ok');
