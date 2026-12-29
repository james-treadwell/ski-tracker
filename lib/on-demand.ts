/**
 * On-demand forecasts. An on-demand resort has no scheduled jobs: its page asks for a refresh (POST
 * /api/resorts/[slug]/refresh) when the stored forecast is missing or older than FORECAST_FRESH_MS.
 * A refresh:
 *
 * 1. claims the resort, so concurrent viewers trigger one fetch,
 * 2. reserves the whole refresh's calls from the on-demand share (lib/budget.ts) before sending
 *    anything; when the share is used up it sends nothing and reports "deferred",
 * 3. creates the resort's three forecast points if missing,
 * 4. fetches what the blend reads with the fewest calls: one multi-model request for the six
 *    deterministic models at all three points (only the fields the blend uses), and the three
 *    ensembles at the mid point; a retry reserves its own weight first,
 * 5. stores them the way the blend reads them, in one transaction: one ingest_runs row per model
 *    (source RUN_SOURCES.on_demand, resort_id set) with its forecast_hourly / ensemble_6h rows, plus
 *    an ON_DEMAND_SOURCE row holding the calls sent,
 * 6. blends that resort only.
 */
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { ON_DEMAND_SOURCE, reserveOnDemand } from './budget';
import { db } from './db/client';
import { blendedForecast, ensemble6h, forecastHourly, forecastPoints, ingestRuns, resorts } from './db/schema';
import { isFresh, type RefreshStatus } from './forecast-refresh';
import { BLEND_FIELDS } from './blend/forecast';
import { BLEND_ENSEMBLES, ENSEMBLE_DAYS, RUN_SOURCES, runBlend } from './jobs/blend';
import {
  ALL_FORECAST_MODELS,
  type CallMeter,
  type EnsembleModel,
  type EnsembleResult,
  type ForecastModel,
  type ForecastResult,
  type Horizon,
  ensembleCallWeight,
  fetchEnsembleMany,
  fetchForecastMany,
  fetchModelInitTime,
  forecastCallWeight,
} from './sources/openMeteo';

/** A claim older than this is abandoned (the route's maxDuration is 60 s), or a failed refresh's backoff. */
export const CLAIM_TTL_MS = 5 * 60_000;

/** 11 days from today 00Z reaches the blend's 240 h from any hour of today. */
const FORECAST_HORIZON: Horizon = { forecastDays: 11 };
const ENSEMBLE_HORIZON: Horizon = { forecastDays: ENSEMBLE_DAYS };
const BANDS = ['base', 'mid', 'summit'] as const;
/** forecast_hourly has 20 columns; 2,000 rows = 40k bind parameters per insert (Postgres allows 65,535). */
const INSERT_CHUNK = 2000;

/**
 * Calls one refresh sends when nothing is retried: the deterministic request is 14 fields × 6 models
 * = 84 series at 3 points (25.2; the models share one field list, so each pays for all 14), the
 * ensembles 51 + 31 + 21 members at 1 point (10.3). 35.5 in all.
 */
export const REFRESH_CALLS =
  forecastCallWeight(ALL_FORECAST_MODELS, FORECAST_HORIZON, BANDS.length, BLEND_FIELDS) +
  BLEND_ENSEMBLES.reduce((sum, m) => sum + ensembleCallWeight(m, ENSEMBLE_HORIZON, 1), 0);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface OnDemandResort {
  id: number;
  lat: number;
  lon: number;
  baseElevM: number;
  summitElevM: number;
  /** When its stored forecast was blended; null if it has none. */
  asOf: Date | null;
}

export interface StoredPoint {
  id: number;
  band: (typeof BANDS)[number];
  lat: number;
  lon: number;
  elevM: number;
}

export interface Fetched {
  /** In the order of the points fetched. */
  forecasts: ForecastResult[];
  /** At the mid point. */
  ensemble: EnsembleResult;
  initTimes: Record<ForecastModel | EnsembleModel, Date | null>;
}

/** One refresh's outcome for ingest_runs: the calls it sent, and its data if the fetch succeeded. */
export type RefreshRecord = { resortId: number; startedAt: Date; calls: number } & (
  | { points: StoredPoint[]; fetched: Fetched }
  | { error: string }
);

export interface RefreshResult {
  status: RefreshStatus;
  asOf: Date | null;
}

/** What a refresh reads and writes: the database in production (dbRefreshStore), a fake in tests. */
export interface RefreshStore {
  /** An on-demand resort by slug; null if unknown or tracked. */
  resort(slug: string): Promise<OnDemandResort | null>;
  /** Take the resort's refresh claim unless another was taken within CLAIM_TTL_MS. */
  claim(resortId: number, now: Date): Promise<boolean>;
  /** Give the claim taken at `claimedAt` back, if it's still that one. */
  release(resortId: number, claimedAt: Date): Promise<void>;
  /** Reserve calls from today's on-demand share; false (nothing reserved) when it would pass the share. */
  reserve(calls: number, now: Date): Promise<boolean>;
  /** The resort's three forecast points, created if missing. */
  points(resort: OnDemandResort): Promise<StoredPoint[]>;
  /** Record the refresh, with its data on success, in one transaction. */
  record(refresh: RefreshRecord): Promise<void>;
  /** Blend the resort from its stored refreshes; the blend's time. */
  blend(resortId: number): Promise<Date>;
}

// ---------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------

/** The three points of a resort: same location, base and summit elevations, and the mid between them. */
export function forecastPointsFor(r: Pick<OnDemandResort, 'id' | 'lat' | 'lon' | 'baseElevM' | 'summitElevM'>) {
  const elevM = { base: r.baseElevM, mid: Math.round((r.baseElevM + r.summitElevM) / 2), summit: r.summitElevM };
  return BANDS.map((band) => ({ resortId: r.id, band, lat: r.lat, lon: r.lon, elevM: elevM[band] }));
}

/** Thrown by the refresh meter when a retry's reservation is denied. */
export class OverBudget extends Error {
  constructor() {
    super('on-demand share of the Open-Meteo budget is used up for today');
  }
}

/**
 * Pays for each request attempt from `prepaid`, and reserves any shortfall (retries) before the
 * attempt is sent, so the share never pays for less than was sent. `sent` gets every attempt's weight.
 */
function refreshMeter(prepaid: number, reserve: (calls: number) => Promise<boolean>, sent: (calls: number) => void): CallMeter {
  let credit = prepaid;
  return async (calls) => {
    const fromCredit = Math.min(credit, calls);
    credit -= fromCredit; // before any await, so concurrent attempts can't spend the same credit
    const shortfall = calls - fromCredit;
    if (shortfall > 1e-6 && !(await reserve(shortfall))) throw new OverBudget();
    sent(calls);
  };
}

async function fetchRefresh(points: StoredPoint[], meter: CallMeter): Promise<Fetched> {
  const mid = points.find((p) => p.band === 'mid');
  if (!mid) throw new Error('resort has no mid point');
  const models = [...ALL_FORECAST_MODELS, ...BLEND_ENSEMBLES];
  // Settle both before throwing, so `sent` has seen every attempt by the time the refresh is recorded.
  const [forecasts, ensemble, initTimes] = await Promise.allSettled([
    fetchForecastMany(points, ALL_FORECAST_MODELS, FORECAST_HORIZON, meter, BLEND_FIELDS),
    fetchEnsembleMany([mid], BLEND_ENSEMBLES, ENSEMBLE_HORIZON, meter),
    Promise.all(models.map(fetchModelInitTime)), // metadata files: not billed
  ]);
  if (forecasts.status === 'rejected') throw forecasts.reason;
  if (ensemble.status === 'rejected') throw ensemble.reason;
  if (initTimes.status === 'rejected') throw initTimes.reason;
  return {
    forecasts: forecasts.value,
    ensemble: ensemble.value[0],
    initTimes: Object.fromEntries(models.map((m, i) => [m, initTimes.value[i]])) as Fetched['initTimes'],
  };
}

// ---------------------------------------------------------------------------
// Refresh
// ---------------------------------------------------------------------------

/**
 * Refresh an on-demand resort's forecast if it's missing or stale. Null for an unknown or tracked
 * resort. Throws if the fetch or the writes fail (after recording the calls sent).
 */
export async function refreshResort(slug: string, store: RefreshStore = dbRefreshStore, now = new Date()): Promise<RefreshResult | null> {
  const resort = await store.resort(slug);
  if (!resort) return null;
  const stored = { asOf: resort.asOf };
  if (isFresh(resort.asOf, now)) return { status: 'fresh', ...stored };
  if (!(await store.claim(resort.id, now))) return { status: 'pending', ...stored };

  // The whole refresh is paid for before anything is sent, so it never stops halfway for budget.
  if (!(await store.reserve(REFRESH_CALLS, now))) {
    await store.release(resort.id, now);
    return { status: 'deferred', ...stored };
  }

  const points = await store.points(resort);
  let calls = 0;
  const meter = refreshMeter(REFRESH_CALLS, (c) => store.reserve(c, now), (c) => void (calls += c));
  const base = { resortId: resort.id, startedAt: now };
  let fetched: Fetched;
  try {
    fetched = await fetchRefresh(points, meter);
  } catch (err) {
    await store.record({ ...base, calls, error: err instanceof Error ? err.message : String(err) });
    if (!(err instanceof OverBudget)) throw err; // the claim stays until CLAIM_TTL_MS: a backoff
    await store.release(resort.id, now);
    return { status: 'deferred', ...stored };
  }
  try {
    await store.record({ ...base, calls, points, fetched });
  } catch (err) {
    await store.record({ ...base, calls, error: `storing the refresh failed: ${err instanceof Error ? err.message : String(err)}` });
    throw err;
  }
  return { status: 'refreshed', asOf: await store.blend(resort.id) };
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

/** The statement creating (or moving, after a re-import) resorts' three forecast points. Idempotent. */
export const upsertForecastPoints = (rs: Parameters<typeof forecastPointsFor>[0][]) =>
  db
    .insert(forecastPoints)
    .values(rs.flatMap(forecastPointsFor))
    .onConflictDoUpdate({
      target: [forecastPoints.resortId, forecastPoints.band],
      set: { lat: sql`excluded.lat`, lon: sql`excluded.lon`, elevM: sql`excluded.elev_m` },
    });

/** Create (or move) a resort's three forecast points; returns them. */
export async function ensureForecastPoints(resort: Parameters<typeof forecastPointsFor>[0]): Promise<StoredPoint[]> {
  return upsertForecastPoints([resort])
    .returning({ id: forecastPoints.id, band: forecastPoints.band, lat: forecastPoints.lat, lon: forecastPoints.lon, elevM: forecastPoints.elevM });
}

/** calls_used is whole calls; round float noise off first (see trackRun). */
const wholeCalls = (calls: number) => Math.ceil(Math.round(calls * 1e6) / 1e6);

export const dbRefreshStore: RefreshStore = {
  async resort(slug) {
    const [r] = await db
      .select({
        id: resorts.id,
        lat: resorts.lat,
        lon: resorts.lon,
        baseElevM: resorts.baseElevM,
        summitElevM: resorts.summitElevM,
        asOf: sql<Date | null>`(
          SELECT max(b.computed_at) FROM ${blendedForecast} b
          JOIN ${forecastPoints} p ON p.id = b.point_id
          WHERE p.resort_id = ${resorts}.id
        )`.mapWith(blendedForecast.computedAt),
      })
      .from(resorts)
      .where(and(eq(resorts.slug, slug), eq(resorts.tier, 'on_demand')))
      .limit(1);
    return r ?? null;
  },

  async claim(resortId, now) {
    const claimed = await db
      .update(resorts)
      .set({ refreshClaimedAt: now })
      .where(
        and(
          eq(resorts.id, resortId),
          or(isNull(resorts.refreshClaimedAt), lt(resorts.refreshClaimedAt, new Date(now.getTime() - CLAIM_TTL_MS))),
        ),
      )
      .returning({ id: resorts.id });
    return claimed.length === 1;
  },

  async release(resortId, claimedAt) {
    await db
      .update(resorts)
      .set({ refreshClaimedAt: null })
      .where(and(eq(resorts.id, resortId), eq(resorts.refreshClaimedAt, claimedAt)));
  },

  reserve: (calls, now) => reserveOnDemand(calls, now),

  points: (resort) => ensureForecastPoints(resort),

  async record(refresh) {
    const finishedAt = new Date();
    const common = { resortId: refresh.resortId, startedAt: refresh.startedAt, finishedAt };
    const accounting = db.insert(ingestRuns).values({
      ...common,
      source: ON_DEMAND_SOURCE,
      status: 'error' in refresh ? 'error' : 'ok',
      error: 'error' in refresh ? refresh.error.slice(0, 2000) : null,
      callsUsed: wholeCalls(refresh.calls),
    });
    if ('error' in refresh) {
      await accounting;
      return;
    }

    // Ids first, so every run and its rows land in one transaction: a failed write leaves nothing behind.
    const { points, fetched } = refresh;
    const runs = [
      ...ALL_FORECAST_MODELS.map((model) => ({ source: RUN_SOURCES.on_demand.forecast, model })),
      ...BLEND_ENSEMBLES.map((model) => ({ source: RUN_SOURCES.on_demand.ensemble, model })),
    ];
    const { rows: ids } = await db.execute<{ id: number }>(
      sql`SELECT nextval(pg_get_serial_sequence('ingest_runs', 'id'))::int AS id FROM generate_series(1, ${runs.length})`,
    );
    const runId = new Map(runs.map((r, i) => [r.model, Number(ids[i].id)]));

    const hourly = ALL_FORECAST_MODELS.flatMap((model) =>
      fetched.forecasts.flatMap((res, i) => res.byModel[model].map((h) => ({ runId: runId.get(model)!, pointId: points[i].id, ...h }))),
    );
    const mid = points.find((p) => p.band === 'mid')!;
    const windows = BLEND_ENSEMBLES.flatMap((model) =>
      (fetched.ensemble.byModel[model] ?? []).map((w) => ({ runId: runId.get(model)!, pointId: mid.id, model, ...w })),
    );
    const hourlyInserts = [];
    for (let i = 0; i < hourly.length; i += INSERT_CHUNK) hourlyInserts.push(db.insert(forecastHourly).values(hourly.slice(i, i + INSERT_CHUNK)));
    // neon-http runs a batch as one transaction.
    await db.batch([
      db.insert(ingestRuns).values(
        runs.map((r) => ({ ...common, ...r, id: runId.get(r.model)!, initTime: fetched.initTimes[r.model], status: 'ok' })),
      ),
      ...hourlyInserts,
      ...(windows.length ? [db.insert(ensemble6h).values(windows)] : []),
      accounting,
    ]);
  },

  async blend(resortId) {
    return (await runBlend({ tier: 'on_demand', resortId })).computedAt;
  },
};
