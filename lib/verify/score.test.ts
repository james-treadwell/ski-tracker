import { describe, expect, it, vi } from 'vitest';

vi.mock('../db/client', () => ({ db: {} }));
const { bucketForDay, observedDays, pickPoint, scoreDays, NEAR_ZERO_MM } = await import('./score');
type StationDay = import('./score').StationDay;
type DailyForecast = import('./score').DailyForecast;

const day = (over: Partial<StationDay>): StationDay => ({
  resortId: 1,
  triplet: 'A',
  weight: 0.5,
  date: '2026-12-04',
  precipMm: 10,
  tmaxC: -3,
  ...over,
});

const fc = (over: Partial<DailyForecast>): DailyForecast => ({
  resortId: 1,
  model: 'gfs',
  initDate: '2026-12-02',
  validDate: '2026-12-04',
  forecastDay: 2,
  sweMm: 8,
  ...over,
});

describe('observedDays', () => {
  it('takes the weighted mean over stations', () => {
    const [o] = observedDays([day({ triplet: 'A', weight: 0.75, precipMm: 8 }), day({ triplet: 'B', weight: 0.25, precipMm: 4 })]);
    expect(o).toEqual({ resortId: 1, date: '2026-12-04', precipMm: 7, stations: 2 });
  });

  it('drops warm stations and renormalizes over the rest', () => {
    const [o] = observedDays([day({ triplet: 'A', precipMm: 10 }), day({ triplet: 'B', precipMm: 0, tmaxC: 4 })]);
    expect(o).toMatchObject({ precipMm: 10, stations: 1 });
  });

  it('keeps a station exactly at the threshold', () => {
    expect(observedDays([day({ tmaxC: 2 })])).toHaveLength(1);
    expect(observedDays([day({ tmaxC: 2.1 })])).toHaveLength(0);
  });

  it('skips stations without precip or max temperature', () => {
    expect(observedDays([day({ precipMm: null }), day({ triplet: 'B', tmaxC: null })])).toEqual([]);
  });

  it('keeps resorts and days apart', () => {
    const out = observedDays([day({}), day({ resortId: 2 }), day({ date: '2026-12-05' })]);
    expect(out).toHaveLength(3);
  });
});

describe('pickPoint', () => {
  const points = [
    { id: 1, elevM: 2900 },
    { id: 2, elevM: 3200 },
    { id: 3, elevM: 3600 },
  ];

  it('picks the point closest to the weighted station elevation', () => {
    // Weighted mean: 0.8 × 3400 + 0.2 × 2600 = 3240.
    expect(pickPoint(points, [{ elevM: 3400, weight: 0.8 }, { elevM: 2600, weight: 0.2 }])?.id).toBe(2);
  });

  it('returns null with no points or no stations', () => {
    expect(pickPoint([], [{ elevM: 3000, weight: 1 }])).toBeNull();
    expect(pickPoint(points, [])).toBeNull();
  });
});

describe('bucketForDay', () => {
  it('maps forecast days to model_skill buckets', () => {
    expect([0, 1, 2, 3, 4, 7, 8, 10, 11].map(bucketForDay)).toEqual([null, 'd1', 'd2-3', 'd2-3', 'd4-7', 'd4-7', 'd8-10', 'd8-10', null]);
  });
});

describe('scoreDays', () => {
  const observed = [{ resortId: 1, date: '2026-12-04', precipMm: 10, stations: 3 }];

  it('errors are forecast minus observed, lead is valid date minus init date', () => {
    expect(scoreDays([fc({ sweMm: 7.5 })], observed)).toEqual([
      {
        resortId: 1,
        model: 'gfs',
        initDate: '2026-12-02',
        validDate: '2026-12-04',
        leadDays: 2,
        leadBucket: 'd2-3',
        forecastMm: 7.5,
        observedMm: 10,
        errorMm: -2.5,
        stations: 3,
      },
    ]);
  });

  it('counts leads across a month boundary', () => {
    const obs = [{ resortId: 1, date: '2026-12-01', precipMm: 5, stations: 1 }];
    expect(scoreDays([fc({ initDate: '2026-11-29', validDate: '2026-12-01' })], obs)[0].leadDays).toBe(2);
  });

  it('skips days where both sides are near zero, but keeps a dry forecast on a snowy day and vice versa', () => {
    const dry = [{ resortId: 1, date: '2026-12-04', precipMm: 0.5, stations: 2 }];
    expect(scoreDays([fc({ sweMm: 0.2 })], dry)).toEqual([]);
    expect(scoreDays([fc({ sweMm: 6 })], dry)[0].errorMm).toBeCloseTo(5.5);
    expect(scoreDays([fc({ sweMm: 0 })], observed)[0].errorMm).toBe(-10);
    expect(scoreDays([fc({ sweMm: NEAR_ZERO_MM })], dry)).toHaveLength(1);
  });

  it('skips forecasts without SWE, without a cold-day observation, or with a negative lead', () => {
    expect(scoreDays([fc({ sweMm: null })], observed)).toEqual([]);
    expect(scoreDays([fc({ validDate: '2026-12-05' })], observed)).toEqual([]);
    expect(scoreDays([fc({ resortId: 2 })], observed)).toEqual([]);
    expect(scoreDays([fc({ initDate: '2026-12-05' })], observed)).toEqual([]);
  });

  it('buckets by forecast day, not by valid date − init date, and drops days past 10', () => {
    // A 00Z run's first day: valid date = init date, forecast day 1.
    expect(scoreDays([fc({ initDate: '2026-12-04', forecastDay: 1 })], observed)[0]).toMatchObject({ leadDays: 0, leadBucket: 'd1' });
    expect(scoreDays([fc({ initDate: '2026-11-23', forecastDay: 11 })], observed)).toEqual([]);
  });

  it('scores each init date separately', () => {
    const out = scoreDays([fc({ initDate: '2026-12-01' }), fc({ initDate: '2026-12-03' })], observed);
    expect(out.map((s) => s.leadDays)).toEqual([3, 1]);
  });
});
