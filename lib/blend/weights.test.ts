import { describe, expect, it } from 'vitest';
import type { ForecastModel } from '../sources/openMeteo';
import { type LeadBucket, SHRINKAGE_N, STARTING_WEIGHTS, skillWeights, skillWeightsByBucket, skillWeightsFor } from './weights';

const priorFor = (bucket: LeadBucket) =>
  Object.fromEntries((Object.keys(STARTING_WEIGHTS) as ForecastModel[]).map((m) => [m, STARTING_WEIGHTS[m][bucket]]));
const sum = (w: Partial<Record<string, number>>) => Object.values(w).reduce((a: number, x) => a + (x ?? 0), 0);

describe('skillWeights', () => {
  it('with n = 0 the weights equal the priors exactly', () => {
    for (const bucket of ['d1', 'd2-3', 'd4-7', 'd8-10'] as const) {
      const prior = priorFor(bucket);
      const skill = Object.fromEntries(Object.keys(prior).map((m, i) => [m, { maeMm: 1 + i * 2.7, n: 0 }]));
      expect(skillWeights(prior, skill)).toEqual(prior);
      expect(skillWeights(prior, {})).toEqual(prior);
    }
  });

  it('moves n / (n + 15) of the way toward prior / (mae + 1), normalized', () => {
    const prior = { gfs: 1, ecmwf: 1 };
    // Skill-only: 1/(1+1) = 0.5 and 1/(3+1) = 0.25 → normalized to the prior total of 2: 4/3 and 2/3.
    const n = SHRINKAGE_N; // halfway
    const w = skillWeights(prior, { gfs: { maeMm: 1, n }, ecmwf: { maeMm: 3, n } });
    expect(w.gfs).toBeCloseTo((1 + 4 / 3) / 2);
    expect(w.ecmwf).toBeCloseTo((1 + 2 / 3) / 2);
    expect(sum(w)).toBeCloseTo(2);
  });

  it('approaches the skill weights as n grows', () => {
    const w = skillWeights({ gfs: 1, ecmwf: 1 }, { gfs: { maeMm: 1, n: 1e6 }, ecmwf: { maeMm: 3, n: 1e6 } });
    expect(w.gfs).toBeCloseTo(4 / 3, 4);
  });

  it('keeps zero priors at zero and the total at the prior total', () => {
    const prior = priorFor('d4-7'); // hrrr is 0 here
    const skill = { hrrr: { maeMm: 0, n: 30 }, gfs: { maeMm: 0.5, n: 30 }, ecmwf: { maeMm: 4, n: 30 } };
    const w = skillWeights(prior, skill);
    expect(w.hrrr).toBe(0);
    expect(sum(w)).toBeCloseTo(sum(prior));
    expect(w.gfs! / w.ecmwf!).toBeGreaterThan(prior.gfs / prior.ecmwf);
  });

  it('treats a model without skill as average, so it only moves through renormalization', () => {
    const prior = { gfs: 1, ecmwf: 1, icon: 1 };
    // icon has no skill row, so it gets the others' mean MAE (2): with every MAE equal, nothing moves.
    const w = skillWeights(prior, { gfs: { maeMm: 2, n: 30 }, ecmwf: { maeMm: 2, n: 30 } });
    expect(w.icon).toBeCloseTo(1);
  });
});

describe('skillWeightsFor', () => {
  it('uses the starting weights with no skill rows', () => {
    const f = skillWeightsFor([]);
    expect(f('hrrr', 10)).toBe(STARTING_WEIGHTS.hrrr.d1);
    expect(f('nbm', 100)).toBe(STARTING_WEIGHTS.nbm['d4-7']);
    expect(f('gfs', 250)).toBe(0);
  });

  it("applies a bucket's skill only to that bucket", () => {
    const rows = [
      { model: 'gfs', leadBucket: 'd1' as const, maeMm: 0, n: 100 },
      { model: 'ecmwf', leadBucket: 'd1' as const, maeMm: 10, n: 100 },
    ];
    const by = skillWeightsByBucket(rows);
    expect(by.d1.gfs! / by.d1.ecmwf!).toBeGreaterThan(STARTING_WEIGHTS.gfs.d1 / STARTING_WEIGHTS.ecmwf.d1);
    expect(by['d2-3']).toEqual(priorFor('d2-3'));
    expect(skillWeightsFor(rows)('gfs', 5)).toBe(by.d1.gfs);
  });
});
