import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCloudapi, loadRegistry, runTsProto } from './buf.js';
import { emitClients } from './client.js';
import {
  buildEndpointData,
  cloudServices,
  emitEndpointData,
  gateError,
  type Harvested,
  parseOverrides,
} from './endpoints.js';
import { inputBlocks } from './input.js';
import { barrel, type Route, rewriteImports, route, srcPath } from './layout.js';
import { clientName } from './names.js';
import { type Pkg, packageJson, readme, rootTsconfig, tsconfig } from './scaffold.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'yc-codegen-'));
try {
  const image = buildCloudapi(root, tmp);
  const registry = loadRegistry(image);

  // Endpoint data and the resolve gate (endpoint data design §5), before anything is written.
  const endpoints = join(root, 'tools/codegen/endpoints');
  const harvested: Harvested = JSON.parse(readFileSync(join(endpoints, 'harvested.json'), 'utf8'));
  const overrides = parseOverrides(readFileSync(join(endpoints, 'overrides.json'), 'utf8'));
  const services = cloudServices(registry).map((s) => s.typeName);
  const endpointData = buildEndpointData(services, harvested, overrides);
  if (endpointData.unresolved.length) throw gateError(endpointData.unresolved);
  const tsProto = runTsProto(image, tmp);

  // Which files get TS, and where (design §3.1).
  const routes = new Map<string, Route>();
  for (const file of [...registry.files].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const r = route(file.proto.name);
    if (r && file.messages.length + file.enums.length + file.services.length > 0) {
      routes.set(file.proto.name, r);
    }
  }
  for (const name of routes.keys()) {
    if (!tsProto.has(name)) throw new Error(`${name}: ts-proto produced no output`);
  }
  for (const name of tsProto.keys()) {
    if (!registry.getFile(name)) throw new Error(`${name}: ts-proto output for an unknown file`);
  }
  const resolve = (file: string): Route => {
    const r = routes.get(file);
    if (!r) throw new Error(`${file} is not generated`);
    return r;
  };
  const required = registry.getExtension('yandex.cloud.required');
  const annotation = registry.getExtension('yandex.cloud.api.operation');
  if (!required || !annotation)
    throw new Error('yandex.cloud.required or yandex.cloud.api.operation extension not found');

  // Sources: ts-proto output + Input, clients, barrels (design §2.2 step 4).
  const out = new Map<string, string>();
  const barrels = new Map<string, Set<string>>();
  const pkgs = new Map<string, Pkg>();
  const exportFrom = (pkg: string, subpath: string, spec: string) => {
    const dir = posix.join('packages', pkg, 'src', pkg === 'core' ? 'gen' : '', subpath);
    barrels.set(dir, (barrels.get(dir) ?? new Set()).add(`export * from '${spec}';\n`));
    if (pkg === 'core') return;
    const p = pkgs.get(pkg) ?? { name: pkg, subpaths: new Map(), deps: [] };
    pkgs.set(pkg, p);
    if (!p.subpaths.has(subpath)) p.subpaths.set(subpath, []);
    return p.subpaths.get(subpath);
  };
  for (const [name, r] of routes) {
    const file = registry.getFile(name);
    if (!file) throw new Error(`${name}: missing descriptor`);
    const path = srcPath(r);
    const src = rewriteImports(tsProto.get(name) ?? '', name, resolve);
    out.set(`${path}.ts`, `${src}\n${inputBlocks(file, required)}`);
    exportFrom(r.pkg, r.subpath, `./${r.base}.js`);
    const clients = file.services.map(clientName);
    if (r.home) exportFrom(r.home.pkg, r.home.subpath, barrel('core', r.subpath))?.push(...clients);
    if (clients.length) {
      out.set(`${path}.client.ts`, emitClients(file, { registry, annotation, resolve }));
      exportFrom(r.pkg, r.subpath, `./${r.base}.client.js`)?.push(...clients);
    }
  }
  for (const [dir, lines] of barrels) out.set(`${dir}/index.ts`, [...lines].sort().join(''));

  // Package dependencies from the actual imports (design §3.4), then scaffolding (§3.5).
  const version: string = JSON.parse(
    readFileSync(join(root, 'packages/core/package.json'), 'utf8'),
  ).version;
  const license = readFileSync(join(root, 'LICENSE'), 'utf8');
  const notice = readFileSync(join(root, 'NOTICE'), 'utf8');
  for (const pkg of pkgs.values()) {
    const deps = new Set<string>();
    const prefix = `packages/${pkg.name}/`;
    for (const [path, src] of out) {
      if (!path.startsWith(prefix)) continue;
      for (const [, dep] of src.matchAll(/ from ["']@yc-sdk\/([^/"']+)/g)) deps.add(dep);
    }
    deps.delete(pkg.name);
    deps.delete('core');
    pkg.deps = [...deps].sort();
    out.set(`${prefix}package.json`, packageJson(pkg, version));
    out.set(`${prefix}tsconfig.json`, tsconfig(pkg));
    out.set(`${prefix}README.md`, readme(pkg));
    out.set(`${prefix}LICENSE`, license);
    out.set(`${prefix}NOTICE`, notice);
  }
  out.set('tsconfig.json', rootTsconfig([...pkgs.keys()]));
  out.set('packages/core/src/endpoint-data.ts', emitEndpointData(endpointData));

  // The generator owns every package but core, and core's src/gen (design §2.3).
  for (const dir of readdirSync(join(root, 'packages'))) {
    if (dir !== 'core') rmSync(join(root, 'packages', dir), { recursive: true, force: true });
  }
  rmSync(join(root, 'packages/core/src/gen'), { recursive: true, force: true });
  for (const [path, content] of out) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  console.log(`codegen: ${routes.size} proto files → ${pkgs.size} packages + core`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
