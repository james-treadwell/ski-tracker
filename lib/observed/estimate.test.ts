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
/** Whole-inch depths for hours in [fromS, toS]. */
const depthsIn = (hours: DepthReading[], fromS: number, toS: number) =>
  hours.filter((h) => h.t >= fromS && h.t <= toS).map((h) => Math.round(h.depthCm! / IN));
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
    const hours = hoursOf('380:CO:SNTL');
    expect(depthsIn(hours, dipS - HOUR_S, dipS + HOUR_S)).toEqual([16, 14, 17]);

    const gain = depthGainCm(hours, fromS, fromS + 24 * HOUR_S)!;
    expect(gain).toBeCloseTo(1 * IN, 0);
    expect(gain).toBe(depthGainCm(hours.filter((h) => h.t !== dipS), fromS, fromS + 24 * HOUR_S));
  });

  it('ignores a one-hour 1 in blip after a steady day (Eldora, Dec 5 20:00 local)', () => {
    const blipS = utc('2026-12-06T04:00Z');
    const fromS = utc('2026-12-05T12:00Z');
    const hours = hoursOf('564:CO:SNTL');
    expect(depthsIn(hours, blipS - HOUR_S, blipS + HOUR_S)).toEqual([6, 7, 6]);

    expect(depthGainCm(hours, fromS, fromS + 24 * HOUR_S)).toBe(0);
  });

  it('counts a rise in the newest hour once the next reading confirms it (Wolf Creek, Dec 22 03:00 local)', () => {
    const riseS = utc('2026-12-22T11:00Z');
    const fromS = riseS - 24 * HOUR_S;
    const hours = hoursOf('874:CO:SNTL');
    expect(depthsIn(hours, riseS - HOUR_S, riseS + HOUR_S)).toEqual([41, 42, 44]);
    const upTo = (t: number) => hours.filter((h) => h.t <= t);

    const before = depthGainCm(upTo(riseS - HOUR_S), fromS, riseS)!;
    expect(depthGainCm(upTo(riseS), fromS, riseS)).toBe(before);
    expect(depthGainCm(upTo(riseS + HOUR_S), fromS, riseS)! - before).toBeCloseTo(1 * IN, 0);
  });

  it('counts nothing for a sensor step over 6 in (Butte quiet window, 20 in step added)', () => {
    const fromS = utc('2026-12-06T08:00Z');
    const toS = fromS + 72 * HOUR_S;
    const stepS = fromS + 36 * HOUR_S;
    const stepped = hoursOf('380:CO:SNTL').map((h) => (h.t >= stepS && h.depthCm !== null ? { ...h, depthCm: h.depthCm + 20 * IN } : h));

    expect(depthGainCm(stepped, fromS, toS)).toBeLessThan(1 * IN);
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
    const fromS = now - 72 * HOUR_S;
    const poor = { ...thinned('840:CO:SNTL', fromS, now, (i) => i % 2 === 0), weight: 0.3 };
    const good = series('874:CO:SNTL', 0.7);
    const goodGain = depthGainCm(good.hours, fromS, now)!;
    expect(goodGain).toBeGreaterThan(5 * IN);

    const e = estimateNewSnow(input(now, { stations: [good, poor] }))['72h'];

    expect(e).toEqual({ source: 'snotel', cm: expect.closeTo(goodGain, 9), stations: 1, asOf: now });
    expect(sourceLabel(e)).toBe('SNOTEL, 1 station');
  });

  it("dates SNOTEL by the newest depth reading in the window, not the clock or later readings", () => {
    const lateNow = now + 40 * 60;
    const missingLastTwo = (triplet: string): StationSeries =>
      thinned(triplet, now - 2 * HOUR_S, now, () => true);

    const e = estimateNewSnow(input(lateNow, { stations: [missingLastTwo('874:CO:SNTL'), missingLastTwo('840:CO:SNTL')] }));

    expect(e['72h']).toMatchObject({ source: 'snotel', asOf: now - 2 * HOUR_S });
  });

  describe('blend archive fallback', () => {
    const noStations = { stations: [] };
    /** One row per hour for hours (now - n h, now], snowing 1 cm an hour, plus rows just outside the window. */
    const archiveOf = (n: number, skip: (i: number) => boolean = () => false): ArchiveHour[] => [
      { validTime: now - 24 * HOUR_S, snowCm: 40 },
      ...Array.from({ length: n }, (_, i) => ({ validTime: now - i * HOUR_S, snowCm: 1 })).filter((_, i) => !skip(i)),
      { validTime: now + HOUR_S, snowCm: 60 },
    ];

    it('sums only the hours in the window once they cover 90% of it (22 of 24 h)', () => {
      const archive = archiveOf(24, (i) => i === 5 || i === 9);

      const e = estimateNewSnow(input(now + 37 * 60, { ...noStations, archive }))['24h'];

      expect(e).toEqual({ source: 'blend', cm: 22, hours: 22, of: 24, asOf: now });
      expect(sourceLabel(e)).toBe('Forecast archive, 22 of 24 h');
    });

    it('dates the blend by the newest archive hour in the window', () => {
      const archive = archiveOf(24).filter((a) => a.validTime !== now && a.validTime !== now + HOUR_S);

      expect(estimateNewSnow(input(now, { ...noStations, archive }))['24h']).toMatchObject({ source: 'blend', asOf: now - HOUR_S });
    });

    it('says the model history is partial under 90% (21 of 24 h), and never sums it', () => {
      const archive = archiveOf(24, (i) => i < 3);

      const e = estimateNewSnow(input(now, { ...noStations, archive }));

      expect(e['24h']).toEqual({ source: 'none', cm: null, reason: 'model-partial', hours: 21, of: 24 });
      expect(e['7d']).toEqual({ source: 'none', cm: null, reason: 'model-partial', hours: 22, of: 168 });
      expect(sourceLabel(e['7d'])).toBe('No data (forecast archive 22 of 168 h)');
    });

    it('still uses a full archive when the linked stations have gaps', () => {
      const gappy = thinned('874:CO:SNTL', now - 168 * HOUR_S, now, () => true);

      expect(estimateNewSnow(input(now, { stations: [gappy], archive: archiveOf(24) }))['24h']).toMatchObject({ source: 'blend', cm: 24 });
    });
  });

  it('blames SNOTEL gaps before a partial archive when stations are linked', () => {
    const gappy = thinned('874:CO:SNTL', now - 168 * HOUR_S, now, () => true);
    const archive: ArchiveHour[] = [{ validTime: now, snowCm: 3 }];

    const e = estimateNewSnow(input(now, { stations: [gappy], archive }));

    expect(e['72h']).toEqual({ source: 'none', cm: null, reason: 'snotel-gaps' });
    expect(sourceLabel(e['72h'])).toBe('No data (SNOTEL gaps)');
  });

  it('reports no source with no station and no archive', () => {
    const e = estimateNewSnow(input(now));
    const none = { source: 'none', cm: null, reason: 'no-source' };
    expect(e).toEqual({ '24h': none, '72h': none, '7d': none });
    expect(sourceLabel(e['72h'])).toBe('No data');
  });

  it('labels SNOTEL with its station count', () => {
    expect(sourceLabel(estimateNewSnow(input(now, { stations: wolf }))['72h'])).toBe('SNOTEL, 3 stations');
  });
});
