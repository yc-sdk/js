import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type FileRegistry, fromBinary } from '@bufbuild/protobuf';
import * as grpc from '@grpc/grpc-js';
import { buildCloudapi, loadRegistry } from './buf.js';
import {
  buildEndpointData,
  cloudServices,
  type Harvested,
  parseGoMap,
  parseOverrides,
  sortKeys,
  toJson,
  walk,
} from './endpoints.js';
import { type Check, exitCode, formatReport, pickMethod, runGate } from './probe.js';

// `npm run harvest` (endpoint data design §4): the only step that goes to the network.
// Exit code: 0 clean, 1 a probe failed, 2 no failures but stale `unreachable` entries or missing
// services.
const GO_MAP =
  'https://raw.githubusercontent.com/yandex-cloud/go-sdk/v2/services/endpoints/dynamic_endpoints.go';
const DISCOVERY = 'api.cloud.yandex.net:443';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const dir = join(root, 'tools/codegen/endpoints');
const tmp = mkdtempSync(join(tmpdir(), 'yc-harvest-'));
try {
  const registry = loadRegistry(buildCloudapi(root, tmp));
  const file = join(dir, 'harvested.json');
  const previous: Harvested = JSON.parse(readFileSync(file, 'utf8'));
  const creds = grpc.credentials.createSsl();

  const res = await fetch(GO_MAP);
  if (!res.ok) throw new Error(`${GO_MAP}: HTTP ${res.status}`);
  const harvested: Harvested = {
    map: parseGoMap(await res.text()),
    snapshot: await listEndpoints(registry, creds),
  };
  writeFileSync(file, toJson(harvested));
  const counts = `${Object.keys(harvested.map).length} prefix rules`;
  console.log(`harvest: ${counts}, ${Object.keys(harvested.snapshot).length} endpoint ids`);

  const overrides = parseOverrides(readFileSync(join(dir, 'overrides.json'), 'utf8'));
  const services = cloudServices(registry);
  const names = services.map((s) => s.typeName);
  const data = buildEndpointData(names, harvested, overrides);
  // A service this harvest moved, and nothing else, fails the probe gate (probe.ts `decide`).
  // Moved relative to the file on disk: the committed one in CI, the last run's on a rerun.
  const before = buildEndpointData(names, previous, overrides).addresses;
  const reasons = new Map(data.unresolved.map((u) => [u.service, u.reason]));
  const checks: Check[] = services
    .filter(
      (s) =>
        data.addresses.has(s.typeName) ||
        reasons.has(s.typeName) ||
        walk(s.typeName, overrides.unreachable) !== undefined,
    )
    .map((s) => ({
      service: s.typeName,
      ...pickMethod(s),
      address: data.addresses.get(s.typeName),
      reason: reasons.get(s.typeName),
      before: before.get(s.typeName),
    }));
  const statics = Object.values(overrides.prefixes).filter((v) => v.includes(':'));
  const candidates = [...new Set([...Object.values(harvested.snapshot), ...statics])].sort();
  const ids = new Map<string, string[]>();
  for (const [id, address] of Object.entries(harvested.snapshot)) {
    ids.set(address, [...(ids.get(address) ?? []), id]);
  }

  const rows = await runGate(checks, {
    creds,
    unreachable: (s) => walk(s, overrides.unreachable) !== undefined,
    candidates,
    ids: (address) => ids.get(address) ?? [],
  });
  const report = formatReport(rows);
  console.log(report);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, `### Endpoint probe\n\n\`\`\`\n${report}\n\`\`\`\n`);
  process.exitCode = exitCode(rows);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

/** `ApiEndpointService.List` without authorization: id → address (design §4 step 2). */
async function listEndpoints(
  registry: FileRegistry,
  creds: grpc.ChannelCredentials,
): Promise<Record<string, string>> {
  const desc = registry.getMessage('yandex.cloud.endpoint.ListApiEndpointsResponse');
  if (!desc) throw new Error('yandex.cloud.endpoint.ListApiEndpointsResponse is not in cloudapi');
  const client = new grpc.Client(DISCOVERY, creds);
  try {
    const bytes = await new Promise<Buffer>((resolve, reject) =>
      client.makeUnaryRequest(
        '/yandex.cloud.endpoint.ApiEndpointService/List',
        (b: Buffer) => b,
        (b: Buffer) => b,
        Buffer.alloc(0),
        new grpc.Metadata(),
        { deadline: Date.now() + 30_000 },
        (err, res) => (err || !res ? reject(err ?? new Error('no response')) : resolve(res)),
      ),
    );
    const msg = fromBinary(desc, bytes) as unknown as {
      endpoints: { id: string; address: string }[];
    };
    if (msg.endpoints.length === 0) throw new Error(`${DISCOVERY}: List returned no endpoints`);
    return sortKeys(Object.fromEntries(msg.endpoints.map((e) => [e.id, e.address])));
  } finally {
    client.close();
  }
}
