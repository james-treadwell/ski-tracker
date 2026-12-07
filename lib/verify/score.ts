/**
 * Forecast errors against SNOTEL, one per (resort, model, init date, valid day): the raw material for
 * model_skill.
 *
 * Observed: the day's SNOTEL precip increment (observations.precip_mm), as a weighted mean over the
 * resort's linked stations (resort_stations.weight), counting only stations whose max temperature
 * stayed at or below COLD_TMAX_C, so the precip fell as snow. A day with no such station is skipped.
 *
 * Forecast: the model's swe_mm for the day (forecast_daily_by_model) at the resort's forecast point
 * closest in elevation to its stations. On cold days every band's snow fraction is ~1, so the choice
 * of band barely matters; picking the nearest keeps it honest when it does.
 *
 * Error = forecast − observed (positive = the model was too wet). Lead = valid day − init date, in
 * days. Days where both are near zero are skipped: there are far more dry days than snowy ones, and
 * counting them would make every model look skilled.
 *
 * Both sides use the SNOTEL day (D 08:00Z to D+1 08:00Z), so valid_date joins straight to
 * observations.date.
 */
import { and, eq, gte, inArray, isNotNull, lte } from 'drizzle-orm';
import { db } from '../db/client';
import { forecastDailyByModel, forecastPoints, observations, resortStations, snotelStations } from '../db/schema';

/** A station day counts as snow only if its max temperature stayed at or below this (°C). */
export const COLD_TMAX_C = 2;
/**
 * Below this (mm) a value counts as dry. SNOTEL precip comes in 0.1 in (2.54 mm) gauge steps, so half
 * a step separates "nothing" from "one tick at one station".
 */
export const NEAR_ZERO_MM = 1.27;

const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------

export interface StationDay {
  resortId: number;
  triplet: string;
  weight: number;
  date: string; // YYYY-MM-DD, SNOTEL day
  precipMm: number | null;
  tmaxC: number | null;
}

export interface ObservedDay {
  resortId: number;
  date: string;
  precipMm: number;
  /** Cold stations with precip that went into the mean. */
  stations: number;
}

/**
 * Weighted mean precip per (resort, day) over the cold stations that reported precip. Weights are
 * renormalized over the stations that count, so a station dropped for warmth or a missing reading
 * doesn't pull the mean toward zero.
 */
export function observedDays(rows: readonly StationDay[], coldTmaxC = COLD_TMAX_C): ObservedDay[] {
  const acc = new Map<string, { resortId: number; date: string; sum: number; weight: number; stations: number }>();
  for (const r of rows) {
    if (r.precipMm == null || r.tmaxC == null || r.tmaxC > coldTmaxC || !(r.weight > 0)) continue;
    const key = `${r.resortId}|${r.date}`;
    const a = acc.get(key) ?? { resortId: r.resortId, date: r.date, sum: 0, weight: 0, stations: 0 };
    a.sum += r.precipMm * r.weight;
    a.weight += r.weight;
    a.stations += 1;
    acc.set(key, a);
  }
  return [...acc.values()].map((a) => ({ resortId: a.resortId, date: a.date, precipMm: a.sum / a.weight, stations: a.stations }));
}

/** The point whose elevation is closest to the weighted mean elevation of the resort's stations. */
export function pickPoint<P extends { elevM: number }>(
  points: readonly P[],
  stations: readonly { elevM: number; weight: number }[],
): P | null {
  if (points.length === 0) return null;
  const w = stations.reduce((s, x) => s + x.weight, 0);
  if (!(w > 0)) return null;
  const target = stations.reduce((s, x) => s + x.elevM * x.weight, 0) / w;
  return points.reduce((best, p) => (Math.abs(p.elevM - target) < Math.abs(best.elevM - target) ? p : best));
}

export interface DailyForecast {
  resortId: number;
  model: string;
  initDate: string;
  validDate: string;
  sweMm: number | null;
}

export interface ScoredDay {
  resortId: number;
  model: string;
  initDate: string;
  validDate: string;
  /** validDate − initDate, in days. */
  leadDays: number;
  forecastMm: number;
  observedMm: number;
  /** forecast − observed. */
  errorMm: number;
  stations: number;
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/**
 * One error per forecast whose day has a cold-day observation. Skips forecasts without SWE (NWS
 * gridpoints carry snowfall only), days where both sides are near zero, and negative leads.
 */
export function scoreDays(
  forecasts: readonly DailyForecast[],
  observed: readonly ObservedDay[],
  nearZeroMm = NEAR_ZERO_MM,
): ScoredDay[] {
  const obs = new Map(observed.map((o) => [`${o.resortId}|${o.date}`, o]));
  const out: ScoredDay[] = [];
  for (const f of forecasts) {
    if (f.sweMm == null) continue;
    const o = obs.get(`${f.resortId}|${f.validDate}`);
    if (!o) continue;
    if (f.sweMm < nearZeroMm && o.precipMm < nearZeroMm) continue;
    const leadDays = daysBetween(f.initDate, f.validDate);
    if (leadDays < 0) continue;
    out.push({
      resortId: f.resortId,
      model: f.model,
      initDate: f.initDate,
      validDate: f.validDate,
      leadDays,
      forecastMm: f.sweMm,
      observedMm: o.precipMm,
      errorMm: f.sweMm - o.precipMm,
      stations: o.stations,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

/** Errors for every valid day in [from, to] (YYYY-MM-DD, inclusive, SNOTEL days). */
export async function scoreWindow(from: string, to: string): Promise<ScoredDay[]> {
  const [links, points, stationDays] = await Promise.all([
    db
      .select({ resortId: resortStations.resortId, weight: resortStations.weight, elevM: snotelStations.elevM })
      .from(resortStations)
      .innerJoin(snotelStations, eq(snotelStations.triplet, resortStations.triplet)),
    db.select({ id: forecastPoints.id, resortId: forecastPoints.resortId, elevM: forecastPoints.elevM }).from(forecastPoints),
    db
      .select({
        resortId: resortStations.resortId,
        triplet: observations.triplet,
        weight: resortStations.weight,
        date: observations.date,
        precipMm: observations.precipMm,
        tmaxC: observations.tmaxC,
      })
      .from(observations)
      .innerJoin(resortStations, eq(resortStations.triplet, observations.triplet))
      .where(and(gte(observations.date, from), lte(observations.date, to))),
  ]);

  // One forecast point per resort.
  const resortOfPoint = new Map<number, number>();
  for (const resortId of new Set(points.map((p) => p.resortId))) {
    const point = pickPoint(
      points.filter((p) => p.resortId === resortId),
      links.filter((l) => l.resortId === resortId),
    );
    if (point) resortOfPoint.set(point.id, resortId);
  }
  if (resortOfPoint.size === 0) return [];

  const forecasts = await db
    .select({
      pointId: forecastDailyByModel.pointId,
      model: forecastDailyByModel.model,
      initDate: forecastDailyByModel.initDate,
      validDate: forecastDailyByModel.validDate,
      sweMm: forecastDailyByModel.sweMm,
    })
    .from(forecastDailyByModel)
    .where(
      and(
        inArray(forecastDailyByModel.pointId, [...resortOfPoint.keys()]),
        gte(forecastDailyByModel.validDate, from),
        lte(forecastDailyByModel.validDate, to),
        isNotNull(forecastDailyByModel.sweMm),
      ),
    );

  return scoreDays(
    forecasts.map(({ pointId, ...f }) => ({ ...f, resortId: resortOfPoint.get(pointId)! })),
    observedDays(stationDays),
  );
}
