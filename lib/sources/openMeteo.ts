/**
 * Open-Meteo clients.
 *
 * - fetchForecast: deterministic models (HRRR, NBM, GFS, ECMWF, ICON, GEM) in one request.
 *   With several models, every hourly variable comes back suffixed `_<model id>`; we map them back.
 * - fetchEnsemble: one request per ensemble model (multi-model ensemble responses use suffixes that
 *   don't match the requested id, e.g. `ecmwf_ifs025` → `_ecmwf_ifs025_ensemble`). Members are
 *   reduced to 6-hourly P10/P50/P90 here; individual members are never returned.
 *
 * Every response is .parse()d with a Zod schema built for the exact keys we asked for.
 */
import { z } from 'zod';

const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const ENSEMBLE_URL = 'https://ensemble-api.open-meteo.com/v1/ensemble';

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

/** Our model key → Open-Meteo model id. Keys are what we store in the database. */
export const FORECAST_MODELS = {
  hrrr: 'ncep_hrrr_conus', // 3 km, ~48 h
  nbm: 'ncep_nbm_conus', // NBM has no 850/700 hPa temps or freezing level
  gfs: 'gfs_global', // not gfs_seamless, which splices in HRRR and would double-count it
  ecmwf: 'ecmwf_ifs', // 9 km HRES; no 850/700 hPa temps or freezing level
  icon: 'icon_seamless',
  gem: 'gem_seamless', // no freezing level
} as const;
export type ForecastModel = keyof typeof FORECAST_MODELS;
export const ALL_FORECAST_MODELS = Object.keys(FORECAST_MODELS) as ForecastModel[];

export const ENSEMBLE_MODELS = {
  gefs: 'ncep_gefs_seamless', // 31 members
  ecmwf_ens: 'ecmwf_ifs025', // 51 members
  icon_eps: 'icon_seamless', // 40 members, ~8 days
  geps: 'gem_global', // 21 members
} as const;
export type EnsembleModel = keyof typeof ENSEMBLE_MODELS;
export const ALL_ENSEMBLE_MODELS = Object.keys(ENSEMBLE_MODELS) as EnsembleModel[];

/**
 * Open-Meteo's internal domain for each model's metadata (static files; not billed as API calls).
 * Missing entries have no trustworthy metadata: the cmc_gem_* and dwd_icon_eps files stopped
 * updating even though the API still serves fresh data for those models.
 */
const META_URLS: Partial<Record<ForecastModel | EnsembleModel, string>> = {
  hrrr: 'https://api.open-meteo.com/data/ncep_hrrr_conus/static/meta.json',
  nbm: 'https://api.open-meteo.com/data/ncep_nbm_conus/static/meta.json',
  gfs: 'https://api.open-meteo.com/data/ncep_gfs013/static/meta.json',
  ecmwf: 'https://api.open-meteo.com/data/ecmwf_ifs/static/meta.json',
  icon: 'https://api.open-meteo.com/data/dwd_icon/static/meta.json',
  gefs: 'https://ensemble-api.open-meteo.com/data/ncep_gefs025/static/meta.json',
  ecmwf_ens: 'https://ensemble-api.open-meteo.com/data/ecmwf_ifs025_ensemble/static/meta.json',
  geps: 'https://ensemble-api.open-meteo.com/data/cmc_gem_geps/static/meta.json',
};
const MAX_INIT_AGE_MS = 48 * 3_600_000;

const ModelMeta = z.object({ last_run_initialisation_time: z.number().int() });

/**
 * Initialisation time of the latest run Open-Meteo has for a model, or null when unknown, when the
 * metadata can't be fetched, or when it is more than 48 h old (a sign the file went stale). Best
 * effort: a new run can land between this call and the data request.
 */
export async function fetchModelInitTime(model: ForecastModel | EnsembleModel): Promise<Date | null> {
  const url = META_URLS[model];
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const t = new Date(ModelMeta.parse(await res.json()).last_run_initialisation_time * 1000);
    return Date.now() - t.getTime() > MAX_INIT_AGE_MS ? null : t;
  } catch {
    return null;
  }
}

/** Anything with a location and elevation; a forecast_points row fits. */
export interface ForecastPoint {
  lat: number;
  lon: number;
  elevM: number;
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const series = z.array(z.number().nullable());

const ErrorResponse = z.object({ error: z.literal(true), reason: z.string() });

/**
 * Response schema for exactly the hourly keys requested: every key must be present and every
 * series must be as long as `time`.
 */
function hourlyResponseSchema(keys: string[], units: Record<string, string> = {}) {
  const hourly = z
    .object({
      time: z.array(z.number().int()),
      ...Object.fromEntries(keys.map((k) => [k, series])),
    })
    .superRefine((h, ctx) => {
      const n = h.time.length;
      for (const k of keys) {
        const len = (h as Record<string, unknown[]>)[k].length;
        if (len !== n) ctx.addIssue({ code: 'custom', path: [k], message: `length ${len} ≠ time length ${n}` });
      }
    });
  // A model that doesn't provide a variable reports its unit as "undefined" with an all-null series.
  const hourlyUnits = z.object(
    Object.fromEntries(Object.entries(units).map(([k, u]) => [k, z.enum([u, UNSUPPORTED])])),
  );
  return z
    .object({
      latitude: z.number(),
      longitude: z.number(),
      elevation: z.number(),
      hourly_units: hourlyUnits,
      hourly,
    })
    .superRefine((r, ctx) => {
      for (const [k, u] of Object.entries(r.hourly_units as Record<string, string>)) {
        if (u === UNSUPPORTED && (r.hourly as Record<string, unknown[]>)[k].some((v) => v !== null)) {
          ctx.addIssue({ code: 'custom', path: ['hourly_units', k], message: 'unit "undefined" but series has values' });
        }
      }
    });
}

const UNSUPPORTED = 'undefined';

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

async function getJson(url: string, attempts = 3): Promise<unknown> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      const body: unknown = await res.json().catch(() => null);
      if (res.ok) return body;
      const apiErr = ErrorResponse.safeParse(body);
      lastErr = new Error(`Open-Meteo ${res.status}: ${apiErr.success ? apiErr.data.reason : res.statusText}`);
      if (res.status < 500 && res.status !== 429) break; // bad request: retrying won't help
    } catch (err) {
      lastErr = err;
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
  }
  throw lastErr;
}

/** How far ahead to fetch: whole UTC days from today 00Z, or hours from the current hour. */
export type Horizon = { forecastDays?: number; forecastHours?: number };

function horizonDays({ forecastDays = 16, forecastHours }: Horizon): number {
  return forecastHours !== undefined ? forecastHours / 24 : forecastDays;
}

function baseParams(point: ForecastPoint, horizon: Horizon) {
  const params = new URLSearchParams({
    latitude: String(point.lat),
    longitude: String(point.lon),
    elevation: String(point.elevM),
    timezone: 'UTC',
    timeformat: 'unixtime',
  });
  if (horizon.forecastHours !== undefined) params.set('forecast_hours', String(horizon.forecastHours));
  else params.set('forecast_days', String(horizon.forecastDays ?? 16));
  return params;
}

/**
 * Approximate Open-Meteo call weight for the free-tier budget: a request counts as one call per
 * 10 variables (each model's copy of a variable counts) and per 14 days.
 */
export function estimateCallWeight(variables: number, forecastDays: number): number {
  return Math.max(1, variables / 10) * Math.max(1, forecastDays / 14);
}

// ---------------------------------------------------------------------------
// Deterministic forecast
// ---------------------------------------------------------------------------

const FORECAST_VARS = {
  qpfMm: { name: 'precipitation', unit: 'mm' },
  snowfallCmRaw: { name: 'snowfall', unit: 'cm' },
  tempC: { name: 'temperature_2m', unit: '°C' },
  t850C: { name: 'temperature_850hPa', unit: '°C' },
  t700C: { name: 'temperature_700hPa', unit: '°C' },
  freezingLevelM: { name: 'freezing_level_height', unit: 'm' },
} as const;
type ForecastField = keyof typeof FORECAST_VARS;
const FORECAST_FIELDS = Object.keys(FORECAST_VARS) as ForecastField[];

/** One hour of one model; matches forecast_hourly's raw columns. Null where the model has no value. */
export type HourlyForecast = { validTime: Date } & Record<ForecastField, number | null>;

export interface ForecastResult {
  /** Hours past a model's horizon (every field null) are dropped. */
  byModel: Record<ForecastModel, HourlyForecast[]>;
  /** Elevation Open-Meteo used for downscaling (should equal point.elevM). */
  elevationM: number;
  callWeight: number;
}

export async function fetchForecast(
  point: ForecastPoint,
  models: readonly ForecastModel[] = ALL_FORECAST_MODELS,
  horizon: Horizon = {},
): Promise<ForecastResult> {
  if (models.length === 0) throw new Error('fetchForecast: no models requested');
  const ids = models.map((m) => FORECAST_MODELS[m]);
  // A single-model response has no suffix.
  const key = (v: string, id: string) => (ids.length === 1 ? v : `${v}_${id}`);

  const keys: string[] = [];
  const units: Record<string, string> = {};
  for (const id of ids) {
    for (const { name, unit } of Object.values(FORECAST_VARS)) {
      keys.push(key(name, id));
      units[key(name, id)] = unit;
    }
  }

  const params = baseParams(point, horizon);
  params.set('hourly', Object.values(FORECAST_VARS).map((v) => v.name).join(','));
  params.set('models', ids.join(','));
  const json = hourlyResponseSchema(keys, units).parse(await getJson(`${FORECAST_URL}?${params}`));
  const hourly = json.hourly as unknown as Record<string, (number | null)[]> & { time: number[] };

  const byModel = {} as Record<ForecastModel, HourlyForecast[]>;
  models.forEach((model, mi) => {
    const id = ids[mi];
    const rows: HourlyForecast[] = [];
    hourly.time.forEach((t, i) => {
      const row = { validTime: new Date(t * 1000) } as HourlyForecast;
      let any = false;
      for (const f of FORECAST_FIELDS) {
        const v = hourly[key(FORECAST_VARS[f].name, id)][i];
        row[f] = v;
        if (v !== null) any = true;
      }
      if (any) rows.push(row);
    });
    byModel[model] = rows;
  });

  return {
    byModel,
    elevationM: json.elevation,
    callWeight: estimateCallWeight(keys.length, horizonDays(horizon)),
  };
}

// ---------------------------------------------------------------------------
// Ensemble
// ---------------------------------------------------------------------------

const MEMBER_KEY = /^precipitation(?:_member\d+)?$/;
const WINDOW_H = 6;
/** Skip a 6 h window if fewer than this share of members cover all of it. */
const MIN_MEMBER_SHARE = 0.5;

/** One 6-hour window of one ensemble; matches ensemble_6h's value columns. */
export interface Ensemble6h {
  validStart: Date;
  sweP10: number;
  sweP50: number;
  sweP90: number;
  members: number;
}

export interface EnsembleResult {
  byModel: Record<EnsembleModel, Ensemble6h[]>;
  callWeight: number;
}

const EnsembleResponse = z.object({
  latitude: z.number(),
  longitude: z.number(),
  elevation: z.number(),
  hourly_units: z.object({ precipitation: z.literal('mm') }),
  hourly: z
    .object({ time: z.array(z.number().int()), precipitation: series })
    .catchall(series)
    .superRefine((h, ctx) => {
      for (const [k, v] of Object.entries(h)) {
        if (k !== 'time' && !MEMBER_KEY.test(k)) {
          ctx.addIssue({ code: 'custom', path: [k], message: 'unexpected series' });
        } else if (v.length !== h.time.length) {
          ctx.addIssue({ code: 'custom', path: [k], message: `length ${v.length} ≠ time length ${h.time.length}` });
        }
      }
    }),
});

/** Linear-interpolated percentile (same as numpy's default). `sorted` must be ascending. */
export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) throw new Error('percentile of empty array');
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Sum each member's hourly precipitation into 6 h windows starting at 00/06/12/18 UTC, then take
 * percentiles across members. Open-Meteo stamps precipitation at the end of the hour it fell in, so
 * the window starting at 00Z holds the values stamped 01Z–06Z. A member counts toward a window
 * only if it has all six hours.
 */
export function aggregateEnsemble6h(time: number[], members: (number | null)[][]): Ensemble6h[] {
  const windowS = WINDOW_H * 3600;
  const sums = new Map<number, { total: number[]; hours: number[] }>();

  time.forEach((t, i) => {
    const start = Math.floor((t - 3600) / windowS) * windowS; // value covers [t-1h, t]
    let w = sums.get(start);
    if (!w) sums.set(start, (w = { total: members.map(() => 0), hours: members.map(() => 0) }));
    members.forEach((m, mi) => {
      const v = m[i];
      if (v !== null) {
        w.total[mi] += v;
        w.hours[mi] += 1;
      }
    });
  });

  const out: Ensemble6h[] = [];
  for (const [start, w] of [...sums].sort((a, b) => a[0] - b[0])) {
    const complete = w.total.filter((_, mi) => w.hours[mi] === WINDOW_H).sort((a, b) => a - b);
    if (complete.length === 0 || complete.length < members.length * MIN_MEMBER_SHARE) continue;
    out.push({
      validStart: new Date(start * 1000),
      sweP10: round2(percentile(complete, 0.1)),
      sweP50: round2(percentile(complete, 0.5)),
      sweP90: round2(percentile(complete, 0.9)),
      members: complete.length,
    });
  }
  return out;
}

/**
 * Ensemble liquid-equivalent precipitation as 6-hourly percentiles. `swe` here is total
 * precipitation water; splitting rain from snow is left to the blend, which knows the snow level.
 */
export async function fetchEnsemble(
  point: ForecastPoint,
  models: readonly EnsembleModel[] = ALL_ENSEMBLE_MODELS,
  horizon: Horizon = {},
): Promise<EnsembleResult> {
  const results = await Promise.all(
    models.map(async (model) => {
      const params = baseParams(point, horizon);
      params.set('hourly', 'precipitation');
      params.set('models', ENSEMBLE_MODELS[model]);
      const { hourly } = EnsembleResponse.parse(await getJson(`${ENSEMBLE_URL}?${params}`));
      const members = Object.entries(hourly)
        .filter(([k]) => k !== 'time')
        .map(([, v]) => v as (number | null)[]);
      // Open-Meteo bills every member series as a variable (a 51-member request ≈ 5 calls).
      const weight = estimateCallWeight(members.length, horizonDays(horizon));
      return { model, windows: aggregateEnsemble6h(hourly.time, members), weight };
    }),
  );
  return {
    byModel: Object.fromEntries(results.map((r) => [r.model, r.windows])) as Record<EnsembleModel, Ensemble6h[]>,
    callWeight: results.reduce((a, r) => a + r.weight, 0),
  };
}
