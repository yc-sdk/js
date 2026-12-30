/**
 * GET with retries on network errors, 429 and 5xx: GitHub rate-limits by IP, and hosted runners
 * share theirs, so a one-off 429 is routine. The default pauses add up to about 4 minutes.
 */
export async function download(
  url: string,
  delaysMs = [1000, 2000, 4000, 8000, 16_000, 32_000, 64_000, 128_000],
): Promise<string> {
  for (let i = 0; ; i++) {
    let error: string;
    let cause: unknown;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (res.ok) return await res.text();
      error = `HTTP ${res.status}`;
      if (res.status !== 429 && res.status < 500) i = delaysMs.length;
    } catch (e) {
      error = String(e);
      cause = e;
    }
    if (i >= delaysMs.length) throw new Error(`${url}: ${error}`, { cause });
    console.log(`${url}: ${error}, retrying in ${delaysMs[i] / 1000} s`);
    await new Promise((r) => setTimeout(r, delaysMs[i]));
  }
}
