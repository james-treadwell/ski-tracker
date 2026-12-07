import { describe, expect, it, vi } from 'vitest';

vi.mock('../db/client', () => ({ db: {} }));
const { biasRatios, bothNearZero, clampBiasRatio, skillRows, startingWeight } = await import('./skill');
type ScoredDay = import('./score').ScoredDay;

const pair = (over: Partial<ScoredDay>): ScoredDay => {
  const p = {
    resortId: 1,
    model: 'gfs',
    initDate: '2026-12-02',
    validDate: '2026-12-04',
    leadDays: 2,
    leadBucket: 'd2-3' as const,
    forecastMm: 8,
    observedMm: 10,
    stations: 3,
    ...over,
  };
  return { ...p, errorMm: p.forecastMm - p.observedMm };
};

describe('skillRows', () => {
  it('computes mae, bias and n per resort, model and lead bucket', () => {
    const rows = skillRows([
      pair({ forecastMm: 8, observedMm: 10 }), // −2
      pair({ validDate: '2026-12-05', forecastMm: 9, observedMm: 5 }), // +4
      pair({ model: 'ecmwf', forecastMm: 10 }),
      pair({ leadBucket: 'd1' }),
      pair({ resortId: 2 }),
    ]);
    expect(rows).toHaveLength(4);
    expect(rows.find((r) => r.resortId === 1 && r.model === 'gfs' && r.leadBucket === 'd2-3')).toEqual({
      resortId: 1,
      model: 'gfs',
      leadBucket: 'd2-3',
      maeMm: 3,
      biasMm: 1,
      n: 2,
    });
  });

  it('is empty for no input', () => {
    expect(skillRows([])).toEqual([]);
  });
});

describe('bothNearZero', () => {
  it('is true only when both sides are dry', () => {
    expect(bothNearZero({ forecastMm: 0.5, observedMm: 0 })).toBe(true);
    expect(bothNearZero({ forecastMm: 0.5, observedMm: 5 })).toBe(false);
    expect(bothNearZero({ forecastMm: 5, observedMm: 0 })).toBe(false);
  });
});

describe('clampBiasRatio', () => {
  it('clamps to 0.7–1.5', () => {
    expect(clampBiasRatio(0.2)).toBe(0.7);
    expect(clampBiasRatio(1.1)).toBe(1.1);
    expect(clampBiasRatio(4)).toBe(1.5);
  });
});

describe('startingWeight', () => {
  it('reads the blend weights and is 0 for models the blend skips', () => {
    expect(startingWeight('hrrr', 'd1')).toBe(3);
    expect(startingWeight('hrrr', 'd4-7')).toBe(0);
    expect(startingWeight('nws', 'd1')).toBe(0);
  });
});

describe('biasRatios', () => {
  const equal = () => 1;

  it('is total observed over total blended, blending models per init date and day', () => {
    const ratios = biasRatios(
      [
        // Day 1: blend (8 + 12) / 2 = 10, observed 12.
        pair({ forecastMm: 8, observedMm: 12 }),
        pair({ model: 'ecmwf', forecastMm: 12, observedMm: 12 }),
        // Day 2: blend 10, observed 10.
        pair({ validDate: '2026-12-05', forecastMm: 10, observedMm: 10 }),
      ],
      equal,
    );
    expect(ratios.get(1)).toBeCloseTo(22 / 20);
  });

  it('counts the observation once per blended forecast, not once per model', () => {
    const ratios = biasRatios([pair({ forecastMm: 10, observedMm: 10 }), pair({ model: 'ecmwf', forecastMm: 10, observedMm: 10 })], equal);
    expect(ratios.get(1)).toBe(1);
  });

  it('weights models as the blend does', () => {
    // hrrr 3 : gfs 1 at d1 → blend (3 × 4 + 1 × 12) / 4 = 6, observed 6.
    const ratios = biasRatios([
      pair({ model: 'hrrr', leadBucket: 'd1', forecastMm: 4, observedMm: 6 }),
      pair({ model: 'gfs', leadBucket: 'd1', forecastMm: 12, observedMm: 6 }),
      pair({ model: 'nws', leadBucket: 'd1', forecastMm: 100, observedMm: 6 }),
    ]);
    expect(ratios.get(1)).toBe(1);
  });

  it('clamps, and leaves out resorts the blend called dry', () => {
    const ratios = biasRatios(
      [pair({ forecastMm: 2, observedMm: 20 }), pair({ resortId: 2, forecastMm: 20, observedMm: 2 }), pair({ resortId: 3, forecastMm: 0, observedMm: 5 })],
      equal,
    );
    expect(ratios.get(1)).toBe(1.5);
    expect(ratios.get(2)).toBe(0.7);
    expect(ratios.has(3)).toBe(false);
  });
});
