import { describe, expect, it } from 'vitest';
import {
  type ArchiveHour,
  type DepthReading,
  type EstimateInput,
  type StationSeries,
  depthGainCm,
  estimateNewSnow,
  sourceLabel,
} from './estimate';
import fixture from './fixtures/snotel-2026-12.json';

const HOUR_S = 3600;
const IN = 2.54;
const stations = fixture.stations as Record<string, { t0: number; depthCm: (number | null)[] }>;
const storm = fixture.storm as {
  fromS: number;
  toS: number;
  resorts: Record<string, { triplet: string; weight: number }[]>;
  referenceCm: Record<string, number>;
};

const utc = (iso: string) => Date.parse(iso) / 1000;
const hoursOf = (triplet: string): DepthReading[] =>
  stations[triplet].depthCm.map((depthCm, i) => ({ t: stations[triplet].t0 + i * HOUR_S, depthCm }));
const series = (triplet: string, weight = 1): StationSeries => ({ weight, hours: hoursOf(triplet) });
const input = (now: number, over: Partial<EstimateInput> = {}): EstimateInput => ({
  now: new Date(now * 1000),
  report: null,
  stations: [],
  archive: [],
  ...over,
});
/** The station's real hours, with depth removed for every hour in (fromS, toS] where drop(i) holds. */
const thinned = (triplet: string, fromS: number, toS: number, drop: (i: number) => boolean): StationSeries => ({
  weight: 1,
  hours: hoursOf(triplet).map((h) =>
    h.t > fromS && h.t <= toS && drop((h.t - fromS) / HOUR_S) ? { ...h, depthCm: null } : h,
  ),
});

describe('SNOTEL depth gain on real Dec 2026 hourly data', () => {
  it.each(Object.keys(storm.resorts))('%s: the Dec 21–24 storm lands within 2 in or 25% of the chart rise', (slug) => {
    const links = storm.resorts[slug];
    const reference = links.reduce((s, l) => s + l.weight * storm.referenceCm[l.triplet], 0) / links.reduce((s, l) => s + l.weight, 0);

    const e = estimateNewSnow(input(storm.toS, { stations: links.map((l) => series(l.triplet, l.weight)) }))['72h'];

    expect(e).toMatchObject({ source: 'snotel', stations: links.length });
    expect(Math.abs(e.cm! - reference)).toBeLessThanOrEqual(Math.max(2 * IN, 0.25 * reference));
  });

  it('counts under 1 in over a quiet 72 h of 1 in flicker (Butte, Dec 6–9)', () => {
    const fromS = utc('2026-12-06T08:00Z');
    const toS = fromS + 72 * HOUR_S;
    const window = hoursOf('380:CO:SNTL').filter((h) => h.t > fromS && h.t <= toS);
    expect(new Set(window.map((h) => h.depthCm)).size).toBeGreaterThan(1);

    expect(depthGainCm(hoursOf('380:CO:SNTL'), fromS, toS)).toBeLessThan(1 * IN);
  });

  it('ignores a one-hour dropout and keeps the real 1 in rise after it (Butte, Dec 15 22:00 local)', () => {
    const dipS = utc('2026-12-16T06:00Z');
    const fromS = utc('2026-12-15T20:00Z');
    const toS = fromS + 24 * HOUR_S;
    const hours = hoursOf('380:CO:SNTL');
    expect(hours.filter((h) => h.t >= dipS - HOUR_S && h.t <= dipS + HOUR_S).map((h) => h.depthCm! / IN)).toEqual([
      expect.closeTo(16, 1),
      expect.closeTo(14, 1),
      expect.closeTo(17, 1),
    ]);

    const gain = depthGainCm(hours, fromS, toS)!;
    expect(gain).toBeCloseTo(1 * IN, 0);
    expect(gain).toBe(depthGainCm(hours.filter((h) => h.t !== dipS), fromS, toS));
  });

  it('is null when under 80% of the window has a depth (20 of 24 h counts, 19 does not)', () => {
    const fromS = storm.toS - 24 * HOUR_S;
    expect(depthGainCm(thinned('874:CO:SNTL', fromS, storm.toS, (i) => i <= 4).hours, fromS, storm.toS)).not.toBeNull();
    expect(depthGainCm(thinned('874:CO:SNTL', fromS, storm.toS, (i) => i <= 5).hours, fromS, storm.toS)).toBeNull();
  });
});

describe('estimateNewSnow source priority', () => {
  const now = storm.toS;
  const wolf = storm.resorts['wolf-creek'].map((l) => series(l.triplet, l.weight));

  it('uses a fresh resort report for 24 h only', () => {
    const reportedAt = new Date((now - 6 * HOUR_S) * 1000);
    const e = estimateNewSnow(input(now, { report: { reportedAt, new24hCm: 30 }, stations: wolf }));

    expect(e['24h']).toEqual({ source: 'report', cm: 30, reportedAt });
    expect(sourceLabel(e['24h'], new Date(now * 1000))).toBe('Resort report (6 h old)');
    expect(e['72h'].source).toBe('snotel');
    expect(e['7d'].source).toBe('snotel');
  });

  it('ignores a 19 h old report and one with no 24 h amount', () => {
    const old = { reportedAt: new Date((now - 19 * HOUR_S) * 1000), new24hCm: 30 };
    const blank = { reportedAt: new Date((now - 1 * HOUR_S) * 1000), new24hCm: null };
    expect(estimateNewSnow(input(now, { report: old, stations: wolf }))['24h'].source).toBe('snotel');
    expect(estimateNewSnow(input(now, { report: blank, stations: wolf }))['24h'].source).toBe('snotel');
  });

  it('drops a station with poor coverage and renormalizes the others', () => {
    const fromS = now - 24 * HOUR_S;
    const poor = { ...thinned('840:CO:SNTL', fromS, now, (i) => i % 2 === 0), weight: 0.3 };
    const good = series('874:CO:SNTL', 0.7);

    const e = estimateNewSnow(input(now, { stations: [good, poor] }))['24h'];

    expect(e).toEqual(estimateNewSnow(input(now, { stations: [series('874:CO:SNTL', 1)] }))['24h']);
    expect(e).toMatchObject({ source: 'snotel', stations: 1 });
    expect(sourceLabel(e)).toBe('SNOTEL, 1 station');
  });

  it('falls back to the blend archive, counting only hours in the window', () => {
    const fromS = now - 24 * HOUR_S;
    const poor = thinned('874:CO:SNTL', now - 168 * HOUR_S, now, () => true);
    const archive: ArchiveHour[] = [
      { validTime: now - 168 * HOUR_S, snowCm: 50 },
      { validTime: fromS, snowCm: 40 },
      { validTime: fromS + HOUR_S, snowCm: 1 },
      { validTime: now - 2 * HOUR_S, snowCm: 2 },
      { validTime: now - HOUR_S, snowCm: 3 },
      { validTime: now, snowCm: 4 },
      { validTime: now + HOUR_S, snowCm: 60 },
    ];

    const e = estimateNewSnow(input(now + 37 * 60, { stations: [poor], archive }));

    expect(e['24h']).toEqual({ source: 'blend', cm: 10, hours: 4, of: 24 });
    expect(e['7d']).toEqual({ source: 'blend', cm: 50, hours: 5, of: 168 });
    expect(sourceLabel(e['7d'])).toBe('Forecast archive, 5 of 168 h');
  });

  it('reports none with no source at all', () => {
    const e = estimateNewSnow(input(now));
    expect(e).toEqual({ '24h': { source: 'none', cm: null }, '72h': { source: 'none', cm: null }, '7d': { source: 'none', cm: null } });
    expect(sourceLabel(e['72h'])).toBe('No data');
  });

  it('labels SNOTEL with its station count', () => {
    expect(sourceLabel(estimateNewSnow(input(now, { stations: wolf }))['72h'])).toBe('SNOTEL, 3 stations');
  });
});
