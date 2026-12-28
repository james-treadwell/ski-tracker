/**
 * Blend one forecast point into blended_forecast rows. Pure: the caller loads the inputs.
 *
 * Per hour: each model's snow fraction from its snow level, weights by lead (weightsFor), blendSwe,
 * and a Kuchera SLR from the weighted column T_max. Per period: hourly SWE and snow summed, P10/P90
 * from the pooled ensemble's ratios over the same period, and a high/medium/low confidence label from
 * the relative range and how far the models' own totals disagree.
 *
 * Hourly rows also carry the weather, blended from the same models with the same weights as the snow
 * that hour (blendWeather).
 */
import type { ForecastField, ForecastModel } from '../sources/openMeteo';
import { aggregate, type ConfidenceLabel, confidenceLabel, modelDisagreement, relativeSpread } from './aggregate';
import { blendSwe, type BlendMember, type BlendWeights, type EnsembleSwe, snowPercentiles } from './blend';
import { clamp, columnMaxTempC, snowFraction, snowLevelM } from './phase';
import { kucheraSlr } from './slr';
import { weightsFor } from './weights';
import { fromUv, summitWind, toUv } from './wind';

const HOUR_S = 3600;
const ENSEMBLE_WINDOW_S = 6 * HOUR_S;
/** The blend reaches 10 days; hourly rows cover the first 72 h. */
export const HORIZON_H = 240;
export const HOURLY_ROWS_H = 72;
/** Leads are capped just inside the last weight bucket (d8-10 ends at 240 h). */
const MAX_LEAD_H = HORIZON_H - 0.001;
export const PERIODS = [
  ['24h', 24],
  ['48h', 48],
  ['72h', 72],
  ['5d', 120],
  ['10d', 240],
] as const;
export type Period = (typeof PERIODS)[number][0] | 'hourly';

/** The forecast_hourly fields a ModelSeries holds: what loadSeries reads, and all an on-demand refresh fetches. */
export const BLEND_FIELDS = [
  'qpfMm',
  'tempC',
  't700C',
  'freezingLevelM',
  'rhPct',
  'cloudPct',
  'weatherCode',
  'windKph',
  'gustKph',
  'windDirDeg',
  'wind850Kph',
  'wind850DirDeg',
  'wind700Kph',
  'wind700DirDeg',
] as const satisfies readonly ForecastField[];
export type BlendField = (typeof BLEND_FIELDS)[number];

/** One model's hourly values at a point, from its latest run(s). Times are end-of-hour stamps (unix s). */
export type ModelSeries = {
  model: ForecastModel;
  t: number[];
  leadH: number[];
} & Record<BlendField, (number | null)[]>;

/** One ensemble's 6-hour SWE percentiles (mm); validStart is the window start (unix s). */
export interface EnsembleWindow {
  model: string;
  validStart: number;
  p10: number;
  p50: number;
  p90: number;
  members: number;
}

export interface PointBlendInput {
  elevM: number;
  /** A summit point takes its wind from the pressure levels (summitWind), not the models' 10 m wind. */
  summit: boolean;
  /** Top of the current hour (unix s). The first hour covered is startS..startS+1h. */
  startS: number;
  series: readonly ModelSeries[];
  /** The resort's ensembles (mid point); their spread ratios apply to every band. */
  ensemble: readonly EnsembleWindow[];
  /** b_resort from verification; 1 until it exists. */
  biasRatio?: number;
  /** w_{m,L}; defaults to the starting weights (skillWeightsFor() gives the verified ones). */
  weightFor?: (model: ForecastModel, leadHours: number) => number;
}

/** Blended weather at one hour; on BlendedRow, hourly rows only (null on periods). */
export interface Weather {
  windKph: number | null;
  gustKph: number | null;
  /** Where the wind blows from, degrees clockwise from north. */
  windDirDeg: number | null;
  rhPct: number | null;
  cloudPct: number | null;
  /** WMO weather code. */
  weatherCode: number | null;
}

export interface BlendedRow extends Weather {
  period: Period;
  validStart: Date;
  validEnd: Date;
  snowP10Cm: number;
  snowP50Cm: number;
  snowP90Cm: number;
  sweP50Mm: number;
  snowLevelM: number | null;
  /** Hourly rows only: the weighted mean of the models' 2 m temperature (°C). */
  tempC: number | null;
  /** Legacy 0–1 measure from the range alone; confidenceLevel replaces it. */
  confidence: number | null;
  /** Periods only: hourly rows are too short for model agreement to mean much. */
  confidenceLevel: ConfidenceLabel | null;
}

interface BlendedHour {
  sweMm: number;
  /** Each weighted model's own snow-phase SWE this hour (QPF × snow fraction). */
  byModel: Map<ForecastModel, number>;
  /** SWE × SLR, mm of snow (before the bias ratio). */
  snowMm: number;
  snowLevelM: number | null;
  /** Weighted mean 2 m temperature over the models that have one. */
  tempC: number | null;
  weather: Weather;
}

/** One weighted model's weather at one hour, as blendWeather reads it. */
interface WeatherSample {
  w: number;
  rhPct: number | null;
  cloudPct: number | null;
  weatherCode: number | null;
  windKph: number | null;
  gustKph: number | null;
  windDirDeg: number | null;
}

/** A model's weather at index i; at a summit its wind comes from the pressure levels. */
function weatherSample(input: PointBlendInput, s: ModelSeries, i: number, w: number): WeatherSample {
  const wind = input.summit
    ? summitWind(
        input.elevM,
        { wind850Kph: s.wind850Kph[i], wind850DirDeg: s.wind850DirDeg[i], wind700Kph: s.wind700Kph[i], wind700DirDeg: s.wind700DirDeg[i] },
        { windKph: s.windKph[i], gustKph: s.gustKph[i] },
      )
    : { kph: s.windKph[i], gustKph: s.gustKph[i], dirDeg: s.windDirDeg[i] };
  return {
    w,
    rhPct: s.rhPct[i],
    cloudPct: s.cloudPct[i],
    weatherCode: s.weatherCode[i],
    windKph: wind?.kph ?? null,
    gustKph: wind?.gustKph ?? null,
    windDirDeg: wind?.dirDeg ?? null,
  };
}

/** A mean vector shorter than this (km/h) has no direction worth showing: it rounds to 0.0. */
const CALM_KPH = 0.05;
/** Weight sums closer than this count as a tie. */
const TIE_EPS = 1e-9;

function weightedMean(samples: readonly WeatherSample[], value: (s: WeatherSample) => number | null): number | null {
  let w = 0;
  let sum = 0;
  for (const s of samples) {
    const x = value(s);
    if (x === null) continue;
    w += s.w;
    sum += s.w * x;
  }
  return w > 0 ? sum / w : null;
}

/** Direction of the weighted mean wind vector; null when no model has one or the vectors cancel. */
function meanDirection(samples: readonly WeatherSample[]): number | null {
  let w = 0;
  const sum = { u: 0, v: 0 };
  for (const s of samples) {
    if (s.windKph === null || s.windDirDeg === null) continue;
    const uv = toUv(s.windKph, s.windDirDeg);
    w += s.w;
    sum.u += s.w * uv.u;
    sum.v += s.w * uv.v;
  }
  if (w === 0) return null;
  const mean = fromUv({ u: sum.u / w, v: sum.v / w });
  return mean.kph < CALM_KPH ? null : mean.dirDeg;
}

/** The code with the most weight; on a tie, the higher (more severe) code. */
function pluralityCode(samples: readonly WeatherSample[]): number | null {
  const byCode = new Map<number, number>();
  for (const s of samples) if (s.weatherCode !== null) byCode.set(s.weatherCode, (byCode.get(s.weatherCode) ?? 0) + s.w);
  let best: { code: number; w: number } | null = null;
  for (const [code, w] of byCode) {
    if (!best || w > best.w + TIE_EPS || (Math.abs(w - best.w) <= TIE_EPS && code > best.code)) best = { code, w };
  }
  return best?.code ?? null;
}

/** Each variable averaged over the models that have it, their weights renormalized. */
function blendWeather(samples: readonly WeatherSample[]): Weather {
  return {
    windKph: weightedMean(samples, (s) => s.windKph),
    gustKph: weightedMean(samples, (s) => s.gustKph),
    windDirDeg: meanDirection(samples),
    rhPct: weightedMean(samples, (s) => s.rhPct),
    cloudPct: weightedMean(samples, (s) => s.cloudPct),
    weatherCode: pluralityCode(samples),
  };
}

/** Blend every model at one hour; null when no weighted model has a value. */
function blendHour(input: PointBlendInput, stamp: number, index: Map<ForecastModel, Map<number, number>>): BlendedHour | null {
  const weightFor = input.weightFor ?? weightsFor;
  const members: BlendMember[] = [];
  const weights: BlendWeights = {};
  let wSum = 0;
  let slSum = 0;
  let tW = 0;
  let tSum = 0;
  let t2W = 0;
  let t2Sum = 0;
  const weather: WeatherSample[] = [];

  for (const s of input.series) {
    const i = index.get(s.model)?.get(stamp);
    if (i === undefined || s.qpfMm[i] === null) continue;
    // The 10-day window ends up to a cycle past 240 h after an older run's init; those hours keep
    // the last bucket's weight instead of dropping to 0.
    const w = weightFor(s.model, Math.min(s.leadH[i], MAX_LEAD_H));
    const sl = snowLevelM(input.elevM, s.freezingLevelM[i], s.tempC[i]);
    if (!(w > 0) || sl === null) continue;
    members.push({ model: s.model, qpfMm: s.qpfMm[i]!, snowFraction: snowFraction(input.elevM, sl) });
    weights[s.model] = (weights[s.model] ?? 0) + w;
    wSum += w;
    slSum += w * sl;
    const tMax = columnMaxTempC(input.elevM, s.tempC[i], s.t700C[i]);
    if (tMax !== null) {
      tW += w;
      tSum += w * tMax;
    }
    if (s.tempC[i] !== null) {
      t2W += w;
      t2Sum += w * s.tempC[i]!;
    }
    weather.push(weatherSample(input, s, i, w));
  }

  const sweMm = blendSwe(members, weights);
  if (sweMm === null) return null;
  const slr = tW > 0 ? kucheraSlr(tSum / tW) : 0;
  const byModel = new Map(members.map((m) => [m.model, m.qpfMm * m.snowFraction]));
  return {
    sweMm,
    byModel,
    snowMm: sweMm * slr,
    snowLevelM: wSum > 0 ? slSum / wSum : null,
    tempC: t2W > 0 ? t2Sum / t2W : null,
    weather: blendWeather(weather),
  };
}

/** Member-weighted mean of each ensemble's percentiles, per 6 h window. */
export function poolEnsemble(windows: readonly EnsembleWindow[]): Map<number, EnsembleSwe> {
  const acc = new Map<number, { n: number; p10: number; p50: number; p90: number }>();
  for (const w of windows) {
    if (!(w.members > 0)) continue;
    const a = acc.get(w.validStart) ?? { n: 0, p10: 0, p50: 0, p90: 0 };
    a.n += w.members;
    a.p10 += w.members * w.p10;
    a.p50 += w.members * w.p50;
    a.p90 += w.members * w.p90;
    acc.set(w.validStart, a);
  }
  return new Map([...acc].map(([t, a]) => [t, { p10: a.p10 / a.n, p50: a.p50 / a.n, p90: a.p90 / a.n }]));
}

/**
 * Ensemble percentiles for a period, summing windows that overlap it by at least half. Summed
 * percentiles assume the windows move together, so the period's spread is an upper bound (only
 * percentiles are stored, not members).
 */
function ensembleForPeriod(pooled: Map<number, EnsembleSwe>, fromS: number, toS: number): EnsembleSwe | undefined {
  const half = ENSEMBLE_WINDOW_S / 2;
  let found = false;
  const sum = { p10: 0, p50: 0, p90: 0 };
  for (const [start, p] of pooled) {
    if (start < fromS - half || start >= toS - half) continue;
    found = true;
    sum.p10 += p.p10;
    sum.p50 += p.p50;
    sum.p90 += p.p90;
  }
  return found ? sum : undefined;
}

/**
 * Confidence 0–1 from the ensemble's relative spread: 1 − (P90 − P10) / (P90 + P10). 1 when the
 * range is tight (or everything is dry), 0 when P10 is zero and P90 isn't. Null without an ensemble.
 * ⚠️ Placeholder measure until the algorithm section defines one.
 */
export function confidenceFromRange(p10: number, p90: number, hasEnsemble: boolean): number | null {
  if (!hasEnsemble) return null;
  if (p90 <= 0) return 1;
  return clamp(1 - (p90 - p10) / (p90 + p10), 0, 1);
}

const r2 = (x: number) => Math.round(x * 100) / 100;
const r1 = (x: number) => Math.round(x * 10) / 10;
const orNull = <T>(x: T | null, f: (x: T) => number) => (x === null ? null : f(x));

const NO_WEATHER: Weather = { windKph: null, gustKph: null, windDirDeg: null, rhPct: null, cloudPct: null, weatherCode: null };

function roundWeather(w: Weather): Weather {
  return {
    windKph: orNull(w.windKph, r1),
    gustKph: orNull(w.gustKph, r1),
    windDirDeg: orNull(w.windDirDeg, (d) => Math.round(d) % 360),
    rhPct: orNull(w.rhPct, Math.round),
    cloudPct: orNull(w.cloudPct, Math.round),
    weatherCode: orNull(w.weatherCode, Math.round),
  };
}

function toRow(
  period: Period,
  fromS: number,
  toS: number,
  sweMm: number,
  snowMm: number,
  snowLevel: number | null,
  tempC: number | null,
  bias: number,
  ens: EnsembleSwe | undefined,
  /** Each model's SWE total over the period; leave out for hourly rows. */
  modelTotals?: readonly number[],
): Omit<BlendedRow, keyof Weather> {
  // Effective SLR for the period; any value works when there's no SWE.
  const slr = sweMm > 0 ? snowMm / sweMm : 0;
  const p = snowPercentiles(sweMm, slr, bias, ens);
  return {
    period,
    validStart: new Date(fromS * 1000),
    validEnd: new Date(toS * 1000),
    snowP10Cm: r2(p.p10Cm),
    snowP50Cm: r2(p.p50Cm),
    snowP90Cm: r2(p.p90Cm),
    sweP50Mm: r2(sweMm),
    snowLevelM: snowLevel === null ? null : Math.round(snowLevel),
    tempC: tempC === null ? null : r2(tempC),
    confidence: (() => {
      const c = confidenceFromRange(p.p10Cm, p.p90Cm, ens !== undefined);
      return c === null ? null : r2(c);
    })(),
    confidenceLevel: modelTotals
      ? confidenceLabel(relativeSpread(p.p10Cm, p.p50Cm, p.p90Cm, ens !== undefined), modelDisagreement(modelTotals))
      : null,
  };
}

/** SWE-weighted mean snow level (plain mean when dry), ignoring hours without one. */
function periodSnowLevel(hours: readonly BlendedHour[]): number | null {
  const withSl = hours.filter((h) => h.snowLevelM !== null);
  if (withSl.length === 0) return null;
  const swe = withSl.reduce((a, h) => a + h.sweMm, 0);
  return swe > 0
    ? withSl.reduce((a, h) => a + h.sweMm * h.snowLevelM!, 0) / swe
    : withSl.reduce((a, h) => a + h.snowLevelM!, 0) / withSl.length;
}

/** Each model's SWE total over the hours, for models with a weighted value in every one of them. */
function modelTotals(hours: readonly BlendedHour[]): number[] {
  if (hours.length === 0) return [];
  return [...hours[0].byModel.keys()]
    .filter((m) => hours.every((h) => h.byModel.has(m)))
    .map((m) => hours.reduce((a, h) => a + h.byModel.get(m)!, 0));
}

/**
 * Rows for one point: hourly for the first 72 h, then 24h/48h/72h/5d/10d totals starting at startS.
 * Coverage runs from startS until the first hour no weighted model reaches; periods longer than that
 * are left out rather than reported short.
 */
export function blendPoint(input: PointBlendInput): BlendedRow[] {
  const index = new Map(input.series.map((s) => [s.model, new Map(s.t.map((t, i) => [t, i]))]));
  const hours: BlendedHour[] = [];
  for (let h = 1; h <= HORIZON_H; h++) {
    const blended = blendHour(input, input.startS + h * HOUR_S, index);
    if (!blended) break;
    hours.push(blended);
  }

  const bias = input.biasRatio ?? 1;
  const pooled = poolEnsemble(input.ensemble);
  const rows: BlendedRow[] = [];

  for (let i = 0; i < Math.min(HOURLY_ROWS_H, hours.length); i++) {
    const fromS = input.startS + i * HOUR_S;
    const window = pooled.get(Math.floor(fromS / ENSEMBLE_WINDOW_S) * ENSEMBLE_WINDOW_S);
    const h = hours[i];
    rows.push({ ...toRow('hourly', fromS, fromS + HOUR_S, h.sweMm, h.snowMm, h.snowLevelM, h.tempC, bias, window), ...roundWeather(h.weather) });
  }

  const sweTotals = (n: number) => aggregate(hours.map((h) => h.sweMm), n)[0];
  const snowTotals = (n: number) => aggregate(hours.map((h) => h.snowMm), n)[0];
  for (const [period, n] of PERIODS) {
    if (hours.length < n) continue;
    const toS = input.startS + n * HOUR_S;
    rows.push({
      ...toRow(
        period,
        input.startS,
        toS,
        sweTotals(n),
        snowTotals(n),
        periodSnowLevel(hours.slice(0, n)),
        null,
        bias,
        ensembleForPeriod(pooled, input.startS, toS),
        modelTotals(hours.slice(0, n)),
      ),
      ...NO_WEATHER,
    });
  }
  return rows;
}

/** blend_archive keeps each hour's blend from 1 to 6 h ahead; the newest run's (shortest lead) wins. */
export const ARCHIVE_LEAD_H = 6;

export interface ArchiveRow {
  pointId: number;
  validTime: Date;
  snowCm: number;
  sweMm: number;
  tempC: number | null;
  leadH: number;
}

/** The hourly rows ending within ARCHIVE_LEAD_H h of startS, as blend_archive rows. */
export function archiveRows(rows: readonly (BlendedRow & { pointId: number })[], startS: number): ArchiveRow[] {
  return rows.flatMap((r) => {
    const leadH = (r.validEnd.getTime() / 1000 - startS) / HOUR_S;
    if (r.period !== 'hourly' || leadH > ARCHIVE_LEAD_H) return [];
    return [{ pointId: r.pointId, validTime: r.validEnd, snowCm: r.snowP50Cm, sweMm: r.sweP50Mm, tempC: r.tempC, leadH }];
  });
}
