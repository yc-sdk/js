/** Deadline of the SDK's own calls: discovery, JWT exchange, operation polling (spec §7.1). */
export const INTERNAL_TIMEOUT_MS = 30_000;

/** Settles like `promise`, or rejects with `signal.reason` as soon as `signal` aborts. */
export function raceSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * Concurrent callers share one run of `run`. The run gets its own deadline instead of a caller's
 * signal, and each caller waits with its own signal: one caller giving up does not abort the run
 * for the others.
 */
export function singleFlight<T>(
  run: (signal: AbortSignal) => Promise<T>,
): (signal?: AbortSignal) => Promise<T> {
  let inflight: Promise<T> | undefined;
  return (signal) => {
    if (signal?.aborted) return Promise.reject(signal.reason);
    inflight ??= run(AbortSignal.timeout(INTERNAL_TIMEOUT_MS)).finally(() => {
      inflight = undefined;
    });
    return raceSignal(inflight, signal);
  };
}
