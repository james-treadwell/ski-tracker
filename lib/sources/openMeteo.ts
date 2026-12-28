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
  nbm: 'ncep_nbm_conus',
  gfs: 'gfs_global', // not gfs_seamless, which splices in HRRR and would double-count it
  ecmwf: 'ecmwf_ifs', // 9 km HRES
  icon: 'icon_seamless',
  gem: 'gem_seamless',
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
/**
 * Series Open-Meteo bills per ensemble request (control + members), from the docs page's table.
 * That table has no entry for `gem_global` and would count it as 1; 21 is what the response holds.
 */
export const ENSEMBLE_MEMBERS: Record<EnsembleModel, number> = { gefs: 31, ecmwf_ens: 51, icon_eps: 40, geps: 21 };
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

/** Total time spent waiting between retries; keeps a job inside its 60 s maxDuration. */
const RETRY_BUDGET_MS = 30_000;
/** Open-Meteo accepts comma-separated coordinates; ~25 URL characters per location. */
const MAX_LOCATIONS_PER_REQUEST = 100;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * GET with retries on 429 and 5xx: exponential backoff (2, 4, 8, 16 s) plus jitter, or the server's
 * Retry-After, until RETRY_BUDGET_MS of waiting is used. Open-Meteo answers busy periods (around
 * 00Z/12Z and on the hour) with "429: Too many concurrent requests", which clears within seconds.
 */
async function getJson(url: string, onAttempt?: () => void | Promise<void>): Promise<unknown> {
  let waited = 0;
  for (let attempt = 1; ; attempt++) {
    // Every attempt counts against the budget, retries and failures included. A meter that throws
    // (on-demand share used up) stops the request before it's sent.
    await onAttempt?.();
    let err: Error;
    let retryAfterMs: number | null = null;
    let res: Response | null = null;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      err = e instanceof Error ? e : new Error(String(e)); // network error or timeout: retry
    }
    if (res) {
      const body: unknown = await res.json().catch(() => null);
      if (res.ok) return body;
      const apiErr = ErrorResponse.safeParse(body);
      err = new Error(`Open-Meteo ${res.status}: ${apiErr.success ? apiErr.data.reason : res.statusText}`);
      if (res.status < 500 && res.status !== 429) throw err; // bad request: retrying won't help
      const ra = Number(res.headers.get('retry-after'));
      if (Number.isFinite(ra) && ra > 0) retryAfterMs = ra * 1000;
    }
    const delay = retryAfterMs ?? Math.min(16_000, 1_000 * 2 ** attempt) + Math.random() * 1_000;
    if (waited + delay > RETRY_BUDGET_MS) throw new Error(`${err!.message} (gave up after ${attempt} attempts)`);
    waited += delay;
    await sleep(delay);
  }
}

const LocationMeta = z.object({ location_id: z.number().int().nonnegative().optional() });

/**
 * Fetch one request's worth of locations. A single location comes back as an object, several as an
 * array; each element after the first carries location_id (its index in the request). Returns the
 * parsed elements in request order.
 */
async function getLocations<T>(
  url: string,
  count: number,
  schema: z.ZodType<T>,
  onAttempt?: () => void | Promise<void>,
): Promise<T[]> {
  const body = await getJson(url, onAttempt);
  const items: unknown[] = Array.isArray(body) ? body : [body];
  if (items.length !== count) throw new Error(`Open-Meteo returned ${items.length} locations, expected ${count}`);
  const ordered = new Array<unknown>(count);
  items.forEach((item, i) => {
    const id = LocationMeta.parse(item).location_id ?? i;
    if (id >= count || ordered[id] !== undefined) throw new Error(`Open-Meteo returned bad location_id ${id}`);
    ordered[id] = item;
  });
  return ordered.map((item, i) => {
    const r = schema.safeParse(item);
    if (!r.success) throw new Error(`Open-Meteo location ${i}: ${z.prettifyError(r.error)}`);
    return r.data;
  });
}

const chunk = <T>(xs: readonly T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** How far ahead to fetch: whole UTC days from today 00Z, or hours from the current hour. */
export type Horizon = { forecastDays?: number; forecastHours?: number };

function horizonDays({ forecastDays = 16, forecastHours }: Horizon): number {
  return forecastHours !== undefined ? forecastHours / 24 : forecastDays;
}

function baseParams(points: readonly ForecastPoint[], horizon: Horizon) {
  const params = new URLSearchParams({
    latitude: points.map((p) => p.lat).join(','),
    longitude: points.map((p) => p.lon).join(','),
    elevation: points.map((p) => p.elevM).join(','),
    timezone: 'UTC',
    timeformat: 'unixtime',
  });
  if (horizon.forecastHours !== undefined) params.set('forecast_hours', String(horizon.forecastHours));
  else params.set('forecast_days', String(horizon.forecastDays ?? 16));
  return params;
}

/**
 * Open-Meteo calls one request counts as, the same formula as the "equivalent to N calls" note on
 * its docs pages (open-meteo-website, results-preview.svelte):
 *
 *   max(1, max(S / 10, days / 14 × S / 10)) × locations
 *
 * where S is variables × models (ensemble members count as models). So 10 series and 14 days fit in
 * one call per location; past that, it scales.
 */
export function callWeight({ series, days, locations }: { series: number; days: number; locations: number }): number {
  const v = series / 10;
  return Math.max(1, Math.max(v, (days / 14) * v)) * locations;
}

/** Called with each request attempt's weight in calls before it's sent; throwing stops the request. */
export type CallMeter = (calls: number) => void | Promise<void>;

// ---------------------------------------------------------------------------
// Deterministic forecast
// ---------------------------------------------------------------------------

interface ForecastVar {
  name: string;
  unit: string;
  /** The models that provide it; absent means every model. The others answer with an all-null series. */
  models?: readonly ForecastModel[];
}

/** NBM and ECMWF return no pressure-level variables. */
const UPPER_AIR_MODELS: readonly ForecastModel[] = ['hrrr', 'gfs', 'icon', 'gem'];

const FORECAST_VARS = {
  qpfMm: { name: 'precipitation', unit: 'mm' },
  snowfallCmRaw: { name: 'snowfall', unit: 'cm' },
  tempC: { name: 'temperature_2m', unit: '°C' },
  t850C: { name: 'temperature_850hPa', unit: '°C', models: UPPER_AIR_MODELS },
  t700C: { name: 'temperature_700hPa', unit: '°C', models: UPPER_AIR_MODELS },
  freezingLevelM: { name: 'freezing_level_height', unit: 'm', models: ['hrrr', 'gfs', 'icon'] },
  rhPct: { name: 'relative_humidity_2m', unit: '%' },
  cloudPct: { name: 'cloud_cover', unit: '%' },
  weatherCode: { name: 'weather_code', unit: 'wmo code' },
  windKph: { name: 'wind_speed_10m', unit: 'km/h' },
  gustKph: { name: 'wind_gusts_10m', unit: 'km/h' },
  windDirDeg: { name: 'wind_direction_10m', unit: '°' },
  wind850Kph: { name: 'wind_speed_850hPa', unit: 'km/h', models: UPPER_AIR_MODELS },
  wind850DirDeg: { name: 'wind_direction_850hPa', unit: '°', models: UPPER_AIR_MODELS },
  wind700Kph: { name: 'wind_speed_700hPa', unit: 'km/h', models: UPPER_AIR_MODELS },
  wind700DirDeg: { name: 'wind_direction_700hPa', unit: '°', models: UPPER_AIR_MODELS },
} as const satisfies Record<string, ForecastVar>;
export type ForecastField = keyof typeof FORECAST_VARS;
const ALL_FIELDS = Object.keys(FORECAST_VARS) as ForecastField[];
/** What the scheduled jobs fetch: everything but t850C, which nothing reads. */
const DEFAULT_FIELDS = ALL_FIELDS.filter((f) => f !== 't850C');

const provides = (model: ForecastModel, field: ForecastField) => {
  const { models } = FORECAST_VARS[field] as ForecastVar;
  return !models || models.includes(model);
};

/** The fields in `wanted` that `model` provides. */
export function fieldsFor(model: ForecastModel, wanted: readonly ForecastField[] = DEFAULT_FIELDS): ForecastField[] {
  return wanted.filter((f) => provides(model, f));
}

/**
 * The `hourly` list of one request: the wanted fields at least one of its models provides. Open-Meteo
 * shares the list across a request's models and bills every variable once per model, so a multi-model
 * request pays for each model's missing fields too.
 */
function requestFields(models: readonly ForecastModel[], wanted: readonly ForecastField[]): ForecastField[] {
  return wanted.filter((f) => models.some((m) => provides(m, f)));
}

/** Weight of one fetchForecastMany request: each requested field counts as a series per model. */
export function forecastCallWeight(
  models: readonly ForecastModel[],
  horizon: Horizon,
  locations: number,
  fields: readonly ForecastField[] = DEFAULT_FIELDS,
): number {
  const series = requestFields(models, fields).length * models.length;
  return callWeight({ series, days: horizonDays(horizon), locations });
}

/** One hour of one model; matches forecast_hourly's raw columns. Null where the model has no value or it wasn't requested. */
export type HourlyForecast = { validTime: Date } & Record<ForecastField, number | null>;

export interface ForecastResult {
  /** Hours past a model's horizon (every field null) are dropped. */
  byModel: Record<ForecastModel, HourlyForecast[]>;
  /** Elevation Open-Meteo used for downscaling (should equal point.elevM). */
  elevationM: number;
}

export async function fetchForecast(
  point: ForecastPoint,
  models: readonly ForecastModel[] = ALL_FORECAST_MODELS,
  horizon: Horizon = {},
  meter?: CallMeter,
): Promise<ForecastResult> {
  return (await fetchForecastMany([point], models, horizon, meter))[0];
}

/**
 * Forecasts for many points, up to 100 per request (one request instead of one per point). Results
 * are in the same order as `points`. `meter` gets each request attempt's call weight. `fields` narrows
 * the variables requested (and paid for); a model's fields it doesn't provide are never requested
 * for it alone, and come back null like the fields left out.
 */
export async function fetchForecastMany(
  points: readonly ForecastPoint[],
  models: readonly ForecastModel[] = ALL_FORECAST_MODELS,
  horizon: Horizon = {},
  meter?: CallMeter,
  fields: readonly ForecastField[] = DEFAULT_FIELDS,
): Promise<ForecastResult[]> {
  if (models.length === 0) throw new Error('fetchForecast: no models requested');
  const requested = requestFields(models, fields);
  if (requested.length === 0) throw new Error('fetchForecast: no fields requested');
  if (points.length === 0) return [];
  const ids = models.map((m) => FORECAST_MODELS[m]);
  // A single-model response has no suffix.
  const key = (v: string, id: string) => (ids.length === 1 ? v : `${v}_${id}`);

  const keys: string[] = [];
  const units: Record<string, string> = {};
  for (const id of ids) {
    for (const f of requested) {
      const { name, unit } = FORECAST_VARS[f];
      keys.push(key(name, id));
      units[key(name, id)] = unit;
    }
  }

  const schema = hourlyResponseSchema(keys, units);
  const parsed = [];
  for (const batch of chunk(points, MAX_LOCATIONS_PER_REQUEST)) {
    const params = baseParams(batch, horizon);
    params.set('hourly', requested.map((f) => FORECAST_VARS[f].name).join(','));
    params.set('models', ids.join(','));
    const weight = forecastCallWeight(models, horizon, batch.length, fields);
    parsed.push(...(await getLocations(`${FORECAST_URL}?${params}`, batch.length, schema, () => meter?.(weight))));
  }
  return parsed.map((json) => toForecastResult(json, models, ids, key, fields));
}

function toForecastResult(
  json: { elevation: number; hourly: unknown },
  models: readonly ForecastModel[],
  ids: string[],
  key: (v: string, id: string) => string,
  fields: readonly ForecastField[],
): ForecastResult {
  const hourly = json.hourly as Record<string, (number | null)[]> & { time: number[] };
  const byModel = {} as Record<ForecastModel, HourlyForecast[]>;
  models.forEach((model, mi) => {
    const id = ids[mi];
    const own = fieldsFor(model, fields);
    const rows: HourlyForecast[] = [];
    hourly.time.forEach((t, i) => {
      const row = { validTime: new Date(t * 1000) } as HourlyForecast;
      let any = false;
      for (const f of ALL_FIELDS) {
        const v = own.includes(f) ? hourly[key(FORECAST_VARS[f].name, id)][i] : null;
        row[f] = v;
        if (v !== null) any = true;
      }
      if (any) rows.push(row);
    });
    byModel[model] = rows;
  });

  return { byModel, elevationM: json.elevation };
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
}

/** Weight of one fetchEnsembleMany request for one model: every member counts as a series. */
export function ensembleCallWeight(model: EnsembleModel, horizon: Horizon, locations: number): number {
  return callWeight({ series: ENSEMBLE_MEMBERS[model], days: horizonDays(horizon), locations });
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
  meter?: CallMeter,
): Promise<EnsembleResult> {
  return (await fetchEnsembleMany([point], models, horizon, meter))[0];
}

/**
 * Ensemble percentiles for many points: one request per model per 100 points (models one after
 * another, since multi-model ensemble responses rename series). Results follow `points` order.
 * `meter` gets each request attempt's call weight, counting every member as a series.
 */
export async function fetchEnsembleMany(
  points: readonly ForecastPoint[],
  models: readonly EnsembleModel[] = ALL_ENSEMBLE_MODELS,
  horizon: Horizon = {},
  meter?: CallMeter,
): Promise<EnsembleResult[]> {
  const out: EnsembleResult[] = points.map(() => ({ byModel: {} as Record<EnsembleModel, Ensemble6h[]> }));
  for (const model of models) {
    let offset = 0;
    for (const batch of chunk(points, MAX_LOCATIONS_PER_REQUEST)) {
      const params = baseParams(batch, horizon);
      params.set('hourly', 'precipitation');
      params.set('models', ENSEMBLE_MODELS[model]);
      const weight = ensembleCallWeight(model, horizon, batch.length);
      const locations = await getLocations(`${ENSEMBLE_URL}?${params}`, batch.length, EnsembleResponse, () => meter?.(weight));
      locations.forEach(({ hourly }, i) => {
        const members = Object.entries(hourly)
          .filter(([k]) => k !== 'time')
          .map(([, v]) => v as (number | null)[]);
        out[offset + i].byModel[model] = aggregateEnsemble6h(hourly.time, members);
      });
      offset += batch.length;
    }
  }
  return out;
}
