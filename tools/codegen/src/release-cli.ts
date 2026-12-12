import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedDirs, formatNotes, nextVersion, registryHas, SHIPPED } from './release.js';

// Weekly pipeline helper (design §3, §5, §7): state | missing | changed | bump | notes.
// stdout is consumed by the workflow, so formats here are exact.
const root = fileURLToPath(new URL('../../../', import.meta.url));
const REGISTRY = 'https://registry.npmjs.org/';

const run = (cmd: string, args: string[], cwd = root): string =>
  execFileSync(cmd, args, { cwd, encoding: 'utf8' }).trim();
const lines = (s: string): string[] => s.split('\n').filter(Boolean);

const pkgDirs = (): string[] =>
  readdirSync(join(root, 'packages'))
    .filter((d) => existsSync(join(root, 'packages', d, 'package.json')))
    .sort();
const pkgName = (dir: string): string =>
  JSON.parse(readFileSync(join(root, 'packages', dir, 'package.json'), 'utf8')).name;
const names = (): string[] => pkgDirs().map(pkgName);
const version = (): string =>
  JSON.parse(readFileSync(join(root, 'packages/core/package.json'), 'utf8')).version;

async function onNpm(url: string): Promise<boolean> {
  const res = await fetch(`${url}?t=${Date.now()}`, {
    headers: { accept: 'application/vnd.npm.install-v1+json' },
  });
  return registryHas(res.status, url);
}

// `ls-remote --exit-code`: 0 found, 2 absent, anything else is an error.
function tagOnOrigin(v: string): boolean {
  const r = spawnSync('git', ['ls-remote', '--exit-code', '--tags', 'origin', `refs/tags/v${v}`], {
    cwd: root,
    encoding: 'utf8',
  });
  if (r.status === 0) return true;
  if (r.status === 2) return false;
  throw new Error(`git ls-remote failed (${r.status ?? r.signal}): ${r.stderr}`);
}

const command = process.argv[2];
switch (command) {
  case 'state': {
    const v = version();
    const all = await Promise.all(names().map((n) => onNpm(`${REGISTRY}${n}/${v}`)));
    const complete = all.every(Boolean) && tagOnOrigin(v);
    process.stdout.write(`version=${v}\ncomplete=${complete}\n`);
    break;
  }
  case 'missing': {
    const all = names();
    const has = await Promise.all(all.map((n) => onNpm(`${REGISTRY}${n}`)));
    const missing = all.filter((_, i) => !has[i]);
    for (const n of missing) {
      console.log(
        `::error::${n} is not on npm yet: see RELEASING.md, "A release that adds a package"`,
      );
    }
    if (missing.length) process.exitCode = 1;
    break;
  }
  case 'changed': {
    // A missing tag makes `git diff` exit 128, which throws here instead of reading as "no changes".
    // `git diff <tag>` ignores untracked files, so a brand-new packages/<x>/ created by
    // `npm run generate` and not yet added would look unchanged: ls-files --others catches it.
    const r = spawnSync('git', ['diff', '--quiet', `v${version()}`, '--', ...SHIPPED], {
      cwd: root,
      encoding: 'utf8',
    });
    if (r.status !== 0 && r.status !== 1) {
      throw new Error(`git diff failed (${r.status ?? r.signal}): ${r.stderr}`);
    }
    const untracked = run('git', ['ls-files', '--others', '--exclude-standard', '--', ...SHIPPED]);
    process.stdout.write(`changed=${r.status === 1 || untracked !== ''}\n`);
    break;
  }
  case 'bump': {
    const next = nextVersion(version());
    run('npm', ['pkg', 'set', `version=${next}`, '-w', 'packages/core']);
    process.stdout.write(`version=${next}\n`);
    break;
  }
  case 'notes': {
    const prev = run('git', ['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', 'HEAD']);
    const label = (sha: string): string => {
      const r = spawnSync('git', ['describe', '--tags', '--exact-match', sha], {
        cwd: join(root, 'cloudapi'),
        encoding: 'utf8',
      });
      return r.status === 0 ? r.stdout.trim() : sha.slice(0, 7);
    };
    const old = new Set(
      lines(run('git', ['ls-tree', '-d', '--name-only', prev, 'packages/'])).map((p) =>
        p.replace(/^packages\//, ''),
      ),
    );
    const added = pkgDirs().filter((d) => !old.has(d));
    const changed = changedDirs(
      lines(run('git', ['diff', '--name-only', prev, 'HEAD', '--', ...SHIPPED])),
    ).filter((d) => !added.includes(d));
    process.stdout.write(
      formatNotes({
        from: label(run('git', ['rev-parse', `${prev}:cloudapi`])),
        to: label(run('git', ['rev-parse', 'HEAD:cloudapi'])),
        changed: changed.map(pkgName),
        added: added.map(pkgName),
      }),
    );
    break;
  }
  default:
    throw new Error(`unknown command "${command}": use state | missing | changed | bump | notes`);
}
