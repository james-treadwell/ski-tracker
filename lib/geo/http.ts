/** HTTP for the one-off resort lookups (scripts): JSON with an identifying User-Agent and retries. */

const USER_AGENT = process.env.NWS_USER_AGENT ?? 'snowcast/0.1';

/** Resolves when the caller may send its next request, spacing requests at most `perSecond` apart. */
export function throttle(perSecond: number): () => Promise<void> {
  const gapMs = 1000 / perSecond;
  let next = 0;
  return async () => {
    const now = Date.now();
    const at = Math.max(now, next);
    next = at + gapMs;
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
  };
}

export async function getJson(
  url: string,
  headers: Record<string, string> = {},
  attempts = 4,
  wait: () => Promise<void> = async () => {},
): Promise<unknown> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      await wait();
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, ...headers } });
      if (res.ok) return await res.json();
      const body = await res.text();
      lastErr = new Error(`${res.status} ${res.statusText} from ${url}: ${body.slice(0, 200)}`);
      if (res.status < 500 && res.status !== 429) break; // not worth retrying
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
  }
  throw lastErr;
}
