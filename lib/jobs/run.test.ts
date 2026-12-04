import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/client', () => ({ db: {} })); // auth paths must never touch the database
const { handleJob, isAuthorized, mapLimit } = await import('./run');

const req = (auth?: string) => new Request('http://localhost/api/jobs/x', { headers: auth ? { authorization: auth } : {} });

afterEach(() => vi.unstubAllEnvs());

describe('isAuthorized', () => {
  it('accepts exactly "Bearer <CRON_SECRET>"', () => {
    vi.stubEnv('CRON_SECRET', 's3cret');
    expect(isAuthorized(req('Bearer s3cret'))).toBe(true);
    expect(isAuthorized(req('Bearer wrong'))).toBe(false);
    expect(isAuthorized(req('bearer s3cret'))).toBe(false);
    expect(isAuthorized(req('s3cret'))).toBe(false);
    expect(isAuthorized(req())).toBe(false);
  });

  it('rejects everything when CRON_SECRET is unset or empty', () => {
    vi.stubEnv('CRON_SECRET', '');
    expect(isAuthorized(req('Bearer '))).toBe(false);
    expect(isAuthorized(req('Bearer undefined'))).toBe(false);
  });
});

describe('handleJob', () => {
  it('returns 401 without running the job', async () => {
    vi.stubEnv('CRON_SECRET', 's3cret');
    const job = vi.fn(async () => []);
    const res = await handleJob(req('Bearer nope'), 'x', job);
    expect(res.status).toBe(401);
    expect(job).not.toHaveBeenCalled();
  });
});

describe('mapLimit', () => {
  it('keeps order and never exceeds the limit', async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapLimit([5, 1, 4, 2, 3], 2, async (n) => {
      peak = Math.max(peak, ++inFlight);
      await new Promise((r) => setTimeout(r, n));
      inFlight--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30]);
    expect(peak).toBe(2);
  });

  it('handles an empty list', async () => {
    expect(await mapLimit([], 3, async () => 1)).toEqual([]);
  });
});
