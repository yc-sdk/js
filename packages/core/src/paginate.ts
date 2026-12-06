import type { CallOptions } from './client.js';
import { YcError } from './errors.js';

/** One unary call of a list method. */
export type ListCall = (
  request: Record<string, unknown>,
  options?: CallOptions,
) => Promise<Record<PropertyKey, unknown>>;

/** Items of every page, requested lazily; stops at an empty `nextPageToken` (spec §5.2). */
export async function* paginate<I>(
  call: ListCall,
  request: object,
  options: CallOptions | undefined,
  itemsField: PropertyKey,
): AsyncGenerator<I> {
  let pageToken: string | undefined;
  for (;;) {
    const page = await call({ ...request, pageToken }, options);
    yield* page[itemsField] as I[];
    pageToken = page.nextPageToken as string;
    if (!pageToken) return;
    options?.signal?.throwIfAborted();
  }
}

/** The ID of the only item named exactly `query.name` (spec §5.3). `method` goes into errors. */
export async function resolveIdBy(
  call: ListCall,
  method: string,
  query: { name: string },
  options: CallOptions | undefined,
  itemsField: PropertyKey,
): Promise<string> {
  const { name, filter: _, ...rest } = query as { name: string; filter?: unknown };
  const filter = `name="${name.replace(/[\\"]/g, '\\$&')}"`;
  const ids: string[] = [];
  for await (const item of paginate<{ id: string; name: string }>(
    call,
    { ...rest, filter },
    options,
    itemsField,
  )) {
    if (item.name !== name) continue;
    ids.push(item.id);
    if (ids.length > 1) break;
  }
  if (ids.length === 1) return ids[0];
  const where = `${method} with ${JSON.stringify(rest, (_key, v) => (typeof v === 'bigint' ? String(v) : v))}`;
  throw new YcError(
    ids.length === 0
      ? `no resource named "${name}" found by ${where}`
      : `more than one resource named "${name}" found by ${where}`,
  );
}
