import { getTableColumns } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { blendedForecast } from '../db/schema';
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

type WeatherValues = Partial<
  Record<'rhPct' | 'cloudPct' | 'weatherCode' | 'windKph' | 'gustKph' | 'windDirDeg' | 'wind850Kph' | 'wind850DirDeg' | 'wind700Kph' | 'wind700DirDeg', number | null>
>;

/**
 * A model reaching `hours` hours past START, issued `ageH` hours before START, with constant values.
 * Weather left out is null.
 */
function series(
  model: ForecastModel,
  hours: number,
  v: { qpf?: number | null; temp?: number; t700?: number | null; fzl?: number | null; ageH?: number } & WeatherValues = {},
): ModelSeries {
  const n = hours;
  const t = Array.from({ length: n }, (_, i) => START + (i + 1) * H);
  const each = (x: number | null | undefined) => t.map(() => x ?? null);
  return {
    model,
    t,
    leadH: t.map((x) => (x - START) / H + (v.ageH ?? 0)),
    qpfMm: t.map(() => (v.qpf === undefined ? 1 : v.qpf)),
    tempC: t.map(() => v.temp ?? -10),
    t700C: each(v.t700),
    freezingLevelM: each(v.fzl),
    rhPct: each(v.rhPct),
    cloudPct: each(v.cloudPct),
    weatherCode: each(v.weatherCode),
    windKph: each(v.windKph),
    gustKph: each(v.gustKph),
    windDirDeg: each(v.windDirDeg),
    wind850Kph: each(v.wind850Kph),
    wind850DirDeg: each(v.wind850DirDeg),
    wind700Kph: each(v.wind700Kph),
    wind700DirDeg: each(v.wind700DirDeg),
  };
}

const rowsOf = (rows: ReturnType<typeof blendPoint>, period: string) => rows.filter((r) => r.period === period);

describe('blendPoint', () => {
  it('writes hourly rows for 72 h and every period the models fully cover', () => {
    const rows = blendPoint({ summit: false, elevM: 3000, startS: START, series: [series('nbm', 240)], ensemble: [] });
    expect(rowsOf(rows, 'hourly')).toHaveLength(72);
    for (const p of ['24h', '48h', '72h', '5d', '10d']) expect(rowsOf(rows, p)).toHaveLength(1);
    const [d1] = rowsOf(rows, '24h');
    expect(d1.validStart.getTime()).toBe(START * 1000);
    expect(d1.validEnd.getTime()).toBe((START + 24 * H) * 1000);
    expect(d1.sweP50Mm).toBeCloseTo(24);
  });

  it('leaves out periods past the first uncovered hour instead of reporting them short', () => {
    const rows = blendPoint({ summit: false, elevM: 3000, startS: START, series: [series('hrrr', 30)], ensemble: [] });
    expect(rowsOf(rows, 'hourly')).toHaveLength(30);
    expect(rowsOf(rows, '24h')).toHaveLength(1);
    expect(rowsOf(rows, '48h')).toHaveLength(0);
  });

  it('fills HRRR’s gap past 48 h with the other models (renormalized weights)', () => {
    const rows = blendPoint({
      summit: false,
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
    const rows = blendPoint({ summit: false, elevM: 3000, startS: START, series: [series('nbm', 240, { ageH: 6 })], ensemble: [] });
    expect(rowsOf(rows, '10d')).toHaveLength(1);
  });

  it('skips a model-hour with no QPF without ending coverage when another model has it', () => {
    const gappy = series('gfs', 48, { qpf: 2 });
    gappy.qpfMm[5] = null;
    const rows = blendPoint({ summit: false, elevM: 3000, startS: START, series: [gappy, series('gem', 48, { qpf: 1 })], ensemble: [] });
    const hourly = rowsOf(rows, 'hourly');
    expect(hourly).toHaveLength(48);
    expect(hourly[5].sweP50Mm).toBeCloseTo(1);
    expect(hourly[4].sweP50Mm).toBeCloseTo(1.5);
  });

  it('turns rain into no snow below the snow level and uses the freezing level when there is one', () => {
    // Freezing level 2,700 m → snow level 2,400 m: base at 2,000 m all rain, summit at 2,800 m all snow.
    const s = [series('gfs', 24, { qpf: 1, temp: 1, fzl: 2700 })];
    const base = rowsOf(blendPoint({ summit: false, elevM: 2000, startS: START, series: s, ensemble: [] }), '24h')[0];
    const summit = rowsOf(blendPoint({ summit: false, elevM: 2800, startS: START, series: s, ensemble: [] }), '24h')[0];
    expect(base.sweP50Mm).toBe(0);
    expect(base.snowP50Cm).toBe(0);
    expect(summit.sweP50Mm).toBeCloseTo(24);
    expect(summit.snowLevelM).toBe(2400);
  });

  it('converts SWE to snow with the Kuchera SLR of the column maximum', () => {
    // −10 °C → SLR ≈ 20: 24 mm SWE → ~48 cm.
    const [d1] = rowsOf(blendPoint({ summit: false, elevM: 3000, startS: START, series: [series('ecmwf', 24, { temp: -10 })], ensemble: [] }), '24h');
    expect(d1.snowP50Cm).toBeCloseTo(48, 0);
    // A warmer 700 hPa layer above a 2,500 m point raises T_max and lowers the SLR.
    const [warmNose] = rowsOf(
      blendPoint({ summit: false, elevM: 2500, startS: START, series: [series('gfs', 24, { temp: -10, t700: -4 })], ensemble: [] }),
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
    const [withEns] = rowsOf(blendPoint({ summit: false, elevM: 3000, startS: START, series: s, ensemble: windows }), '24h');
    expect(withEns.snowP10Cm).toBeCloseTo(withEns.snowP50Cm / 2, 1);
    expect(withEns.snowP90Cm).toBeCloseTo(withEns.snowP50Cm * 2, 1);
    expect(withEns.confidence).toBeCloseTo(1 - 1.5 / 2.5);

    const [noEns] = rowsOf(blendPoint({ summit: false, elevM: 3000, startS: START, series: s, ensemble: [] }), '24h');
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
    const agree = blendPoint({ summit: false, elevM: 3000, startS: START, series: [series('ecmwf', 24), series('gfs', 24)], ensemble: windows });
    expect(rowsOf(agree, '24h')[0].confidenceLevel).toBe('high');
    expect(rowsOf(agree, 'hourly').every((r) => r.confidenceLevel === null)).toBe(true);

    const disagree = blendPoint({
      summit: false,
      elevM: 3000,
      startS: START,
      series: [series('ecmwf', 24, { qpf: 0.2 }), series('gfs', 24, { qpf: 2 })],
      ensemble: windows,
    });
    expect(rowsOf(disagree, '24h')[0].confidenceLevel).toBe('low');
  });

  it('uses the weights it is given', () => {
    const s = [series('ecmwf', 24, { qpf: 0.5 }), series('gfs', 24, { qpf: 1.5 })];
    const even = rowsOf(blendPoint({ summit: false, elevM: 3000, startS: START, series: s, ensemble: [], weightFor: () => 1 }), '24h')[0];
    const gfsOnly = rowsOf(
      blendPoint({ summit: false, elevM: 3000, startS: START, series: s, ensemble: [], weightFor: (m) => (m === 'gfs' ? 1 : 0) }),
      '24h',
    )[0];
    expect(even.sweP50Mm).toBeCloseTo(24);
    expect(gfsOnly.sweP50Mm).toBeCloseTo(36);
  });

  it('gives hourly rows the weighted mean 2 m temperature of the models that have one', () => {
    const noTemp = series('gem', 24, { fzl: 2000 });
    noTemp.tempC = noTemp.tempC.map(() => null);
    const rows = blendPoint({
      summit: false,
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
    expect(blendPoint({ summit: false, elevM: 3000, startS: START, series: [], ensemble: [] })).toEqual([]);
  });
});

describe('blendPoint weather', () => {
  const hourly = (input: Partial<Parameters<typeof blendPoint>[0]> & { series: ModelSeries[] }) =>
    rowsOf(blendPoint({ summit: false, elevM: 3000, startS: START, ensemble: [], ...input }), 'hourly');
  const d1 = { ecmwf: STARTING_WEIGHTS.ecmwf.d1, gfs: STARTING_WEIGHTS.gfs.d1, gem: STARTING_WEIGHTS.gem.d1 };

  it('averages each variable with the snow weights over the models that have it', () => {
    const [row] = hourly({
      series: [
        series('ecmwf', 24, { rhPct: 90, cloudPct: 100, windKph: 10, gustKph: 30 }),
        series('gfs', 24, { rhPct: 40, cloudPct: 20, windKph: 30, gustKph: null }),
        series('gem', 24, { rhPct: null, cloudPct: null, windKph: null, gustKph: null }),
      ],
    });
    const mean = (a: number, b: number) => (d1.ecmwf * a + d1.gfs * b) / (d1.ecmwf + d1.gfs);
    expect(row.rhPct).toBe(Math.round(mean(90, 40)));
    expect(row.cloudPct).toBe(Math.round(mean(100, 20)));
    expect(row.windKph).toBe(Math.round(mean(10, 30) * 10) / 10);
    expect(row.gustKph).toBe(30); // only ECMWF has a gust
  });

  it('leaves out a model the snow blend leaves out that hour: no QPF, no snow level, or no weight', () => {
    const gfs = series('gfs', 24, { rhPct: 10 });
    gfs.qpfMm[0] = null;
    gfs.tempC[3] = null; // and no freezing level
    const rows = hourly({ series: [series('ecmwf', 24, { rhPct: 90 }), gfs], weightFor: (m, lead) => (m === 'ecmwf' && lead > 2 && lead < 4 ? 0 : 1) });
    expect(rows[0].rhPct).toBe(90); // GFS has no QPF at hour 1
    expect(rows[1].rhPct).toBe(50); // both, equal weights
    expect(rows[2].rhPct).toBe(10); // ECMWF weighted 0 at hour 3
    expect(rows[3].rhPct).toBe(90); // GFS has no snow level at hour 4
  });

  it('takes direction from the mean wind vector, each model scaled by its speed', () => {
    const across = hourly({
      series: [series('ecmwf', 24, { windKph: 20, windDirDeg: 350 }), series('gfs', 24, { windKph: 20, windDirDeg: 10 })],
      weightFor: () => 1,
    });
    expect(across[0].windDirDeg).toBe(0);
    // 20 km/h from the east and 10 km/h from the south: u = −10, v = 5, from atan2(10, −5) = 116.6°.
    const scaled = hourly({
      series: [series('ecmwf', 24, { windKph: 20, windDirDeg: 90 }), series('gfs', 24, { windKph: 10, windDirDeg: 180 })],
      weightFor: () => 1,
    });
    expect(scaled[0].windDirDeg).toBe(117);
    expect(scaled[0].windKph).toBe(15);
  });

  it('has no direction when the vectors cancel or no model has one', () => {
    const [opposed] = hourly({
      series: [series('ecmwf', 24, { windKph: 20, windDirDeg: 90 }), series('gfs', 24, { windKph: 20, windDirDeg: 270 })],
      weightFor: () => 1,
    });
    expect(opposed.windDirDeg).toBeNull();
    expect(opposed.windKph).toBe(20);
    const [none] = hourly({ series: [series('ecmwf', 24, { windKph: 20 })] });
    expect(none.windDirDeg).toBeNull();
  });

  it('picks the weather code with the most weight, and the higher code on a tie', () => {
    const codes = (weights: Partial<Record<ForecastModel, number>>) =>
      hourly({
        series: [series('gfs', 24, { weatherCode: 71 }), series('ecmwf', 24, { weatherCode: 3 }), series('gem', 24, { weatherCode: 3 })],
        weightFor: (m) => weights[m] ?? 0,
      })[0].weatherCode;
    expect(codes({ gfs: 1, ecmwf: 1, gem: 1 })).toBe(3);
    expect(codes({ gfs: 3, ecmwf: 1, gem: 1 })).toBe(71);
    expect(codes({ gfs: 0.3, ecmwf: 0.1, gem: 0.2 })).toBe(71); // 0.1 + 0.2 ties 0.3, float error aside
  });

  it('gives a summit the pressure-level wind and drops the models without it', () => {
    const s = [
      series('hrrr', 24, { windKph: 10, gustKph: 25, windDirDeg: 200, wind850Kph: 30, wind850DirDeg: 250, wind700Kph: 60, wind700DirDeg: 270, rhPct: 80 }),
      series('nbm', 24, { windKph: 15, gustKph: 30, windDirDeg: 180, rhPct: 40 }),
    ];
    const [summit] = hourly({ summit: true, elevM: 3500, series: s, weightFor: () => 1 });
    // Above 700 hPa: HRRR's 700 hPa wind, its gust at HRRR's 10 m gust factor 2.5; NBM drops out of the wind only.
    expect(summit).toMatchObject({ windKph: 60, gustKph: 150, windDirDeg: 270, rhPct: 60 });
    const [mid] = hourly({ summit: false, elevM: 3500, series: s, weightFor: () => 1 });
    expect(mid).toMatchObject({ windKph: 12.5, gustKph: 27.5, rhPct: 60 });
  });

  it('leaves a summit’s wind empty rather than falling back to 10 m when no model has pressure-level wind', () => {
    const [row] = hourly({ summit: true, elevM: 3500, series: [series('nbm', 24, { windKph: 15, gustKph: 30, windDirDeg: 180, rhPct: 40 })] });
    expect(row).toMatchObject({ windKph: null, gustKph: null, windDirDeg: null, rhPct: 40 });
  });

  it('rounds wind to 0.1 km/h, direction to a whole degree below 360, and humidity, cloud and code to integers', () => {
    const [row] = hourly({
      series: [series('ecmwf', 24, { windKph: 12.345, gustKph: 20.06, windDirDeg: 359.7, rhPct: 55.5, cloudPct: 12.4, weatherCode: 73 })],
    });
    expect(row).toMatchObject({ windKph: 12.3, gustKph: 20.1, windDirDeg: 0, rhPct: 56, cloudPct: 12, weatherCode: 73 });
  });

  it('writes only fields that have a blended_forecast column of the same name', () => {
    const columns = Object.keys(getTableColumns(blendedForecast));
    const [row] = blendPoint({ summit: false, elevM: 3000, startS: START, series: [series('nbm', 24)], ensemble: [] });
    for (const field of Object.keys(row)) expect(columns, field).toContain(field);
  });

  it('leaves the weather off period rows', () => {
    const rows = blendPoint({ summit: false, elevM: 3000, startS: START, series: [series('nbm', 240, { rhPct: 50, windKph: 5, weatherCode: 3 })], ensemble: [] });
    for (const r of rows.filter((x) => x.period !== 'hourly')) {
      expect(r).toMatchObject({ windKph: null, gustKph: null, windDirDeg: null, rhPct: null, cloudPct: null, weatherCode: null, tempC: null });
    }
  });

  it('changes no snow field: the same rows with and without weather, at a summit or not', () => {
    const weather: WeatherValues = {
      rhPct: 70,
      cloudPct: 90,
      weatherCode: 73,
      windKph: 25,
      gustKph: 50,
      windDirDeg: 300,
      wind850Kph: 40,
      wind850DirDeg: 280,
      wind700Kph: 70,
      wind700DirDeg: 290,
    };
    const windows: EnsembleWindow[] = [0, 6, 12, 18].map((h) => ({ model: 'gefs', validStart: START + h * H, p10: 1, p50: 2, p90: 4, members: 31 }));
    const fixture = (w: WeatherValues) => [
      series('hrrr', 48, { qpf: 2, temp: -6, t700: -9, fzl: 2600, ...w }),
      series('ecmwf', 240, { qpf: 0.7, temp: -3, ...w }),
      series('gfs', 240, { qpf: 1.3, temp: 1, fzl: 2900, ageH: 6, ...w }),
    ];
    const snowOnly = (rows: ReturnType<typeof blendPoint>) =>
      rows.map(({ windKph, gustKph, windDirDeg, rhPct, cloudPct, weatherCode, ...snow }) => {
        void [windKph, gustKph, windDirDeg, rhPct, cloudPct, weatherCode];
        return snow;
      });
    for (const summit of [false, true]) {
      for (const elevM of [2200, 3600]) {
        const without = blendPoint({ summit, elevM, startS: START, series: fixture({}), ensemble: windows });
        const withWeather = blendPoint({ summit, elevM, startS: START, series: fixture(weather), ensemble: windows });
        expect(withWeather.some((r) => r.windKph !== null)).toBe(true);
        expect(JSON.stringify(snowOnly(withWeather))).toBe(JSON.stringify(snowOnly(without)));
      }
    }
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
    const rows = withPoint(blendPoint({ summit: false, elevM: 3000, startS: START, series: [series('nbm', 240, { temp: -6 })], ensemble: [] }));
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
    const rows = withPoint(blendPoint({ summit: false, elevM: 3000, startS: START, series: [series('hrrr', 3)], ensemble: [] }));
    expect(archiveRows(rows, START).map((a) => a.leadH)).toEqual([1, 2, 3]);
  });

  it('ignores period rows', () => {
    const [first] = withPoint(blendPoint({ summit: false, elevM: 3000, startS: START, series: [series('hrrr', 3)], ensemble: [] }));
    expect(archiveRows([{ ...first, period: '24h' }], START)).toEqual([]);
  });
});
