// Writes .check/exports.ts: one `import type` per entry of the `exports` map of every installed
// @yc-sdk package, so tsc checks each subpath the way a consumer resolves it.
import { globSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const scope = 'node_modules/@yc-sdk';
const lines = [];
for (const dir of readdirSync(scope).sort()) {
  const pkg = JSON.parse(readFileSync(join(scope, dir, 'package.json'), 'utf8'));
  for (const [key, target] of Object.entries(pkg.exports)) {
    let subpaths = [key];
    if (key.includes('*')) {
      // A pattern entry ("./*" in core): expand it over the files it matches in the installed package.
      const [before, after] = target.types.slice(2).split('*');
      subpaths = globSync(`${before}**${after}`, { cwd: join(scope, dir) }).map((file) =>
        key.replace('*', file.slice(before.length, file.length - after.length)),
      );
    }
    for (const sub of subpaths)
      lines.push(`import type * as m${lines.length} from '${pkg.name}${sub.slice(1)}';\n`);
  }
}
mkdirSync('.check', { recursive: true });
writeFileSync('.check/exports.ts', lines.join(''));
console.log(`${lines.length} subpaths`);
