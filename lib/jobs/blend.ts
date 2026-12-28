/**
 * The blend step: load each model's latest output for every point in a scope, blend it (lib/blend)
 * and replace the scope's blended_forecast rows. Tracked resorts are blended at the end of the
 * short-range job; an on-demand resort after each of its refreshes (lib/on-demand.ts).
 */
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db/client';
import { blendArchive, blendedForecast, forecastHourly, forecastPoints, isTracked, modelSkill, resorts } from '../db/schema';
import { BLEND_FIELDS, type BlendedRow, type EnsembleWindow, HORIZON_H, type ModelSeries, archiveRows, blendPoint } from '../blend/forecast';
import { type SkillRow, skillWeightsFor } from '../blend/weights';
import type { ForecastModel } from '../sources/openMeteo';

/** blended_forecast has 19 columns; 2,000 rows = 38k bind parameters per insert (Postgres allows 65,535). */
const UPSERT_CHUNK = 2000;
/** Raw hourly rows are pruned after 48 h, so no usable run is older. */
const RUN_LOOKBACK_H = 48;
/** NBM's hourly short-range run stops at 48 h; a run reaching past this is a long-range one. */
const SHORT_RANGE_H = 72;

function chunks<T>(values: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += UPSERT_CHUNK) out.push(values.slice(i, i + UPSERT_CHUNK));
  return out;
}

/** `AND <column> IN (...)` when ids are given; nothing (all rows) when they aren't. */
const inIds = (column: string, ids?: readonly number[]) =>
  ids ? sql`AND ${sql.raw(column)} IN (${sql.join(ids.length ? ids.map((id) => sql`${id}`) : [sql`NULL`], sql`, `)})` : sql``;

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/**
 * Which resorts a blend covers, and whose ingest_runs it reads:
 * - tracked: every tracked resort (or just `resortId`), from the scheduled jobs' runs, which cover
 *   every tracked point.
 * - on_demand: one resort, from its own refreshes (lib/on-demand.ts).
 */
export type BlendScope = { tier: 'tracked'; resortId?: number } | { tier: 'on_demand'; resortId: number };
export const TRACKED: BlendScope = { tier: 'tracked' };

/** ingest_runs.source of the raw model output each tier's blend reads. */
export const RUN_SOURCES = {
  tracked: { forecast: 'open-meteo', ensemble: 'open-meteo-ensemble' },
  on_demand: { forecast: 'on-demand', ensemble: 'on-demand-ensemble' },
} as const;

/** The ensembles the blend pools, and how far ahead they're fetched (the blend's longest period, 10d). */
export const BLEND_ENSEMBLES = ['ecmwf_ens', 'gefs', 'geps'] as const;
export const ENSEMBLE_DAYS = 10;

/** WHERE condition on ingest_runs for the scope's runs of one kind. */
const runsOf = (scope: BlendScope, kind: 'forecast' | 'ensemble') =>
  scope.tier === 'tracked'
    ? sql`source = ${RUN_SOURCES.tracked[kind]}`
    : sql`source = ${RUN_SOURCES.on_demand[kind]} AND resort_id = ${scope.resortId}`;

/** forecast_hourly's column for each of BLEND_FIELDS. */
const blendColumns = BLEND_FIELDS.map((field) => ({ field, column: sql.identifier(forecastHourly[field].name) }));

/**
 * Hourly series per point and model, newest run first for each hour. Candidate runs per model are
 * the latest one plus the latest that reaches past 72 h, so NBM's 48 h hourly run doesn't hide its
 * 11-day run's later hours.
 */
export async function loadSeries(startS: number, scope: BlendScope): Promise<Map<number, ModelSeries[]>> {
  const from = new Date(startS * 1000).toISOString();
  const to = new Date((startS + HORIZON_H * 3600) * 1000).toISOString();
  const { rows } = await db.execute(sql`
    WITH runs AS (
      SELECT id, model, coalesce(init_time, started_at) AS issued
      FROM ingest_runs
      WHERE ${runsOf(scope, 'forecast')} AND status = 'ok'
        AND started_at > now() - make_interval(hours => ${RUN_LOOKBACK_H})
    ),
    latest AS (
      SELECT DISTINCT ON (model) id FROM runs ORDER BY model, issued DESC, id DESC
    ),
    latest_long AS (
      SELECT DISTINCT ON (model) id FROM runs r
      WHERE EXISTS (
        SELECT 1 FROM forecast_hourly f
        WHERE f.run_id = r.id AND f.valid_time > now() + make_interval(hours => ${SHORT_RANGE_H})
      )
      ORDER BY model, issued DESC, id DESC
    ),
    hours AS (
      SELECT DISTINCT ON (f.point_id, r.model, f.valid_time)
        f.point_id, r.model, f.valid_time, r.issued,
        ${sql.join(blendColumns.map(({ column }) => sql`f.${column}`), sql`, `)}
      FROM forecast_hourly f
      JOIN runs r ON r.id = f.run_id
      WHERE f.run_id IN (SELECT id FROM latest UNION SELECT id FROM latest_long)
        AND f.valid_time > ${from}::timestamptz AND f.valid_time <= ${to}::timestamptz
        ${scope.resortId === undefined ? sql`` : sql`AND f.point_id IN (SELECT id FROM forecast_points WHERE resort_id = ${scope.resortId})`}
      ORDER BY f.point_id, r.model, f.valid_time, r.issued DESC, r.id DESC
    )
    SELECT point_id, model,
      array_agg(extract(epoch FROM valid_time)::float8 ORDER BY valid_time) AS t,
      array_agg((extract(epoch FROM valid_time - issued) / 3600)::float8 ORDER BY valid_time) AS lead_h,
      ${sql.join(blendColumns.map(({ field, column }) => sql`array_agg(${column}::float8 ORDER BY valid_time) AS ${sql.identifier(field)}`), sql`, `)}
    FROM hours
    GROUP BY point_id, model
  `);

  const byPoint = new Map<number, ModelSeries[]>();
  for (const r of rows as Record<string, unknown[] | unknown>[]) {
    const arr = (k: string) => (r[k] as unknown[]).map(num);
    const pointId = Number(r.point_id);
    const series = {
      model: r.model as ForecastModel,
      t: arr('t') as number[],
      leadH: arr('lead_h') as number[],
      ...Object.fromEntries(BLEND_FIELDS.map((f) => [f, arr(f)])),
    } as ModelSeries;
    byPoint.set(pointId, [...(byPoint.get(pointId) ?? []), series]);
  }
  return byPoint;
}

/** Each ensemble's latest run, by resort (the ensemble is fetched at the mid point only). */
export async function loadEnsemble(startS: number, scope: BlendScope): Promise<Map<number, EnsembleWindow[]>> {
  const from = new Date((startS - 6 * 3600) * 1000).toISOString();
  const { rows } = await db.execute(sql`
    WITH latest AS (
      SELECT DISTINCT ON (model) id
      FROM ingest_runs
      WHERE ${runsOf(scope, 'ensemble')} AND status = 'ok'
      ORDER BY model, coalesce(init_time, started_at) DESC, id DESC
    )
    SELECT p.resort_id, e.model, extract(epoch FROM e.valid_start)::float8 AS valid_start,
      e.swe_p10::float8 AS p10, e.swe_p50::float8 AS p50, e.swe_p90::float8 AS p90, e.members
    FROM ensemble_6h e
    JOIN forecast_points p ON p.id = e.point_id
    WHERE e.run_id IN (SELECT id FROM latest) AND e.valid_start > ${from}::timestamptz
      ${scope.resortId === undefined ? sql`` : sql`AND p.resort_id = ${scope.resortId}`}
      AND e.swe_p10 IS NOT NULL AND e.swe_p50 IS NOT NULL AND e.swe_p90 IS NOT NULL
  `);

  const byResort = new Map<number, EnsembleWindow[]>();
  for (const r of rows as Record<string, unknown>[]) {
    const resortId = Number(r.resort_id);
    const w: EnsembleWindow = {
      model: String(r.model),
      validStart: Number(r.valid_start),
      p10: Number(r.p10),
      p50: Number(r.p50),
      p90: Number(r.p90),
      members: Number(r.members),
    };
    byResort.set(resortId, [...(byResort.get(resortId) ?? []), w]);
  }
  return byResort;
}

/** Top of the current hour, unix seconds. */
export const currentHourS = (now = Date.now()) => Math.floor(now / 3_600_000) * 3600;

/** Each resort's model_skill rows from its latest window; resorts without any are absent. */
export async function loadSkill(resortIds?: readonly number[]): Promise<Map<number, SkillRow[]>> {
  const rows = await db
    .select({ resortId: modelSkill.resortId, model: modelSkill.model, leadBucket: modelSkill.leadBucket, maeMm: modelSkill.maeMm, n: modelSkill.n })
    .from(modelSkill)
    .where(
      sql`${modelSkill.windowEnd} = (SELECT max(s.window_end) FROM ${modelSkill} s WHERE s.resort_id = ${modelSkill.resortId}) ${inIds('model_skill.resort_id', resortIds)}`,
    );
  const byResort = new Map<number, SkillRow[]>();
  for (const { resortId, ...r } of rows) byResort.set(resortId, [...(byResort.get(resortId) ?? []), r]);
  return byResort;
}

function scopePoints(scope: BlendScope) {
  const q = db
    .select({ id: forecastPoints.id, resortId: forecastPoints.resortId, elevM: forecastPoints.elevM, band: forecastPoints.band })
    .from(forecastPoints)
    .innerJoin(resorts, eq(resorts.id, forecastPoints.resortId));
  if (scope.tier === 'on_demand') return q.where(eq(forecastPoints.resortId, scope.resortId));
  return q.where(and(isTracked, scope.resortId === undefined ? undefined : eq(forecastPoints.resortId, scope.resortId)));
}

/** Blend every point in the scope with its resort's skill-based weights; no writes. */
export async function computeBlend(
  scope: BlendScope = TRACKED,
  startS = currentHourS(),
): Promise<{ pointIds: number[]; rows: (BlendedRow & { pointId: number })[] }> {
  const [points, series, ensemble, skill] = await Promise.all([
    scopePoints(scope),
    loadSeries(startS, scope),
    loadEnsemble(startS, scope),
    loadSkill(scope.resortId === undefined ? undefined : [scope.resortId]),
  ]);
  const weightFor = new Map([...skill].map(([resortId, rows]) => [resortId, skillWeightsFor(rows)]));
  const rows = points.flatMap((p) =>
    blendPoint({
      elevM: p.elevM,
      summit: p.band === 'summit',
      startS,
      series: series.get(p.id) ?? [],
      ensemble: ensemble.get(p.resortId) ?? [],
      weightFor: weightFor.get(p.resortId),
    }).map((row) => ({ pointId: p.id, ...row })),
  );
  return { pointIds: points.map((p) => p.id), rows };
}

/**
 * Blend a scope and replace its blended_forecast rows in one transaction: upsert every row with the
 * same computed_at, then delete the scope's rows from earlier blends (past hours, periods no longer
 * covered). Other resorts' rows are left alone. The same transaction upserts the next 6 hours into
 * blend_archive, where a shorter lead replaces a longer one and nothing is deleted. Returns rows
 * written to blended_forecast and their computed_at.
 */
export async function runBlend(scope: BlendScope = TRACKED): Promise<{ rows: number; computedAt: Date }> {
  const startS = currentHourS();
  const { pointIds, rows } = await computeBlend(scope, startS);
  if (rows.length === 0) throw new Error('blend produced no rows; is there recent forecast_hourly data?');

  const computedAt = new Date();
  const values = rows.map((r) => ({ ...r, computedAt }));
  const upserts = [];
  for (const chunk of chunks(values)) {
    upserts.push(
      db
        .insert(blendedForecast)
        .values(chunk)
        .onConflictDoUpdate({
          target: [blendedForecast.pointId, blendedForecast.period, blendedForecast.validStart],
          set: {
            validEnd: sql`excluded.valid_end`,
            snowP10Cm: sql`excluded.snow_p10_cm`,
            snowP50Cm: sql`excluded.snow_p50_cm`,
            snowP90Cm: sql`excluded.snow_p90_cm`,
            sweP50Mm: sql`excluded.swe_p50_mm`,
            snowLevelM: sql`excluded.snow_level_m`,
            confidence: sql`excluded.confidence`,
            confidenceLevel: sql`excluded.confidence_level`,
            tempC: sql`excluded.temp_c`,
            windKph: sql`excluded.wind_kph`,
            gustKph: sql`excluded.gust_kph`,
            windDirDeg: sql`excluded.wind_dir_deg`,
            rhPct: sql`excluded.rh_pct`,
            cloudPct: sql`excluded.cloud_pct`,
            weatherCode: sql`excluded.weather_code`,
            computedAt: sql`excluded.computed_at`,
          },
        }),
    );
  }
  for (const chunk of chunks(archiveRows(rows, startS))) {
    upserts.push(
      db
        .insert(blendArchive)
        .values(chunk)
        .onConflictDoUpdate({
          target: [blendArchive.pointId, blendArchive.validTime],
          set: {
            snowCm: sql`excluded.snow_cm`,
            sweMm: sql`excluded.swe_mm`,
            tempC: sql`excluded.temp_c`,
            leadH: sql`excluded.lead_h`,
          },
          // An older blend finishing late can't replace a shorter lead.
          setWhere: sql`excluded.lead_h <= ${blendArchive}.lead_h`,
        }),
    );
  }
  const prune = db
    .delete(blendedForecast)
    .where(and(inArray(blendedForecast.pointId, pointIds), lt(blendedForecast.computedAt, computedAt)));
  // neon-http runs a batch as one transaction, so readers never see a half-written blend.
  await db.batch([upserts[0], ...upserts.slice(1), prune]);
  return { rows: rows.length, computedAt };
}
