import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DescService } from '@bufbuild/protobuf';
import * as grpc from '@grpc/grpc-js';
import {
  type Check,
  classify,
  decide,
  exitCode,
  formatReport,
  type Kind,
  type Outcome,
  pickMethod,
  runGate,
} from './probe.js';

const S = grpc.status;

test('classify: status code × origin → verdict', () => {
  for (const fromServer of [true, false]) {
    assert.equal(classify(S.UNIMPLEMENTED, fromServer), 'absent');
    for (const c of [S.INTERNAL, S.UNKNOWN]) assert.equal(classify(c, fromServer), 'inconclusive');
  }
  for (const c of [S.UNAVAILABLE, S.DEADLINE_EXCEEDED]) {
    assert.equal(classify(c, false), 'retry');
    assert.equal(classify(c, true), 'inconclusive');
  }
  for (const c of [
    S.OK,
    S.UNAUTHENTICATED,
    S.INVALID_ARGUMENT,
    S.NOT_FOUND,
    S.PERMISSION_DENIED,
    S.FAILED_PRECONDITION,
    S.RESOURCE_EXHAUSTED,
  ]) {
    assert.equal(classify(c, true), 'present');
  }
});

test('decide: verdict × unreachable × moved → outcome', () => {
  for (const moved of [false, true]) {
    assert.equal(decide('present', false, moved), 'ok');
    assert.equal(decide('present', true, moved), 'stale');
    assert.equal(decide('absent', true, moved), 'ok');
    assert.equal(decide('network', true, moved), 'ok');
    assert.equal(decide('inconclusive', false, moved), 'warn');
    assert.equal(decide('inconclusive', true, moved), 'warn');
  }
  assert.equal(decide('absent', false, false), 'missing');
  assert.equal(decide('absent', false, true), 'fail');
  assert.equal(decide('network', false, false), 'missing');
  assert.equal(decide('network', false, true), 'fail');
});

test('pickMethod: the first unary method, else the first method', () => {
  const svc = (kinds: Kind[]) =>
    ({
      typeName: 'demo.v1.S',
      methods: kinds.map((methodKind, i) => ({ name: `M${i}`, methodKind })),
    }) as unknown as DescService;
  assert.deepEqual(pickMethod(svc(['bidi_streaming', 'unary', 'unary'])), {
    path: '/demo.v1.S/M1',
    kind: 'unary',
  });
  assert.deepEqual(pickMethod(svc(['server_streaming', 'bidi_streaming'])), {
    path: '/demo.v1.S/M0',
    kind: 'server_streaming',
  });
});

const raw = {
  requestSerialize: (b: Buffer) => b,
  requestDeserialize: (b: Buffer) => b,
  responseSerialize: (b: Buffer) => b,
  responseDeserialize: (b: Buffer) => b,
};

function definition(service: string, methods: Record<string, Kind>): grpc.ServiceDefinition {
  return Object.fromEntries(
    Object.entries(methods).map(([name, kind]) => [
      name,
      {
        path: `/${service}/${name}`,
        requestStream: kind === 'client_streaming' || kind === 'bidi_streaming',
        responseStream: kind === 'server_streaming' || kind === 'bidi_streaming',
        originalName: name,
        ...raw,
      },
    ]),
  );
}

/** Answers every call with `code`: unary and client streaming via the callback, the rest via 'error'. */
function failWith(code: grpc.status) {
  return (call: { emit(e: 'error', s: object): void }, callback?: (e: object) => void) => {
    const status = { code, details: 'probe test' };
    if (callback) callback(status);
    else call.emit('error', status);
  };
}

async function serve(services: [grpc.ServiceDefinition, grpc.status][]) {
  const server = new grpc.Server();
  for (const [def, code] of services) {
    server.addService(def, Object.fromEntries(Object.keys(def).map((m) => [m, failWith(code)])));
  }
  const port = await new Promise<number>((resolve, reject) =>
    server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (e, p) =>
      e ? reject(e) : resolve(p),
    ),
  );
  return { server, address: `127.0.0.1:${port}` };
}

test('runGate: call kinds, outcomes and candidates against local servers', async (t) => {
  const a = await serve([
    [
      definition('demo.v1.Widgets', {
        Get: 'unary',
        Watch: 'server_streaming',
        Upload: 'client_streaming',
        Chat: 'bidi_streaming',
      }),
      S.UNAUTHENTICATED,
    ],
    [definition('demo.v1.Revived', { Get: 'unary' }), S.UNAUTHENTICATED],
    [definition('demo.v1.Broken', { Get: 'unary' }), S.INTERNAL],
    [definition('demo.v1.Down', { Get: 'unary' }), S.UNAVAILABLE],
  ]);
  const b = await serve([
    [definition('demo.v1.Gadgets', { Get: 'unary' }), S.UNAUTHENTICATED],
    [definition('demo.v1.Unmapped', { Get: 'unary' }), S.UNAUTHENTICATED],
    [definition('demo.v1.Sleeping', { Get: 'unary' }), S.UNAUTHENTICATED],
    [definition('demo.v1.Murky', { Get: 'unary' }), S.INTERNAL],
  ]);
  t.after(() => {
    a.server.forceShutdown();
    b.server.forceShutdown();
  });
  const at = (service: string, method: string, kind: Kind, address: string): Check => ({
    service,
    path: `/${service}/${method}`,
    kind,
    address,
  });

  const rows = await runGate(
    [
      at('demo.v1.Widgets', 'Get', 'unary', a.address),
      at('demo.v1.Widgets', 'Watch', 'server_streaming', a.address),
      at('demo.v1.Widgets', 'Upload', 'client_streaming', a.address),
      at('demo.v1.Widgets', 'Chat', 'bidi_streaming', a.address),
      { ...at('demo.v1.Gadgets', 'Get', 'unary', a.address), before: a.address },
      at('demo.v1.Old', 'Get', 'unary', a.address),
      at('demo.v1.Revived', 'Get', 'unary', a.address),
      at('demo.v1.Broken', 'Get', 'unary', a.address),
      at('demo.v1.Down', 'Get', 'unary', a.address),
      {
        service: 'demo.v1.Unmapped',
        path: '/demo.v1.Unmapped/Get',
        kind: 'unary',
        reason: 'no rule',
        before: '127.0.0.1:1',
      },
      at('demo.v1.Gone', 'Get', 'unary', '127.0.0.1:1'),
      at('demo.v1.Blocked', 'Get', 'unary', '127.0.0.1:1'),
      { service: 'demo.v1.Sleeping', path: '/demo.v1.Sleeping/Get', kind: 'unary' },
      { service: 'demo.v1.Dormant', path: '/demo.v1.Dormant/Get', kind: 'unary' },
      { service: 'demo.v1.Murky', path: '/demo.v1.Murky/Get', kind: 'unary' },
      { ...at('demo.v1.Gadgets', 'Get', 'unary', a.address), before: b.address },
    ],
    {
      creds: grpc.credentials.createInsecure(),
      unreachable: (s) =>
        [
          'demo.v1.Old',
          'demo.v1.Revived',
          'demo.v1.Blocked',
          'demo.v1.Sleeping',
          'demo.v1.Dormant',
          'demo.v1.Murky',
        ].includes(s),
      candidates: [a.address, b.address],
      ids: (address) => (address === b.address ? ['gadgets'] : []),
      timeoutMs: 2000,
      delaysMs: [0],
    },
  );

  assert.deepEqual(
    rows.map((r) => r.outcome),
    [
      ...['ok', 'ok', 'ok', 'ok', 'missing', 'ok', 'stale', 'warn', 'warn', 'fail', 'missing'],
      ...['ok', 'stale', 'ok', 'ok', 'fail'],
    ],
  );
  const hint = `\n     candidates: ${b.address} (UNAUTHENTICATED) → id gadgets`;
  assert.equal(rows[4].note, `${a.address} → UNIMPLEMENTED${hint}`);
  assert.equal(rows[6].note, `${a.address} → UNAUTHENTICATED (listed in unreachable, but answers)`);
  assert.equal(rows[7].note, `${a.address} → INTERNAL (inconclusive)`);
  // A server-produced UNAVAILABLE: the route exists, the backend is down.
  assert.equal(rows[8].note, `${a.address} → UNAVAILABLE (inconclusive)`);
  assert.equal(rows[9].note, `no rule (was 127.0.0.1:1)${hint}`);
  assert.equal(rows[10].note, '127.0.0.1:1 → UNAVAILABLE');
  assert.equal(rows[12].note, `listed in unreachable, but answers${hint}`);
  assert.equal(rows[13].note, 'listed in unreachable, answers nowhere');
  assert.equal(rows[14].note, 'listed in unreachable, answers nowhere');
  assert.equal(rows[15].note, `${a.address} → UNIMPLEMENTED (was ${b.address})${hint}`);
  assert.equal(
    formatReport(rows).split('\n').at(-1),
    'probe: 8 ok, 2 warn, 2 stale, 2 missing, 2 fail',
  );
});

test('exitCode: fail wins, then stale or missing', () => {
  const row = (outcome: Outcome) => ({ service: 's', outcome, note: '' });
  assert.equal(exitCode([]), 0);
  assert.equal(exitCode([row('ok'), row('warn')]), 0);
  assert.equal(exitCode([row('ok'), row('stale')]), 2);
  assert.equal(exitCode([row('ok'), row('missing')]), 2);
  assert.equal(exitCode([row('stale'), row('fail')]), 1);
  assert.equal(exitCode([row('missing'), row('fail')]), 1);
});
