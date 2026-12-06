import type { DescService, FileRegistry } from '@bufbuild/protobuf';

/** Proto prefix → endpoint id, or 'host:port' if the value contains ':'. */
export type PrefixMap = Record<string, string>;

/** `tools/codegen/endpoints/harvested.json`, written by `npm run harvest` (design §3.1). */
export interface Harvested {
  map: PrefixMap;
  /** Endpoint id → 'host:port'. */
  snapshot: Record<string, string>;
}

/** `tools/codegen/endpoints/overrides.json`, hand-written (design §3.2). */
export interface Overrides {
  prefixes: PrefixMap;
  /** Proto prefix → why its services are not reachable. */
  unreachable: Record<string, string>;
}

/** The result of resolving every service (design §5). */
export interface EndpointData {
  /** The rules some resolved service matched, plus dead rules that block a runtime fall-through. */
  map: PrefixMap;
  /** Only the ids `map` refers to; a dead rule's id is absent. */
  snapshot: Record<string, string>;
  /** Service full name → 'host:port', for every service that resolves. */
  addresses: Map<string, string>;
  /** Services that neither resolve nor are covered by `unreachable`: the resolve gate fails. */
  unresolved: { service: string; reason: string }[];
}

/** Discovery itself is called at `discoveryUrl`, never resolved (core runtime design §7.1). */
const DISCOVERY_PACKAGE = 'yandex.cloud.endpoint.';
const GO_RULE = /protoreflect\.FullName\("([\w.]+)"\):\s*"([\w-]+)"/g;
const ID = /^[a-z0-9][a-z0-9-]*$/;
const ADDRESS = /^[a-z0-9][a-z0-9.-]*:\d+$/;
/** Two capitalized segments in a row: `….Service.Method`. */
const METHOD_LEVEL = /\.[A-Z][^.]*\.[A-Z]/;

/** Parses the prefix rules out of go-sdk's `dynamic_endpoints.go`. */
export function parseGoMap(src: string): PrefixMap {
  const map: PrefixMap = {};
  for (const [, prefix, id] of src.matchAll(GO_RULE)) map[prefix] = id;
  if (Object.keys(map).length === 0) {
    throw new Error('dynamic_endpoints.go: no prefix rules matched, format changed?');
  }
  return sortKeys(map);
}

/** Parses and checks `overrides.json`; throws listing every problem. */
export function parseOverrides(text: string): Overrides {
  const o = JSON.parse(text) as Record<string, unknown>;
  const problems: string[] = [];
  const keys = Object.keys(o).sort().join();
  if (keys !== 'prefixes,unreachable')
    problems.push(`sections must be prefixes, unreachable; got ${keys}`);
  for (const section of ['prefixes', 'unreachable'] as const) {
    const s = (o[section] ?? {}) as Record<string, unknown>;
    const names = Object.keys(s);
    if (names.join() !== [...names].sort().join()) problems.push(`${section}: keys are not sorted`);
    for (const [k, v] of Object.entries(s)) {
      if (METHOD_LEVEL.test(k))
        problems.push(`${section}: ${k}: method-level keys are not supported`);
      if (typeof v !== 'string') problems.push(`${section}: ${k}: value must be a string`);
      else if (section === 'prefixes' && !ID.test(v) && !ADDRESS.test(v))
        problems.push(`prefixes: ${k}: "${v}" is neither an endpoint id nor host:port`);
    }
  }
  if (problems.length) throw new Error(`overrides.json:\n  ${problems.join('\n  ')}`);
  return o as unknown as Overrides;
}

/** Every service with at least one method, sorted by full name. */
export function cloudServices(registry: FileRegistry): DescService[] {
  const out: DescService[] = [];
  for (const file of registry.files) out.push(...file.services.filter((s) => s.methods.length));
  return out.sort((a, b) => (a.typeName < b.typeName ? -1 : 1));
}

/** The longest key of `map` equal to `name` or to its prefix on a '.' boundary. */
export function walk(name: string, map: Record<string, unknown>): string | undefined {
  for (let n = name; ; n = n.slice(0, n.lastIndexOf('.'))) {
    if (Object.hasOwn(map, n)) return n;
    if (!n.includes('.')) return undefined;
  }
}

function lookup(service: string, map: PrefixMap): { prefix: string; value: string } | undefined {
  const prefix = walk(service, map);
  return prefix === undefined ? undefined : { prefix, value: map[prefix] };
}

/** Resolves every service through overrides, the harvested map and the snapshot (design §5). */
export function buildEndpointData(services: string[], h: Harvested, o: Overrides): EndpointData {
  const data: EndpointData = { map: {}, snapshot: {}, addresses: new Map(), unresolved: [] };
  const dead: { service: string; prefix: string; value: string }[] = [];
  for (const service of services) {
    if (service.startsWith(DISCOVERY_PACKAGE)) continue;
    // An override wins over any go rule, however deep. The folded map keeps runtime prefix-walk
    // equivalent: a go rule under an override prefix is never matched, so it is never emitted.
    const rule = lookup(service, o.prefixes) ?? lookup(service, h.map);
    let address: string | undefined;
    if (rule?.value.includes(':')) address = rule.value;
    else if (rule && Object.hasOwn(h.snapshot, rule.value)) address = h.snapshot[rule.value];
    if (rule && address !== undefined) {
      data.map[rule.prefix] = rule.value;
      if (address !== rule.value) data.snapshot[rule.value] = address;
      data.addresses.set(service, address);
    } else if (walk(service, o.unreachable) === undefined) {
      const reason = rule ? `id "${rule.value}" is not in snapshot` : 'no rule';
      data.unresolved.push({ service, reason });
    } else if (rule) dead.push({ service, ...rule });
  }
  // An unreachable service with a dead rule must not fall through to a shallower emitted rule at
  // runtime: keep its rule, so its calls fail on the missing id instead of going to another service.
  for (const d of dead) if (walk(d.service, data.map) !== undefined) data.map[d.prefix] = d.value;
  data.map = sortKeys(data.map);
  data.snapshot = sortKeys(data.snapshot);
  return data;
}

/** The resolve gate's error (design §5 step 4). */
export function gateError(unresolved: EndpointData['unresolved']): Error {
  const lines = unresolved.map((u) => `${u.service}: ${u.reason}`);
  return new Error(
    `endpoint resolve gate: ${lines.length} service(s) do not resolve; add a rule to ` +
      `tools/codegen/endpoints/overrides.json (prefixes or unreachable):\n  ${lines.join('\n  ')}`,
  );
}

/** `packages/core/src/endpoint-data.ts` (core runtime design §7.4). */
export function emitEndpointData(d: Pick<EndpointData, 'map' | 'snapshot'>): string {
  const body = (r: Record<string, string>) =>
    Object.entries(r)
      .map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},\n`)
      .join('');
  return (
    '// Generated by tools/codegen from tools/codegen/endpoints/*.json. Do not edit.\n\n' +
    `/** Proto prefix → endpoint id, or 'host:port' if the value contains ':'. */\n` +
    `export const ENDPOINT_MAP: Readonly<Record<string, string>> = {\n${body(d.map)}};\n\n` +
    `/** Endpoint id → 'host:port': the fallback when discovery is unreachable. */\n` +
    `export const ENDPOINT_SNAPSHOT: Readonly<Record<string, string>> = {\n${body(d.snapshot)}};\n`
  );
}

export function sortKeys<T>(r: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Deterministic JSON for committed data files. */
export function toJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
