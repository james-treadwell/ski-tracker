/**
 * Daily rollup of raw forecast_hourly into forecast_daily_by_model, and the 48 h prune of raw rows.
 *
 * Day boundary: SNOTEL. Every SNOTEL station reports on UTC−8 (Pacific Standard Time, no DST), and a
 * daily value for date D is the reading at the midnight that ends D, so observations.precip_mm for D
 * is what fell from D 08:00Z to D+1 08:00Z. Forecast days use exactly that window.
 *
 * Hour stamps: Open-Meteo stamps precipitation at the end of the hour it fell in (t covers t−1h..t);
 * NWS gridpoint hours are stamped at their start (t covers t..t+1h). Shifting by 9 h and 8 h
 * respectively and taking the UTC date puts each hour in its SNOTEL day.
 */
import { sql } from 'drizzle-orm';
import { db } from '../db/client';

/** SNOTEL's fixed UTC offset, in hours (UTC−8). */
export const SNOTEL_UTC_OFFSET_H = -8;
/** Rain/snow partition on the band's 2 m temperature: all snow at or below, all rain at or above. */
export const SNOW_FRACTION_FULL_C = 0;
export const SNOW_FRACTION_NONE_C = 2;
export const RAW_RETENTION_H = 48;

/** Share of an hour's precipitation that falls as snow at a 2 m temperature (°C). Mirrors the SQL. */
export function snowFraction(tempC: number): number {
  const f = (SNOW_FRACTION_NONE_C - tempC) / (SNOW_FRACTION_NONE_C - SNOW_FRACTION_FULL_C);
  return Math.min(1, Math.max(0, f));
}

/**
 * One row per (point, model, run init date, valid SNOTEL day), from the latest run of that model on
 * that init date. Only complete days (all 24 hours) that start after the model's init time are
 * included, so a 48 h short-range run or a partial first day can't roll up as an undercount.
 *
 * - swe_mm: snow-phase precipitation (qpf × snow fraction); null unless all 24 hours have qpf
 *   (NWS gridpoint rows carry snowfall only).
 * - snow_cm: the model's own snowfall, summed.
 * - lead_days: 1 = first full SNOTEL day starting after init.
 * - init_date: UTC date of the model's init time (ingest start time where the init is unknown).
 */
const dailyRows = sql`
  WITH runs AS (
    SELECT id,
           model,
           coalesce(init_time, started_at) AS init_ts,
           (coalesce(init_time, started_at) AT TIME ZONE 'UTC')::date AS init_date,
           CASE WHEN source = 'nws' THEN ${-SNOTEL_UTC_OFFSET_H}::int ELSE ${1 - SNOTEL_UTC_OFFSET_H}::int END AS shift_h
    FROM ingest_runs
    WHERE status = 'ok' AND model IS NOT NULL AND source IN ('open-meteo', 'nws')
  ),
  days AS (
    SELECT h.run_id, h.point_id, r.model, r.init_ts, r.init_date,
           ((h.valid_time - make_interval(hours => r.shift_h)) AT TIME ZONE 'UTC')::date AS valid_date,
           count(*) AS n_hours,
           count(h.qpf_mm) AS n_qpf,
           sum(h.qpf_mm * CASE
                 WHEN h.temp_c IS NOT NULL
                   THEN least(1, greatest(0, (${SNOW_FRACTION_NONE_C}::real - h.temp_c) / ${SNOW_FRACTION_NONE_C - SNOW_FRACTION_FULL_C}::real))
                 WHEN h.snowfall_cm_raw > 0 THEN 1
                 ELSE 0
               END) AS swe_mm,
           sum(h.snowfall_cm_raw) AS snow_cm
    FROM forecast_hourly h
    JOIN runs r ON r.id = h.run_id
    GROUP BY 1, 2, 3, 4, 5, 6
  ),
  eligible AS (
    SELECT *, ((valid_date + make_time(${-SNOTEL_UTC_OFFSET_H}::int, 0, 0)) AT TIME ZONE 'UTC') AS day_start
    FROM days
    WHERE n_hours = 24
  ),
  latest AS (
    SELECT DISTINCT ON (point_id, model, init_date, valid_date) *
    FROM eligible
    WHERE day_start >= init_ts
    ORDER BY point_id, model, init_date, valid_date, init_ts DESC, run_id DESC
  )
  SELECT point_id,
         model,
         init_date,
         valid_date,
         (floor(extract(epoch FROM day_start - init_ts) / 86400) + 1)::int AS lead_days,
         CASE WHEN n_qpf = 24 THEN round(swe_mm::numeric, 2) END AS swe_mm,
         round(snow_cm::numeric, 2) AS snow_cm
  FROM latest
`;

/**
 * Upsert every complete day still present in forecast_hourly. Runs daily before the prune, and each
 * run stays for 48 h, so every init date is rolled up at least once after its last run lands.
 * Returns the number of rows written.
 */
export async function rollupDaily(): Promise<number> {
  const res = await db.execute(sql`
    INSERT INTO forecast_daily_by_model (point_id, model, init_date, valid_date, lead_days, swe_mm, snow_cm)
    ${dailyRows}
    ON CONFLICT (point_id, model, init_date, valid_date) DO UPDATE
      SET lead_days = excluded.lead_days, swe_mm = excluded.swe_mm, snow_cm = excluded.snow_cm
  `);
  return res.rowCount ?? 0;
}

/** Same rows as rollupDaily would write, without writing them (for checks and tests). */
export async function previewDaily() {
  const res = await db.execute(dailyRows);
  return res.rows as {
    point_id: number;
    model: string;
    init_date: string;
    valid_date: string;
    lead_days: number;
    swe_mm: string | null;
    snow_cm: string | null;
  }[];
}

/** Delete raw hourly rows from runs fetched more than 48 h ago. Returns rows deleted. */
export async function pruneRawHourly(): Promise<number> {
  const res = await db.execute(sql`
    DELETE FROM forecast_hourly
    WHERE run_id IN (
      SELECT id FROM ingest_runs WHERE started_at < now() - make_interval(hours => ${RAW_RETENTION_H})
    )
  `);
  return res.rowCount ?? 0;
}
