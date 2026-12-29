import { describe, expect, it } from 'vitest';
import { type BlendHour, buildNow, type NowInput, type NowPoint, type StationTemp } from './now';

const NOW = new Date('2026-12-29T15:20:00Z');
const HOUR_START = new Date('2026-12-29T15:00:00Z');
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

const hour = (over: Partial<BlendHour> = {}): BlendHour => ({
  validStart: HOUR_START,
  tempC: -6.04,
  windKph: 24.1,
  gustKph: 40.2,
  windDirDeg: 292.4,
  cloudPct: 87.6,
  weatherCode: 71,
  ...over,
});
const point = (elevM: number, over: Partial<NowPoint> = {}): NowPoint => ({
  elevM,
  hour: hour(),
  lastHour: { validTime: HOUR_START, snowCm: 0.34 },
  ...over,
});
const station = (name: string, elevM: number, readingAgeMin: number | null, tempC = -8.26, weight = 1): StationTemp => ({
  name,
  elevM,
  weight,
  reading: readingAgeMin === null ? null : { observedAt: minutesAgo(readingAgeMin), tempC },
});
const input = (stations: StationTemp[], base: Partial<NowPoint> = {}, summit: Partial<NowPoint> = {}): NowInput => ({
  now: NOW,
  points: { base: point(2900, base), summit: point(3700, summit) },
  stations,
});

describe('buildNow temperature', () => {
  it('is measured at a current station within 300 m of the band, naming the station', () => {
    const now = buildNow(input([station('Copper Mountain', 3200, 20)]));
    expect(now.base.temp).toEqual({
      known: true,
      c: -8.3,
      source: 'measured',
      station: 'Copper Mountain',
      stationElevM: 3200,
      asOf: '2026-12-29T15:00:00.000Z',
    });
  });

  it('is the forecast when the near station is 2 h old or older', () => {
    const now = buildNow(input([station('Copper Mountain', 3000, 120)]));
    expect(now.base.temp).toEqual({
      known: true,
      c: -6,
      source: 'forecast',
      from: '2026-12-29T15:00:00.000Z',
      to: '2026-12-29T16:00:00.000Z',
    });
    expect(buildNow(input([station('Copper Mountain', 3000, 119)])).base.temp).toMatchObject({ source: 'measured' });
  });

  it('is the forecast when the nearest current station is more than 300 m away', () => {
    const now = buildNow(input([station('Fremont Pass', 3201, 10), station('Grizzly Peak', 3700 + 301, 10)]));
    expect(now.base.temp).toMatchObject({ source: 'forecast', c: -6 });
    expect(now.summit.temp).toMatchObject({ source: 'forecast', c: -6 });
    expect(buildNow(input([station('Fremont Pass', 3200, 10)])).base.temp).toMatchObject({ source: 'measured' });
  });

  it('skips a stale station for a current one farther off but still within 300 m', () => {
    const now = buildNow(input([station('Stale', 2900, 180, -1), station('Current', 3150, 30, -4)]));
    expect(now.base.temp).toMatchObject({ source: 'measured', station: 'Current', c: -4 });
  });

  it('takes the higher-weight station when two are equally near in elevation', () => {
    const now = buildNow(input([station('Light', 3000, 30, -2, 0.3), station('Heavy', 2800, 30, -3, 0.7)]));
    expect(now.base.temp).toMatchObject({ source: 'measured', station: 'Heavy', c: -3 });
  });

  it('measures each band from its own nearest station', () => {
    const now = buildNow(input([station('Low', 2950, 30, -5), station('High', 3600, 30, -12)]));
    expect(now.base.temp).toMatchObject({ station: 'Low', c: -5 });
    expect(now.summit.temp).toMatchObject({ station: 'High', c: -12 });
  });

  it('is unknown, with a reason and no number, when there is neither a station nor a forecast', () => {
    const now = buildNow(input([], { hour: null }, { hour: hour({ tempC: null }) }));
    for (const band of [now.base, now.summit]) {
      expect(band.temp).toEqual({
        known: false,
        reason: 'No current station reading within 300 m, and no forecast temperature',
      });
      expect(band.windChillC).toBeNull();
    }
  });
});

describe('buildNow wind chill', () => {
  it('comes from the temperature shown and the sustained wind, to a tenth of a °C', () => {
    // −17.8 °C is 0 °F and 24.14 km/h is 15 mph: −19.4 °F on the NWS formula, −28.6 °C.
    const now = buildNow(input([], { hour: hour({ tempC: -17.8, windKph: 24.14, gustKph: 60 }) }));
    expect(now.base.windChillC).toBe(-28.6);
  });

  it('uses a measured temperature when there is one', () => {
    const forecastOnly = buildNow(input([], { hour: hour({ tempC: -17.8, windKph: 24.14 }) }));
    const measured = buildNow(input([station('Near', 2900, 10, -10)], { hour: hour({ tempC: -17.8, windKph: 24.14 }) }));
    expect(measured.base.windChillC).toBeGreaterThan(forecastOnly.base.windChillC!);
  });

  it('is null above 10 °C, below 3 mph, or without wind', () => {
    const now = buildNow(input([], { hour: hour({ tempC: 10.4, windKph: 30 }) }, { hour: hour({ tempC: -10, windKph: 4.5 }) }));
    expect(now.base.windChillC).toBeNull();
    expect(now.summit.windChillC).toBeNull();
    expect(buildNow(input([], { hour: hour({ windKph: null }) })).base.windChillC).toBeNull();
  });
});

describe('buildNow wind, sky and snow', () => {
  it('reads wind and sky from the blend hour, with its times', () => {
    const now = buildNow(input([station('Near', 2900, 10)]));
    expect(now.base.wind).toEqual({
      known: true,
      kph: 24.1,
      gustKph: 40.2,
      dirDeg: 292,
      from: '2026-12-29T15:00:00.000Z',
      to: '2026-12-29T16:00:00.000Z',
    });
    expect(now.base.sky).toEqual({
      known: true,
      code: 71,
      label: 'Light snow',
      cloudPct: 88,
      from: '2026-12-29T15:00:00.000Z',
      to: '2026-12-29T16:00:00.000Z',
    });
  });

  it('gives the hour that just ended as the last hour of snow, and keeps a 0', () => {
    expect(buildNow(input([])).base.snowLastHour).toEqual({
      known: true,
      cm: 0.3,
      from: '2026-12-29T14:00:00.000Z',
      to: '2026-12-29T15:00:00.000Z',
    });
    expect(buildNow(input([], { lastHour: { validTime: HOUR_START, snowCm: 0 } })).base.snowLastHour).toMatchObject({ known: true, cm: 0 });
  });

  it('makes each value unknown with a reason when its data is missing', () => {
    const now = buildNow(input([], { hour: null, lastHour: null }, { hour: hour({ weatherCode: 42, windKph: null }) }));
    expect(now.base.wind).toEqual({ known: false, reason: 'No forecast for this hour yet' });
    expect(now.base.sky).toEqual({ known: false, reason: 'No forecast for this hour yet' });
    expect(now.base.snowLastHour).toEqual({ known: false, reason: 'No model history for the last hour' });
    expect(now.summit.wind).toEqual({ known: false, reason: 'No model has wind for this hour' });
    expect(now.summit.sky).toEqual({ known: false, reason: 'Unrecognized weather code 42' });
  });

  it('survives a JSON round trip unchanged', () => {
    const now = buildNow(input([station('Near', 2900, 10)], { lastHour: null }, { hour: null }));
    expect(JSON.parse(JSON.stringify(now))).toEqual(now);
  });
});
