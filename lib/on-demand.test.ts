import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensembleBody, forecastBody } from './sources/openMeteo.fixtures';

vi.mock('./db/client', () => ({ db: {} }));
const { forecastPointsFor, refreshResort } = await import('./on-demand');
const { reserveOnDemandCalls, SHARES } = await import('./budget');
const { callWeight, ENSEMBLE_MEMBERS, ENSEMBLE_MODELS } = await import('./sources/openMeteo');
type RefreshStore = import('./on-demand').RefreshStore;
type RefreshRecord = import('./on-demand').RefreshRecord;

const NOW = new Date('2026-12-13T18:00:00Z');
/** Older than FORECAST_FRESH_MS (6 h), so every refresh wants to fetch. */
const STORED_AS_OF = new Date('2026-12-13T09:00:00Z');

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** What Open-Meteo bills a request, by its docs formula, read from the URL it received. */
function billed(url: URL): number {
  const p = url.searchParams;
  const models = p.get('models')!.split(',');
  const series =
    url.hostname === 'ensemble-api.open-meteo.com'
      ? ENSEMBLE_MEMBERS[Object.entries(ENSEMBLE_MODELS).find(([, id]) => id === models[0])![0] as keyof typeof ENSEMBLE_MEMBERS]
      : p.get('hourly')!.split(',').length * models.length;
  return callWeight({ series, days: Number(p.get('forecast_days')), locations: p.get('latitude')!.split(',').length });
}

/**
 * Stands in for Open-Meteo at the global fetch. `requests` holds every URL requested, `sent` the
 * billed ones (data requests; the models' metadata files are free). With `busyForecast`, the first
 * forecast request is answered 429 once all three ensemble requests have arrived, so its retry is
 * the refresh's last request.
 */
function fakeOpenMeteo({ busyForecast = false } = {}) {
  const requests: URL[] = [];
  const sent: URL[] = [];
  let busy = busyForecast;
  let ensemblesSeen = 0;
  let ensemblesDone: () => void = () => {};
  const allEnsembles = new Promise<void>((resolve) => (ensemblesDone = resolve));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = new URL(input);
      requests.push(url);
      if (url.pathname.endsWith('/meta.json')) return json({ last_run_initialisation_time: NOW.getTime() / 1000 - 3600 });
      sent.push(url);
      if (url.hostname === 'ensemble-api.open-meteo.com') {
        if (++ensemblesSeen === 3) ensemblesDone();
        return json(ensembleBody());
      }
      if (busy) {
        busy = false;
        await allEnsembles;
        return json({ error: true, reason: 'Too many concurrent requests' }, 429);
      }
      const ids = url.searchParams.get('models')!.split(',');
      const hourly = url.searchParams.get('hourly')!.split(',');
      const n = url.searchParams.get('latitude')!.split(',').length;
      return json(Array.from({ length: n }, (_, i) => ({ ...forecastBody(ids, () => 1, hourly), ...(i > 0 && { location_id: i }) })));
    }),
  );
  return { requests, sent, billedTotal: () => sent.reduce((sum, u) => sum + billed(u), 0) };
}

/** Retry backoff without the wait. */
const instantSleep = () =>
  vi.stubGlobal('setTimeout', (fn: () => void) => {
    fn();
    return 0;
  });

/**
 * On-demand resorts with stale forecasts, and today's on-demand counter starting at `used`, reserved
 * through reserveOnDemandCalls the way reserveOnDemand does it in one statement.
 */
function fakeStore(slugs: string[], used: number) {
  const ids = new Map(slugs.map((s, i) => [s, i + 1]));
  const claims = new Map<number, Date>();
  const state = { used, records: [] as RefreshRecord[] };
  const store: RefreshStore = {
    async resort(slug) {
      const id = ids.get(slug);
      return id ? { id, lat: 40.58, lon: -111.64, baseElevM: 2600, summitElevM: 3200, asOf: STORED_AS_OF } : null;
    },
    async claim(resortId, now) {
      const held = claims.get(resortId);
      if (held && now.getTime() - held.getTime() < 5 * 60_000) return false;
      claims.set(resortId, now);
      return true;
    },
    async release(resortId, claimedAt) {
      if (claims.get(resortId)?.getTime() === claimedAt.getTime()) claims.delete(resortId);
    },
    async reserve(calls) {
      const next = reserveOnDemandCalls(state.used, calls);
      if (next === null) return false;
      state.used = next;
      return true;
    },
    async points(resort) {
      return forecastPointsFor(resort).map((p, i) => ({ id: resort.id * 10 + i, band: p.band, lat: p.lat, lon: p.lon, elevM: p.elevM }));
    },
    async record(refresh) {
      state.records.push(refresh);
    },
    async blend() {
      return NOW;
    },
  };
  return { store, state };
}

afterEach(() => vi.unstubAllGlobals());

describe('refreshResort', () => {
  it('stores the weather the blend reads for each model that provides it, from one forecast request', async () => {
    const openMeteo = fakeOpenMeteo();
    const { store, state } = fakeStore(['alta'], 0);

    expect(await refreshResort('alta', store, NOW)).toMatchObject({ status: 'refreshed' });

    const [forecast] = openMeteo.sent.filter((u) => u.hostname === 'api.open-meteo.com');
    expect(forecast.searchParams.get('hourly')!.split(',')).toEqual(
      expect.arrayContaining(['wind_speed_10m', 'wind_gusts_10m', 'relative_humidity_2m', 'cloud_cover', 'weather_code', 'wind_speed_700hPa']),
    );
    const record = state.records[0];
    if (!('fetched' in record)) throw new Error(record.error);
    const summit = record.fetched.forecasts[2].byModel;
    expect(summit.hrrr[0]).toMatchObject({ windKph: 1, gustKph: 1, windDirDeg: 1, rhPct: 1, cloudPct: 1, weatherCode: 1, wind700Kph: 1 });
    expect(summit.ecmwf[0]).toMatchObject({ windKph: 1, wind700Kph: null, wind850DirDeg: null });
  });
});

describe('refreshResort at the on-demand cap', () => {
  it('defers without sending anything when the share is nearly used', async () => {
    const openMeteo = fakeOpenMeteo();
    const { store, state } = fakeStore(['alta'], 1_495);

    const result = await refreshResort('alta', store, NOW);

    expect(result).toEqual({ status: 'deferred', asOf: STORED_AS_OF });
    expect(openMeteo.requests).toHaveLength(0);
    expect(state.used).toBe(1_495);
    // The claim was given back: the next view may try again at once.
    expect(await store.claim(1, NOW)).toBe(true);
  });

  it('never reserves or sends more than the share across many refreshes, and sends nothing once denied', async () => {
    const openMeteo = fakeOpenMeteo();
    const slugs = Array.from({ length: 100 }, (_, i) => `resort-${i}`);
    const { store, state } = fakeStore(slugs, 0);

    const statuses: string[] = [];
    let sentAtFirstDenial: number | null = null;
    for (const slug of slugs) {
      const result = await refreshResort(slug, store, NOW);
      statuses.push(result!.status);
      expect(state.used).toBeLessThanOrEqual(SHARES.on_demand);
      expect(openMeteo.billedTotal()).toBeLessThanOrEqual(SHARES.on_demand);
      if (result!.status === 'deferred') sentAtFirstDenial ??= openMeteo.requests.length;
    }

    // 35.5 calls a refresh: 42 fit in 1,500 (1,491), the 43rd would pass it.
    expect(statuses.filter((s) => s === 'refreshed')).toHaveLength(42);
    expect(statuses.indexOf('deferred')).toBe(42);
    expect(statuses.slice(42).every((s) => s === 'deferred')).toBe(true);
    expect(openMeteo.requests).toHaveLength(sentAtFirstDenial!);
    expect(openMeteo.billedTotal()).toBeCloseTo(1_491, 6);
    expect(state.used).toBe(1_491);
  });

  it('defers when a retry cannot be reserved, and never sends that retry', async () => {
    instantSleep();
    const openMeteo = fakeOpenMeteo({ busyForecast: true });
    // The refresh's 35.5 fits (1,495.5); its forecast retry's 25.2 would not.
    const { store, state } = fakeStore(['alta'], 1_460);

    const result = await refreshResort('alta', store, NOW);

    expect(result).toEqual({ status: 'deferred', asOf: STORED_AS_OF });
    const forecasts = openMeteo.sent.filter((u) => u.hostname === 'api.open-meteo.com');
    expect(forecasts).toHaveLength(1); // the 429; its retry was refused before sending
    expect(openMeteo.billedTotal()).toBeCloseTo(35.5, 6);
    expect(state.used).toBe(1_495.5);
    expect(state.records).toEqual([expect.objectContaining({ resortId: 1, error: expect.any(String) })]);
    expect(state.records[0].calls).toBeCloseTo(openMeteo.billedTotal(), 6);
    expect(await store.claim(1, NOW)).toBe(true);
  });
});
