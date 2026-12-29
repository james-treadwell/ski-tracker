/**
 * Loads lib/observed's inputs for many resorts:
 *   - estimateNewSnow's in five queries: the resorts, each one's latest report, its linked stations, their
 *     hourly depth, and the blend archive at its mid point;
 *   - buildNow's in two: the base and summit points with this hour's blend and the last hour's archive
 *     row, and the linked stations with their latest current temperature.
 */
import { type AnyColumn, and, desc, eq, gt, gte, inArray, isNotNull, lte } from 'drizzle-orm';
import { db } from '../db/client';
import {
  blendArchive,
  blendedForecast,
  forecastPoints,
  observationsHourly,
  resortReports,
  resorts,
  resortStations,
  snotelStations,
} from '../db/schema';
import { currentHourS } from '../jobs/blend';
import { DEPTH_LEAD_H, type DepthReading, type EstimateInput, WINDOWS } from './estimate';
import { MEASURED_MAX_AGE_H, NOW_BANDS, type NowInput, type NowPoint, type StationTemp } from './now';

const HOUR_MS = 3_600_000;
const LONGEST_H = Math.max(...Object.values(WINDOWS));

const unixS = (d: Date) => Math.round(d.getTime() / 1000);

/** Every resort's inputs (or only `resortIds`'), as the data stood at `now`. */
export async function loadEstimateInputs(resortIds?: number[], now = new Date()): Promise<Map<number, EstimateInput>> {
  const toMs = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
  const depthSince = new Date(toMs - (LONGEST_H + DEPTH_LEAD_H) * HOUR_MS);
  const archiveAfter = new Date(toMs - LONGEST_H * HOUR_MS);
  const only = (column: AnyColumn) => (resortIds ? inArray(column, resortIds) : undefined);

  const [ids, reports, links, archive] = await Promise.all([
    db.select({ id: resorts.id }).from(resorts).where(only(resorts.id)),
    db
      .selectDistinctOn([resortReports.resortId], {
        resortId: resortReports.resortId,
        reportedAt: resortReports.reportedAt,
        new24hCm: resortReports.new24hCm,
      })
      .from(resortReports)
      .where(and(only(resortReports.resortId), lte(resortReports.reportedAt, now)))
      .orderBy(resortReports.resortId, desc(resortReports.reportedAt)),
    db
      .select({ resortId: resortStations.resortId, triplet: resortStations.triplet, weight: resortStations.weight })
      .from(resortStations)
      .where(only(resortStations.resortId)),
    db
      .select({ resortId: forecastPoints.resortId, validTime: blendArchive.validTime, snowCm: blendArchive.snowCm })
      .from(blendArchive)
      .innerJoin(forecastPoints, and(eq(forecastPoints.id, blendArchive.pointId), eq(forecastPoints.band, 'mid')))
      .where(and(only(forecastPoints.resortId), gt(blendArchive.validTime, archiveAfter), lte(blendArchive.validTime, now))),
  ]);

  const triplets = [...new Set(links.map((l) => l.triplet))];
  const depth = triplets.length
    ? await db
        .select({ triplet: observationsHourly.triplet, observedAt: observationsHourly.observedAt, depthCm: observationsHourly.depthCm })
        .from(observationsHourly)
        .where(
          and(
            inArray(observationsHourly.triplet, triplets),
            gte(observationsHourly.observedAt, depthSince),
            lte(observationsHourly.observedAt, now),
          ),
        )
    : [];

  const hoursOf = groupBy(depth, (r) => r.triplet, (r): DepthReading => ({ t: unixS(r.observedAt), depthCm: r.depthCm }));
  const reportOf = new Map(reports.map((r) => [r.resortId, { reportedAt: r.reportedAt, new24hCm: r.new24hCm }]));
  const stationsOf = groupBy(links, (l) => l.resortId, (l) => ({ weight: l.weight, hours: hoursOf.get(l.triplet) ?? [] }));
  const archiveOf = groupBy(archive, (a) => a.resortId, (a) => ({ validTime: unixS(a.validTime), snowCm: a.snowCm }));

  return new Map(
    ids.map(({ id }) => [
      id,
      { now, report: reportOf.get(id) ?? null, stations: stationsOf.get(id) ?? [], archive: archiveOf.get(id) ?? [] },
    ]),
  );
}

/** buildNow's inputs for every resort (or only `resortIds`) with a base and a summit point, at `now`. */
export async function loadNowInputs(resortIds?: number[], now = new Date()): Promise<Map<number, NowInput>> {
  const hourStart = new Date(currentHourS(now.getTime()) * 1000);
  const readingsSince = new Date(now.getTime() - MEASURED_MAX_AGE_H * HOUR_MS);
  const only = (column: AnyColumn) => (resortIds ? inArray(column, resortIds) : undefined);

  const [points, stations] = await Promise.all([
    db
      .select({
        resortId: forecastPoints.resortId,
        band: forecastPoints.band,
        elevM: forecastPoints.elevM,
        hour: {
          validStart: blendedForecast.validStart,
          tempC: blendedForecast.tempC,
          windKph: blendedForecast.windKph,
          gustKph: blendedForecast.gustKph,
          windDirDeg: blendedForecast.windDirDeg,
          cloudPct: blendedForecast.cloudPct,
          weatherCode: blendedForecast.weatherCode,
        },
        lastHour: { validTime: blendArchive.validTime, snowCm: blendArchive.snowCm },
      })
      .from(forecastPoints)
      .leftJoin(
        blendedForecast,
        and(
          eq(blendedForecast.pointId, forecastPoints.id),
          eq(blendedForecast.period, 'hourly'),
          eq(blendedForecast.validStart, hourStart),
        ),
      )
      .leftJoin(blendArchive, and(eq(blendArchive.pointId, forecastPoints.id), eq(blendArchive.validTime, hourStart)))
      .where(and(only(forecastPoints.resortId), inArray(forecastPoints.band, NOW_BANDS))),
    db
      .selectDistinctOn([resortStations.resortId, resortStations.triplet], {
        resortId: resortStations.resortId,
        name: snotelStations.name,
        elevM: snotelStations.elevM,
        weight: resortStations.weight,
        observedAt: observationsHourly.observedAt,
        tempC: observationsHourly.tempC,
      })
      .from(resortStations)
      .innerJoin(snotelStations, eq(snotelStations.triplet, resortStations.triplet))
      .leftJoin(
        observationsHourly,
        and(
          eq(observationsHourly.triplet, resortStations.triplet),
          isNotNull(observationsHourly.tempC),
          gt(observationsHourly.observedAt, readingsSince),
          lte(observationsHourly.observedAt, now),
        ),
      )
      .where(only(resortStations.resortId))
      .orderBy(resortStations.resortId, resortStations.triplet, desc(observationsHourly.observedAt)),
  ]);

  const pointsOf = groupBy(points, (p) => p.resortId, (p) => p);
  const stationsOf = groupBy(stations, (s) => s.resortId, ({ name, elevM, weight, observedAt, tempC }): StationTemp => ({
    name,
    elevM,
    weight,
    reading: observedAt && tempC !== null ? { observedAt, tempC } : null,
  }));

  const out = new Map<number, NowInput>();
  for (const [resortId, rows] of pointsOf) {
    const [base, summit] = NOW_BANDS.map((band): NowPoint | undefined => {
      const p = rows.find((r) => r.band === band);
      return p && { elevM: p.elevM, hour: p.hour, lastHour: p.lastHour };
    });
    if (base && summit) out.set(resortId, { now, points: { base, summit }, stations: stationsOf.get(resortId) ?? [] });
  }
  return out;
}

function groupBy<T, K, V>(rows: readonly T[], key: (r: T) => K, value: (r: T) => V): Map<K, V[]> {
  const out = new Map<K, V[]>();
  for (const r of rows) {
    const list = out.get(key(r));
    if (list) list.push(value(r));
    else out.set(key(r), [value(r)]);
  }
  return out;
}
