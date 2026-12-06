/** What the generator knows about one generated package. */
export interface Pkg {
  name: string;
  /** Subpath → its client class names. '' is the root export. */
  subpaths: Map<string, string[]>;
  /** Other `@yc-sdk/*` packages it imports, `core` excluded. */
  deps: string[];
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function sorted(subpaths: Map<string, string[]>): string[] {
  return [...subpaths.keys()].sort();
}

/** `packages/<x>/package.json` (design §3.5). */
export function packageJson(pkg: Pkg, version: string): string {
  const exports = Object.fromEntries(
    sorted(pkg.subpaths).map((s) => {
      const dist = s ? `./dist/${s}/` : './dist/';
      return [s ? `./${s}` : '.', { types: `${dist}index.d.ts`, default: `${dist}index.js` }];
    }),
  );
  return json({
    name: `@yc-sdk/${pkg.name}`,
    version,
    description: `Yandex Cloud SDK for Node.js: ${pkg.name}`,
    license: 'MIT',
    type: 'module',
    exports,
    ...(pkg.subpaths.has('') ? { types: './dist/index.d.ts' } : {}),
    sideEffects: false,
    engines: { node: '>=22.12' },
    files: ['dist', '!dist/**/*.test.*', 'NOTICE'],
    repository: {
      type: 'git',
      url: 'https://github.com/yc-sdk/js',
      directory: `packages/${pkg.name}`,
    },
    publishConfig: { access: 'public' },
    dependencies: Object.fromEntries(
      ['core', ...pkg.deps].sort().map((d) => [`@yc-sdk/${d}`, version]),
    ),
  });
}

/** `packages/<x>/tsconfig.json` (design §3.5). */
export function tsconfig(pkg: Pkg): string {
  return json({
    extends: '../../tsconfig.base.json',
    compilerOptions: { rootDir: 'src', outDir: 'dist' },
    include: ['src'],
    references: ['core', ...pkg.deps].sort().map((d) => ({ path: `../${d}` })),
  });
}

/** `packages/<x>/README.md` (design §3.5). */
export function readme(pkg: Pkg): string {
  const name = `@yc-sdk/${pkg.name}`;
  const subpaths = sorted(pkg.subpaths).map((s) => {
    const clients = [...(pkg.subpaths.get(s) ?? [])].sort();
    const what = clients.length ? clients.map((c) => `\`${c}\``).join(', ') : 'types only';
    return `- \`${s ? `${name}/${s}` : name}\`: ${what}\n`;
  });
  return (
    `# ${name}\n\n` +
    `Yandex Cloud SDK for Node.js: generated clients and types for \`${pkg.name}\`. ` +
    `Usage: see the [main README](https://github.com/yc-sdk/js#readme).\n\n` +
    `## Install\n\n\`\`\`sh\nnpm i @yc-sdk/core ${name}\n\`\`\`\n\n` +
    `## Subpaths\n\n${subpaths.join('')}\n` +
    `## License\n\nMIT, see LICENSE. Generated code includes material from cloudapi, see NOTICE.\n`
  );
}

/** Root `tsconfig.json`: core, the generator, then every generated package (design §3.5). */
export function rootTsconfig(pkgs: string[]): string {
  const paths = ['packages/core', 'tools/codegen', ...[...pkgs].sort().map((p) => `packages/${p}`)];
  return json({ files: [], references: paths.map((path) => ({ path })) });
}
