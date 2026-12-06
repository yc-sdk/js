// The quickstart in README.md and packages/core/README.md must be examples/quickstart.ts verbatim.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2];
const quickstart = readFileSync(join(root, 'examples/quickstart.ts'), 'utf8');
const stale = ['README.md', 'packages/core/README.md'].filter(
  (f) => !readFileSync(join(root, f), 'utf8').includes(quickstart),
);
if (stale.length) {
  console.error(`examples/quickstart.ts is not in ${stale.join(', ')} verbatim`);
  process.exit(1);
}
console.log('README quickstart ok');
