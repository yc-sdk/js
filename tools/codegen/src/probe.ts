import type { DescService } from '@bufbuild/protobuf';
import * as grpc from '@grpc/grpc-js';

export type Kind = DescService['methods'][number]['methodKind'];

/** What a status code says about the service at the address (design §6). */
export type Verdict = 'present' | 'absent' | 'retry' | 'inconclusive';
export type Outcome = 'ok' | 'warn' | 'stale' | 'missing' | 'fail';

/**
 * A service to check. No `address`: it does not resolve. Covered by `unreachable`, candidates are
 * searched for it coming back to life; otherwise it failed the resolve gate, with candidates as a hint.
 */
export interface Check {
  service: string;
  path: string;
  kind: Kind;
  address?: string;
  reason?: string;
  /** The address before this harvest, if the service resolved then. */
  before?: string;
}

export interface Row {
  service: string;
  outcome: Outcome;
  note: string;
}

export interface GateOptions {
  creds: grpc.ChannelCredentials;
  unreachable: (service: string) => boolean;
  /** Addresses to search for a service that is not where it resolves. */
  candidates: string[];
  /** Endpoint ids served at an address, for the hint. */
  ids: (address: string) => string[];
  timeoutMs?: number;
  /** Pauses between retries; their count is the number of retries. */
  delaysMs?: number[];
  concurrency?: number;
}

/**
 * `fromServer`: the status carries response headers, so a server (the API gateway) produced it.
 * Locally produced statuses (connection refused, name resolution, client deadline) carry none.
 */
export function classify(code: grpc.status, fromServer: boolean): Verdict {
  switch (code) {
    case grpc.status.UNIMPLEMENTED:
      return 'absent';
    case grpc.status.UNAVAILABLE:
    case grpc.status.DEADLINE_EXCEEDED:
      // From the gateway: it has a route, the backend behind it did not answer.
      return fromServer ? 'inconclusive' : 'retry';
    case grpc.status.INTERNAL:
    case grpc.status.UNKNOWN:
      return 'inconclusive';
    default:
      return 'present';
  }
}

/**
 * `network`: still `retry` after every retry. Listed in `unreachable` accepts any failure.
 * `moved`: this harvest changed the address. Only then is a failure `fail`; otherwise it is
 * `missing`: an `unreachable` entry for it would not change the generated code.
 */
export function decide(
  verdict: Exclude<Verdict, 'retry'> | 'network',
  unreachable: boolean,
  moved: boolean,
): Outcome {
  if (verdict === 'present') return unreachable ? 'stale' : 'ok';
  if (verdict === 'inconclusive') return 'warn';
  if (unreachable) return 'ok';
  return moved ? 'fail' : 'missing';
}

/** The first unary method in declaration order, else the first method. */
export function pickMethod(s: DescService): { path: string; kind: Kind } {
  const m = s.methods.find((m) => m.methodKind === 'unary') ?? s.methods[0];
  return { path: `/${s.typeName}/${m.name}`, kind: m.methodKind };
}

const id = (b: Buffer) => b;
const EMPTY = Buffer.alloc(0);

/** One call with an empty message and no metadata; resolves with the final status. */
export function callOnce(
  client: grpc.Client,
  path: string,
  kind: Kind,
  timeoutMs: number,
): Promise<{ code: grpc.status; fromServer: boolean }> {
  return new Promise((resolve) => {
    const md = new grpc.Metadata();
    const opts = { deadline: Date.now() + timeoutMs };
    const onStatus = (s: grpc.StatusObject) =>
      resolve({ code: s.code, fromServer: Object.keys(s.metadata.getMap()).length > 0 });
    const ignore = () => {};
    if (kind === 'unary') {
      client.makeUnaryRequest(path, id, id, EMPTY, md, opts, ignore).on('status', onStatus);
    } else if (kind === 'client_streaming') {
      client
        .makeClientStreamRequest(path, id, id, md, opts, ignore)
        .on('status', onStatus)
        .end(EMPTY);
    } else if (kind === 'server_streaming') {
      const call = client.makeServerStreamRequest(path, id, id, EMPTY, md, opts);
      call.on('status', onStatus).on('data', ignore).on('error', ignore);
    } else {
      const call = client.makeBidiStreamRequest(path, id, id, md, opts);
      call.on('status', onStatus).on('data', ignore).on('error', ignore).end(EMPTY);
    }
  });
}

/** Runs the probe gate over `checks` (design §6). */
export async function runGate(checks: Check[], o: GateOptions): Promise<Row[]> {
  // Above the gateway's own 10 s upstream timeout, so its UNAVAILABLE arrives first.
  const timeoutMs = o.timeoutMs ?? 15_000;
  const delays = o.delaysMs ?? [1000, 2000, 4000];
  const clients = new Map<string, grpc.Client>();
  const client = (address: string) => {
    let c = clients.get(address);
    if (!c) {
      c = new grpc.Client(address, o.creds);
      clients.set(address, c);
    }
    return c;
  };
  const probe = async (address: string, c: Check, retries: number[]) => {
    for (let i = 0; ; i++) {
      const { code, fromServer } = await callOnce(client(address), c.path, c.kind, timeoutMs);
      const v = classify(code, fromServer);
      if (v !== 'retry') return { verdict: v, code };
      if (i >= retries.length) return { verdict: 'network' as const, code };
      await new Promise((r) => setTimeout(r, retries[i]));
    }
  };
  const find = async (c: Check) => {
    const found = await pool(o.candidates, o.concurrency ?? 16, async (address) => {
      if (address === c.address) return undefined;
      const r = await probe(address, c, []);
      if (r.verdict !== 'present') return undefined;
      const ids = o.ids(address);
      return `${address} (${grpc.status[r.code]})${ids.length ? ` → id ${ids.join(' | ')}` : ''}`;
    });
    return found.filter((f) => f !== undefined);
  };
  const toHint = (list: string[]) => `\n     candidates: ${list.length ? list.join(', ') : 'none'}`;
  const hint = async (c: Check) => toHint(await find(c));
  try {
    return await pool(checks, o.concurrency ?? 16, async (c): Promise<Row> => {
      if (c.address === undefined) {
        if (o.unreachable(c.service)) {
          const list = await find(c);
          return list.length
            ? {
                service: c.service,
                outcome: 'stale',
                note: `listed in unreachable, but answers${toHint(list)}`,
              }
            : { service: c.service, outcome: 'ok', note: 'listed in unreachable, answers nowhere' };
        }
        const was = c.before === undefined ? '' : ` (was ${c.before})`;
        return { service: c.service, outcome: 'fail', note: `${c.reason}${was}${await hint(c)}` };
      }
      const r = await probe(c.address, c, delays);
      const unreachable = o.unreachable(c.service);
      const moved = c.before !== undefined && c.before !== c.address;
      const outcome = decide(r.verdict, unreachable, moved);
      let note = `${c.address} → ${grpc.status[r.code]}`;
      if (r.verdict === 'present' && unreachable) note += ' (listed in unreachable, but answers)';
      if (r.verdict === 'inconclusive') note += ' (inconclusive)';
      if (outcome === 'fail') note += ` (was ${c.before})`;
      if (outcome !== 'ok' && r.verdict === 'absent') note += await hint(c);
      return { service: c.service, outcome, note };
    });
  } finally {
    for (const c of clients.values()) c.close();
  }
}

/** Warnings, failures and a one-line summary. */
export function formatReport(rows: Row[]): string {
  const count = (o: Outcome) => rows.filter((r) => r.outcome === o).length;
  const lines = rows
    .filter((r) => r.outcome !== 'ok')
    .map((r) => `${r.outcome.toUpperCase()} ${r.service}: ${r.note}`);
  lines.push(
    `probe: ${count('ok')} ok, ${count('warn')} warn, ${count('stale')} stale, ` +
      `${count('missing')} missing, ${count('fail')} fail`,
  );
  return lines.join('\n');
}

/** Process exit code of a harvest: 1 on any `fail`, else 2 on any `stale` or `missing`, else 0. */
export function exitCode(rows: Row[]): 0 | 1 | 2 {
  if (rows.some((r) => r.outcome === 'fail')) return 1;
  return rows.some((r) => r.outcome === 'stale' || r.outcome === 'missing') ? 2 : 0;
}

/** Maps `items` with at most `n` calls in flight; keeps the order. */
async function pool<T, R>(items: T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}
