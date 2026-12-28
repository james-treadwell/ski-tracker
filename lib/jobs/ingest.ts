/**
 * Ingest jobs called by app/api/jobs/<name>/route.ts. Each returns one RunSummary per ingest_runs row.
 */
import { and, desc, eq, notInArray, sql } from 'drizzle-orm';
import { db } from '../db/client';
import {
  avalancheDanger,
  ensemble6h,
  forecastHourly,
  forecastPoints,
  isTracked,
  nwsDiscussions,
  observations,
  observationsHourly,
  resorts,
  resortStations,
} from '../db/schema';
import { fetchAvalancheZones, ratingOf, zoneForPoint } from '../sources/avalanche';
import { fetchGridpointSnowfall, fetchLatestDiscussion } from '../sources/nws';
import {
  type EnsembleModel,
  type ForecastModel,
  type Horizon,
  fetchEnsembleMany,
  fetchForecastMany,
  fetchModelInitTime,
} from '../sources/openMeteo';
import { fetchDailyObservations, fetchHourlyObservations } from '../sources/snotel';
import { revalidateTag } from 'next/cache';
import { CONDITIONS_TAG, FORECAST_TAG, NWS_TAG } from '../queries';
import { writeSkill } from '../verify/skill';
import { openMeteoUsage, shouldSkipShortRange } from '../budget';
import { BLEND_ENSEMBLES, ENSEMBLE_DAYS, runBlend } from './blend';
import { pruneRawHourly, rollupDaily } from './rollup';
import { insertChunked, mapLimit, type RunSummary, trackRun } from './run';

/**
 * Model runs fetching from Open-Meteo at once within a job. Each run is a single batched request for
 * all its points; Open-Meteo answers bursts of parallel requests with "429: Too many concurrent requests".
 */
const MODEL_CONCURRENCY = 2;
/** forecast_hourly has 20 columns; 2,000 rows = 40k bind parameters per insert (Postgres allows 65,535). */
const INSERT_CHUNK = 2000;
const DISCUSSIONS_KEPT = 5;
/** Days re-fetched each run: enough for late QC corrections, and one failed run heals the next day. */
const SNOTEL_LOOKBACK_DAYS = 3;
/** A resort this close to an avalanche zone, but outside it, still takes that zone's rating. */
const AVY_MAX_GAP_KM = 5;

/**
 * Tracked resorts' forecast points (or just their mid points): all the scheduled Open-Meteo jobs fetch.
 * On-demand resorts' points are fetched by their own refreshes (lib/on-demand.ts).
 */
export const scheduledPoints = (band?: 'mid') =>
  db
    .select({ id: forecastPoints.id, lat: forecastPoints.lat, lon: forecastPoints.lon, elevM: forecastPoints.elevM })
    .from(forecastPoints)
    .innerJoin(resorts, eq(resorts.id, forecastPoints.resortId))
    .where(and(isTracked, band && eq(forecastPoints.band, band)));

// ---------------------------------------------------------------------------
// Open-Meteo deterministic
// ---------------------------------------------------------------------------

/**
 * What each scheduled Open-Meteo job fetches per run, at every tracked point (ensembles: every mid
 * point). lib/promotion.ts prices a tracked resort from these.
 */
export const SHORT_RANGE_RUNS: readonly [ForecastModel, Horizon][] = [
  ['hrrr', { forecastHours: 48 }],
  ['nbm', { forecastHours: 48 }],
];
export const GLOBAL_RUNS: readonly [ForecastModel, Horizon][] = [
  ['gfs', { forecastDays: 10 }],
  ['ecmwf', { forecastDays: 10 }],
  ['icon', { forecastDays: 10 }],
  ['gem', { forecastDays: 10 }],
  ['nbm', { forecastDays: 11 }],
];
/** For each of BLEND_ENSEMBLES. */
export const ENSEMBLE_HORIZON: Horizon = { forecastDays: ENSEMBLE_DAYS };

async function ingestForecastModel(model: ForecastModel, horizon: Horizon): Promise<RunSummary> {
  const initTime = await fetchModelInitTime(model);
  return trackRun({ source: 'open-meteo', model, initTime }, async ({ runId, addCalls }) => {
    const points = await scheduledPoints();
    const results = await fetchForecastMany(points, [model], horizon, addCalls);
    const rows = results.flatMap((res, i) => res.byModel[model].map((h) => ({ runId, pointId: points[i].id, ...h })));
    await insertChunked(rows, INSERT_CHUNK, (chunk) => db.insert(forecastHourly).values(chunk));
    return { rows: rows.length };
  });
}

/**
 * Today's scheduled Open-Meteo use, or 0 (don't skip) if it can't be read: a failed check shouldn't
 * stop the forecasts. On-demand refreshes have their own share and don't count here.
 */
async function scheduledCallsToday(now: Date): Promise<number> {
  try {
    return (await openMeteoUsage(now)).scheduled;
  } catch (err) {
    console.error('[budget] could not read today\'s Open-Meteo usage:', err);
    return 0;
  }
}

/**
 * Hourly: HRRR and NBM for the next 48 h at every tracked point, then the blend, then the "forecast" and
 * "conditions" cache tags are expired so the next page visit reads the new blend and the past snow it
 * archived. The blend runs even if an ingest
 * failed: it uses each model's latest good run, and the hour has moved on regardless.
 *
 * Over the scheduled share of the Open-Meteo budget (lib/budget.ts), odd UTC hours skip the
 * requests and record a "budget-skip" run instead; the blend still runs.
 */
export async function shortRange(): Promise<RunSummary[]> {
  const now = new Date();
  const used = await scheduledCallsToday(now);
  const ingests = shouldSkipShortRange(used, now)
    ? [await trackRun({ source: 'budget-skip' }, async () => ({ rows: 0 }))]
    : await mapLimit(SHORT_RANGE_RUNS, MODEL_CONCURRENCY, ([m, h]) => ingestForecastModel(m, h));
  const blend = await trackRun({ source: 'blend' }, async () => ({ rows: (await runBlend()).rows }));
  // { expire: 0 }: route handlers can't use updateTag, and 'max' would serve the old blend once more.
  if (blend.status === 'ok') {
    revalidateTag(FORECAST_TAG, { expire: 0 });
    revalidateTag(CONDITIONS_TAG, { expire: 0 });
  }
  return [...ingests, blend];
}

/** Every 6 h: GFS, ECMWF IFS, ICON and GEM to 10 days, plus NBM to 11 days. */
export async function globalModels(): Promise<RunSummary[]> {
  return mapLimit(GLOBAL_RUNS, MODEL_CONCURRENCY, ([m, h]) => ingestForecastModel(m, h));
}

// ---------------------------------------------------------------------------
// Open-Meteo ensemble
// ---------------------------------------------------------------------------

async function ingestEnsembleModel(model: EnsembleModel): Promise<RunSummary> {
  const initTime = await fetchModelInitTime(model);
  return trackRun({ source: 'open-meteo-ensemble', model, initTime }, async ({ runId, addCalls }) => {
    // Mid-mountain point only; the blend applies the ensemble spread ratio to the other bands.
    const points = await scheduledPoints('mid');
    const results = await fetchEnsembleMany(points, [model], ENSEMBLE_HORIZON, addCalls);
    const rows = results.flatMap((res, i) => res.byModel[model].map((w) => ({ runId, pointId: points[i].id, model, ...w })));
    await insertChunked(rows, INSERT_CHUNK, (chunk) => db.insert(ensemble6h).values(chunk));
    return { rows: rows.length };
  });
}

/** Every 6 h: ECMWF, GFS and GEM ensemble SWE percentiles at one point per resort. */
export async function ensemble(): Promise<RunSummary[]> {
  return mapLimit(BLEND_ENSEMBLES, MODEL_CONCURRENCY, ingestEnsembleModel);
}

// ---------------------------------------------------------------------------
// NWS
// ---------------------------------------------------------------------------

/**
 * Gridpoint snowfall for each tracked resort, stored in forecast_hourly (snowfall_cm_raw only) against the
 * resort's mid-mountain point under a run with model "nws".
 */
async function ingestNwsGridpoints(): Promise<RunSummary> {
  return trackRun({ source: 'nws', model: 'nws' }, async ({ runId, addCalls }) => {
    const targets = await db
      .select({ pointId: forecastPoints.id, office: resorts.nwsOffice, x: resorts.nwsGridX, y: resorts.nwsGridY })
      .from(resorts)
      .innerJoin(forecastPoints, and(eq(forecastPoints.resortId, resorts.id), eq(forecastPoints.band, 'mid')))
      .where(isTracked);

    const perResort = await mapLimit(targets, 4, async (t) => {
      if (!t.office || t.x === null || t.y === null) return [];
      addCalls(1);
      const grid = await fetchGridpointSnowfall(t.office, t.x, t.y);
      return grid.hours.map((h) => ({
        runId,
        pointId: t.pointId,
        validTime: h.validTime,
        snowfallCmRaw: h.snowfallMm / 10,
      }));
    });
    const rows = perResort.flat();
    await insertChunked(rows, INSERT_CHUNK, (chunk) => db.insert(forecastHourly).values(chunk));
    return { rows: rows.length };
  });
}

/** Latest AFD per tracked resort's office; keeps the newest 5 per office. */
async function ingestNwsDiscussions(): Promise<RunSummary> {
  return trackRun({ source: 'nws-afd' }, async ({ addCalls }) => {
    const offices = (await db.selectDistinct({ office: resorts.nwsOffice }).from(resorts).where(isTracked))
      .map((r) => r.office)
      .filter((o): o is string => o !== null);

    let rows = 0;
    for (const office of offices) {
      addCalls(2); // list + product
      const d = await fetchLatestDiscussion(office);
      if (!d) continue;
      const inserted = await db.insert(nwsDiscussions).values(d).onConflictDoNothing().returning({ id: nwsDiscussions.productId });
      rows += inserted.length;

      const keep = db
        .select({ id: nwsDiscussions.productId })
        .from(nwsDiscussions)
        .where(eq(nwsDiscussions.office, office))
        .orderBy(desc(nwsDiscussions.issuedAt))
        .limit(DISCUSSIONS_KEPT);
      await db.delete(nwsDiscussions).where(and(eq(nwsDiscussions.office, office), notInArray(nwsDiscussions.productId, keep)));
    }
    return { rows };
  });
}

/** Gridpoint snowfall and AFDs; the "nws" cache tag is expired when new discussions are stored. */
export async function nws(): Promise<RunSummary[]> {
  const runs = await Promise.all([ingestNwsGridpoints(), ingestNwsDiscussions()]);
  if (runs[1].status === 'ok' && runs[1].rows > 0) revalidateTag(NWS_TAG, { expire: 0 });
  return runs;
}

// ---------------------------------------------------------------------------
// Observations (daily)
// ---------------------------------------------------------------------------

/**
 * Daily: SNOTEL values and avalanche danger (then the "conditions" cache tag is expired), then the
 * rollup of raw hourly output into forecast_daily_by_model, then verification (model_skill and each
 * resort's bias ratio over the last 30 days), then the prune of raw rows from runs fetched more than
 * 48 h ago. The prune only runs if the rollup succeeded, so raw rows are never deleted before they've
 * been rolled up. Verification runs either way: older daily rows are still worth scoring.
 */
export async function dailyObservations(): Promise<RunSummary[]> {
  const fetched = await Promise.all([ingestSnotel(), ingestAvalanche()]);
  if (fetched.some((r) => r.status === 'ok')) revalidateTag(CONDITIONS_TAG, { expire: 0 });
  const rollup = await trackRun({ source: 'rollup-daily' }, async () => ({ rows: await rollupDaily() }));
  const verify = await trackRun({ source: 'verify' }, async () => ({ rows: await writeSkill() }));
  // The resort page's model table shows model_skill.
  if (verify.status === 'ok') revalidateTag(FORECAST_TAG, { expire: 0 });
  if (rollup.status !== 'ok') return [...fetched, rollup, verify];
  const prune = await trackRun({ source: 'prune-hourly' }, async () => ({ rows: await pruneRawHourly() }));
  return [...fetched, rollup, verify, prune];
}

/** Re-fetches the last few days for every station linked to a tracked resort and upserts, so late QC corrections overwrite. */
async function ingestSnotel(): Promise<RunSummary> {
  return trackRun({ source: 'snotel' }, async ({ addCalls }) => {
      const triplets = (
        await db
          .selectDistinct({ triplet: resortStations.triplet })
          .from(resortStations)
          .innerJoin(resorts, eq(resorts.id, resortStations.resortId))
          .where(isTracked)
      ).map((r) => r.triplet);
      if (triplets.length === 0) return { rows: 0 };

      const end = new Date().toISOString().slice(0, 10);
      const begin = new Date(Date.now() - SNOTEL_LOOKBACK_DAYS * 86_400_000).toISOString().slice(0, 10);
      addCalls(Math.ceil(triplets.length / 50));
      const rows = await fetchDailyObservations(triplets, begin, end);

      await insertChunked(rows, INSERT_CHUNK, (chunk) =>
        db
          .insert(observations)
          .values(chunk)
          .onConflictDoUpdate({
            target: [observations.triplet, observations.date],
            set: {
              sweMm: sql`excluded.swe_mm`,
              depthCm: sql`excluded.depth_cm`,
              precipMm: sql`excluded.precip_mm`,
              tminC: sql`excluded.tmin_c`,
              tmaxC: sql`excluded.tmax_c`,
            },
          }),
      );
      return { rows: rows.length };
  });
}

/**
 * Today's avalanche.org map layer: each tracked resort's zone by point-in-polygon on the resort's lat/lon,
 * stored on the resort (CAIC regroups zones daily), and the day's rating for every matched zone.
 * Resorts with no zone nearby get nulls.
 */
async function ingestAvalanche(): Promise<RunSummary> {
  return trackRun({ source: 'avalanche' }, async ({ addCalls }) => {
    addCalls(1);
    const zones = await fetchAvalancheZones();
    const all = await db.select({ id: resorts.id, lat: resorts.lat, lon: resorts.lon }).from(resorts).where(isTracked);

    const matches = all.map((r) => ({ resortId: r.id, zone: zoneForPoint(zones, r.lat, r.lon, AVY_MAX_GAP_KM)?.zone ?? null }));
    const ratings = new Map<string, NonNullable<ReturnType<typeof ratingOf>>>();
    for (const { zone } of matches) {
      const rating = zone && ratingOf(zone);
      if (rating) ratings.set(`${rating.centerId}/${rating.zone}/${rating.date}`, rating);
    }

    const updates = matches.map(({ resortId, zone }) =>
      db
        .update(resorts)
        .set({ avyCenterId: zone?.properties.center_id ?? null, avyZone: zone ? String(zone.id) : null })
        .where(eq(resorts.id, resortId)),
    );
    const upsert = ratings.size
      ? [
          db
            .insert(avalancheDanger)
            .values([...ratings.values()].map((r) => ({ avyCenterId: r.centerId, zone: r.zone, date: r.date, level: r.level })))
            .onConflictDoUpdate({
              target: [avalancheDanger.avyCenterId, avalancheDanger.zone, avalancheDanger.date],
              set: { level: sql`excluded.level` },
            }),
        ]
      : [];
    // One transaction, so a resort never points at a zone whose rating isn't stored yet.
    const [first, ...rest] = [...updates, ...upsert];
    if (first) await db.batch([first, ...rest]);
    return { rows: ratings.size };
  });
}

// ---------------------------------------------------------------------------
// Observations (hourly)
// ---------------------------------------------------------------------------

/**
 * Hourly: the last `hours` of SNOTEL readings for every station linked to a tracked resort, upserted so
 * a rerun overwrites rather than duplicates, and late QC corrections land. Past snow reads them, so the
 * "conditions" cache tag is expired when any were written.
 */
export async function hourlyObservations(hours = 48): Promise<RunSummary[]> {
  const run = await trackRun({ source: 'snotel-hourly' }, async ({ addCalls }) => {
    const triplets = (
      await db
        .selectDistinct({ triplet: resortStations.triplet })
        .from(resortStations)
        .innerJoin(resorts, eq(resorts.id, resortStations.resortId))
        .where(isTracked)
    ).map((r) => r.triplet);
    if (triplets.length === 0) return { rows: 0 };

    const now = new Date();
    const rows = await fetchHourlyObservations(triplets, new Date(now.getTime() - hours * 3_600_000), now, addCalls);
    await insertChunked(rows, INSERT_CHUNK, (chunk) =>
      db
        .insert(observationsHourly)
        .values(chunk)
        .onConflictDoUpdate({
          target: [observationsHourly.triplet, observationsHourly.observedAt],
          set: {
            sweMm: sql`excluded.swe_mm`,
            depthCm: sql`excluded.depth_cm`,
            tempC: sql`excluded.temp_c`,
          },
        }),
    );
    return { rows: rows.length };
  });
  if (run.status === 'ok' && run.rows > 0) revalidateTag(CONDITIONS_TAG, { expire: 0 });
  return [run];
}
