import { describe, expect, it } from 'vitest';
import type { ForecastModel } from '../sources/openMeteo';
import {
  ARCHIVE_LEAD_H,
  type EnsembleWindow,
  type ModelSeries,
  archiveRows,
  blendPoint,
  confidenceFromRange,
  poolEnsemble,
} from './forecast';
import { STARTING_WEIGHTS } from './weights';

const H = 3600;
const START = Date.UTC(2026, 11, 7, 12) / 1000; // 12Z, aligned to an ensemble window

/** A model reaching `hours` hours past START, issued `ageH` hours before START, with constant values. */
function series(
  model: ForecastModel,
  hours: number,
  v: { qpf?: number | null; temp?: number; t700?: number | null; fzl?: number | null; ageH?: number } = {},
): ModelSeries {
  const n = hours;
  const t = Array.from({ length: n }, (_, i) => START + (i + 1) * H);
  return {
    model,
    t,
    leadH: t.map((x) => (x - START) / H + (v.ageH ?? 0)),
    qpfMm: t.map(() => (v.qpf === undefined ? 1 : v.qpf)),
    tempC: t.map(() => v.temp ?? -10),
    t700C: t.map(() => (v.t700 === undefined ? null : v.t700)),
    freezingLevelM: t.map(() => (v.fzl === undefined ? null : v.fzl)),
  };
}

const rowsOf = (rows: ReturnType<typeof blendPoint>, period: string) => rows.filter((r) => r.period === period);

describe('blendPoint', () => {
  it('writes hourly rows for 72 h and every period the models fully cover', () => {
    const rows = blendPoint({ elevM: 3000, startS: START, series: [series('nbm', 240)], ensemble: [] });
    expect(rowsOf(rows, 'hourly')).toHaveLength(72);
    for (const p of ['24h', '48h', '72h', '5d', '10d']) expect(rowsOf(rows, p)).toHaveLength(1);
    const [d1] = rowsOf(rows, '24h');
    expect(d1.validStart.getTime()).toBe(START * 1000);
    expect(d1.validEnd.getTime()).toBe((START + 24 * H) * 1000);
    expect(d1.sweP50Mm).toBeCloseTo(24);
  });

  it('leaves out periods past the first uncovered hour instead of reporting them short', () => {
    const rows = blendPoint({ elevM: 3000, startS: START, series: [series('hrrr', 30)], ensemble: [] });
    expect(rowsOf(rows, 'hourly')).toHaveLength(30);
    expect(rowsOf(rows, '24h')).toHaveLength(1);
    expect(rowsOf(rows, '48h')).toHaveLength(0);
  });

  it('fills HRRR’s gap past 48 h with the other models (renormalized weights)', () => {
    const rows = blendPoint({
      elevM: 3000,
      startS: START,
      series: [series('hrrr', 48, { qpf: 4 }), series('ecmwf', 240, { qpf: 1 })],
      ensemble: [],
    });
    const hourly = rowsOf(rows, 'hourly');
    // d1: hrrr 3, ecmwf 2 → (3·4 + 2·1) / 5
    expect(hourly[0].sweP50Mm).toBeCloseTo(2.8);
    // after 48 h only ECMWF is left
    expect(hourly[50].sweP50Mm).toBeCloseTo(1);
    expect(rowsOf(rows, '10d')).toHaveLength(1);
  });

  it('keeps the d8-10 weight for hours just past 240 h after an older run’s init', () => {
    // A run issued 6 h before START reaches lead 246 h at the end of the 10-day window.
    const rows = blendPoint({ elevM: 3000, startS: START, series: [series('nbm', 240, { ageH: 6 })], ensemble: [] });
    expect(rowsOf(rows, '10d')).toHaveLength(1);
  });

  it('skips a model-hour with no QPF without ending coverage when another model has it', () => {
    const gappy = series('gfs', 48, { qpf: 2 });
    gappy.qpfMm[5] = null;
    const rows = blendPoint({ elevM: 3000, startS: START, series: [gappy, series('gem', 48, { qpf: 1 })], ensemble: [] });
    const hourly = rowsOf(rows, 'hourly');
    expect(hourly).toHaveLength(48);
    expect(hourly[5].sweP50Mm).toBeCloseTo(1);
    expect(hourly[4].sweP50Mm).toBeCloseTo(1.5);
  });

  it('turns rain into no snow below the snow level and uses the freezing level when there is one', () => {
    // Freezing level 2,700 m → snow level 2,400 m: base at 2,000 m all rain, summit at 2,800 m all snow.
    const s = [series('gfs', 24, { qpf: 1, temp: 1, fzl: 2700 })];
    const base = rowsOf(blendPoint({ elevM: 2000, startS: START, series: s, ensemble: [] }), '24h')[0];
    const summit = rowsOf(blendPoint({ elevM: 2800, startS: START, series: s, ensemble: [] }), '24h')[0];
    expect(base.sweP50Mm).toBe(0);
    expect(base.snowP50Cm).toBe(0);
    expect(summit.sweP50Mm).toBeCloseTo(24);
    expect(summit.snowLevelM).toBe(2400);
  });

  it('converts SWE to snow with the Kuchera SLR of the column maximum', () => {
    // −10 °C → SLR ≈ 20: 24 mm SWE → ~48 cm.
    const [d1] = rowsOf(blendPoint({ elevM: 3000, startS: START, series: [series('ecmwf', 24, { temp: -10 })], ensemble: [] }), '24h');
    expect(d1.snowP50Cm).toBeCloseTo(48, 0);
    // A warmer 700 hPa layer above a 2,500 m point raises T_max and lowers the SLR.
    const [warmNose] = rowsOf(
      blendPoint({ elevM: 2500, startS: START, series: [series('gfs', 24, { temp: -10, t700: -4 })], ensemble: [] }),
      '24h',
    );
    expect(warmNose.snowP50Cm).toBeLessThan(d1.snowP50Cm);
  });

  it('applies the ensemble ratios over the period and has no range or confidence without one', () => {
    const windows: EnsembleWindow[] = [0, 6, 12, 18].map((h) => ({
      model: 'gefs',
      validStart: START + h * H,
      p10: 1,
      p50: 2,
      p90: 4,
      members: 31,
    }));
    const s = [series('ecmwf', 24)];
    const [withEns] = rowsOf(blendPoint({ elevM: 3000, startS: START, series: s, ensemble: windows }), '24h');
    expect(withEns.snowP10Cm).toBeCloseTo(withEns.snowP50Cm / 2, 1);
    expect(withEns.snowP90Cm).toBeCloseTo(withEns.snowP50Cm * 2, 1);
    expect(withEns.confidence).toBeCloseTo(1 - 1.5 / 2.5);

    const [noEns] = rowsOf(blendPoint({ elevM: 3000, startS: START, series: s, ensemble: [] }), '24h');
    expect(noEns.snowP10Cm).toBe(noEns.snowP50Cm);
    expect(noEns.snowP90Cm).toBe(noEns.snowP50Cm);
    expect(noEns.confidence).toBeNull();
  });

  it('labels period confidence from the range and model agreement, and leaves hourly rows unlabelled', () => {
    const windows: EnsembleWindow[] = [0, 6, 12, 18].map((h) => ({
      model: 'gefs',
      validStart: START + h * H,
      p10: 1.8,
      p50: 2,
      p90: 2.4,
      members: 31,
    }));
    const agree = blendPoint({ elevM: 3000, startS: START, series: [series('ecmwf', 24), series('gfs', 24)], ensemble: windows });
    expect(rowsOf(agree, '24h')[0].confidenceLevel).toBe('high');
    expect(rowsOf(agree, 'hourly').every((r) => r.confidenceLevel === null)).toBe(true);

    const disagree = blendPoint({
      elevM: 3000,
      startS: START,
      series: [series('ecmwf', 24, { qpf: 0.2 }), series('gfs', 24, { qpf: 2 })],
      ensemble: windows,
    });
    expect(rowsOf(disagree, '24h')[0].confidenceLevel).toBe('low');
  });

  it('uses the weights it is given', () => {
    const s = [series('ecmwf', 24, { qpf: 0.5 }), series('gfs', 24, { qpf: 1.5 })];
    const even = rowsOf(blendPoint({ elevM: 3000, startS: START, series: s, ensemble: [], weightFor: () => 1 }), '24h')[0];
    const gfsOnly = rowsOf(
      blendPoint({ elevM: 3000, startS: START, series: s, ensemble: [], weightFor: (m) => (m === 'gfs' ? 1 : 0) }),
      '24h',
    )[0];
    expect(even.sweP50Mm).toBeCloseTo(24);
    expect(gfsOnly.sweP50Mm).toBeCloseTo(36);
  });

  it('gives hourly rows the weighted mean 2 m temperature of the models that have one', () => {
    const noTemp = series('gem', 24, { fzl: 2000 });
    noTemp.tempC = noTemp.tempC.map(() => null);
    const rows = blendPoint({
      elevM: 3000,
      startS: START,
      series: [series('ecmwf', 24, { temp: -10 }), series('gfs', 24, { temp: -4 }), noTemp],
      ensemble: [],
    });
    const w = { ecmwf: STARTING_WEIGHTS.ecmwf.d1, gfs: STARTING_WEIGHTS.gfs.d1 };
    const expected = (w.ecmwf * -10 + w.gfs * -4) / (w.ecmwf + w.gfs);
    const hourly = rowsOf(rows, 'hourly');
    expect(hourly).toHaveLength(24);
    for (const r of hourly) expect(r.tempC).toBeCloseTo(expected, 2);
    expect(rowsOf(rows, '24h')[0].tempC).toBeNull();
  });

  it('writes nothing when no model has data', () => {
    expect(blendPoint({ elevM: 3000, startS: START, series: [], ensemble: [] })).toEqual([]);
  });
});

describe('poolEnsemble', () => {
  it('averages ensembles per window weighted by member count', () => {
    const pooled = poolEnsemble([
      { model: 'ecmwf_ens', validStart: START, p10: 0, p50: 2, p90: 4, members: 51 },
      { model: 'geps', validStart: START, p10: 0, p50: 8, p90: 10, members: 21 },
      { model: 'gefs', validStart: START, p10: 0, p50: 0, p90: 0, members: 0 },
    ]);
    expect(pooled.get(START)!.p50).toBeCloseTo((51 * 2 + 21 * 8) / 72);
  });
});

describe('confidenceFromRange', () => {
  it('is 1 when tight or dry, 0 when P10 is zero, null without an ensemble', () => {
    expect(confidenceFromRange(10, 10, true)).toBe(1);
    expect(confidenceFromRange(0, 0, true)).toBe(1);
    expect(confidenceFromRange(0, 5, true)).toBe(0);
    expect(confidenceFromRange(5, 5, false)).toBeNull();
  });
});

describe('archiveRows', () => {
  const withPoint = (rows: ReturnType<typeof blendPoint>) => rows.map((r) => ({ pointId: 7, ...r }));

  it('keeps the hourly rows 1 to 6 h ahead, stamped at the end of the hour, with P50 values', () => {
    const rows = withPoint(blendPoint({ elevM: 3000, startS: START, series: [series('nbm', 240, { temp: -6 })], ensemble: [] }));
    const archived = archiveRows(rows, START);
    expect(archived.map((a) => a.leadH)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(ARCHIVE_LEAD_H).toBe(6);
    const hourly = rowsOf(rows, 'hourly');
    archived.forEach((a, i) => {
      expect(a).toEqual({
        pointId: 7,
        validTime: new Date((START + (i + 1) * H) * 1000),
        snowCm: hourly[i].snowP50Cm,
        sweMm: hourly[i].sweP50Mm,
        tempC: -6,
        leadH: i + 1,
      });
    });
  });

  it('returns fewer rows when coverage is shorter', () => {
    const rows = withPoint(blendPoint({ elevM: 3000, startS: START, series: [series('hrrr', 3)], ensemble: [] }));
    expect(archiveRows(rows, START).map((a) => a.leadH)).toEqual([1, 2, 3]);
  });

  it('ignores period rows', () => {
    const [first] = withPoint(blendPoint({ elevM: 3000, startS: START, series: [series('hrrr', 3)], ensemble: [] }));
    expect(archiveRows([{ ...first, period: '24h' }], START)).toEqual([]);
  });
});
