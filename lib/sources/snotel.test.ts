import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  dailyPrecipIn,
  fetchDailyObservations,
  fetchHourlyObservations,
  toDailyObservations,
  toHourlyObservations,
} from './snotel';

afterEach(() => vi.unstubAllGlobals());

const el = (elementCode: string, storedUnitCode: string, values: [string, number | null][]) => ({
  stationElement: { elementCode, storedUnitCode, durationName: 'DAILY', ordinal: 1 },
  values: values.map(([date, value]) => ({ date, value })),
});

describe('dailyPrecipIn', () => {
  it('differences the water-year accumulation', () => {
    expect(dailyPrecipIn('2026-12-02', 3.6, 3.4)).toBeCloseTo(0.2, 10);
    expect(dailyPrecipIn('2026-12-02', 3.4, 3.4)).toBe(0);
  });
  it('treats Oct 1 as the start of a new accumulation', () => {
    expect(dailyPrecipIn('2026-10-01', 0, 21.5)).toBe(0);
    expect(dailyPrecipIn('2026-10-01', 0.3, 21.5)).toBe(0.3);
  });
  it('clamps gauge noise to 0 and rejects large mid-season drops', () => {
    expect(dailyPrecipIn('2026-12-02', 3.3, 3.4)).toBe(0);
    expect(dailyPrecipIn('2026-12-02', 1.0, 3.4)).toBeNull();
  });
  it('returns null without both days', () => {
    expect(dailyPrecipIn('2026-12-02', 3.4, null)).toBeNull();
    expect(dailyPrecipIn('2026-12-02', null, 3.4)).toBeNull();
  });
});

describe('toDailyObservations', () => {
  it('converts units and keeps only the requested date range', () => {
    const series = {
      WTEQ: new Map([['2026-12-01', 1.0], ['2026-12-02', 1.9]]),
      SNWD: new Map([['2026-12-01', 6], ['2026-12-02', 8]]),
      PREC: new Map([['2026-12-01', 3.4], ['2026-12-02', 3.6]]),
      TMAX: new Map([['2026-12-01', 32], ['2026-12-02', 39.6]]),
      TMIN: new Map([['2026-12-01', -4], ['2026-12-02', 25.7]]),
    };
    const rows = toDailyObservations('842:CO:SNTL', series, '2026-12-02', '2026-12-02');
    expect(rows).toEqual([
      { triplet: '842:CO:SNTL', date: '2026-12-02', sweMm: 48.26, depthCm: 20.3, precipMm: 5.08, tminC: -3.5, tmaxC: 4.2 },
    ]);
  });

  it('keeps zero readings and nulls missing elements', () => {
    const rows = toDailyObservations('1:CO:SNTL', { SNWD: new Map([['2026-10-05', 0]]) }, '2026-10-01', '2026-10-31');
    expect(rows).toEqual([
      { triplet: '1:CO:SNTL', date: '2026-10-05', sweMm: null, depthCm: 0, precipMm: null, tminC: null, tmaxC: null },
    ]);
  });
});

describe('fetchDailyObservations', () => {
  const ok = (body: unknown) => vi.fn<(url: string) => Promise<Response>>(async () => new Response(JSON.stringify(body)));

  it('requests the day before beginDate and parses the response', async () => {
    const fetch = ok([
      {
        stationTriplet: '842:CO:SNTL',
        data: [
          el('PREC', 'in', [['2026-11-30', 3.3], ['2026-12-01', 3.4]]),
          el('WTEQ', 'in', [['2026-11-30', 1.0], ['2026-12-01', 1.1]]),
          el('TMAX', 'degF', [['2026-12-01', 50]]),
        ],
      },
    ]);
    vi.stubGlobal('fetch', fetch);

    const rows = await fetchDailyObservations(['842:CO:SNTL'], '2026-12-01', '2026-12-01');
    const url = new URL(fetch.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe('https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      stationTriplets: '842:CO:SNTL',
      elements: 'WTEQ,SNWD,PREC,TMAX,TMIN',
      duration: 'DAILY',
      beginDate: '2026-11-30',
      endDate: '2026-12-01',
    });
    expect(rows).toEqual([
      { triplet: '842:CO:SNTL', date: '2026-12-01', sweMm: 27.94, depthCm: null, precipMm: 2.54, tminC: null, tmaxC: 10 },
    ]);
  });

  it('splits large station lists into batches', async () => {
    const fetch = ok([]);
    vi.stubGlobal('fetch', fetch);
    const triplets = Array.from({ length: 120 }, (_, i) => `${i}:CO:SNTL`);
    await fetchDailyObservations(triplets, '2026-12-01', '2026-12-02');
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(new URL(fetch.mock.calls[2][0]).searchParams.get('stationTriplets')!.split(',')).toHaveLength(20);
  });

  it('rejects unexpected units', async () => {
    vi.stubGlobal('fetch', ok([{ stationTriplet: '1:CO:SNTL', data: [el('TMAX', 'degC', [['2026-12-01', 1]])] }]));
    await expect(fetchDailyObservations(['1:CO:SNTL'], '2026-12-01', '2026-12-01')).rejects.toThrow(/TMAX in degC/);
  });

  it('validates dates', async () => {
    await expect(fetchDailyObservations(['1:CO:SNTL'], '2026-12-02', '2026-12-01')).rejects.toThrow(/after/);
    await expect(fetchDailyObservations(['1:CO:SNTL'], '12/01/2026', '2026-12-01')).rejects.toThrow();
  });
});

describe('toHourlyObservations', () => {
  const since = new Date('2026-12-17T00:00:00Z');

  it('converts station-local stamps to UTC using the station offset', () => {
    const series = { SNWD: new Map([['2026-12-17 00:00', 10]]) };
    expect(toHourlyObservations('415:CO:SNTL', -8, series, since)[0].observedAt).toEqual(new Date('2026-12-17T08:00:00Z'));
    expect(toHourlyObservations('842:CO:SNTL', -7, series, since)[0].observedAt).toEqual(new Date('2026-12-17T07:00:00Z'));
  });

  it('converts units, keeps zero readings, and drops hours before since or with no readings', () => {
    const series = {
      WTEQ: new Map([['2026-12-16 15:00', 3.6], ['2026-12-16 16:00', 3.7], ['2026-12-16 17:00', null]]),
      SNWD: new Map([['2026-12-16 16:00', 0], ['2026-12-16 17:00', null]]),
      TOBS: new Map([['2026-12-16 16:00', 23], ['2026-12-16 18:00', 32]]),
    };
    expect(toHourlyObservations('415:CO:SNTL', -8, series, since)).toEqual([
      { triplet: '415:CO:SNTL', observedAt: new Date('2026-12-17T00:00:00Z'), sweMm: 93.98, depthCm: 0, tempC: -5 },
      { triplet: '415:CO:SNTL', observedAt: new Date('2026-12-17T02:00:00Z'), sweMm: null, depthCm: null, tempC: 0 },
    ]);
  });
});

describe('fetchHourlyObservations', () => {
  const hourly = (elementCode: string, storedUnitCode: string, values: [string, number | null][]) => ({
    ...el(elementCode, storedUnitCode, values),
    stationElement: { elementCode, storedUnitCode, durationName: 'HOURLY', ordinal: 1 },
  });
  const zones = [
    { stationTriplet: '415:CO:SNTL', dataTimeZone: -8 },
    { stationTriplet: '842:CO:SNTL', dataTimeZone: -7 },
  ];
  const routed = (data: unknown) =>
    vi.fn<(url: string) => Promise<Response>>(async (url) =>
      new Response(JSON.stringify(new URL(url).pathname.endsWith('/stations') ? zones : data)),
    );
  const since = new Date('2026-12-17T00:00:00Z');
  const now = new Date('2026-12-17T06:00:00Z');

  it('requests WTEQ, SNWD and TOBS hourly over a station-local window covering since..now', async () => {
    const fetch = routed([
      {
        stationTriplet: '415:CO:SNTL',
        data: [hourly('SNWD', 'in', [['2026-12-16 15:00', 9], ['2026-12-16 16:00', 10]]), hourly('TOBS', 'degF', [['2026-12-16 21:00', 14]])],
      },
    ]);
    vi.stubGlobal('fetch', fetch);
    const meter = vi.fn();

    const rows = await fetchHourlyObservations(['415:CO:SNTL', '842:CO:SNTL'], since, now, meter);
    const data = fetch.mock.calls.map(([u]) => new URL(u)).find((u) => u.pathname.endsWith('/data'))!;
    expect(Object.fromEntries(data.searchParams)).toEqual({
      stationTriplets: '415:CO:SNTL,842:CO:SNTL',
      elements: 'WTEQ,SNWD,TOBS',
      duration: 'HOURLY',
      beginDate: '2026-12-16 16:00',
      endDate: '2026-12-16 23:00',
    });
    expect(rows).toEqual([
      { triplet: '415:CO:SNTL', observedAt: new Date('2026-12-17T00:00:00Z'), sweMm: null, depthCm: 25.4, tempC: null },
      { triplet: '415:CO:SNTL', observedAt: new Date('2026-12-17T05:00:00Z'), sweMm: null, depthCm: null, tempC: -10 },
    ]);
    expect(meter.mock.calls.flat().reduce((a, b) => a + b, 0)).toBe(fetch.mock.calls.length);
  });

  it('skips stations with no time zone', async () => {
    const fetch = routed([]);
    vi.stubGlobal('fetch', fetch);
    await fetchHourlyObservations(['1:CO:SNTL'], since, now);
    expect(fetch.mock.calls.map(([u]) => new URL(u).pathname)).toEqual(['/awdbRestApi/services/v1/stations']);
  });

  it('rejects a daily-shaped response', async () => {
    vi.stubGlobal('fetch', routed([{ stationTriplet: '415:CO:SNTL', data: [el('SNWD', 'in', [['2026-12-16', 10]])] }]));
    await expect(fetchHourlyObservations(['415:CO:SNTL'], since, now)).rejects.toThrow();
  });
});
