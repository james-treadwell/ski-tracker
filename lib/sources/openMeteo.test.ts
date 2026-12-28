import { getTableColumns } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { forecastHourly } from '../db/schema';
import {
  ALL_FORECAST_MODELS,
  aggregateEnsemble6h,
  callWeight,
  fetchEnsemble,
  fetchEnsembleMany,
  fetchForecast,
  fetchForecastMany,
  fieldsFor,
  forecastCallWeight,
  percentile,
} from './openMeteo';
import { ensembleBody, forecastBody as body, FORECAST_VARS, H, T0, unitOf } from './openMeteo.fixtures';
const point = { lat: 39.6403, lon: -106.3742, elevM: 3001 };

function mockFetch(body: unknown, status = 200) {
  const fn = vi.fn<(url: string) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

/** Queue responses in order; each entry is [body, status, headers?]. */
function mockFetchSequence(...responses: [unknown, number, Record<string, string>?][]) {
  const fn = vi.fn<(url: string) => Promise<Response>>();
  for (const [b, status, headers] of responses) {
    fn.mockResolvedValueOnce(new Response(JSON.stringify(b), { status, headers }));
  }
  vi.stubGlobal('fetch', fn);
  return fn;
}

/** Make retry backoff instant and record the requested delays. */
function instantSleep() {
  const delays: number[] = [];
  vi.stubGlobal('setTimeout', (fn: () => void, ms: number) => {
    delays.push(ms);
    fn();
    return 0;
  });
  return delays;
}

afterEach(() => vi.unstubAllGlobals());

describe('percentile', () => {
  it('interpolates linearly', () => {
    const xs = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(percentile(xs, 0.1)).toBe(1);
    expect(percentile(xs, 0.5)).toBe(5);
    expect(percentile([1, 2], 0.5)).toBe(1.5);
    expect(percentile([7], 0.9)).toBe(7);
  });
});

describe('aggregateEnsemble6h', () => {
  // Stamps 00Z..12Z: 00Z belongs to the previous day's 18Z window (incomplete, dropped),
  // 01Z–06Z form the 00Z window, 07Z–12Z the 06Z window.
  const time = Array.from({ length: 13 }, (_, i) => T0 + i * H);

  it('sums 6 h windows per member and takes percentiles across members', () => {
    const members = [0, 1, 2, 3, 4].map((m) => time.map(() => m)); // member m: m mm every hour
    const out = aggregateEnsemble6h(time, members);
    expect(out.map((w) => w.validStart.toISOString())).toEqual(['2026-12-03T00:00:00.000Z', '2026-12-03T06:00:00.000Z']);
    // window totals across members: 0, 6, 12, 18, 24
    expect(out[0]).toMatchObject({ sweP10: 2.4, sweP50: 12, sweP90: 21.6, members: 5 });
  });

  it('excludes members missing any hour and drops windows below half coverage', () => {
    const full = time.map(() => 1);
    const shortRun = time.map((_, i) => (i <= 6 ? 1 : null)); // ends after the 00Z window
    const out = aggregateEnsemble6h(time, [full, shortRun, shortRun]);
    expect(out[0].members).toBe(3);
    expect(out).toHaveLength(1); // 06Z window has 1 of 3 members → dropped
  });
});

describe('fetchForecast', () => {
  it('maps suffixed variables back to each model and drops hours past the horizon', async () => {
    const fetch = mockFetch(
      body(['ncep_hrrr_conus', 'ecmwf_ifs'], (v, id, i) => {
        if (id === 'ncep_hrrr_conus' && i === 1) return null; // HRRR horizon ends
        if (id === 'ecmwf_ifs' && v !== 'precipitation' && v !== 'snowfall' && v !== 'temperature_2m') return null;
        return v === 'precipitation' ? (id === 'ecmwf_ifs' ? 2 : 1) : -5;
      }),
    );
    const res = await fetchForecast(point, ['hrrr', 'ecmwf']);

    const url = new URL(fetch.mock.calls[0][0]);
    expect(url.searchParams.get('models')).toBe('ncep_hrrr_conus,ecmwf_ifs');
    expect(url.searchParams.get('elevation')).toBe('3001');
    expect(url.searchParams.get('timezone')).toBe('UTC');

    expect(res.byModel.hrrr).toHaveLength(1);
    expect(res.byModel.hrrr[0]).toMatchObject({ qpfMm: 1, tempC: -5, t700C: -5, wind700Kph: -5, t850C: null });
    expect(res.byModel.ecmwf).toHaveLength(2);
    expect(res.byModel.ecmwf[1]).toMatchObject({ qpfMm: 2, t700C: null, freezingLevelM: null, windKph: null });
    expect(res.byModel.ecmwf[1].validTime.toISOString()).toBe('2026-12-03T01:00:00.000Z');
  });

  it('sends forecast_hours instead of forecast_days when given', async () => {
    const fetch = mockFetch(body(['gfs_global'], () => 3));
    const meter = vi.fn();
    await fetchForecast(point, ['gfs'], { forecastHours: 48 }, meter);
    const params = new URL(fetch.mock.calls[0][0]).searchParams;
    expect(params.get('forecast_hours')).toBe('48');
    expect(params.has('forecast_days')).toBe(false);
    expect(meter.mock.calls).toEqual([[1.5]]); // 15 variables, 1 location
  });

  it('requests and pays for only the fields asked for; the others come back null', async () => {
    const ids = ['ncep_hrrr_conus', 'ncep_nbm_conus', 'gfs_global', 'ecmwf_ifs', 'icon_seamless', 'gem_seamless'];
    const only = ['precipitation', 'temperature_2m', 'temperature_700hPa', 'freezing_level_height'];
    const fetch = mockFetch(body(ids, () => 2, only));
    const meter = vi.fn();
    const [res] = await fetchForecastMany([point], ALL_FORECAST_MODELS, { forecastDays: 11 }, meter, ['qpfMm', 'tempC', 't700C', 'freezingLevelM']);

    expect(new URL(fetch.mock.calls[0][0]).searchParams.get('hourly')).toBe(only.join(','));
    expect(meter.mock.calls).toEqual([[2.4]]); // 4 fields × 6 models = 24 series, 11 days, 1 location
    expect(res.byModel.gem[0]).toMatchObject({ qpfMm: 2, tempC: 2, t700C: 2, snowfallCmRaw: null, t850C: null });
    // Each model keeps only what it provides: GEM has no freezing level, NBM no 700 hPa temperature.
    expect(res.byModel.gem[0].freezingLevelM).toBeNull();
    expect(res.byModel.nbm[0]).toMatchObject({ qpfMm: 2, tempC: 2, t700C: null, freezingLevelM: null });
  });

  it('asks a single model only for the fields it provides, and pays for those alone', async () => {
    const nbmVars = FORECAST_VARS.filter((v) => !v.endsWith('hPa') && v !== 'freezing_level_height');
    const fetch = mockFetch(body(['ncep_nbm_conus'], (v) => (v === 'weather_code' ? 71 : 4), nbmVars));
    const meter = vi.fn();
    const res = await fetchForecast(point, ['nbm'], { forecastHours: 48 }, meter);

    expect(new URL(fetch.mock.calls[0][0]).searchParams.get('hourly')!.split(',')).toEqual(nbmVars);
    expect(nbmVars).toHaveLength(9);
    expect(meter.mock.calls).toEqual([[1]]); // 9 series fit in one call
    expect(res.byModel.nbm[0]).toMatchObject({ rhPct: 4, cloudPct: 4, weatherCode: 71, windKph: 4, gustKph: 4, windDirDeg: 4, wind700Kph: null });
  });

  it('pays for the shared hourly list once per model in a multi-model request', async () => {
    const ids = ['ncep_hrrr_conus', 'ncep_nbm_conus'];
    const fetch = mockFetch(body(ids, (v, id) => (id === 'ncep_nbm_conus' && (v.endsWith('hPa') || v === 'freezing_level_height') ? null : 1)));
    const meter = vi.fn();
    const res = await fetchForecast(point, ['hrrr', 'nbm'], { forecastDays: 10 }, meter);

    expect(new URL(fetch.mock.calls[0][0]).searchParams.get('hourly')!.split(',')).toEqual(FORECAST_VARS);
    expect(meter.mock.calls).toEqual([[3]]); // HRRR's 15 fields × 2 models = 30 series
    expect(res.byModel.hrrr[0].wind850Kph).toBe(1);
    expect(res.byModel.nbm[0]).toMatchObject({ windKph: 1, wind850Kph: null });
  });

  it('returns only fields that have a forecast_hourly column of the same name', async () => {
    mockFetch(body(['gfs_global'], () => 1));
    const [row] = (await fetchForecast(point, ['gfs'])).byModel.gfs;
    const columns = Object.keys(getTableColumns(forecastHourly));
    for (const field of Object.keys(row)) expect(columns, field).toContain(field);
  });

  it('reads unsuffixed keys when a single model is requested', async () => {
    mockFetch(body(['gfs_global'], () => 3));
    const res = await fetchForecast(point, ['gfs']);
    expect(res.byModel.gfs).toHaveLength(2);
    expect(res.byModel.gfs[0].qpfMm).toBe(3);
  });

  it('rejects a response missing a requested series', async () => {
    const b = body(['ncep_hrrr_conus', 'gfs_global'], () => 1);
    delete (b.hourly as Record<string, unknown>)['snowfall_gfs_global'];
    mockFetch(b);
    await expect(fetchForecast(point, ['hrrr', 'gfs'])).rejects.toThrow(/snowfall_gfs_global/);
  });

  it('rejects unexpected units', async () => {
    const b = body(['gfs_global'], () => 1);
    b.hourly_units.precipitation = 'inch';
    mockFetch(b);
    await expect(fetchForecast(point, ['gfs'])).rejects.toThrow();
  });

  it('accepts unit "undefined" only for all-null series (variable unsupported by the model)', async () => {
    const ok = body(['gfs_global'], (v) => (v === 'freezing_level_height' ? null : 1));
    ok.hourly_units.freezing_level_height = 'undefined';
    mockFetch(ok);
    expect((await fetchForecast(point, ['gfs'])).byModel.gfs[0].freezingLevelM).toBeNull();

    const bad = body(['gfs_global'], () => 1);
    bad.hourly_units.freezing_level_height = 'undefined';
    mockFetch(bad);
    await expect(fetchForecast(point, ['gfs'])).rejects.toThrow(/series has values/);
  });

  it('surfaces the API error reason without retrying a 400', async () => {
    const fetch = mockFetch({ error: true, reason: 'Invalid value' }, 400);
    await expect(fetchForecast(point, ['gfs'])).rejects.toThrow('Open-Meteo 400: Invalid value');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('fetchEnsemble', () => {
  it('makes one request per model and returns only percentiles', async () => {
    const fetch = mockFetch(ensembleBody());

    const meter = vi.fn();
    const res = await fetchEnsemble(point, ['gefs', 'geps'], {}, meter);
    expect(fetch).toHaveBeenCalledTimes(2);
    // Billed by the model's member count (31, 21), not what this mock returns; 16 days → × 16/14.
    expect(meter.mock.calls.map(([w]) => w)).toEqual([3.1 * (16 / 14), 2.1 * (16 / 14)]);
    expect(res.byModel.gefs[0]).toEqual({
      validStart: new Date(T0 * 1000),
      sweP10: 6,
      sweP50: 6,
      sweP90: 6,
      members: 5,
    });
  });
});

describe('multi-location requests', () => {
  const time = [T0, T0 + H];
  const loc = (elevation: number, temp: number, locationId?: number) => ({
    latitude: 39.64,
    longitude: -106.37,
    elevation,
    ...(locationId !== undefined && { location_id: locationId }),
    hourly_units: Object.fromEntries(FORECAST_VARS.map((v) => [v, unitOf(v)])),
    hourly: { time, ...Object.fromEntries(FORECAST_VARS.map((v) => [v, time.map(() => (v === 'temperature_2m' ? temp : 1))])) },
  });
  const pts = [
    { lat: 39.64, lon: -106.37, elevM: 2475 },
    { lat: 39.64, lon: -106.37, elevM: 3001 },
    { lat: 39.64, lon: -106.37, elevM: 3527 },
  ];

  it('sends all points in one request and maps results back by location_id', async () => {
    // Deliberately out of order: the first element has no location_id (index 0).
    const fetch = mockFetchSequence([[loc(2475, -2), loc(3527, -12, 2), loc(3001, -7, 1)], 200]);
    const meter = vi.fn();
    const res = await fetchForecastMany(pts, ['gfs'], { forecastDays: 10 }, meter);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(meter.mock.calls).toEqual([[4.5]]); // GFS's 15 fields: 1.5 calls per location
    const params = new URL(fetch.mock.calls[0][0]).searchParams;
    expect(params.get('latitude')).toBe('39.64,39.64,39.64');
    expect(params.get('elevation')).toBe('2475,3001,3527');
    expect(res.map((r) => r.elevationM)).toEqual([2475, 3001, 3527]);
    expect(res.map((r) => r.byModel.gfs[0].tempC)).toEqual([-2, -7, -12]);
  });

  it('rejects a response with the wrong number of locations', async () => {
    mockFetchSequence([[loc(2475, -2), loc(3001, -7, 1)], 200]);
    await expect(fetchForecastMany(pts, ['gfs'])).rejects.toThrow('returned 2 locations, expected 3');
  });

  it('fetches ensembles for all points in one request per model', async () => {
    const ens = (locationId?: number) => ({
      latitude: 0,
      longitude: 0,
      elevation: 3001,
      ...(locationId !== undefined && { location_id: locationId }),
      hourly_units: { precipitation: 'mm' },
      hourly: { time: Array.from({ length: 7 }, (_, i) => T0 + i * H), precipitation: Array(7).fill(locationId ?? 0) },
    });
    const fetch = mockFetchSequence([[ens(), ens(1)], 200], [[ens(), ens(1)], 200]);
    const res = await fetchEnsembleMany(pts.slice(0, 2), ['gefs', 'geps']);
    expect(fetch).toHaveBeenCalledTimes(2); // one per model, not per point
    expect(res[1].byModel.gefs[0].sweP50).toBe(6);
    expect(res[0].byModel.geps[0].sweP50).toBe(0);
  });
});

describe('retries', () => {
  const ok = {
    latitude: 0,
    longitude: 0,
    elevation: 3001,
    hourly_units: { precipitation: 'mm' },
    hourly: { time: [T0], precipitation: [0] },
  };
  const busy = { error: true, reason: 'Too many concurrent requests' };

  it('backs off on 429 and succeeds once Open-Meteo frees up', async () => {
    const delays = instantSleep();
    const fetch = mockFetchSequence([busy, 429], [busy, 429], [ok, 200]);
    await fetchEnsemble(point, ['gefs']);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(delays).toHaveLength(2);
    expect(delays[0]).toBeGreaterThanOrEqual(2000);
    expect(delays[1]).toBeGreaterThanOrEqual(4000);
  });

  it('charges every attempt to the budget, retries included', async () => {
    instantSleep();
    mockFetchSequence([busy, 429], [ok, 200]);
    const meter = vi.fn();
    await fetchEnsemble(point, ['ecmwf_ens'], { forecastDays: 10 }, meter);
    expect(meter.mock.calls).toEqual([[5.1], [5.1]]);
  });

  it('sends nothing once the meter refuses an attempt, retries included', async () => {
    instantSleep();
    const fetch = mockFetchSequence([busy, 429], [ok, 200]);
    let allowed = 1;
    const meter = async () => {
      if (allowed-- <= 0) throw new Error('over budget');
    };
    await expect(fetchEnsemble(point, ['gefs'], { forecastDays: 10 }, meter)).rejects.toThrow('over budget');
    expect(fetch).toHaveBeenCalledTimes(1); // the first attempt; its retry was refused before sending
  });

  it('honours Retry-After', async () => {
    const delays = instantSleep();
    mockFetchSequence([busy, 429, { 'retry-after': '7' }], [ok, 200]);
    await fetchEnsemble(point, ['gefs']);
    expect(delays).toEqual([7000]);
  });

  it('gives up once about 30 s of backoff is used', async () => {
    const delays = instantSleep();
    const fetch = mockFetchSequence(...Array.from({ length: 10 }, () => [busy, 429] as [unknown, number]));
    await expect(fetchEnsemble(point, ['gefs'])).rejects.toThrow(/429: Too many concurrent requests \(gave up after \d attempts\)/);
    expect(delays.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(30_000);
    expect(fetch.mock.calls.length).toBeGreaterThanOrEqual(4);
  });
});

describe('callWeight (Open-Meteo docs formula)', () => {
  it('is one call per location up to 10 series and 14 days', () => {
    expect(callWeight({ series: 6, days: 10, locations: 1 })).toBe(1);
    expect(callWeight({ series: 10, days: 14, locations: 60 })).toBe(60);
  });

  it('scales with series, and with days only once series pass one call', () => {
    expect(callWeight({ series: 51, days: 10, locations: 1 })).toBeCloseTo(5.1);
    expect(callWeight({ series: 20, days: 28, locations: 1 })).toBe(4);
    // Few series over a long range still fit in one call: max(0.6, 16/14 × 0.6) < 1.
    expect(callWeight({ series: 6, days: 16, locations: 1 })).toBe(1);
  });
});

describe('forecastCallWeight', () => {
  it('counts each model only for the fields it provides when it is fetched alone', () => {
    const at60 = (model: (typeof ALL_FORECAST_MODELS)[number], days: number) => forecastCallWeight([model], { forecastDays: days }, 60) / 60;
    expect(fieldsFor('hrrr')).toHaveLength(15);
    expect(at60('hrrr', 2)).toBe(1.5);
    expect(at60('gfs', 10)).toBe(1.5);
    expect(at60('icon', 10)).toBe(1.5);
    expect(at60('gem', 10)).toBeCloseTo(1.4); // no freezing level
    expect(at60('nbm', 11)).toBe(1); // 9 fields: no upper air
    expect(at60('ecmwf', 10)).toBe(1);
  });

  it('counts the union of the models’ fields once per model when they share a request', () => {
    expect(forecastCallWeight(['nbm', 'ecmwf'], { forecastDays: 10 }, 1)).toBeCloseTo(1.8); // 9 × 2
    expect(forecastCallWeight(['hrrr', 'nbm'], { forecastDays: 10 }, 1)).toBe(3); // 15 × 2, NBM's missing 6 included
    expect(forecastCallWeight(ALL_FORECAST_MODELS, { forecastDays: 11 }, 3, ['qpfMm', 't700C'])).toBeCloseTo(3.6); // 2 × 6 = 12 series
  });

  it('leaves out fields none of the models provide', () => {
    expect(fieldsFor('ecmwf', ['qpfMm', 't700C', 'freezingLevelM'])).toEqual(['qpfMm']);
    expect(forecastCallWeight(['nbm', 'ecmwf'], { forecastDays: 10 }, 1, ['qpfMm', 't700C', 'freezingLevelM'])).toBe(1); // 1 × 2 series
  });
});
