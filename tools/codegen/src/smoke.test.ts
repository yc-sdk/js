import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

// Imports every entry of every package's exports map (design §7, check 3): catches broken exports,
// missing files and TDZ errors from import cycles. Needs `npm test` (build) after `npm run generate`.
const packages = new URL('../../../packages/', import.meta.url);
const specifiers: string[] = [];
for (const dir of readdirSync(packages, { withFileTypes: true })) {
  if (!dir.isDirectory()) continue;
  const pkg = JSON.parse(readFileSync(new URL(`${dir.name}/package.json`, packages), 'utf8'));
  for (const key of Object.keys(pkg.exports)) {
    if (key === '.') specifiers.push(pkg.name);
    else if (!key.includes('*')) specifiers.push(`${pkg.name}/${key.slice(2)}`);
  }
}
// Core's "./*" pattern: one entry per barrel under src/gen.
const gen = new URL('core/src/gen/', packages);
for (const file of readdirSync(gen, { recursive: true, encoding: 'utf8' }).sort()) {
  if (file.endsWith('/index.ts'))
    specifiers.push(`@yc-sdk/core/${file.slice(0, -'/index.ts'.length)}`);
}

for (const specifier of specifiers) {
  test(`import ${specifier}`, async () => {
    await import(specifier);
  });
}
