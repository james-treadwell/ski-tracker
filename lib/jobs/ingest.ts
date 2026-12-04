/**
 * Ingest jobs called by app/api/jobs/<name>/route.ts. Each returns one RunSummary per ingest_runs row.
 */
import { and, desc, eq, notInArray, sql } from 'drizzle-orm';
import { db } from '../db/client';
import {
  ensemble6h,
  forecastHourly,
  forecastPoints,
  nwsDiscussions,
  observations,
  resorts,
  resortStations,
} from '../db/schema';
import { fetchGridpointSnowfall, fetchLatestDiscussion } from '../sources/nws';
import {
  type EnsembleModel,
  type ForecastModel,
  type Horizon,
  fetchEnsemble,
  fetchForecast,
  fetchModelInitTime,
} from '../sources/openMeteo';
import { fetchDailyObservations } from '../sources/snotel';
import { pruneRawHourly, rollupDaily } from './rollup';
import { insertChunked, mapLimit, type RunSummary, trackRun } from './run';

/** Concurrent upstream requests per model; Open-Meteo's free tier allows 600 calls/min. */
const POINT_CONCURRENCY = 6;
/** forecast_hourly has 12 columns; 2,000 rows = 24k bind parameters per insert. */
const INSERT_CHUNK = 2000;
const DISCUSSIONS_KEPT = 5;
const SNOTEL_LOOKBACK_DAYS = 7;
/** Matches the blend's longest period (10d). */
const ENSEMBLE_DAYS = 10;

const pointColumns = { id: forecastPoints.id, lat: forecastPoints.lat, lon: forecastPoints.lon, elevM: forecastPoints.elevM };
const allPoints = () => db.select(pointColumns).from(forecastPoints);
const midPoints = () => db.select(pointColumns).from(forecastPoints).where(eq(forecastPoints.band, 'mid'));

// ---------------------------------------------------------------------------
// Open-Meteo deterministic
// ---------------------------------------------------------------------------

async function ingestForecastModel(model: ForecastModel, horizon: Horizon): Promise<RunSummary> {
  const initTime = await fetchModelInitTime(model);
  return trackRun({ source: 'open-meteo', model, initTime }, async ({ runId, addCalls }) => {
    const points = await allPoints();
    const perPoint = await mapLimit(points, POINT_CONCURRENCY, async (p) => {
      const res = await fetchForecast(p, [model], horizon);
      addCalls(res.callWeight);
      return res.byModel[model].map((h) => ({ runId, pointId: p.id, ...h }));
    });
    const rows = perPoint.flat();
    await insertChunked(rows, INSERT_CHUNK, (chunk) => db.insert(forecastHourly).values(chunk));
    return { rows: rows.length };
  });
}

/** Hourly: HRRR and NBM for the next 48 h at every point. TODO: re-run the blend once it exists. */
export async function shortRange(): Promise<RunSummary[]> {
  return Promise.all([ingestForecastModel('hrrr', { forecastHours: 48 }), ingestForecastModel('nbm', { forecastHours: 48 })]);
}

/** Every 6 h: GFS, ECMWF IFS, ICON and GEM to 10 days, plus NBM to 11 days. */
export async function globalModels(): Promise<RunSummary[]> {
  return Promise.all([
    ...(['gfs', 'ecmwf', 'icon', 'gem'] as const).map((m) => ingestForecastModel(m, { forecastDays: 10 })),
    ingestForecastModel('nbm', { forecastDays: 11 }),
  ]);
}

// ---------------------------------------------------------------------------
// Open-Meteo ensemble
// ---------------------------------------------------------------------------

async function ingestEnsembleModel(model: EnsembleModel): Promise<RunSummary> {
  const initTime = await fetchModelInitTime(model);
  return trackRun({ source: 'open-meteo-ensemble', model, initTime }, async ({ runId, addCalls }) => {
    // Mid-mountain point only; the blend applies the ensemble spread ratio to the other bands.
    const perPoint = await mapLimit(await midPoints(), POINT_CONCURRENCY, async (p) => {
      const res = await fetchEnsemble(p, [model], { forecastDays: ENSEMBLE_DAYS });
      addCalls(res.callWeight);
      return res.byModel[model].map((w) => ({ runId, pointId: p.id, model, ...w }));
    });
    const rows = perPoint.flat();
    await insertChunked(rows, INSERT_CHUNK, (chunk) => db.insert(ensemble6h).values(chunk));
    return { rows: rows.length };
  });
}

/** Every 6 h: ECMWF, GFS and GEM ensemble SWE percentiles at one point per resort. */
export async function ensemble(): Promise<RunSummary[]> {
  return Promise.all((['ecmwf_ens', 'gefs', 'geps'] as const).map(ingestEnsembleModel));
}

// ---------------------------------------------------------------------------
// NWS
// ---------------------------------------------------------------------------

/**
 * Gridpoint snowfall for each resort, stored in forecast_hourly (snowfall_cm_raw only) against the
 * resort's mid-mountain point under a run with model "nws".
 */
async function ingestNwsGridpoints(): Promise<RunSummary> {
  return trackRun({ source: 'nws', model: 'nws' }, async ({ runId, addCalls }) => {
    const targets = await db
      .select({ pointId: forecastPoints.id, office: resorts.nwsOffice, x: resorts.nwsGridX, y: resorts.nwsGridY })
      .from(resorts)
      .innerJoin(forecastPoints, and(eq(forecastPoints.resortId, resorts.id), eq(forecastPoints.band, 'mid')));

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

/** Latest AFD per office; keeps the newest 5 per office. */
async function ingestNwsDiscussions(): Promise<RunSummary> {
  return trackRun({ source: 'nws-afd' }, async ({ addCalls }) => {
    const offices = (await db.selectDistinct({ office: resorts.nwsOffice }).from(resorts))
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

export async function nws(): Promise<RunSummary[]> {
  return Promise.all([ingestNwsGridpoints(), ingestNwsDiscussions()]);
}

// ---------------------------------------------------------------------------
// Observations (daily)
// ---------------------------------------------------------------------------

/**
 * Daily: SNOTEL values, then the rollup of raw hourly output into forecast_daily_by_model, then the
 * prune of raw rows from runs fetched more than 48 h ago. The prune only runs if the rollup succeeded,
 * so raw rows are never deleted before they've been rolled up. TODO: avalanche danger.
 */
export async function dailyObservations(): Promise<RunSummary[]> {
  const snotel = await ingestSnotel();
  const rollup = await trackRun({ source: 'rollup-daily' }, async () => ({ rows: await rollupDaily() }));
  if (rollup.status !== 'ok') return [snotel, rollup];
  const prune = await trackRun({ source: 'prune-hourly' }, async () => ({ rows: await pruneRawHourly() }));
  return [snotel, rollup, prune];
}

/** Re-fetches the last 7 days for every linked station, so late QC corrections overwrite. */
async function ingestSnotel(): Promise<RunSummary> {
  return trackRun({ source: 'snotel' }, async ({ addCalls }) => {
      const triplets = (await db.selectDistinct({ triplet: resortStations.triplet }).from(resortStations)).map((r) => r.triplet);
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
