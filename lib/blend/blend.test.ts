import { describe, expect, it } from 'vitest';
import { aggregate } from './aggregate';
import { blendSwe, MIN_ENSEMBLE_P50_MM, snowPercentiles } from './blend';
import { snowFraction } from './phase';
import { kucheraSlr } from './slr';
import { leadBucket, STARTING_WEIGHTS, weightsFor } from './weights';

describe('snowFraction: clamp((z − (z_snow − 150)) / 300, 0, 1)', () => {
  it('is linear across the 300 m band centred on the snow level', () => {
    expect(snowFraction(2850, 3000)).toBe(0); // 150 m below → all rain
    expect(snowFraction(2925, 3000)).toBe(0.25);
    expect(snowFraction(3000, 3000)).toBe(0.5); // at the snow level
    expect(snowFraction(3150, 3000)).toBe(1); // 150 m above → all snow
  });

  it('clamps outside the band', () => {
    expect(snowFraction(2000, 3000)).toBe(0);
    expect(snowFraction(3600, 3000)).toBe(1);
  });
});

describe('kucheraSlr', () => {
  it('follows 12 + 2(−2 − T) above −2 °C', () => {
    expect(kucheraSlr(-1)).toBe(10);
    expect(kucheraSlr(0)).toBe(8);
    expect(kucheraSlr(2)).toBe(4);
  });

  it('follows 12 + (−2 − T) at or below −2 °C', () => {
    expect(kucheraSlr(-2)).toBe(12);
    expect(kucheraSlr(-10)).toBe(20);
    expect(kucheraSlr(-20)).toBe(30);
  });

  it('is continuous at −2 °C and floored at 0', () => {
    expect(kucheraSlr(-2.0001)).toBeCloseTo(12, 3);
    expect(kucheraSlr(-1.9999)).toBeCloseTo(12, 3);
    expect(kucheraSlr(4)).toBe(0);
    expect(kucheraSlr(10)).toBe(0);
  });
});

describe('weightsFor', () => {
  it('maps lead hours to buckets', () => {
    expect(leadBucket(0)).toBe('d1');
    expect(leadBucket(23.9)).toBe('d1');
    expect(leadBucket(24)).toBe('d2-3');
    expect(leadBucket(71)).toBe('d2-3');
    expect(leadBucket(72)).toBe('d4-7');
    expect(leadBucket(167)).toBe('d4-7');
    expect(leadBucket(168)).toBe('d8-10');
    expect(leadBucket(239)).toBe('d8-10');
    expect(leadBucket(240)).toBeNull();
    expect(leadBucket(-1)).toBeNull();
    expect(leadBucket(Number.NaN)).toBeNull();
  });

  it('reads the starting table and is 0 beyond 10 days', () => {
    expect(weightsFor('ecmwf', 30)).toBe(STARTING_WEIGHTS.ecmwf['d2-3']);
    expect(weightsFor('hrrr', 100)).toBe(STARTING_WEIGHTS.hrrr['d4-7']);
    expect(weightsFor('gfs', 300)).toBe(0);
  });

  it('has a non-negative weight for every model and bucket, and at least one model per bucket', () => {
    for (const bucket of ['d1', 'd2-3', 'd4-7', 'd8-10'] as const) {
      const ws = Object.values(STARTING_WEIGHTS).map((w) => w[bucket]);
      expect(ws.every((w) => w >= 0)).toBe(true);
      expect(ws.some((w) => w > 0)).toBe(true);
    }
  });
});

describe('blendSwe: Σ w·f·QPF / Σ w', () => {
  it('weights each model and its snow fraction', () => {
    const swe = blendSwe(
      [
        { model: 'ecmwf', qpfMm: 10, snowFraction: 1 },
        { model: 'gfs', qpfMm: 4, snowFraction: 0.5 },
      ],
      { ecmwf: 3, gfs: 1 },
    );
    expect(swe).toBe((3 * 1 * 10 + 1 * 0.5 * 4) / 4); // 8
  });

  it('drops models with no weight from numerator and denominator', () => {
    const members = [
      { model: 'ecmwf' as const, qpfMm: 10, snowFraction: 1 },
      { model: 'hrrr' as const, qpfMm: 0, snowFraction: 1 }, // past HRRR's range: weight 0
    ];
    expect(blendSwe(members, { ecmwf: 2, hrrr: 0 })).toBe(10);
    expect(blendSwe(members, { ecmwf: 2 })).toBe(10);
  });

  it('skips non-finite inputs and returns null when nothing is left', () => {
    expect(blendSwe([{ model: 'gfs', qpfMm: Number.NaN, snowFraction: 1 }], { gfs: 1 })).toBeNull();
    expect(blendSwe([], { gfs: 1 })).toBeNull();
  });
});

describe('snowPercentiles', () => {
  it('P50 = SWE × SLR × b (mm → cm) and P10/P90 scale by the ensemble ratios', () => {
    const r = snowPercentiles(10, 12, 1.1, { p10: 4, p50: 8, p90: 16 });
    expect(r.spread).toBe('ratio');
    expect(r.p50Cm).toBeCloseTo(13.2, 10); // 10 mm × 12 × 1.1 = 132 mm
    expect(r.p10Cm).toBeCloseTo(6.6, 10); // × 4/8
    expect(r.p90Cm).toBeCloseTo(26.4, 10); // × 16/8
  });

  it('adds the ensemble spread when its median is too dry to divide by', () => {
    const r = snowPercentiles(5, 10, 1, { p10: 0, p50: MIN_ENSEMBLE_P50_MM / 2, p90: 6 });
    expect(r.spread).toBe('additive');
    expect(r.p50Cm).toBe(5);
    expect(r.p10Cm).toBeCloseTo(5 - (0.125 * 10) / 10, 10);
    expect(r.p90Cm).toBeCloseTo(5 + ((6 - 0.125) * 10) / 10, 10);
  });

  it('keeps P10 ≤ P50 ≤ P90 and P10 ≥ 0', () => {
    for (const ens of [{ p10: 0, p50: 0, p90: 0 }, { p10: 0, p50: 1, p90: 3 }, { p10: 2, p50: 2, p90: 2 }]) {
      const r = snowPercentiles(3, 12, 1, ens);
      expect(r.p10Cm).toBeGreaterThanOrEqual(0);
      expect(r.p10Cm).toBeLessThanOrEqual(r.p50Cm);
      expect(r.p50Cm).toBeLessThanOrEqual(r.p90Cm);
    }
  });

  it('collapses to P50 without an ensemble', () => {
    expect(snowPercentiles(2, 10)).toEqual({ p10Cm: 2, p50Cm: 2, p90Cm: 2, spread: 'none' });
  });
});

describe('aggregate', () => {
  it('sums consecutive windows and drops a short trailing window', () => {
    const hourly = Array.from({ length: 50 }, (_, i) => i % 2); // 0,1,0,1,…
    expect(aggregate(hourly, 24)).toEqual([12, 12]); // hours 48–49 dropped
    expect(aggregate(hourly, 1)).toEqual(hourly);
    expect(aggregate([1, 2, 3], 5)).toEqual([]);
  });

  it('rejects non-integer or non-positive windows', () => {
    expect(() => aggregate([1], 0)).toThrow();
    expect(() => aggregate([1], 1.5)).toThrow();
  });
});

// ---------------------------------------------------------------------------
// Storm scenarios: the functions chained the way the blend will use them, with every expected value
// worked out by hand in the comments.
// ---------------------------------------------------------------------------

const BASE_M = 2000;
const MID_M = 2400;
const SUMMIT_M = 2800;

describe('scenario: warm storm, snow level between base and summit', () => {
  // Snow level 2,400 m → transition band 2,250–2,550 m.
  //   base   2,000 m: (2000 − 2250) / 300 = −0.83 → 0   (all rain)
  //   mid    2,400 m: (2400 − 2250) / 300 =  0.5        (half snow)
  //   summit 2,800 m: (2800 − 2250) / 300 =  1.83 → 1   (all snow)
  const snowLevel = 2400;

  it('splits phase by elevation', () => {
    expect(snowFraction(BASE_M, snowLevel)).toBe(0);
    expect(snowFraction(MID_M, snowLevel)).toBe(0.5);
    expect(snowFraction(SUMMIT_M, snowLevel)).toBe(1);
  });

  // ECMWF 20 mm (w 2), GFS 12 mm (w 1), same snow level for both.
  const weights = { ecmwf: 2, gfs: 1 };
  const at = (elevM: number) =>
    blendSwe(
      [
        { model: 'ecmwf', qpfMm: 20, snowFraction: snowFraction(elevM, snowLevel) },
        { model: 'gfs', qpfMm: 12, snowFraction: snowFraction(elevM, snowLevel) },
      ],
      weights,
    )!;

  it('gives no snow at the base, half at mid, all at the summit', () => {
    expect(at(BASE_M)).toBe(0);
    expect(at(MID_M)).toBeCloseTo((2 * 0.5 * 20 + 1 * 0.5 * 12) / 3, 10); // 26/3 = 8.667 mm
    expect(at(SUMMIT_M)).toBeCloseTo((2 * 20 + 1 * 12) / 3, 10); // 52/3 = 17.333 mm
  });

  it('turns warm SWE into dense snow: T_max 0 °C → SLR 8', () => {
    const slr = kucheraSlr(0);
    expect(slr).toBe(8);
    expect(snowPercentiles(at(SUMMIT_M), slr).p50Cm).toBeCloseTo((52 / 3) * 8 / 10, 10); // 13.87 cm
    expect(snowPercentiles(at(MID_M), slr).p50Cm).toBeCloseTo((26 / 3) * 8 / 10, 10); // 6.93 cm
    expect(snowPercentiles(at(BASE_M), slr).p50Cm).toBe(0);
  });

  it('uses each model its own snow level', () => {
    // GFS is warmer: snow level 2,600 m → band 2,450–2,750 m, so GFS is all rain at mid.
    //   mid: ECMWF f 0.5, GFS f clamp((2400 − 2450)/300) = 0 → (2·0.5·20 + 1·0·12) / 3 = 20/3
    //   summit: GFS f clamp((2800 − 2450)/300 = 1.17) = 1 → unchanged 52/3
    const mixed = (elevM: number) =>
      blendSwe(
        [
          { model: 'ecmwf', qpfMm: 20, snowFraction: snowFraction(elevM, 2400) },
          { model: 'gfs', qpfMm: 12, snowFraction: snowFraction(elevM, 2600) },
        ],
        weights,
      );
    expect(mixed(MID_M)).toBeCloseTo(20 / 3, 10);
    expect(mixed(SUMMIT_M)).toBeCloseTo(52 / 3, 10);
  });
});

describe('scenario: cold, low-density storm', () => {
  // Snow level 1,500 m: every band is all snow. Column max −10 °C → SLR 12 + (−2 − (−10)) = 20.
  // ECMWF 10 mm (w 2), GFS 10 mm (w 1), NBM 7 mm (w 1) → SWE (20 + 10 + 7) / 4 = 9.25 mm.
  const members = [
    { model: 'ecmwf' as const, qpfMm: 10, snowFraction: snowFraction(BASE_M, 1500) },
    { model: 'gfs' as const, qpfMm: 10, snowFraction: snowFraction(BASE_M, 1500) },
    { model: 'nbm' as const, qpfMm: 7, snowFraction: snowFraction(BASE_M, 1500) },
  ];
  const swe = blendSwe(members, { ecmwf: 2, gfs: 1, nbm: 1 })!;

  it('is all snow even at the base', () => {
    expect(members.every((m) => m.snowFraction === 1)).toBe(true);
    expect(swe).toBe(9.25);
  });

  it('makes 20:1 powder: 9.25 mm SWE → 18.5 cm', () => {
    expect(kucheraSlr(-10)).toBe(20);
    expect(snowPercentiles(swe, kucheraSlr(-10)).p50Cm).toBeCloseTo(18.5, 10);
  });

  it('gives 2.5× the depth of the same water at 0 °C (20:1 vs 8:1)', () => {
    const cold = snowPercentiles(swe, kucheraSlr(-10)).p50Cm;
    const warm = snowPercentiles(swe, kucheraSlr(0)).p50Cm;
    expect(warm).toBeCloseTo(7.4, 10); // 9.25 × 8 / 10
    expect(cold / warm).toBeCloseTo(2.5, 10);
  });

  it('applies the resort bias ratio: b 0.9 → 18.5 × 0.9 = 16.65 cm', () => {
    expect(snowPercentiles(swe, 20, 0.9).p50Cm).toBeCloseTo(16.65, 10);
  });
});

describe('scenario: a model is missing, weights renormalize', () => {
  // Day-1 weights HRRR 3, NBM 2, ECMWF 2. NBM 10 mm, ECMWF 6 mm, all snow.
  const weights = { hrrr: 3, nbm: 2, ecmwf: 2 };
  const present = [
    { model: 'nbm' as const, qpfMm: 10, snowFraction: 1 },
    { model: 'ecmwf' as const, qpfMm: 6, snowFraction: 1 },
  ];

  it('divides by the weights that are present (4), not all weights (7)', () => {
    // (2·10 + 2·6) / (2 + 2) = 8 mm; dividing by 7 would wrongly give 32/7 = 4.57 mm.
    expect(blendSwe(present, weights)).toBe(8);
  });

  it('treats a model with no value the same as an absent one', () => {
    const withNaN = [...present, { model: 'hrrr' as const, qpfMm: Number.NaN, snowFraction: 1 }];
    expect(blendSwe(withNaN, weights)).toBe(8);
  });

  it('matches the full blend when the missing model is added back', () => {
    // HRRR 12 mm: (3·12 + 2·10 + 2·6) / 7 = 68/7 = 9.714 mm
    const full = [...present, { model: 'hrrr' as const, qpfMm: 12, snowFraction: 1 }];
    expect(blendSwe(full, weights)).toBeCloseTo(68 / 7, 10);
  });

  it('only rescales: one remaining model returns its own SWE whatever its weight', () => {
    expect(blendSwe([present[1]], { ecmwf: 2 })).toBe(6);
    expect(blendSwe([present[1]], { ecmwf: 0.1 })).toBeCloseTo(6, 10); // 0.1·6/0.1 isn't exactly 6 in floating point
  });

  it('returns null when every weighted model is missing', () => {
    expect(blendSwe([], weights)).toBeNull();
    expect(blendSwe([{ model: 'gfs', qpfMm: 5, snowFraction: 1 }], weights)).toBeNull(); // gfs unweighted
  });
});

describe('scenario: ensemble spread scales the deterministic P50', () => {
  // Blend 8 mm SWE at SLR 15 → P50 = 8 × 15 / 10 = 12 cm.
  // Ensemble SWE P10 2, P50 5, P90 11 mm → ratios 0.4 and 2.2 → P10 4.8 cm, P90 26.4 cm.
  const ens = { p10: 2, p50: 5, p90: 11 };

  it('applies the ensemble P10/P50 and P90/P50 ratios', () => {
    const r = snowPercentiles(8, 15, 1, ens);
    expect(r.spread).toBe('ratio');
    expect(r.p50Cm).toBeCloseTo(12, 10);
    expect(r.p10Cm).toBeCloseTo(4.8, 10);
    expect(r.p90Cm).toBeCloseTo(26.4, 10);
  });

  it('depends on the ensemble shape, not its amount', () => {
    // Ensemble twice as wet (4, 10, 22): same ratios, same answer. The blend sets the amount.
    const r = snowPercentiles(8, 15, 1, { p10: 4, p50: 10, p90: 22 });
    expect(r.p10Cm).toBeCloseTo(4.8, 10);
    expect(r.p90Cm).toBeCloseTo(26.4, 10);
  });

  it('keeps the range relative when the bias ratio changes P50', () => {
    // b 1.25 → P50 15 cm, P10 15 × 0.4 = 6, P90 15 × 2.2 = 33
    const r = snowPercentiles(8, 15, 1.25, ens);
    expect(r.p50Cm).toBeCloseTo(15, 10);
    expect(r.p10Cm).toBeCloseTo(6, 10);
    expect(r.p90Cm).toBeCloseTo(33, 10);
  });

  it('gives no range when the ensemble agrees exactly', () => {
    const r = snowPercentiles(8, 15, 1, { p10: 5, p50: 5, p90: 5 });
    expect([r.p10Cm, r.p50Cm, r.p90Cm].map((x) => Number(x.toFixed(10)))).toEqual([12, 12, 12]);
  });

  it('works on period totals: sum hourly SWE first, then apply the ratios', () => {
    // 48 hours of 0.5 mm/h blended SWE → 24 h totals of 12 mm each; SLR 10 → 12 cm P50 per day.
    const daily = aggregate(Array(48).fill(0.5), 24);
    expect(daily).toEqual([12, 12]);
    const day1 = snowPercentiles(daily[0], 10, 1, ens);
    expect(day1.p50Cm).toBeCloseTo(12, 10);
    expect(day1.p90Cm).toBeCloseTo(26.4, 10);
  });
});
