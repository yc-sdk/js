// Pure helpers of the weekly pipeline (design §3, §5, §7); I/O lives in release-cli.ts.

// What ships to npm: everything in packages/ except tests and core's test helpers.
export const SHIPPED: readonly string[] = [
  'packages/',
  ':(exclude,glob)packages/*/src/**/*.test.ts',
  ':(exclude)packages/core/src/testing',
];

export function nextVersion(version: string): string {
  const stable = /^(\d+)\.(\d+)\.\d+$/.exec(version);
  if (stable) return `${stable[1]}.${Number(stable[2]) + 1}.0`;
  const pre = /^(\d+\.\d+\.\d+-[0-9A-Za-z-]+\.)(\d+)$/.exec(version);
  if (pre) return `${pre[1]}${Number(pre[2]) + 1}`;
  throw new Error(`cannot bump version "${version}"`);
}

// A bare packages/<dir>/package.json change (the version bump) is not a shipped change.
export function changedDirs(files: string[]): string[] {
  const dirs = new Set<string>();
  for (const f of files) {
    const m = /^packages\/([^/]+)\/(.+)$/.exec(f);
    if (m && m[2] !== 'package.json') dirs.add(m[1] as string);
  }
  return [...dirs].sort();
}

export interface Notes {
  from: string;
  to: string;
  changed: string[];
  added: string[];
}

export function formatNotes(n: Notes): string {
  const range =
    n.from === n.to
      ? `cloudapi: ${n.to} (unchanged)`
      : `cloudapi: ${n.from} → ${n.to} (https://github.com/yandex-cloud/cloudapi/compare/${n.from}...${n.to})`;
  const list = (xs: string[]) => xs.join(', ');
  return (
    `${range}\n\nChanged packages: ${n.changed.length ? list(n.changed) : 'none'}\n` +
    (n.added.length ? `New packages: ${list(n.added)}\n` : '')
  );
}

// 200: the version/package exists, 404: it does not; anything else (429, 5xx) must not read as "missing".
export function registryHas(status: number, url: string): boolean {
  if (status === 200) return true;
  if (status === 404) return false;
  throw new Error(`${url}: HTTP ${status}`);
}
