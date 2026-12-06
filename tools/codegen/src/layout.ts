import { posix } from 'node:path';

/** Where a proto file's TS goes (design §3.1). `subpath` is '' for a package's root export. */
export interface Route {
  pkg: string;
  subpath: string;
  base: string;
  /** For files moved to core from another package's folder; that folder's barrel re-exports them. */
  home?: { pkg: string; subpath: string };
}

/** Files that only declare custom options: nothing to export, so no TS. */
const OPTION_ONLY = [
  /^google\/api\//,
  /^google\/protobuf\/descriptor\.proto$/,
  /^yandex\/cloud\/api\//,
  /^yandex\/cloud\/validation\.proto$/,
];
const CORE_FOLDERS = new Set(['operation', 'endpoint']);
const CORE_FILES = new Set(['yandex/cloud/iam/v1/iam_token_service.proto']);

/** Returns undefined for option-only files; throws for paths no rule covers. */
export function route(file: string): Route | undefined {
  if (OPTION_ONLY.some((re) => re.test(file))) return undefined;
  const dir = posix.dirname(file);
  const base = posix.basename(file, '.proto');
  if (dir.startsWith('google/')) return { pkg: 'core', subpath: dir, base };
  if (!dir.startsWith('yandex/cloud/')) throw new Error(`${file}: no package rule for this path`);
  const rel = dir.slice('yandex/cloud/'.length);
  const [top, ...rest] = rel.split('/');
  const home = { pkg: top, subpath: rest.join('/') };
  if (CORE_FOLDERS.has(top)) return { pkg: 'core', subpath: rel, base };
  if (CORE_FILES.has(file)) return { pkg: 'core', subpath: rel, base, home };
  return { ...home, base };
}

/** Repo-relative path of the route's TS file, without extension. */
export function srcPath(r: Route): string {
  return posix.join('packages', r.pkg, 'src', r.pkg === 'core' ? 'gen' : '', r.subpath, r.base);
}

/** Bare specifier of a subpath barrel. */
export function barrel(pkg: string, subpath: string): string {
  return subpath ? `@yc-sdk/${pkg}/${subpath}` : `@yc-sdk/${pkg}`;
}

/** Specifier for importing the file at `to` from the file at `from` (design §3.3). */
export function specifier(from: Route, to: Route): string {
  if (from.pkg !== to.pkg) return barrel(to.pkg, to.subpath);
  return relative(from, srcPath(to));
}

/** Specifier of `@yc-sdk/core`'s root (YcClient and friends) from the file at `from`. */
export function coreRoot(from: Route): string {
  return from.pkg === 'core' ? relative(from, 'packages/core/src/index') : '@yc-sdk/core';
}

function relative(from: Route, target: string): string {
  const rel = posix.relative(posix.dirname(srcPath(from)), target);
  return `${rel.startsWith('.') ? rel : `./${rel}`}.js`;
}

/**
 * Rewrites the import specifiers of ts-proto output for `file` (design §3.3). `resolve` maps a
 * proto file name to its route and throws for files that are not generated.
 */
export function rewriteImports(
  src: string,
  file: string,
  resolve: (file: string) => Route,
): string {
  const from = resolve(file);
  return src.replace(
    /^(import (?:[^;"]*? from )?)"([^"]+)";$/gm,
    (_, head: string, spec: string) => {
      if (/\bas\b/.test(head))
        throw new Error(`${file}: aliased import in ts-proto output: ${head.trim()}`);
      let to: string;
      if (spec === '@bufbuild/protobuf/wire') {
        to = from.pkg === 'core' ? spec : '@yc-sdk/core/wire';
      } else if (spec.startsWith('.')) {
        const target = posix.join(posix.dirname(file), spec).replace(/\.js$/, '.proto');
        to = specifier(from, resolve(target));
      } else {
        throw new Error(`${file}: unexpected import "${spec}" in ts-proto output`);
      }
      return `${head}"${to}";`;
    },
  );
}
