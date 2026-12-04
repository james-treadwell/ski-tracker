import { afterEach, describe, expect, it, vi } from 'vitest';
import { aggregateEnsemble6h, fetchEnsemble, fetchForecast, percentile } from './openMeteo';

const H = 3600;
const T0 = Date.UTC(2026, 11, 3) / 1000; // 2026-12-03T00:00Z
const point = { lat: 39.6403, lon: -106.3742, elevM: 3001 };

function mockFetch(body: unknown, status = 200) {
  const fn = vi.fn<(url: string) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fn);
  return fn;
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
  const time = [T0, T0 + H];
  const vars = ['precipitation', 'snowfall', 'temperature_2m', 'temperature_850hPa', 'temperature_700hPa', 'freezing_level_height'];
  const unitOf: Record<string, string> = { precipitation: 'mm', snowfall: 'cm', freezing_level_height: 'm' };
  const body = (ids: string[], value: (v: string, id: string, i: number) => number | null) => {
    const hourly: Record<string, unknown> = { time };
    const hourly_units: Record<string, string> = { time: 'unixtime' };
    for (const id of ids) {
      for (const v of vars) {
        const k = ids.length === 1 ? v : `${v}_${id}`;
        hourly[k] = time.map((_, i) => value(v, id, i));
        hourly_units[k] = unitOf[v] ?? '°C';
      }
    }
    return { latitude: 39.64, longitude: -106.37, elevation: 3001, hourly_units, hourly };
  };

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
    expect(res.byModel.hrrr[0]).toMatchObject({ qpfMm: 1, tempC: -5, t850C: -5 });
    expect(res.byModel.ecmwf).toHaveLength(2);
    expect(res.byModel.ecmwf[1]).toMatchObject({ qpfMm: 2, t850C: null, freezingLevelM: null });
    expect(res.byModel.ecmwf[1].validTime.toISOString()).toBe('2026-12-03T01:00:00.000Z');
  });

  it('sends forecast_hours instead of forecast_days when given', async () => {
    const fetch = mockFetch(body(['gfs_global'], () => 3));
    const res = await fetchForecast(point, ['gfs'], { forecastHours: 48 });
    const params = new URL(fetch.mock.calls[0][0]).searchParams;
    expect(params.get('forecast_hours')).toBe('48');
    expect(params.has('forecast_days')).toBe(false);
    expect(res.callWeight).toBe(1);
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
    const time = Array.from({ length: 13 }, (_, i) => T0 + i * H);
    const hourly: Record<string, number[]> = { time, precipitation: time.map(() => 1) };
    for (let m = 1; m <= 4; m++) hourly[`precipitation_member${String(m).padStart(2, '0')}`] = time.map(() => 1);
    const fetch = mockFetch({ latitude: 0, longitude: 0, elevation: 3001, hourly_units: { precipitation: 'mm' }, hourly });

    const res = await fetchEnsemble(point, ['gefs', 'geps']);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(res.callWeight).toBeCloseTo(2 * (16 / 14), 10); // 5 series each → 1 call × 16/14 days
    expect(res.byModel.gefs[0]).toEqual({
      validStart: new Date(T0 * 1000),
      sweP10: 6,
      sweP50: 6,
      sweP90: 6,
      members: 5,
    });
  });
});
